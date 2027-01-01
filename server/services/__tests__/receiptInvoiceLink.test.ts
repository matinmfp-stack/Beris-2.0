import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JournalLine } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { confirmDraftInvoiceTx, createInvoiceTx, HttpServiceError, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';
import { computeInventoryLedgerPosition } from '../inventoryAdjustmentService.ts';
import { createPurchaseOrderTx, getProcurementOverview, postGoodsReceiptTx, resolveQualityInspectionTx, runThreeWayMatchTx } from '../procurementService.ts';
import { createReceiptInvoiceDraftTx } from '../receiptLinkService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_rcv', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, inventoryValuationMethod: 'fifo' }), NOW);
  for (const id of ['pty_s', 'pty_s2']) {
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, ?, 'supplier', '', '', 0, ?)`).run(id, actor.businessId, id, NOW);
  }
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 500, 100, 0, 0, 0)`).run(actor.businessId);
  return db;
}

const receive = (db: DatabaseSync, withOrder: boolean) => {
  const poId = withOrder
    ? createPurchaseOrderTx(db, actor, { supplierId: 'pty_s', warehouseId: 'wh', lines: [{ productId: 'prd', qty: 10, unitPriceRial: 100 }] }).id
    : null;
  const grn = postGoodsReceiptTx(db, actor, {
    poId, supplierId: 'pty_s', warehouseId: 'wh', lines: [{ productId: 'prd', orderedQty: 10, acceptedQty: 10, unitCostRial: 100 }],
  });
  return { poId, grnId: grn.id };
};
const buy = (db: DatabaseSync, over: Partial<Parameters<typeof createInvoiceTx>[1]> = {}) =>
  createInvoiceTx(db, {
    actor, type: 'purchase', partyId: 'pty_s', confirmNow: true,
    lines: [{ productId: 'prd', description: 'کالا', qty: 10, unit: 'عدد', unitPriceRial: 100 }],
    ...over,
  }).invoice;
const stock = (db: DatabaseSync) => (db.prepare("SELECT stock_qty FROM products WHERE id = 'prd'").get() as { stock_qty: number }).stock_qty;
const ledger1200 = (db: DatabaseSync) =>
  (db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>)
    .flatMap((r) => JSON.parse(r.lines_json) as JournalLine[])
    .filter((l) => l.accountCode === '1200')
    .reduce((s, l) => s + l.debitRial - l.creditRial, 0);

