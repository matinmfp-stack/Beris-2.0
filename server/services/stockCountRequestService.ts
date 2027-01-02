import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { evaluateGranularPermission, type EffectivePermissionContext } from '../../src/engine/authorization.ts';
import type { HeldStockCount, HeldStockCountRow } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { assertActorPermission } from './actorAuthorization.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

/**
 * A count whose correction is worth more than its counter may post alone. It used to be refused, and stayed on
 * the counter's own device where the owner never saw it. It is kept here instead, untouched stock and all,
 * until someone who may approve a correction posts it or sends it back. Rows are closed, never deleted.
 */
type Status = 'waiting' | 'sent_back' | 'posted' | 'withdrawn';

interface Kept {
  id: string;
  warehouseId: string;
  warehouseName: string;
  countedBy: string;
  countedByName: string;
  notes: string;
  createdAt: string;
  status: Status;
  returnNote: string;
  returnedByName: string;
  rows: HeldStockCountRow[];
}

const COLUMNS = `r.id, r.warehouse_id, r.counted_by, r.counted_by_name, r.notes, r.rows_json, r.status, r.created_at,
  r.settled_by_name, r.settle_note, COALESCE(w.name, '') AS warehouse_name`;
const FROM = 'FROM stock_count_requests r LEFT JOIN warehouses w ON w.id = r.warehouse_id AND w.business_id = r.business_id';

function readRows(json: unknown): HeldStockCountRow[] {
  try {
    const rows: unknown = JSON.parse(String(json));
    return Array.isArray(rows) ? (rows as HeldStockCountRow[]) : [];
  } catch {
    return [];
  }
}

const keptOf = (r: Record<string, unknown>): Kept => ({
  id: String(r.id),
  warehouseId: String(r.warehouse_id),
  warehouseName: String(r.warehouse_name),
  countedBy: String(r.counted_by),
  countedByName: String(r.counted_by_name),
  notes: String(r.notes ?? ''),
  createdAt: String(r.created_at),
  status: String(r.status) as Status,
  returnNote: String(r.settle_note ?? ''),
  returnedByName: String(r.settled_by_name ?? ''),
  rows: readRows(r.rows_json),
});

const mayDecide = (ctx: EffectivePermissionContext, warehouseId: string): boolean =>
  evaluateGranularPermission(ctx, 'inventory.adjustment.approve', { warehouseId }).allowed;

function shownTo(kept: Kept, actor: LifecycleActor, ctx: EffectivePermissionContext): HeldStockCount {
  const back = kept.status === 'sent_back';
  return {
    id: kept.id,
    warehouseId: kept.warehouseId,
    warehouseName: kept.warehouseName,
    countedBy: kept.countedBy,
    countedByName: kept.countedByName,
    notes: kept.notes,
    createdAt: kept.createdAt,
    status: back ? 'sent_back' : 'waiting',
    ...(back ? { returnNote: kept.returnNote, returnedByName: kept.returnedByName } : {}),
    mine: kept.countedBy === actor.userId,
    mayDecide: !back && mayDecide(ctx, kept.warehouseId),
    rows: kept.rows,
  };
}

/** The reader's own counts that wait or came back, and the waiting counts the reader may decide. */
export function listHeldStockCounts(db: DatabaseSync, actor: LifecycleActor, ctx: EffectivePermissionContext): HeldStockCount[] {
  if (!ctx.active) return [];
  const rows = db
    .prepare(`SELECT ${COLUMNS} ${FROM} WHERE r.business_id = ? AND r.status IN ('waiting', 'sent_back') ORDER BY r.created_at, r.id`)
    .all(actor.businessId) as Array<Record<string, unknown>>;
  return rows
    .map(keptOf)
    .filter((k) => k.countedBy === actor.userId || (k.status === 'waiting' && mayDecide(ctx, k.warehouseId)))
    .map((k) => shownTo(k, actor, ctx));
}

