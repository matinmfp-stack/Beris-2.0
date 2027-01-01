import type { DatabaseSync } from 'node:sqlite';

/**
 * What bounced cheques, and cheques that were given back, leave unpaid again, by invoice. A bounce puts the money back on the party's account
 * (1100/2100), so the invoice the cheque paid is open again until the cheque is presented again or the
 * payment is reversed. Read from the cheques each time; nothing about it is stored.
 */
export function loadBouncedByInvoice(db: DatabaseSync, businessId: string): Map<string, number> {
  const unpaid = new Map<string, number>();
  const add = (invoiceId: string, rial: number) => unpaid.set(invoiceId, (unpaid.get(invoiceId) ?? 0) + rial);

  const cheques = db
    .prepare(
      `SELECT invoice_id, settlement_payment_id, SUM(amount_rial) AS total FROM checks
       WHERE business_id = ? AND status IN ('bounced', 'returned') AND (invoice_id IS NOT NULL OR settlement_payment_id IS NOT NULL)
       GROUP BY invoice_id, settlement_payment_id`
    )
    .all(businessId) as Array<{ invoice_id: string | null; settlement_payment_id: string | null; total: number }>;

  const payment = db.prepare(
    "SELECT total_amount_rial AS total FROM settlement_payments WHERE id = ? AND business_id = ? AND status = 'posted'"
  );
  const allocations = db.prepare(
    `SELECT invoice_id, allocated_amount_rial AS amount FROM settlement_allocations
     WHERE business_id = ? AND payment_id = ? AND status = 'active' ORDER BY rowid DESC`
  );
  for (const c of cheques) {
    if (c.invoice_id) {
      add(c.invoice_id, Number(c.total));
      continue;
    }
    const pay = payment.get(c.settlement_payment_id, businessId) as { total: number } | undefined;
    if (!pay) continue;
    const rows = allocations.all(businessId, c.settlement_payment_id) as Array<{ invoice_id: string; amount: number }>;
    // What was left over goes first; then the invoices lose their cover, the last one first.
    let short = rows.reduce((s, a) => s + Number(a.amount), 0) - (Number(pay.total) - Number(c.total));
    for (const a of rows) {
      if (short <= 0) break;
      const part = Math.min(short, Number(a.amount));
      add(a.invoice_id, part);
      short -= part;
    }
  }
  return unpaid;
}