describe('a purchase invoice for goods that already have a receipt', () => {
  it('is stopped before it adds the same goods to stock a second time', () => {
    const db = makeDb();
    const { grnId } = receive(db, true);
    let error: unknown;
    try { buy(db); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(HttpServiceError);
    expect((error as HttpServiceError).statusCode).toBe(409);
    expect((error as HttpServiceError).details).toMatchObject({ uninvoicedReceipts: [{ id: grnId }] });
    expect(stock(db)).toBe(10);
    expect(ledger1200(db)).toBe(0);
  });

  it('is accepted as a separate purchase once a person says so, and from other suppliers', () => {
    const db = makeDb();
    receive(db, true);
    buy(db, { partyId: 'pty_s2' });
    buy(db, { separateFromReceipts: true });
    expect(stock(db)).toBe(30);
    const draft = buy(db, { confirmNow: false });
    expect(getProcurementOverview(db, actor).receiptConflicts).toMatchObject([{ invoiceId: draft.id }]);
    expect(() => confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id })).toThrow(HttpServiceError);
    confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id, separateFromReceipts: true });
    expect(stock(db)).toBe(40);
  });

  it('a draft that passes the three-way match leaves stock to the receipt', () => {
    const db = makeDb();
    const { poId, grnId } = receive(db, true);
    const draft = buy(db, { confirmNow: false });
    expect(runThreeWayMatchTx(db, actor, { poId: poId!, grnId, invoiceId: draft.id }).status).toBe('matched');
    confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id });
    expect(stock(db)).toBe(10);
    expect(ledger1200(db)).toBe(1000);
    expect(() => buy(db)).not.toThrow();
  });

  it('a receipt without an order gets its invoice draft from the receipt itself, once', () => {
    const db = makeDb();
    const { grnId } = receive(db, false);
    const draft = createReceiptInvoiceDraftTx(db, actor, grnId).invoice;
    expect(draft).toMatchObject({ inventoryReceiptManaged: true, goodsReceiptId: grnId, grandTotalRial: 1000 });
    expect(() => createReceiptInvoiceDraftTx(db, actor, grnId)).toThrow(HttpServiceError);
    confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id });
    expect(stock(db)).toBe(10);
    expect(ledger1200(db)).toBe(1000);
  });

  it('a second invoice of the same ordered receipt is refused, until the first one is reversed', () => {
    const db = makeDb();
    const { poId, grnId } = receive(db, true);
    const [first, second] = [buy(db, { confirmNow: false }), buy(db, { confirmNow: false })];
    for (const draft of [first, second]) {
      expect(runThreeWayMatchTx(db, actor, { poId: poId!, grnId, invoiceId: draft.id }).status).toBe('matched');
    }
    confirmDraftInvoiceTx(db, { actor, invoiceId: first.id });
    const confirmSecond = () => confirmDraftInvoiceTx(db, { actor, invoiceId: second.id });
    expect(confirmSecond).toThrow(/فاکتور شده است/);
    expect(ledger1200(db)).toBe(1000);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: first.id, reason: 'فاکتور اشتباه' });
    confirmSecond();
    expect(ledger1200(db)).toBe(1000);
  });

  it('an invoice draft made from an ordered receipt still needs the three-way match', () => {
    const db = makeDb();
    const { poId, grnId } = receive(db, true);
    const draft = createReceiptInvoiceDraftTx(db, actor, grnId).invoice;
    expect(() => confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id })).toThrow(HttpServiceError);
    runThreeWayMatchTx(db, actor, { poId: poId!, grnId, invoiceId: draft.id });
    confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id });
    expect(stock(db)).toBe(10);
  });
});

describe('the three-way match takes only an invoice that is not posted yet', () => {
  const match = (db: DatabaseSync, poId: string, grnId: string, invoiceId: string) => () =>
    runThreeWayMatchTx(db, actor, { poId, grnId, invoiceId });

  it('an invoice that put its own goods in stock does not become the invoice of a receipt', () => {
    const db = makeDb();
    const { poId, grnId } = receive(db, true);
    const separate = buy(db, { separateFromReceipts: true });
    const before = computeInventoryLedgerPosition(db, actor.businessId);
    expect(before).toMatchObject({ gapRial: 0 });
    expect(match(db, poId!, grnId, separate.id)).toThrow(separate.number);
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toEqual(before);
    expect(getProcurementOverview(db, actor).matches).toEqual([]);

    // The receipt can still get its own invoice, and then the books hold both purchases.
    confirmDraftInvoiceTx(db, { actor, invoiceId: matched(db, poId!, grnId) });
    expect([stock(db), ledger1200(db)]).toEqual([20, 2000]);
  });

  it('the posted invoice of one receipt is not moved to another receipt', () => {
    const db = makeDb();
    const first = receive(db, true);
    const invoiceId = matched(db, first.poId!, first.grnId);
    confirmDraftInvoiceTx(db, { actor, invoiceId });
    const second = receive(db, true);
    expect(match(db, second.poId!, second.grnId, invoiceId)).toThrow(HttpServiceError);
    expect(getProcurementOverview(db, actor).matches).toMatchObject([{ grnId: first.grnId, invoiceId }]);
  });

  function matched(db: DatabaseSync, poId: string, grnId: string): string {
    const draft = createReceiptInvoiceDraftTx(db, actor, grnId).invoice;
    expect(match(db, poId, grnId, draft.id)().status).toBe('matched');
    return draft.id;
  }
});

