import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { allocatePurchaseCostsToLines } from '../../src/engine/inventory.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { shareOfRial } from '../../src/engine/money.ts';
import type { InvoiceRecord, ReceiptCostDifference, StockValuationLayer } from '../../src/engine/types.ts';
import { postStockValueJournalTx, refreshProductCostTx } from './inventoryAdjustmentService.ts';
import {
  getBusinessRecord,
  getDefaultWarehouseId,
  insertExactIntegerLayers,
  loadValuationLayers,
  selectEngineValuationPool,
  type LifecycleActor,
} from './invoiceLifecycleService.ts';

interface Receipt {
  id: string;
  warehouse_id: string;
  received_date_iso: string;
  created_at_iso: string;
}

function loadReceipt(db: DatabaseSync, businessId: string, receiptId: string): Receipt | undefined {
  return db
    .prepare('SELECT id, warehouse_id, received_date_iso, created_at_iso FROM goods_receipt_notes WHERE id = ? AND business_id = ?')
    .get(receiptId, businessId) as Receipt | undefined;
}

/** The layers a receipt made, directly and through quality control. */
const RECEIPT_LAYERS = `source_type = 'purchase' AND (source_id = ?1 OR source_id IN (
  SELECT id FROM quality_inspections WHERE business_id = ?2 AND source_type = 'grn' AND source_id = ?1))`;

/** Share of a signed amount, rounded the same way on both sides of zero. */
const signedShare = (amount: number, part: number, whole: number) => Math.sign(amount) * shareOfRial(Math.abs(amount), part, whole);

/**
 * Changes what the goods of a receipt cost by `differenceRial`. The units still in stock carry their
 * share in the valuation layers; returns the share of the units that have left.
 */
function revalueReceiptTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  receipt: Receipt,
  productId: string,
  receivedQty: number,
  differenceRial: number
): number {
  const method = getBusinessRecord(db, actor.businessId).settings.inventoryValuationMethod ?? 'weighted_avg';
  const defaultWarehouseId = getDefaultWarehouseId(db, actor.businessId);
  const layers = loadValuationLayers(db, actor.businessId, [productId]);
  // First in first out keeps the layers apart; under the average one unit is as good as another, so there
  // the receipt counts as in stock as far as the stock of its warehouse reaches.
  const ownIds = new Set(
    (
      db
        .prepare(
          `SELECT id FROM stock_valuation_layers
           WHERE business_id = ?2 AND product_id = ?3 AND remaining_qty > 0 AND (${RECEIPT_LAYERS} OR (source_type = 'adjustment' AND source_id = ?1))`
        )
        .all(receipt.id, actor.businessId, productId) as Array<{ id: string }>
    ).map((l) => l.id)
  );
  const targets: Array<{ layers: StockValuationLayer[]; qty: number }> = [];
  let left = receivedQty;
  const aim = (pool: StockValuationLayer[], atMost = left) => {
    for (const group of method === 'fifo' ? pool.map((l) => [l]) : [pool]) {
      const qty = Math.min(left, atMost, group.reduce((s, l) => s + l.remainingQty, 0));
      if (qty <= 0) continue;
      targets.push({ layers: group, qty });
      left -= qty;
      atMost -= qty;
    }
  };
  aim(method === 'fifo' ? layers.filter((l) => ownIds.has(l.id)) : selectEngineValuationPool(layers, productId, receipt.warehouse_id, defaultWarehouseId));
  // Goods moved on to another warehouse have not been sold either.
  const moved = db
    .prepare(
      `SELECT t.warehouse_id, t.reference_id, t.qty_delta AS qty FROM inventory_movements o
       JOIN inventory_movements t ON t.business_id = o.business_id AND t.reference_type = 'transfer' AND t.reference_id = o.reference_id AND t.movement_type = 'transfer_in'
       WHERE o.business_id = ? AND o.product_id = ? AND o.warehouse_id = ? AND o.movement_type = 'transfer_out' AND o.created_at >= ?
       ORDER BY t.rowid`
    )
    .all(actor.businessId, productId, receipt.warehouse_id, receipt.created_at_iso) as Array<{ warehouse_id: string; reference_id: string; qty: number }>;
  const movedTo = new Map<string, { qty: number; transfers: Set<string> }>();
  for (const m of moved) {
    const to = movedTo.get(m.warehouse_id) ?? { qty: 0, transfers: new Set<string>() };
    to.qty += Number(m.qty);
    to.transfers.add(m.reference_id);
    movedTo.set(m.warehouse_id, to);
  }
  for (const [warehouseId, to] of movedTo) {
    const pool = selectEngineValuationPool(layers, productId, warehouseId, defaultWarehouseId);
    aim(
      method === 'fifo'
        ? pool.filter((l) => !ownIds.has(l.id) && to.transfers.has(l.sourceId ?? '') && l.acquiredDateIso === receipt.received_date_iso)
        : pool,
      to.qty
    );
  }

  const close = db.prepare('UPDATE stock_valuation_layers SET remaining_qty = 0 WHERE id = ? AND business_id = ?');
  let before = 0;
  let placedRial = 0;
  for (const target of targets) {
    const share = signedShare(differenceRial, before + target.qty, receivedQty) - signedShare(differenceRial, before, receivedQty);
    before += target.qty;
    const qty = target.layers.reduce((s, l) => s + l.remainingQty, 0);
    const valueRial = target.layers.reduce((s, l) => s + l.remainingQty * Math.max(0, l.unitCostRial), 0);
    const nextRial = Math.max(0, valueRial + share);
    if (nextRial === valueRial) continue;
    // New layers in the place of the old ones: an invoice that is reversed later gives its units back to the
    // old layer, at the cost that was posted for them.
    for (const l of target.layers) close.run(l.id, actor.businessId);
    const [first] = target.layers;
    insertExactIntegerLayers(db, [], {
      idPrefix: `svl_cost_${randomUUID()}`,
      businessId: actor.businessId,
      productId,
      warehouseId: target.layers.every((l) => l.warehouseId === first.warehouseId) ? first.warehouseId : undefined,
      sourceType: 'adjustment',
      sourceId: receipt.id,
      qty,
      totalValueRial: nextRial,
      acquiredDateIso: first.acquiredDateIso,
      nowIso: first.createdAt,
    });
    placedRial += nextRial - valueRial;
  }
  refreshProductCostTx(db, actor.businessId, productId);
  return differenceRial - placedRial;
}