/** Keeps a count for an approval. The caller has checked every row; nothing of the stock is touched. */
export function holdStockCountTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  ctx: EffectivePermissionContext,
  input: { warehouseId: string; notes: string; rows: HeldStockCountRow[] }
): HeldStockCount {
  return runInTransaction(db, () => {
    const id = `scr_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO stock_count_requests (id, business_id, warehouse_id, counted_by, counted_by_name, notes, rows_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?)`
    ).run(id, actor.businessId, input.warehouseId, actor.userId, actor.name, input.notes.trim(), JSON.stringify(input.rows), new Date().toISOString());
    const differing = input.rows.filter((r) => r.countedQty !== r.bookQty).length;
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'شمارش انبار برای تأیید فرستاده شد',
      targetType: 'inventory',
      targetId: input.warehouseId,
      summary: `شمارش ${input.rows.length} کالا (${differing} مغایرت) منتظر تأیید است`,
    });
    return shownTo(loadKept(db, actor.businessId, id), actor, ctx);
  });
}

function loadKept(db: DatabaseSync, businessId: string, id: string): Kept {
  const row = db.prepare(`SELECT ${COLUMNS} ${FROM} WHERE r.id = ? AND r.business_id = ?`).get(id, businessId) as Record<string, unknown> | undefined;
  if (!row) throw new HttpServiceError(404, 'این شمارش پیدا نشد.');
  return keptOf(row);
}

const CLOSED_FA: Record<Exclude<Status, 'waiting'>, string> = {
  posted: 'این شمارش قبلاً ثبت شده است.',
  sent_back: 'این شمارش برگردانده شده است.',
  withdrawn: 'شمارنده این شمارش را پس گرفته است.',
};

function close(db: DatabaseSync, actor: LifecycleActor, id: string, status: Exclude<Status, 'waiting'>, note = ''): void {
  db.prepare(
    'UPDATE stock_count_requests SET status = ?, settled_at = ?, settled_by = ?, settled_by_name = ?, settle_note = ? WHERE id = ? AND business_id = ?'
  ).run(status, new Date().toISOString(), actor.userId, actor.name, note, id, actor.businessId);
}

/** A waiting count, for one who may approve a correction in its warehouse; refused to everybody else. */
export function waitingCountFor(db: DatabaseSync, actor: LifecycleActor, id: string): Kept {
  const kept = loadKept(db, actor.businessId, id);
  assertActorPermission(db, actor, 'inventory.adjustment.approve', { warehouseId: kept.warehouseId }, 'تأیید این شمارش با مالک کسب‌وکار است.');
  if (kept.status !== 'waiting') throw new HttpServiceError(409, CLOSED_FA[kept.status]);
  return kept;
}

/** Called by the posting itself, inside its transaction, once the stock is corrected. */
export function markHeldCountPosted(db: DatabaseSync, actor: LifecycleActor, id: string): void {
  close(db, actor, id, 'posted');
}

export function returnHeldStockCountTx(db: DatabaseSync, actor: LifecycleActor, id: string, note: unknown): void {
  runInTransaction(db, () => {
    const kept = waitingCountFor(db, actor, id);
    const words = typeof note === 'string' ? note.trim().slice(0, 300) : '';
    close(db, actor, id, 'sent_back', words);
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'برگرداندن شمارش انبار',
      targetType: 'inventory',
      targetId: kept.warehouseId,
      summary: `شمارش ${kept.countedByName} (${kept.rows.length} کالا) برگردانده شد${words ? `: ${words}` : ''}`,
    });
  });
}

/** The counter takes back a count that waits or came back, to count again or to drop it. */
export function withdrawHeldStockCountTx(db: DatabaseSync, actor: LifecycleActor, id: string): void {
  runInTransaction(db, () => {
    const kept = loadKept(db, actor.businessId, id);
    if (kept.countedBy !== actor.userId) throw new HttpServiceError(403, 'فقط کسی که شمرده است می‌تواند شمارش را پس بگیرد.');
    if (kept.status !== 'waiting' && kept.status !== 'sent_back') throw new HttpServiceError(409, CLOSED_FA[kept.status]);
    close(db, actor, id, 'withdrawn');
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'پس گرفتن شمارش انبار',
      targetType: 'inventory',
      targetId: kept.warehouseId,
      summary: `شمارش ${kept.rows.length} کالا پس گرفته شد`,
    });
  });
}