describe('ACC-06: a receipt for goods a purchase invoice already put in stock', () => {
  afterEach(() => void vi.useRealTimers());
  const order = (db: DatabaseSync, qty = 10) =>
    createPurchaseOrderTx(db, actor, { supplierId: 'pty_s', warehouseId: 'wh', lines: [{ productId: 'prd', qty, unitPriceRial: 100 }] }).id;
  const receipt = (db: DatabaseSync, poId: string | null, qty: number, over: Record<string, unknown> = {}) =>
    postGoodsReceiptTx(db, actor, {
      poId, supplierId: 'pty_s', warehouseId: 'wh', lines: [{ productId: 'prd', acceptedQty: qty, unitCostRial: 100 }], ...over,
    });
  const tick = (minute: number) => vi.setSystemTime(new Date(`2026-12-22T09:${String(minute).padStart(2, '0')}:00.000Z`));

  it('is refused with the number of that invoice, and nothing is added twice', () => {
    for (const withOrder of [true, false]) {
      const db = makeDb();
      const poId = withOrder ? order(db) : null;
      const invoice = buy(db);
      let error: unknown;
      try { receipt(db, poId, 10); } catch (e) { error = e; }
      expect((error as HttpServiceError).statusCode).toBe(409);
      expect((error as HttpServiceError).message).toContain(invoice.number);
      expect((error as HttpServiceError).details).toMatchObject({ stockedInvoices: [{ id: invoice.id, number: invoice.number }] });
      expect(stock(db)).toBe(10);
      expect(ledger1200(db)).toBe(1000);
      expect(db.prepare('SELECT COUNT(*) AS c FROM goods_receipt_notes').get()).toEqual({ c: 0 });
    }
  });

  it('is accepted once a person says it is another purchase, and that answer holds for later receipts', () => {
    vi.useFakeTimers();
    const db = makeDb();
    tick(1);
    const poId = order(db);
    buy(db);
    tick(2);
    receipt(db, poId, 4, { separateFromInvoices: true });
    tick(3);
    receipt(db, poId, 2);
    expect(stock(db)).toBe(16);
    tick(4);
    buy(db, { separateFromReceipts: true });
    tick(5);
    expect(() => receipt(db, poId, 4)).toThrow(HttpServiceError);
    expect(stock(db)).toBe(26);
  });

  it('is not asked about other suppliers, drafts, reversed invoices or invoices made from a receipt', () => {
    vi.useFakeTimers();
    const db = makeDb();
    tick(1);
    buy(db, { partyId: 'pty_s2' });
    buy(db, { confirmNow: false });
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: buy(db).id, reason: 'اشتباه' });
    tick(2);
    const first = receipt(db, null, 3);
    tick(3);
    confirmDraftInvoiceTx(db, { actor, invoiceId: createReceiptInvoiceDraftTx(db, actor, first.id).invoice.id });
    tick(4);
    receipt(db, null, 5);
    expect(stock(db)).toBe(18);
  });
});

