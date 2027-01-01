/**
 * A purchase that cost more than the goods did before leaves a question for whoever sets prices: should the sale
 * price follow? Only the two facts are kept (what a unit cost before, what it was bought at). The price that is
 * offered is worked out from them by one fixed rule when a person reads it, and changes nothing until they confirm.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { PriceReview } from '../../src/engine/types.ts';

/** A rise under a hundredth of the old cost is not worth a person's attention (the same line the screen draws). */
const dearer = (boughtAtRial: number, costBeforeRial: number) => boughtAtRial * 100 >= costBeforeRial * 101;

/** Once for each product of a purchase as it is posted, with what a unit cost before this purchase touched it. */
export function notePurchasePriceTx(
  db: DatabaseSync,
  p: { businessId: string; productId: string; invoiceId: string; invoiceNumber: string; costBeforeRial: number; boughtAtRial: number; nowIso: string }
): void {
  const open = db
    .prepare('SELECT id, cost_before_rial FROM price_reviews WHERE business_id = ? AND product_id = ? AND settled_at IS NULL')
    .get(p.businessId, p.productId) as { id: string; cost_before_rial: number } | undefined;
  // A purchase is measured from the cost the sale price was last looked at against: that of the open question, else the
  // price the person last answered for, else what the goods cost on average. The average alone would ask again for a
  // rise that was already answered, as long as older, cheaper stock is still in it.
  const answered = open
    ? undefined
    : (db
        .prepare(
          `SELECT bought_at_rial FROM price_reviews WHERE business_id = ? AND product_id = ? AND outcome IN ('changed', 'kept')
           ORDER BY settled_at DESC, rowid DESC LIMIT 1`
        )
        .get(p.businessId, p.productId) as { bought_at_rial: number } | undefined);
  const costBeforeRial = open ? Number(open.cost_before_rial) : answered ? Number(answered.bought_at_rial) : p.costBeforeRial;
  if (!(costBeforeRial > 0) || !dearer(p.boughtAtRial, costBeforeRial)) {
    if (open) {
      db.prepare("UPDATE price_reviews SET settled_at = ?, outcome = 'fell' WHERE id = ?").run(p.nowIso, open.id);
    }
    return;
  }
  if (open) {
    db.prepare('UPDATE price_reviews SET bought_at_rial = ?, invoice_id = ?, invoice_number = ?, created_at = ? WHERE id = ?').run(
      p.boughtAtRial, p.invoiceId, p.invoiceNumber, p.nowIso, open.id
    );
    return;
  }
  const sells = db
    .prepare(
      `SELECT 1 AS ok FROM products WHERE id = ? AND business_id = ?
       AND (unit_price_rial > 0 OR COALESCE(wholesale_price_rial, 0) > 0 OR COALESCE(institutional_price_rial, 0) > 0 OR COALESCE(vip_price_rial, 0) > 0)`
    )
    .get(p.productId, p.businessId);
  if (!sells) return;
  db.prepare(
    `INSERT INTO price_reviews (id, business_id, product_id, invoice_id, invoice_number, cost_before_rial, bought_at_rial, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(`prv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, p.businessId, p.productId, p.invoiceId, p.invoiceNumber, costBeforeRial, p.boughtAtRial, p.nowIso);
}

/** The person decided: the price was changed, or kept as it is. Answers how many questions that closed. */
export function settlePriceReviewsTx(
  db: DatabaseSync,
  businessId: string,
  productIds: string[],
  userId: string,
  outcome: 'changed' | 'kept',
  nowIso = new Date().toISOString()
): number {
  const settle = db.prepare(
    'UPDATE price_reviews SET settled_at = ?, settled_by = ?, outcome = ? WHERE business_id = ? AND product_id = ? AND settled_at IS NULL'
  );
  let closed = 0;
  for (const productId of new Set(productIds)) closed += Number(settle.run(nowIso, userId, outcome, businessId, productId).changes);
  return closed;
}

/** The purchase did not happen after all, so neither did its question, nor an answer that was given for its price. */
export function dropPriceReviewsOfInvoiceTx(db: DatabaseSync, businessId: string, invoiceId: string, nowIso: string): void {
  db.prepare("UPDATE price_reviews SET settled_at = COALESCE(settled_at, ?), outcome = 'reversed' WHERE business_id = ? AND invoice_id = ?").run(
    nowIso, businessId, invoiceId
  );
}

export function listOpenPriceReviews(db: DatabaseSync, businessId: string): PriceReview[] {
  const rows = db
    .prepare(
      `SELECT id, product_id, invoice_id, invoice_number, cost_before_rial, bought_at_rial, created_at
       FROM price_reviews WHERE business_id = ? AND settled_at IS NULL ORDER BY created_at DESC, id`
    )
    .all(businessId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    productId: String(r.product_id),
    invoiceId: String(r.invoice_id),
    invoiceNumber: String(r.invoice_number),
    costBeforeRial: Number(r.cost_before_rial),
    boughtAtRial: Number(r.bought_at_rial),
    createdAtIso: String(r.created_at),
  }));
}
