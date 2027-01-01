import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { InvoiceType, JournalLine } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { confirmDraftInvoiceTx, createInvoiceTx, HttpServiceError, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';
import { postGoodsReceiptTx } from '../procurementService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_pret', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, inventoryValuationMethod: 'fifo' }), NOW);
  for (const id of ['pty', 'pty2']) {
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, 'طرف', 'both', '', '', 0, ?)`).run(id, actor.businessId, NOW);
  }
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  for (const id of ['oil', 'rice']) {
    db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
      VALUES (?, ?, ?, ?, 'عدد', 900, 100, 0, 0, 0)`).run(id, actor.businessId, id, id);
  }
  return db;
}
type Over = Partial<Parameters<typeof createInvoiceTx>[1]>;
const line = (productId: string, qty: number, unitPriceRial: number, discountRial = 0) => ({ productId, description: productId, qty, unit: 'عدد', unitPriceRial, discountRial });
const post = (db: DatabaseSync, type: InvoiceType, lines: Array<ReturnType<typeof line>>, over: Over = {}) =>
  createInvoiceTx(db, { actor, type, partyId: 'pty', confirmNow: true, lines, ...over }).invoice;
const payable = (db: DatabaseSync) =>
  0 - (db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>)
    .flatMap((r) => JSON.parse(r.lines_json) as JournalLine[])
    .filter((l) => l.accountCode === '2100')
    .reduce((s, l) => s + l.debitRial - l.creditRial, 0);
const stock = (db: DatabaseSync, id = 'oil') => (db.prepare('SELECT stock_qty AS q FROM products WHERE id = ?').get(id) as { q: number }).q;
const refusal = (run: () => unknown): HttpServiceError => {
  try { run(); } catch (e) { if (e instanceof HttpServiceError) return e; throw e; }
  throw new Error('was accepted');
};

describe('STK-17: a purchase return carries the price of the purchase it returns', () => {
  it('a zero or another price is refused, and the answer holds the price of the purchase', () => {
    const db = makeDb();
    const bill = post(db, 'purchase', [line('oil', 10, 700)]);
    for (const wrong of [0, 650, 900]) {
      const error = refusal(() => post(db, 'purchase_return', [line('oil', 2, wrong)]));
      expect(error.statusCode).toBe(409);
      expect(error.message).toContain(bill.number);
      expect(error.details).toMatchObject({ returnOrigin: { id: bill.id, number: bill.number }, returnLines: [{ productId: 'oil', qty: 2, unitPriceRial: 700, discountRial: 0 }] });
    }
    expect([stock(db), payable(db)]).toEqual([10, 7000]);
    const ret = post(db, 'purchase_return', [line('oil', 2, 700)]);
    expect(ret).toMatchObject({ originalInvoiceId: bill.id, grandTotalRial: 1400 });
    expect(ret.number).toMatch(/^BR-/);
    expect([stock(db), payable(db)]).toEqual([8, 5600]);
  });

  it('the discount of the purchase goes back with the goods, to the last rial', () => {
    const db = makeDb();
    post(db, 'purchase', [line('oil', 3, 1000, 100), line('rice', 7, 1000)], { invoiceDiscountRial: 1000 });
    expect(payable(db)).toBe(8900);
    for (let i = 0; i < 3; i += 1) {
      const answer = refusal(() => post(db, 'purchase_return', [line('oil', 1, 1000)])).details as { returnLines: Array<ReturnType<typeof line>> };
      post(db, 'purchase_return', answer.returnLines);
    }
    const rest = refusal(() => post(db, 'purchase_return', [line('rice', 7, 0)])).details as { returnLines: Array<ReturnType<typeof line>> };
    post(db, 'purchase_return', rest.returnLines);
    expect([payable(db), stock(db), stock(db, 'rice')]).toEqual([0, 0, 0]);
  });

  it('asks which purchase it was, never returns more than it, and not to another supplier', () => {
    const db = makeDb();
    const first = post(db, 'purchase', [line('oil', 5, 700)]);
    const second = post(db, 'purchase', [line('oil', 5, 800)]);
    expect(refusal(() => post(db, 'purchase_return', [line('oil', 2, 700)])).details).toMatchObject({ originalInvoiceCandidates: [{ id: second.id }, { id: first.id }] });
    expect(post(db, 'purchase_return', [line('oil', 2, 700)], { originalInvoiceId: first.id }).originalInvoiceId).toBe(first.id);
    expect(refusal(() => post(db, 'purchase_return', [line('oil', 4, 700)], { originalInvoiceId: first.id })).message).toContain('فقط ۳');
    expect(refusal(() => post(db, 'purchase_return', [line('oil', 1, 700)], { originalInvoiceId: first.id, partyId: 'pty2' })).statusCode).toBe(400);
    expect(refusal(() => reverseConfirmedInvoiceTx(db, { actor, invoiceId: first.id, reason: 'ثبت اشتباه' })).statusCode).toBe(409);
  });

  it('goods bought before the app was used need a person to say so, and still a price', () => {
    const db = makeDb();
    post(db, 'purchase', [line('oil', 5, 700)], { partyId: 'pty2' });
    const error = refusal(() => post(db, 'purchase_return', [line('oil', 1, 700)]));
    expect([error.statusCode, error.details]).toEqual([409, { originalInvoiceCandidates: [] }]);
    expect(refusal(() => post(db, 'purchase_return', [line('oil', 1, 0)], { withoutOriginalInvoice: true })).statusCode).toBe(400);
    expect(stock(db)).toBe(5);
    const draft = post(db, 'purchase_return', [line('oil', 1, 650)], { withoutOriginalInvoice: true, confirmNow: false });
    const ret = confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice;
    expect(ret.originalInvoiceId).toBeUndefined();
    expect(ret.number).toMatch(/^BR-/);
    expect(stock(db)).toBe(4);
  });

  it('goods on a receipt that has no invoice yet owe nothing to take off', () => {
    const db = makeDb();
    const grn = postGoodsReceiptTx(db, actor, { supplierId: 'pty', warehouseId: 'wh', lines: [{ productId: 'oil', acceptedQty: 5, unitCostRial: 700 }] });
    expect(refusal(() => post(db, 'purchase_return', [line('oil', 1, 700)])).message).toContain(grn.number);
  });

  it('a draft is held to the same price when it is posted', () => {
    const db = makeDb();
    const bill = post(db, 'purchase', [line('oil', 5, 700)]);
    const draft = post(db, 'purchase_return', [line('oil', 2, 700)], { confirmNow: false });
    db.prepare("UPDATE invoices SET data_json = json_set(data_json, '$.taxableBaseRial', 0, '$.lines[0].unitPriceRial', 0) WHERE id = ?").run(draft.id);
    expect(refusal(() => confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id })).message).toContain(bill.number);
  });
});