describe('STK-08: goods that arrived damaged are not paid for', () => {
  /** Ten ordered: six good, one broken, three set aside of which one turns out broken. Eight are good. */
  const arrive = (db: DatabaseSync, withOrder = true) => {
    const poId = withOrder
      ? createPurchaseOrderTx(db, actor, { supplierId: 'pty_s', warehouseId: 'wh', lines: [{ productId: 'prd', qty: 10, unitPriceRial: 100 }] }).id
      : null;
    const grn = postGoodsReceiptTx(db, actor, {
      poId, supplierId: 'pty_s', warehouseId: 'wh',
      lines: [{ productId: 'prd', acceptedQty: 6, quarantinedQty: 3, damagedQty: 1, unitCostRial: 100 }],
    });
    const qc = db.prepare('SELECT id FROM quality_inspections').get() as { id: string };
    resolveQualityInspectionTx(db, actor, { inspectionId: qc.id, acceptedQty: 2, damagedQty: 1 });
    return { poId, grnId: grn.id, grnNumber: grn.number };
  };

  it('the invoice of a receipt carries the good units only, and stock value equals the ledger', () => {
    for (const withOrder of [true, false]) {
      const db = makeDb();
      const { poId, grnId } = arrive(db, withOrder);
      const draft = createReceiptInvoiceDraftTx(db, actor, grnId).invoice;
      expect(draft.lines).toMatchObject([{ productId: 'prd', qty: 8 }]);
      if (poId) expect(runThreeWayMatchTx(db, actor, { poId, grnId, invoiceId: draft.id })).toMatchObject({ status: 'matched', discrepancies: [] });
      confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id });
      expect(stock(db)).toBe(8);
      expect(ledger1200(db)).toBe(800);
      expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ gapRial: 0, pendingReceiptsRial: 0 });
    }
  });

  it('a bill that charges for the damaged units does not match, and says so', () => {
    const db = makeDb();
    const { poId, grnId } = arrive(db);
    const draft = buy(db, { confirmNow: false });
    const match = runThreeWayMatchTx(db, actor, { poId: poId!, grnId, invoiceId: draft.id });
    expect(match.status).toBe('discrepancy');
    expect(match.discrepancies).toMatchObject([{ kind: 'qty_mismatch', poVal: 10, grnVal: 8, invVal: 10 }]);
    expect(match.discrepancies[0].detailFa).toContain('آسیب‌دیده 2');
  });

  it('a match made before this rule, damaged units included, has to be run again', () => {
    const db = makeDb();
    const { poId, grnId } = arrive(db);
    const draft = buy(db, { confirmNow: false });
    runThreeWayMatchTx(db, actor, { poId: poId!, grnId, invoiceId: draft.id });
    db.prepare("UPDATE three_way_match_records SET status = 'matched', discrepancy_json = '[]', summary_json = json_remove(summary_json, '$.damagedQty')").run();
    expect(() => confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id })).toThrow(/دوباره اجرا کنید/);
  });

  it('they stay on the list of claims, and the order waits for their replacement', () => {
    const db = makeDb();
    const { poId, grnId, grnNumber } = arrive(db);
    const overview = () => getProcurementOverview(db, actor);
    expect(overview().supplierClaims).toMatchObject([{ receiptId: grnId, receiptNumber: grnNumber, supplierName: 'pty_s', productName: 'کالا', qty: 2, valueRial: 200 }]);
    expect(overview().orders[0].status).toBe('partially_received');
    expect(overview().grns[0].lines).toMatchObject([{ acceptedQty: 8, quarantinedQty: 0, damagedQty: 2 }]);
    const replace = (qty: number) =>
      postGoodsReceiptTx(db, actor, { poId, supplierId: 'pty_s', warehouseId: 'wh', lines: [{ productId: 'prd', acceptedQty: qty, unitCostRial: 100 }] });
    expect(() => replace(3)).toThrow(HttpServiceError);
    replace(2);
    expect(overview().orders[0].status).toBe('received');
    expect(overview().supplierClaims).toEqual([]);
  });

  it('a receipt with nothing good in it has no invoice to wait for', () => {
    const db = makeDb();
    const grn = postGoodsReceiptTx(db, actor, {
      poId: null, supplierId: 'pty_s', warehouseId: 'wh', lines: [{ productId: 'prd', acceptedQty: 0, damagedQty: 4, unitCostRial: 100 }],
    });
    expect(getProcurementOverview(db, actor).grns[0].uninvoiced).toBe(false);
    expect(() => createReceiptInvoiceDraftTx(db, actor, grn.id)).toThrow(HttpServiceError);
    expect(() => buy(db)).not.toThrow();
  });
});
