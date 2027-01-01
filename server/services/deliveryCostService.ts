import type { DatabaseSync } from 'node:sqlite';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { AccountCode, JournalLine } from '../../src/engine/types.ts';
import { postStockEntryTx, postStockValueJournalTx, stockEntryLine } from './inventoryAdjustmentService.ts';
import type { LifecycleActor } from './invoiceLifecycleService.ts';

/**
 * What a delivery still carries in account 1210 (goods delivered, not invoiced). Zero for a delivery sent
 * by a version that posted nothing at that point: the cost of its goods is then still in 1200.
 */
export function deliveryWaitingCostRial(db: DatabaseSync, businessId: string, deliveryId: string): number {
  return (
    db
      .prepare(`SELECT lines_json FROM journal_entries WHERE business_id = ? AND reference_id = ? AND reference_type = 'inventory'`)
      .all(businessId, deliveryId) as Array<{ lines_json: string }>
  )
    .flatMap((r) => JSON.parse(r.lines_json) as JournalLine[])
    .filter((l) => l.accountCode === '1210')
    .reduce((s, l) => s + l.debitRial - l.creditRial, 0);
}

/** Goods leave stock the day they are sent; their cost waits in 1210 until the invoice, or until they come back. */
export function postDeliveryCostTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  delivery: { id: string; number: string; costRial: number }
): void {
  postStockValueJournalTx(db, actor, {
    valueDeltaRial: -delivery.costRial,
    counterAccount: '1210',
    referenceType: 'inventory',
    referenceId: delivery.id,
    description: `خروج کالا با حوالهٔ ${delivery.number}، در انتظار فاکتور`,
    dateIso: todayIsoDate(),
  });
}

/**
 * Goods of a failed delivery leave quarantine: what was accepted is stock again, the rest is a loss.
 * Does nothing for returns that did not come from a delivery.
 */
export function postReturnedDeliveryCostTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: { customerReturnId: string; productId: string; productName: string; acceptedRial: number }
): void {
  const delivery = db
    .prepare('SELECT id, number, lines_json FROM delivery_orders WHERE business_id = ? AND customer_return_id = ?')
    .get(actor.businessId, p.customerReturnId) as { id: string; number: string; lines_json: string } | undefined;
  if (!delivery) return;
  const sentRial = (JSON.parse(delivery.lines_json) as Array<{ productId?: string; cogsTotalRial?: number }>)
    .filter((l) => l.productId === p.productId)
    .reduce((s, l) => s + (Number(l.cogsTotalRial ?? 0) || 0), 0);
  const lostRial = Math.max(0, sentRial - p.acceptedRial);
  const waits = deliveryWaitingCostRial(db, actor.businessId, delivery.id) > 0;
  // Sent by an older version: 1200 never lost these goods, so only the loss has to leave it.
  const from: AccountCode = waits ? '1210' : '1200';
  const backRial = waits ? p.acceptedRial : 0;
  const lines: JournalLine[] = [];
  if (backRial > 0) lines.push(stockEntryLine('1200', backRial));
  if (lostRial > 0) lines.push(stockEntryLine('5300', lostRial));
  if (lines.length === 0) return;
  lines.push(stockEntryLine(from, -(backRial + lostRial)));
  postStockEntryTx(db, actor, {
    lines,
    referenceType: 'inventory',
    referenceId: delivery.id,
    description: `بازگشت «${p.productName}» از حوالهٔ ${delivery.number} پس از کنترل کیفیت`,
    dateIso: todayIsoDate(),
  });
}
