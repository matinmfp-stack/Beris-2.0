import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { computeBalanceSheet } from '../../../src/engine/accounting.ts';
import type { JournalEntry } from '../../../src/engine/types.ts';
import { computeInventoryLedgerPosition } from '../inventoryAdjustmentService.ts';
import { confirmDraftInvoiceTx, createInvoiceTx, createSalesOrderInvoiceDraftTx } from '../invoiceLifecycleService.ts';
import { resolveQualityInspectionTx } from '../procurementService.ts';
import { createSalesOrderTx, dispatchDeliveryOrderTx, updateDeliveryStatusTx } from '../salesLogisticsService.ts';
import { actor, balance, layersRial, makeBooks, type Method } from './helpers/books.ts';

const METHODS: Method[] = ['fifo', 'weighted_avg'];

const buy = (db: DatabaseSync, qty: number, unitPriceRial: number) =>
  createInvoiceTx(db, {
    actor, type: 'purchase', partyId: 'sup', confirmNow: true,
    lines: [{ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial }],
  });
const order = (db: DatabaseSync, qty: number) =>
  createSalesOrderTx(db, actor, { partyId: 'cus', warehouseId: 'wh', lines: [{ productId: 'prd', qty }] }).id;
const dispatch = (db: DatabaseSync, salesOrderId: string, qty: number) =>
  dispatchDeliveryOrderTx(db, actor, { salesOrderId, lines: [{ productId: 'prd', qty }] }).id;
const arrive = (db: DatabaseSync, deliveryId: string) => updateDeliveryStatusTx(db, actor, { deliveryId, status: 'delivered' });
const comeBack = (db: DatabaseSync, deliveryId: string) => {
  updateDeliveryStatusTx(db, actor, { deliveryId, status: 'failed', failureReason: 'نبود مشتری' });
  updateDeliveryStatusTx(db, actor, { deliveryId, status: 'returned', failureReason: 'بازگشت به انبار' });
};
const inspect = (db: DatabaseSync, acceptedQty: number, damagedQty: number) => {
  const qc = db.prepare("SELECT id FROM quality_inspections WHERE status = 'pending'").get() as { id: string };
  resolveQualityInspectionTx(db, actor, { inspectionId: qc.id, acceptedQty, damagedQty });
};
const invoice = (db: DatabaseSync, orderId: string) => {
  const draft = createSalesOrderInvoiceDraftTx(db, actor, orderId).invoice;
  return confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice;
};
/** Ledger stock, layers, goods delivered without an invoice, cost of goods sold, stock differences. */
const figures = (db: DatabaseSync) => {
  expect(computeInventoryLedgerPosition(db, actor.businessId).gapRial).toBe(0);
  return [balance(db, '1200'), layersRial(db), balance(db, '1210'), balance(db, '5200'), balance(db, '5300')];
};
/** What versions before this one left: the goods are out of the layers and nothing was posted. */
const forgetEntry = (db: DatabaseSync, deliveryId: string) => {
  expect(Number(db.prepare('DELETE FROM journal_entries WHERE reference_id = ?').run(deliveryId).changes)).toBe(1);
};

