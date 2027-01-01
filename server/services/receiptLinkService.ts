import type { DatabaseSync } from 'node:sqlite';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { InvoiceRecord } from '../../src/engine/types.ts';
import { createInvoiceTx, HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

export interface ReceiptLine {
  productId: string;
  productName: string;
  acceptedQty: number;
  quarantinedQty: number;
  damagedQty: number;
  unitCostRial: number;
}

export interface UninvoicedReceipt {
  id: string;
  number: string;
  poId: string | null;
  supplierId: string;
  warehouseId: string;
  receivedDateIso: string;
  status: string;
  lines: ReceiptLine[];
}

/** Goods the supplier delivered sound, or that quality control has not decided on yet. Damaged goods are not among them. */
export const goodQty = (l: Pick<ReceiptLine, 'acceptedQty' | 'quarantinedQty'>) => Number(l.acceptedQty ?? 0) + Number(l.quarantinedQty ?? 0);

/**
 * Receipts as they stand today: what was set aside on arrival has since been accepted or found damaged.
 * The stored receipt keeps what was counted at the door.
 */
export function afterQualityControl<L extends Pick<ReceiptLine, 'productId' | 'acceptedQty' | 'quarantinedQty' | 'damagedQty'>, R extends { id: string; lines: L[] }>(
  db: DatabaseSync,
  businessId: string,
  receipts: R[]
): R[] {
  const decided = new Map(
    (
      db
        .prepare(
          `SELECT source_id, product_id, accepted_qty, damaged_qty FROM quality_inspections
           WHERE business_id = ? AND source_type = 'grn' AND status != 'pending' AND source_id IN (SELECT value FROM json_each(?))`
        )
        .all(businessId, JSON.stringify(receipts.map((r) => r.id))) as Array<{ source_id: string; product_id: string; accepted_qty: number; damaged_qty: number }>
    ).map((q) => [`${q.source_id}:${q.product_id}`, q])
  );
  return receipts.map((r) => ({
    ...r,
    lines: r.lines.map((l) => {
      const qc = decided.get(`${r.id}:${l.productId}`);
      if (!qc) return l;
      return {
        ...l,
        acceptedQty: Number(l.acceptedQty ?? 0) + Number(qc.accepted_qty),
        quarantinedQty: 0,
        damagedQty: Number(l.damagedQty ?? 0) + Number(qc.damaged_qty),
      };
    }),
  }));
}

export interface SupplierClaim {
  receiptId: string;
  receiptNumber: string;
  receivedDateIso: string;
  supplierId: string;
  supplierName: string;
  productId: string;
  productName: string;
  qty: number;
  valueRial: number;
}

/** Goods that arrived damaged and whose replacement has not come: they are not paid for, and the supplier still owes them. */
export function listSupplierClaims(db: DatabaseSync, businessId: string): SupplierClaim[] {
  const receipts = db
    .prepare(
      `SELECT g.id, g.number, g.received_date_iso, g.supplier_id, g.supplier_name, g.lines_json
       FROM goods_receipt_notes g LEFT JOIN purchase_orders po ON po.id = g.po_id AND po.business_id = g.business_id
       WHERE g.business_id = ? AND COALESCE(po.status, '') NOT IN ('received', 'cancelled')
         AND (EXISTS (SELECT 1 FROM json_each(g.lines_json) line WHERE json_extract(line.value, '$.damagedQty') > 0)
           OR EXISTS (SELECT 1 FROM quality_inspections q
                      WHERE q.business_id = g.business_id AND q.source_type = 'grn' AND q.source_id = g.id AND q.damaged_qty > 0))
       ORDER BY g.created_at_iso DESC LIMIT 200`
    )
    .all(businessId) as Array<Record<string, string>>;
  const settled = afterQualityControl(
    db,
    businessId,
    receipts.map((r) => ({ id: r.id, row: r, lines: JSON.parse(r.lines_json) as ReceiptLine[] }))
  );
  return settled.flatMap(({ row, lines }) =>
    lines
      .filter((l) => Number(l.damagedQty ?? 0) > 0)
      .map((l) => ({
        receiptId: row.id,
        receiptNumber: row.number,
        receivedDateIso: row.received_date_iso,
        supplierId: row.supplier_id,
        supplierName: row.supplier_name,
        productId: l.productId,
        productName: l.productName,
        qty: Number(l.damagedQty),
        valueRial: Number(l.damagedQty) * Number(l.unitCostRial),
      }))
  );
}

/** Goods receipts no confirmed purchase invoice has been matched with, or made from, yet. Damaged goods get no invoice. */
export function loadUninvoicedReceipts(db: DatabaseSync, businessId: string, supplierId?: string): UninvoicedReceipt[] {
  const receipts = (
    db
      .prepare(
        `SELECT g.id, g.number, g.po_id, g.supplier_id, g.warehouse_id, g.received_date_iso, g.status, g.lines_json
         FROM goods_receipt_notes g
         WHERE g.business_id = ? ${supplierId === undefined ? '' : 'AND g.supplier_id = ?'}
           AND NOT EXISTS (
             SELECT 1 FROM three_way_match_records m JOIN invoices i ON i.id = m.invoice_id AND i.business_id = m.business_id
             WHERE m.business_id = g.business_id AND m.grn_id = g.id AND i.status = 'confirmed')
           AND NOT EXISTS (
             SELECT 1 FROM invoices i
             WHERE i.business_id = g.business_id AND i.type = 'purchase' AND i.status = 'confirmed'
               AND json_valid(i.data_json) AND json_extract(i.data_json, '$.goodsReceiptId') = g.id)
         ORDER BY g.created_at_iso ASC`
      )
      .all(...(supplierId === undefined ? [businessId] : [businessId, supplierId])) as Array<Record<string, string | null>>
  ).map((r) => ({
    id: String(r.id),
    number: String(r.number),
    poId: r.po_id,
    supplierId: String(r.supplier_id),
    warehouseId: String(r.warehouse_id),
    receivedDateIso: String(r.received_date_iso),
    status: String(r.status),
    lines: JSON.parse(String(r.lines_json)) as ReceiptLine[],
  }));
  return afterQualityControl(db, businessId, receipts).filter((r) => r.lines.some((l) => goodQty(l) > 0));
}

export function findReceiptConflicts(
  db: DatabaseSync,
  businessId: string,
  invoice: Pick<InvoiceRecord, 'type' | 'partyId' | 'lines' | 'inventoryReceiptManaged'>
): Array<{ id: string; number: string }> {
  if (invoice.type !== 'purchase' || invoice.inventoryReceiptManaged) return [];
  const productIds = new Set(invoice.lines.map((l) => l.productId).filter(Boolean));
  return loadUninvoicedReceipts(db, businessId, invoice.partyId)
    .filter((r) => r.lines.some((l) => productIds.has(l.productId) && goodQty(l) > 0))
    .map((r) => ({ id: r.id, number: r.number }));
}

/** A purchase invoice adds its goods to stock, so it must not repeat goods a receipt already added. */
export function assertNoReceiptConflict(
  db: DatabaseSync,
  businessId: string,
  invoice: Pick<InvoiceRecord, 'type' | 'partyId' | 'lines' | 'inventoryReceiptManaged'>,
  separateFromReceipts?: boolean
): void {
  if (separateFromReceipts === true) return;
  const receipts = findReceiptConflicts(db, businessId, invoice);
  if (receipts.length === 0) return;
  throw new HttpServiceError(
    409,
    `رسید ${receipts.map((r) => r.number).join('، ')} همین کالاها را از این تأمین‌کننده وارد انبار کرده و هنوز فاکتور ندارد. اگر فاکتور همان رسید است، در بخش تدارکات از خود رسید فاکتور بسازید یا پیش‌نویس را با آن تطبیق دهید؛ اگر خرید دیگری است، جداگانه بودن آن را تأیید کنید.`,
    { uninvoicedReceipts: receipts }
  );
}

/**
 * The other direction: a receipt must not add goods a confirmed purchase invoice already put in stock.
 * Posting a receipt answers the question for every invoice recorded before it, so each invoice is asked about once.
 */
export function assertNotStockedByInvoice(
  db: DatabaseSync,
  businessId: string,
  supplierId: string,
  productIds: string[],
  separateFromInvoices?: boolean
): void {
  if (separateFromInvoices === true) return;
  const invoices = db
    .prepare(
      `SELECT DISTINCT i.id, i.number, json_extract(i.data_json, '$.issueDateIso') AS issueDateIso
       FROM stock_valuation_layers l
       JOIN invoices i ON i.id = l.source_id AND i.business_id = l.business_id
       WHERE l.business_id = ? AND l.source_type = 'purchase' AND l.product_id IN (SELECT value FROM json_each(?))
         AND i.type = 'purchase' AND i.status = 'confirmed' AND i.party_id = ?
         AND l.created_at > COALESCE((
           SELECT MAX(g.created_at_iso) FROM goods_receipt_notes g, json_each(g.lines_json) line
           WHERE g.business_id = l.business_id AND g.supplier_id = i.party_id
             AND json_extract(line.value, '$.productId') = l.product_id), '')
       ORDER BY i.number`
    )
    .all(businessId, JSON.stringify(productIds), supplierId) as Array<{ id: string; number: string; issueDateIso: string | null }>;
  if (invoices.length === 0) return;
  throw new HttpServiceError(
    409,
    `فاکتور خرید ${invoices.map((i) => i.number).join('، ')} کالاهای این رسید را از همین تأمین‌کننده پیش‌تر وارد انبار کرده است. اگر این همان خرید است، رسید لازم نیست و موجودی درست است؛ اگر خرید دیگری است، جداگانه بودن آن را تأیید کنید.`,
    { stockedInvoices: invoices }
  );
}

/** Draft purchase invoices that cannot be confirmed until someone says what they are. */
export function listReceiptConflicts(db: DatabaseSync, businessId: string) {
  const drafts = db
    .prepare(
      `SELECT data_json FROM invoices i
       WHERE business_id = ? AND type = 'purchase' AND status = 'draft' AND COALESCE(doc_kind, 'invoice') = 'invoice' AND json_valid(data_json)
         AND EXISTS (SELECT 1 FROM goods_receipt_notes g WHERE g.business_id = i.business_id AND g.supplier_id = i.party_id)
         AND NOT EXISTS (SELECT 1 FROM three_way_match_records m WHERE m.business_id = i.business_id AND m.invoice_id = i.id)
       ORDER BY created_at DESC LIMIT 100`
    )
    .all(businessId) as Array<{ data_json: string }>;
  return drafts
    .map((row) => JSON.parse(row.data_json) as InvoiceRecord)
    .map((inv) => ({
      invoiceId: inv.id,
      invoiceNumber: inv.number,
      supplierName: inv.partyName,
      grandTotalRial: inv.grandTotalRial,
      receipts: findReceiptConflicts(db, businessId, inv),
    }))
    .filter((c) => c.receipts.length > 0);
}

/**
 * The invoice of a receipt that has no purchase order is checked against the receipt itself.
 * Returns false when the receipt has an order, so the three-way match has to decide.
 */
export function assertMatchesOwnReceipt(db: DatabaseSync, businessId: string, invoice: InvoiceRecord): boolean {
  if (!invoice.goodsReceiptId) return false;
  const receipt = loadUninvoicedReceipts(db, businessId, invoice.partyId).find((r) => r.id === invoice.goodsReceiptId);
  if (!receipt) throw new HttpServiceError(409, 'رسید این فاکتور پیدا نشد یا قبلاً فاکتور شده است.');
  if (receipt.poId) return false;
  if (receipt.status === 'qc_pending') {
    throw new HttpServiceError(409, 'تا تعیین تکلیف اقلام قرنطینه، فاکتور این رسید قابل تأیید نیست.');
  }
  const payable = receipt.lines.filter((l) => goodQty(l) > 0);
  const same =
    invoice.lines.length === payable.length &&
    payable.every((r) =>
      invoice.lines.some((l) => l.productId === r.productId && l.qty === goodQty(r) && l.unitPriceRial === r.unitCostRial)
    );
  if (!same) throw new HttpServiceError(409, 'اقلام فاکتور با کالای سالم رسید یکسان نیست. کالای آسیب‌دیده در فاکتور نمی‌آید.');
  return true;
}

/** Two invoices of one receipt would put its goods in the books twice. */
export function assertReceiptNotInvoiced(db: DatabaseSync, businessId: string, receiptId: string): void {
  if (!loadUninvoicedReceipts(db, businessId).some((r) => r.id === receiptId)) {
    throw new HttpServiceError(409, 'رسید کالای این فاکتور قبلاً با فاکتور دیگری فاکتور شده است؛ اگر آن فاکتور اشتباه است، ابتدا آن را برگردانید.');
  }
}

export function createReceiptInvoiceDraftTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  receiptId: string
): { invoice: InvoiceRecord } {
  return runInTransaction(db, () => {
    const receipt = loadUninvoicedReceipts(db, actor.businessId).find((r) => r.id === receiptId);
    if (!receipt) throw new HttpServiceError(404, 'رسیدی که هنوز فاکتور نشده باشد با این شناسه یافت نشد.');
    if (receipt.status === 'qc_pending') {
      throw new HttpServiceError(409, 'ابتدا کنترل کیفیت اقلام قرنطینه این رسید را تعیین تکلیف کنید.');
    }
    const openDraft = db
      .prepare(
        `SELECT i.number FROM invoices i
         WHERE i.business_id = ? AND i.type = 'purchase' AND i.status = 'draft' AND json_valid(i.data_json)
           AND (json_extract(i.data_json, '$.goodsReceiptId') = ?
             OR EXISTS (SELECT 1 FROM three_way_match_records m WHERE m.business_id = i.business_id AND m.invoice_id = i.id AND m.grn_id = ?))
         LIMIT 1`
      )
      .get(actor.businessId, receipt.id, receipt.id) as { number: string } | undefined;
    if (openDraft) throw new HttpServiceError(409, `برای این رسید پیش‌نویس ${openDraft.number} وجود دارد.`);

    return createInvoiceTx(db, {
      actor,
      type: 'purchase',
      partyId: receipt.supplierId,
      warehouseId: receipt.warehouseId,
      issueDateIso: todayIsoDate(),
      goodsReceiptId: receipt.id,
      notes: `فاکتور رسید ${receipt.number}`,
      lines: receipt.lines.filter((l) => goodQty(l) > 0).map((l) => ({
        productId: l.productId,
        description: l.productName,
        qty: goodQty(l),
        unit: productUnit(db, actor.businessId, l.productId),
        unitPriceRial: l.unitCostRial,
      })),
    });
  });
}

function productUnit(db: DatabaseSync, businessId: string, productId: string): string {
  const row = db.prepare('SELECT unit FROM products WHERE id = ? AND business_id = ?').get(productId, businessId) as
    | { unit: string }
    | undefined;
  return row?.unit ?? 'عدد';
}
