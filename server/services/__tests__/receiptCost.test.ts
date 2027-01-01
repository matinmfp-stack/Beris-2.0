import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { transferStockTx } from '../../routes/extensions.ts';
import { computeInventoryLedgerPosition } from '../inventoryAdjustmentService.ts';
import { confirmDraftInvoiceTx, createInvoiceTx, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';
import { createPurchaseOrderTx, postGoodsReceiptTx, resolveQualityInspectionTx, runThreeWayMatchTx } from '../procurementService.ts';
import { actor, balance, layersRial, makeBooks, type Method } from './helpers/books.ts';

const METHODS: Method[] = ['fifo', 'weighted_avg'];

/** 10 units received at 100 each against an order. */
function receive(db: DatabaseSync, over: { quarantinedQty?: number; unitCostRial?: number; separateFromInvoices?: boolean } = {}) {
  const unitCostRial = over.unitCostRial ?? 100;
  const quarantinedQty = over.quarantinedQty ?? 0;
  const poId = createPurchaseOrderTx(db, actor, {
    supplierId: 'sup', warehouseId: 'wh', lines: [{ productId: 'prd', qty: 10, unitPriceRial: unitCostRial }],
  }).id;
  const grnId = postGoodsReceiptTx(db, actor, {
    poId, supplierId: 'sup', warehouseId: 'wh', lines: [{ productId: 'prd', acceptedQty: 10 - quarantinedQty, quarantinedQty, unitCostRial }],
    separateFromInvoices: over.separateFromInvoices,
  }).id;
  return { poId, grnId };
}
/** The supplier's invoice of that receipt, matched and posted. */
function invoice(db: DatabaseSync, link: { poId: string; grnId: string }, over: { unitPriceRial?: number; invoiceDiscountRial?: number } = {}) {
  const draft = createInvoiceTx(db, {
    actor, type: 'purchase', partyId: 'sup', confirmNow: false, invoiceDiscountRial: over.invoiceDiscountRial,
    lines: [{ productId: 'prd', description: 'کالا', qty: 10, unit: 'عدد', unitPriceRial: over.unitPriceRial ?? 100 }],
  }).invoice;
  expect(runThreeWayMatchTx(db, actor, { ...link, invoiceId: draft.id }).status).toBe('matched');
  return confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice;
}
const sell = (db: DatabaseSync, qty: number, warehouseId = 'wh') =>
  createInvoiceTx(db, {
    actor, type: 'sale', partyId: 'cus', warehouseId, confirmNow: true,
    lines: [{ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial: 500 }],
  }).invoice;
/** Ledger stock, layers, cost of goods sold, and what the business owes the supplier. */
const figures = (db: DatabaseSync) => [balance(db, '1200'), layersRial(db), balance(db, '5200'), 0 - balance(db, '2100', 'sup')];
const costPrice = (db: DatabaseSync) => (db.prepare("SELECT cost_price_rial AS c FROM products WHERE id = 'prd'").get() as { c: number }).c;

describe.each(METHODS)('a purchase invoice that differs from the receipt it follows (%s)', (method) => {
  it('gives a discount to the goods that are still in stock', () => {
    const db = makeBooks(method);
    invoice(db, receive(db), { invoiceDiscountRial: 100 });
    expect(figures(db)).toEqual([900, 900, 0, 900]);
    expect(costPrice(db)).toBe(90);
  });

  it('gives the share of the units already sold to cost of goods sold', () => {
    const db = makeBooks(method);
    const link = receive(db);
    sell(db, 4);
    invoice(db, link, { invoiceDiscountRial: 100 });
    expect(figures(db)).toEqual([540, 540, 360, 900]);
    sell(db, 6);
    expect(figures(db)).toEqual([0, 0, 900, 900]);
  });

  it('gives all of it to cost of goods sold when nothing is left', () => {
    const db = makeBooks(method);
    const link = receive(db);
    sell(db, 10);
    invoice(db, link, { invoiceDiscountRial: 100 });
    expect(figures(db)).toEqual([0, 0, 900, 900]);
  });

  it('works the same for a price inside the accepted tolerance, to the last rial', () => {
    const db = makeBooks(method);
    const link = receive(db, { unitCostRial: 1000 });
    sell(db, 3);
    invoice(db, link, { unitPriceRial: 1007, invoiceDiscountRial: 1 });
    // 10069 for ten units: 3 sold, 7 left.
    expect(figures(db)).toEqual([7048, 7048, 3021, 10069]);
  });

  it('leaves the cost of other goods of the same item alone', () => {
    const db = makeBooks(method);
    createInvoiceTx(db, {
      actor, type: 'purchase', partyId: 'sup', confirmNow: true, issueDateIso: '2026-01-01',
      lines: [{ productId: 'prd', description: 'کالا', qty: 10, unit: 'عدد', unitPriceRial: 50 }],
    });
    const link = receive(db, { separateFromInvoices: true });
    sell(db, 10);
    invoice(db, link, { invoiceDiscountRial: 100 });
    // First in first out sold the older ten; the average treats all alike. Ten units are left either way.
    expect(figures(db)).toEqual(method === 'fifo' ? [900, 900, 500, 1400] : [650, 650, 750, 1400]);
  });

  it('counts goods moved to another warehouse, and goods released from quality control, as still there', () => {
    const db = makeBooks(method);
    const link = receive(db, { quarantinedQty: 5 });
    const qc = db.prepare('SELECT id FROM quality_inspections').get() as { id: string };
    resolveQualityInspectionTx(db, actor, { inspectionId: qc.id, acceptedQty: 5, damagedQty: 0 });
    transferStockTx(db, actor, { productId: 'prd', fromWarehouseId: 'wh', toWarehouseId: 'wh2', qty: 6 });
    sell(db, 1, 'wh2');
    invoice(db, link, { invoiceDiscountRial: 100 });
    expect(figures(db)).toEqual([810, 810, 90, 900]);
    sell(db, 5, 'wh2');
    sell(db, 4, 'wh');
    expect(figures(db)).toEqual([0, 0, 900, 900]);
  });

  it('is undone when the invoice is reversed, also after more of the goods were sold', () => {
    const db = makeBooks(method);
    const link = receive(db);
    sell(db, 4);
    const bill = invoice(db, link, { invoiceDiscountRial: 100 });
    sell(db, 3);
    expect(figures(db)).toEqual([270, 270, 630, 900]);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: bill.id, reason: 'فاکتور اشتباه' });
    // The receipt waits for its invoice again: its goods are in the layers and not yet in the ledger.
    expect(figures(db)).toEqual([-700, 300, 700, 0]);
    expect(computeInventoryLedgerPosition(db, actor.businessId).gapRial).toBe(0);
    invoice(db, link, { invoiceDiscountRial: 200 });
    expect(figures(db)).toEqual([240, 240, 560, 800]);
  });

  it('keeps both sides equal when a sale made before the invoice is reversed', () => {
    const db = makeBooks(method);
    const link = receive(db);
    const sale = sell(db, 4);
    invoice(db, link, { invoiceDiscountRial: 100 });
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: sale.id, reason: 'فروش اشتباه' });
    const [ledger, layers] = figures(db);
    expect(ledger).toBe(layers);
  });
});

it('one discount over several items is shared by their value', () => {
  const db = makeBooks();
  const lines = [{ productId: 'prd', acceptedQty: 10, unitCostRial: 100 }, { productId: 'prd2', acceptedQty: 10, unitCostRial: 300 }];
  const grnId = postGoodsReceiptTx(db, actor, { supplierId: 'sup', warehouseId: 'wh', lines }).id;
  const draft = createInvoiceTx(db, {
    actor, type: 'purchase', partyId: 'sup', confirmNow: false, goodsReceiptId: grnId, invoiceDiscountRial: 400,
    lines: lines.map((l) => ({ productId: l.productId, description: l.productId, qty: 10, unit: 'عدد', unitPriceRial: l.unitCostRial })),
  }).invoice;
  confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id });
  expect([layersRial(db, 'prd'), layersRial(db, 'prd2'), balance(db, '1200')]).toEqual([900, 2700, 3600]);
});
