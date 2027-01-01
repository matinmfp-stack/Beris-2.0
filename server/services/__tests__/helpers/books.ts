import { DatabaseSync } from 'node:sqlite';
import type { JournalLine } from '../../../../src/engine/types.ts';
import { runMigrations } from '../../../migrations.ts';

export const actor = { userId: 'usr_owner', businessId: 'biz_books', name: 'مدیر', role: 'owner' as const };
export type Method = 'fifo' | 'weighted_avg';

/** An empty business with two warehouses, a supplier, a customer and the goods `prd` and `prd2`, none in stock. */
export function makeBooks(method: Method = 'fifo'): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  const now = '2026-12-22T08:00:00.000Z';
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(
    actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, inventoryValuationMethod: method }), now
  );
  for (const [id, type] of [['sup', 'supplier'], ['cus', 'customer']]) {
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, ?, ?, '', '', 0, ?)`).run(id, actor.businessId, id, type, now);
  }
  for (const [id, main] of [['wh', 1], ['wh2', 0]] as const) {
    db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES (?, ?, ?, ?, '', ?, ?)`)
      .run(id, actor.businessId, id, id, main, now);
  }
  for (const id of ['prd', 'prd2']) {
    db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
      VALUES (?, ?, ?, ?, 'عدد', 500, 0, 0, 0, 0)`).run(id, actor.businessId, id, id);
  }
  return db;
}

/** Debit less credit of an account, for one party when it is named. */
export function balance(db: DatabaseSync, code: string, partyId?: string): number {
  return (db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>)
    .flatMap((r) => JSON.parse(r.lines_json) as JournalLine[])
    .filter((l) => l.accountCode === code && (partyId === undefined || l.partyId === partyId))
    .reduce((s, l) => s + l.debitRial - l.creditRial, 0);
}

/** Value of what is left in the valuation layers. */
export function layersRial(db: DatabaseSync, productId?: string): number {
  return Number(
    (
      db
        .prepare(`SELECT COALESCE(SUM(remaining_qty * unit_cost_rial), 0) AS v FROM stock_valuation_layers WHERE ?1 IS NULL OR product_id = ?1`)
        .get(productId ?? null) as { v: number }
    ).v
  );
}