describe.each(METHODS)('goods that are delivered before their invoice (%s)', (method) => {
  it('leave stock in the books on the same day, and become cost of goods sold with the invoice, once', () => {
    const db = makeBooks(method);
    buy(db, 10, 100);
    const orderId = order(db, 4);
    const deliveryId = dispatch(db, orderId, 4);
    expect(figures(db)).toEqual([600, 600, 400, 0, 0]);
    arrive(db, deliveryId);
    expect(figures(db)).toEqual([600, 600, 400, 0, 0]);
    expect(invoice(db, orderId).cogsTotalRial).toBe(400);
    expect(figures(db)).toEqual([600, 600, 0, 400, 0]);
  });

  it('keep the cost each of several deliveries left with', () => {
    const db = makeBooks(method);
    buy(db, 5, 100);
    const orderId = order(db, 9);
    const first = dispatch(db, orderId, 3);
    buy(db, 8, 201);
    const second = dispatch(db, orderId, 6);
    const waiting = balance(db, '1210');
    expect(figures(db)).toEqual([2108 - waiting, 2108 - waiting, waiting, 0, 0]);
    arrive(db, first);
    arrive(db, second);
    invoice(db, orderId);
    expect(figures(db)).toEqual([2108 - waiting, 2108 - waiting, 0, waiting, 0]);
  });

  it('go back to stock when the delivery fails, less what came back damaged', () => {
    const db = makeBooks(method);
    buy(db, 10, 100);
    const orderId = order(db, 7);
    comeBack(db, dispatch(db, orderId, 7));
    expect(figures(db)).toEqual([300, 300, 700, 0, 0]);
    inspect(db, 5, 2);
    expect(figures(db)).toEqual([800, 800, 0, 0, 200]);
    arrive(db, dispatch(db, orderId, 7));
    invoice(db, orderId);
    expect(figures(db)).toEqual([100, 100, 0, 700, 200]);
  });

  it('are costed once when they were sent before this entry existed', () => {
    const db = makeBooks(method);
    buy(db, 10, 100);
    const orderId = order(db, 8);
    const old = dispatch(db, orderId, 3);
    forgetEntry(db, old);
    expect(figures(db)).toEqual([1000, 700, 0, 0, 0]);
    const recent = dispatch(db, orderId, 5);
    expect(figures(db)).toEqual([500, 200, 500, 0, 0]);
    arrive(db, old);
    arrive(db, recent);
    invoice(db, orderId);
    expect(figures(db)).toEqual([200, 200, 0, 800, 0]);
  });

  it('that were sent before this entry existed and come back leave no difference either', () => {
    const db = makeBooks(method);
    buy(db, 10, 100);
    const old = dispatch(db, order(db, 7), 7);
    forgetEntry(db, old);
    comeBack(db, old);
    expect(figures(db)).toEqual([1000, 300, 0, 0, 0]);
    inspect(db, 5, 2);
    expect(figures(db)).toEqual([800, 800, 0, 0, 200]);
  });
});

describe('sending goods', () => {
  it('is refused in a locked period, with stock and layers untouched', () => {
    const db = makeBooks();
    buy(db, 10, 100);
    const orderId = order(db, 4);
    db.prepare("UPDATE businesses SET settings_json = json_set(settings_json, '$.lockedUntilIso', '2999-12-31')").run();
    expect(() => dispatch(db, orderId, 4)).toThrow(/قفل/);
    expect(figures(db)).toEqual([1000, 1000, 0, 0, 0]);
    expect(db.prepare("SELECT stock_qty AS q FROM products WHERE id = 'prd'").get()).toMatchObject({ q: 10 });
  });

  it('posts nothing for goods that cost nothing', () => {
    const db = makeBooks();
    buy(db, 10, 0);
    const before = db.prepare('SELECT COUNT(*) AS n FROM journal_entries').get();
    const orderId = order(db, 4);
    arrive(db, dispatch(db, orderId, 4));
    expect(db.prepare('SELECT COUNT(*) AS n FROM journal_entries').get()).toEqual(before);
    expect(() => invoice(db, orderId)).not.toThrow();
  });

  it('moves value between two lines of the balance sheet and leaves the total as it was', () => {
    const db = makeBooks();
    buy(db, 10, 100);
    const sheet = () =>
      computeBalanceSheet(
        (db.prepare('SELECT * FROM journal_entries').all() as Array<Record<string, string>>).map(
          (r) => ({ id: r.id, dateIso: r.date_iso, referenceType: r.reference_type, referenceId: r.reference_id, lines: JSON.parse(r.lines_json) }) as JournalEntry
        ),
        [],
        '2999-12-31'
      );
    expect(sheet().assets).not.toHaveProperty('deliveredNotInvoicedRial');
    dispatch(db, order(db, 4), 4);
    expect(sheet()).toMatchObject({ balanced: true, assets: { inventoryCostRial: 600, deliveredNotInvoicedRial: 400, totalAssetsRial: 1000 } });
  });
});
