import { DatabaseSync } from 'node:sqlite';
import type { InvoiceRecord, JournalLine } from '../../../../src/engine/types.ts';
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

const rows = <T>(db: DatabaseSync, sql: string, ...args: string[]) => db.prepare(sql).all(...args) as T[];

/** What the documents say a party owes the business (negative: is owed), with cheques that failed left unpaid. */
export function owedByDocuments(db: DatabaseSync, partyId: string): number {
  const failedCheques = (column: 'invoice_id' | 'settlement_payment_id', id: string) =>
    rows<{ amount: number }>(db, `SELECT amount_rial AS amount FROM checks WHERE ${column} = ? AND status IN ('bounced', 'cancelled')`, id)
      .reduce((s, c) => s + c.amount, 0);
  let owed = 0;
  for (const { data_json } of rows<{ data_json: string }>(db, "SELECT data_json FROM invoices WHERE party_id = ? AND status = 'confirmed'", partyId)) {
    const inv = JSON.parse(data_json) as InvoiceRecord;
    const open = inv.grandTotalRial - inv.paidCashRial - inv.paidBankRial - inv.paidCheckRial + failedCheques('invoice_id', inv.id);
    owed += inv.type === 'sale' || inv.type === 'purchase_return' ? open : -open;
  }
  for (const p of rows<{ id: string; direction: string; total: number }>(
    db, "SELECT id, direction, total_amount_rial AS total FROM settlement_payments WHERE party_id = ? AND status <> 'reversed'", partyId
  )) {
    const paid = p.total - failedCheques('settlement_payment_id', p.id);
    owed += p.direction === 'pay' ? paid : -paid;
  }
  return owed;
}

/**
 * Everything in which the books disagree with the documents and with the warehouse; empty when they agree.
 * `waitingRial`: goods in the layers whose entry comes with a later invoice (a receipt without its
 * invoice, a customer return without its credit). Account 1200 must be lower than the layers by exactly that.
 */
export function bookProblems(db: DatabaseSync, waitingRial = 0): string[] {
  const problems: string[] = [];
  const same = (what: string, books: number, documents: number) => {
    if (books !== documents) problems.push(`${what}: ${books} instead of ${documents}`);
  };

  for (const entry of rows<{ id: string; description: string; lines_json: string }>(db, 'SELECT id, description, lines_json FROM journal_entries')) {
    const lines = JSON.parse(entry.lines_json) as JournalLine[];
    const sum = (side: 'debitRial' | 'creditRial') => lines.reduce((s, l) => s + l[side], 0);
    same(`debit of «${entry.description}»`, sum('debitRial'), sum('creditRial'));
    if (lines.some((l) => [l.debitRial, l.creditRial].some((v) => !Number.isSafeInteger(v) || v < 0))) problems.push(`amount in «${entry.description}»`);
  }

  same('1200', balance(db, '1200'), layersRial(db) - waitingRial);
  for (const p of rows<{ id: string; stock: number; layers: number; moved: number }>(
    db,
    `SELECT p.id, p.stock_qty AS stock,
       (SELECT COALESCE(SUM(remaining_qty), 0) FROM stock_valuation_layers l WHERE l.product_id = p.id) AS layers,
       (SELECT COALESCE(SUM(qty_delta), 0) FROM inventory_movements m WHERE m.product_id = p.id) AS moved
     FROM products p`
  )) {
    same(`layers of ${p.id}`, p.layers, p.stock);
    same(`movements of ${p.id}`, p.moved, p.stock);
  }

  // Sent and not invoiced, or come back and not inspected.
  let sentRial = 0;
  for (const d of rows<{ lines_json: string; returnId: string | null; invoiced: number }>(
    db,
    `SELECT d.lines_json, d.customer_return_id AS returnId,
       EXISTS (SELECT 1 FROM invoices i WHERE i.sales_order_id = d.sales_order_id AND i.status = 'confirmed') AS invoiced
     FROM delivery_orders d`
  )) {
    for (const l of JSON.parse(d.lines_json) as Array<{ productId: string; cogsTotalRial: number }>) {
      const waits = d.returnId
        ? rows(db, "SELECT 1 FROM quality_inspections WHERE source_id = ? AND product_id = ? AND status = 'pending'", d.returnId, l.productId).length > 0
        : d.invoiced === 0;
      if (waits) sentRial += l.cogsTotalRial;
    }
  }
  same('1210', balance(db, '1210'), sentRial);

  for (const { id, type } of rows<{ id: string; type: string }>(db, 'SELECT id, type FROM parties')) {
    const owed = owedByDocuments(db, id);
    same(`1100 of ${id}`, balance(db, '1100', id), type === 'supplier' ? 0 : owed);
    same(`2100 of ${id}`, balance(db, '2100', id), type === 'supplier' ? owed : 0);
  }
  return problems;
}