/**
 * The goods of a receipt are in stock at the receipt's price, while their invoice is posted at its own:
 * a discount or an accepted price difference would leave account 1200 and the layers apart. Brings the
 * units still in stock to the invoice's cost and gives the share of the units that have left, which the
 * invoice's entry posts to cost of goods sold. Nothing when the two agree.
 */
export function applyReceiptCostDifferenceTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  invoice: InvoiceRecord
): ReceiptCostDifference | undefined {
  const match = db
    .prepare('SELECT grn_id FROM three_way_match_records WHERE business_id = ? AND invoice_id = ?')
    .get(actor.businessId, invoice.id) as { grn_id: string } | undefined;
  const receiptId = match?.grn_id ?? invoice.goodsReceiptId;
  const receipt = receiptId ? loadReceipt(db, actor.businessId, receiptId) : undefined;
  if (!receipt) return undefined;

  const charged = new Map<string, { qty: number; rial: number }>();
  for (const { lineIndex, allocatedTotalRial } of allocatePurchaseCostsToLines(invoice.lines, invoice.taxableBaseRial)) {
    const line = invoice.lines[lineIndex];
    if (!line.productId || line.productKind === 'service') continue;
    const sum = charged.get(line.productId) ?? { qty: 0, rial: 0 };
    charged.set(line.productId, { qty: sum.qty + line.qty, rial: sum.rial + allocatedTotalRial });
  }
  const received = db.prepare(
    `SELECT COALESCE(SUM(initial_qty), 0) AS qty, COALESCE(SUM(initial_qty * unit_cost_rial), 0) AS rial
     FROM stock_valuation_layers WHERE business_id = ?2 AND product_id = ?3 AND ${RECEIPT_LAYERS}`
  );
  const byProduct: ReceiptCostDifference['byProduct'] = [];
  let soldRial = 0;
  for (const [productId, bill] of charged) {
    const stock = received.get(receipt.id, actor.businessId, productId) as { qty: number; rial: number };
    // Units that never reached the shelf (damaged on arrival) have no layer and take no part here.
    const qty = Math.min(bill.qty, Number(stock.qty));
    if (qty <= 0) continue;
    const differenceRial = shareOfRial(bill.rial, qty, bill.qty) - shareOfRial(Number(stock.rial), qty, Number(stock.qty));
    if (differenceRial === 0) continue;
    byProduct.push({ productId, qty, differenceRial });
    soldRial += revalueReceiptTx(db, actor, receipt, productId, qty, differenceRial);
  }
  return byProduct.length > 0 ? { receiptId: receipt.id, byProduct, soldRial } : undefined;
}

/**
 * Undoes the above when the invoice is reversed: the goods are again worth what the receipt says. The
 * mirrored entry gives back the share posted for the units sold before the invoice; units sold since then
 * left at the invoice's cost, so their share is posted here.
 */
export function undoReceiptCostDifferenceTx(db: DatabaseSync, actor: LifecycleActor, invoice: InvoiceRecord): void {
  const difference = invoice.receiptCostDifference;
  const receipt = difference ? loadReceipt(db, actor.businessId, difference.receiptId) : undefined;
  if (!difference || !receipt) return;
  let soldRial = difference.soldRial;
  for (const p of difference.byProduct) {
    soldRial += revalueReceiptTx(db, actor, receipt, p.productId, p.qty, -p.differenceRial);
  }
  postStockValueJournalTx(db, actor, {
    valueDeltaRial: -soldRial,
    counterAccount: '5200',
    referenceType: 'inventory',
    referenceId: invoice.id,
    description: `بازگشت بهای کالای فروخته‌شده به بهای رسید پس از برگردان ${invoice.number}`,
    dateIso: todayIsoDate(),
  });
}
