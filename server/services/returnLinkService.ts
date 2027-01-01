import type { DatabaseSync } from 'node:sqlite';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { applyBasisPoints, formatToman, shareOfRial } from '../../src/engine/money.ts';
import { toPersianDigits } from '../../src/engine/persian.ts';
import type { InvoiceLineInput, InvoiceRecord } from '../../src/engine/types.ts';
import { createInvoiceTx, HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { goodQty, loadUninvoicedReceipts } from './receiptLinkService.ts';
import { runInTransaction } from './transaction.ts';

type ReturnInvoice = Pick<InvoiceRecord, 'id' | 'type' | 'partyId' | 'lines' | 'originalInvoiceId' | 'customerReturnId'>;

function qtyByProduct(lines: Array<Pick<InvoiceLineInput, 'productId' | 'qty'>>): Map<string, number> {
  const map = new Map<string, number>();
  for (const l of lines) if (l.productId) map.set(l.productId, (map.get(l.productId) ?? 0) + l.qty);
  return map;
}

/** Quantities confirmed returns already took back from a sale, or gave back from a purchase. */
function returnedQty(db: DatabaseSync, businessId: string, originalInvoiceId: string): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT data_json FROM invoices WHERE business_id = ? AND type IN ('sale_return', 'purchase_return') AND status = 'confirmed'
         AND json_valid(data_json) AND json_extract(data_json, '$.originalInvoiceId') = ?`
    )
    .all(businessId, originalInvoiceId) as Array<{ data_json: string }>;
  return qtyByProduct(rows.flatMap((r) => (JSON.parse(r.data_json) as InvoiceRecord).lines));
}

export function hasConfirmedReturns(db: DatabaseSync, businessId: string, invoiceId: string): boolean {
  return returnedQty(db, businessId, invoiceId).size > 0;
}

function loadOriginal(db: DatabaseSync, businessId: string, id: string, type: 'sale' | 'purchase'): InvoiceRecord | undefined {
  const row = db
    .prepare("SELECT data_json FROM invoices WHERE id = ? AND business_id = ? AND type = ? AND status = 'confirmed'")
    .get(id, businessId, type) as { data_json: string } | undefined;
  return row ? (JSON.parse(row.data_json) as InvoiceRecord) : undefined;
}

/** Throws when the invoice is not a confirmed sale to the same party. */
export function assertReturnSource(db: DatabaseSync, businessId: string, partyId: string, originalInvoiceId: string): InvoiceRecord {
  const sale = loadOriginal(db, businessId, originalInvoiceId, 'sale');
  if (!sale || sale.partyId !== partyId) {
    throw new HttpServiceError(400, 'فاکتور فروش اصلی این برگشت پیدا نشد یا متعلق به این طرف‌حساب نیست.');
  }
  return sale;
}

/** Confirmed invoices of one party that still have some of these goods to return, newest first. */
function originalsOf(db: DatabaseSync, businessId: string, partyId: string, type: 'sale' | 'purchase', wanted: Map<string, number>): InvoiceRecord[] {
  return (
    db
      .prepare(
        `SELECT data_json FROM invoices WHERE business_id = ? AND party_id = ? AND type = ? AND status = 'confirmed' AND json_valid(data_json)
         ORDER BY issue_date_iso DESC, created_at DESC, rowid DESC`
      )
      .all(businessId, partyId, type) as Array<{ data_json: string }>
  )
    .map((r) => JSON.parse(r.data_json) as InvoiceRecord)
    .filter((s) => s.lines.some((l) => l.productId && wanted.has(l.productId)))
    .filter((s) => {
      const returned = returnedQty(db, businessId, s.id);
      return [...qtyByProduct(s.lines)].some(([productId, qty]) => wanted.has(productId) && qty > (returned.get(productId) ?? 0));
    });
}

const asCandidates = (invoices: InvoiceRecord[]) =>
  invoices.slice(0, 50).map((s) => ({ id: s.id, number: s.number, issueDateIso: s.issueDateIso }));

/**
 * The purchase that goods sent back to a supplier came with. What the supplier owes back is what was paid for
 * them, so a person has to say which purchase it was, or that it is not recorded here.
 */
export function findPurchaseOfReturn(
  db: DatabaseSync,
  businessId: string,
  invoice: { partyId: string; lines: InvoiceLineInput[]; originalInvoiceId?: string },
  withoutOriginalInvoice?: boolean
): InvoiceRecord | null {
  const wanted = qtyByProduct(invoice.lines);
  let purchase: InvoiceRecord | undefined;
  if (invoice.originalInvoiceId) {
    purchase = loadOriginal(db, businessId, invoice.originalInvoiceId, 'purchase');
    if (!purchase || purchase.partyId !== invoice.partyId) {
      throw new HttpServiceError(400, 'فاکتور خرید اصلی این برگشت پیدا نشد یا متعلق به این طرف‌حساب نیست.');
    }
  } else {
    if (withoutOriginalInvoice || wanted.size === 0) return null;
    const candidates = originalsOf(db, businessId, invoice.partyId, 'purchase', wanted);
    if (candidates.length === 0) {
      const receipts = loadUninvoicedReceipts(db, businessId, invoice.partyId).filter((r) => r.lines.some((l) => wanted.has(l.productId) && goodQty(l) > 0));
      throw new HttpServiceError(
        409,
        receipts.length > 0
          ? `این کالا با رسید ${receipts.map((r) => r.number).join('، ')} رسیده و هنوز فاکتور خرید ندارد؛ نخست فاکتور همان رسید را ثبت کنید.`
          : 'فاکتور خریدی از این تأمین‌کننده که این کالا را داشته باشد و هنوز برگشت نخورده باشد، ثبت نشده است. تأمین‌کننده و کالا را بازبینی کنید؛ اگر خرید پیش از استفاده از بریس بوده است، آن را تأیید کنید.',
        { originalInvoiceCandidates: [] }
      );
    }
    if (candidates.length > 1) {
      throw new HttpServiceError(409, 'این کالا در چند فاکتور از همین تأمین‌کننده خریده شده است؛ برای اینکه فی برگشت درست باشد، فاکتور خرید اصلی را مشخص کنید.', {
        originalInvoiceCandidates: asCandidates(candidates),
      });
    }
    purchase = candidates[0];
  }
  const bought = qtyByProduct(purchase.lines);
  const returned = returnedQty(db, businessId, purchase.id);
  for (const [productId, qty] of wanted) {
    const left = Math.max(0, (bought.get(productId) ?? 0) - (returned.get(productId) ?? 0));
    if (qty > left) {
      const name = invoice.lines.find((l) => l.productId === productId)?.description ?? '';
      throw new HttpServiceError(409, `از «${name}» در فاکتور خرید ${purchase.number} فقط ${toPersianDigits(left)} عدد قابل برگشت است.`, {
        originalInvoiceCandidates: asCandidates([purchase]),
      });
    }
  }
  return purchase;
}

/** A purchase return takes off the payable exactly what its purchase charged for these goods, never nothing. */
export function assertReturnsAtPurchasePrice(
  db: DatabaseSync,
  businessId: string,
  purchase: InvoiceRecord | null,
  invoice: Pick<InvoiceRecord, 'lines' | 'taxableBaseRial' | 'taxRateBps'>
): void {
  if (!purchase) {
    const free = invoice.lines.filter((l) => l.unitPriceRial === 0).map((l) => `«${l.description}»`);
    if (free.length === 0) return;
    throw new HttpServiceError(400, `فی واحد ${free.join('، ')} صفر است. مبلغی را که برای هر واحد پرداخته‌اید بنویسید؛ با فی صفر، بدهی شما به فروشنده کم نمی‌شود.`);
  }
  const goods = invoice.lines.flatMap((l) => (l.productId ? [{ productId: l.productId, productName: l.description, qty: l.qty }] : []));
  const atPurchasePrice = creditLinesFromSale(purchase, returnedQty(db, businessId, purchase.id), goods);
  const net = (lines: InvoiceLineInput[]) => lines.reduce((s, l) => s + l.qty * l.unitPriceRial - (l.discountRial ?? 0), 0);
  const expectedRial = net(atPurchasePrice) + net(invoice.lines.filter((l) => !l.productId));
  if (invoice.taxableBaseRial === expectedRial && (invoice.taxRateBps ?? 0) === (purchase.taxRateBps ?? 0)) return;
  throw new HttpServiceError(
    409,
    `فی این برگشت با فاکتور خرید ${purchase.number} یکی نیست. با فی همان فاکتور، مبلغ برگشت پیش از مالیات ${formatToman(expectedRial)} است.`,
    { returnOrigin: { id: purchase.id, number: purchase.number }, returnLines: atPurchasePrice }
  );
}

export interface ReturnSource {
  originalInvoiceId: string;
  /** Cost and lots of `qty` units, continuing after the units returned so far. Null when the sale recorded no cost. */
  take(productId: string, qty: number): { valueRial: number | null; lots: Array<{ lotNumber: string; expiryDateIso: string; qty: number }> };
}

/**
 * Finds the sale a return belongs to. With one possible sale it is that one; with several, a person
 * has to say which. Returns null when no sale of these goods is known or the person said there is none.
 */
export function resolveReturnSource(
  db: DatabaseSync,
  businessId: string,
  invoice: ReturnInvoice,
  withoutOriginalInvoice?: boolean
): ReturnSource | null {
  const wanted = qtyByProduct(invoice.lines);
  if (invoice.type !== 'sale_return' || wanted.size === 0) return null;

  let sale: InvoiceRecord | undefined;
  if (invoice.originalInvoiceId) {
    sale = assertReturnSource(db, businessId, invoice.partyId, invoice.originalInvoiceId);
  } else {
    if (withoutOriginalInvoice) return null;
    const candidates = originalsOf(db, businessId, invoice.partyId, 'sale', wanted);
    if (candidates.length === 0) return null;
    if (candidates.length > 1) {
      throw new HttpServiceError(
        409,
        'این مشتری همین کالا را در چند فاکتور خریده است؛ برای اینکه بهای برگشت درست باشد، فاکتور فروش اصلی را مشخص کنید.',
        { originalInvoiceCandidates: asCandidates(candidates) }
      );
    }
    sale = candidates[0];
  }

  const source = sale;
  const sold = qtyByProduct(source.lines);
  const returned = returnedQty(db, businessId, source.id);
  // Goods already back in the warehouse on a return that waits for its credit are spoken for.
  const waiting = waitingWarehouseReturnQty(db, businessId, source, invoice.customerReturnId);
  for (const [productId, qty] of wanted) {
    const left = (sold.get(productId) ?? 0) - (returned.get(productId) ?? 0) - (waiting.get(productId) ?? 0);
    if (qty > left) {
      const name = invoice.lines.find((l) => l.productId === productId)?.description ?? '';
      throw new HttpServiceError(
        409,
        `از «${name}» در فاکتور ${source.number} فقط ${Math.max(0, left)} عدد قابل برگشت است.`,
        { originalInvoiceCandidates: [{ id: source.id, number: source.number, issueDateIso: source.issueDateIso }] }
      );
    }
  }

  return {
    originalInvoiceId: source.id,
    take(productId, qty) {
      const before = returned.get(productId) ?? 0;
      returned.set(productId, before + qty);
      const costs = (source.costAllocations ?? []).filter((c) => c.productId === productId);
      const costQty = costs.reduce((s, c) => s + c.qty, 0);
      const costTotal = costs.reduce((s, c) => s + c.totalCostRial, 0);
      // Shares are cut from the running total, so returning everything returns exactly the posted cost.
      const valueRial =
        costQty > 0 && before + qty <= costQty
          ? shareOfRial(costTotal, before + qty, costQty) - shareOfRial(costTotal, before, costQty)
          : null;
      const lots: ReturnType<ReturnSource['take']>['lots'] = [];
      let skip = before;
      let left = qty;
      for (const b of (source.batchAllocations ?? []).filter((x) => x.productId === productId)) {
        const open = Math.max(0, b.qty - skip);
        skip = Math.max(0, skip - b.qty);
        const part = Math.min(open, left);
        if (part > 0) lots.push({ lotNumber: b.lotNumber, expiryDateIso: b.expiryDateIso, qty: part });
        left -= part;
      }
      return { valueRial, lots: left === 0 ? lots : [] };
    },
  };
}

/**
 * What an invoice charged for goods that come back: its prices, less their share of its discounts. Units are
 * taken in the order they were sold, after the `returned` ones, and shares are cut from the running total,
 * so returning everything gives exactly the taxable amount of the sale.
 */
function creditLinesFromSale(
  sale: InvoiceRecord,
  returned: Map<string, number>,
  lines: Array<{ productId: string; productName: string; qty: number }>
): InvoiceLineInput[] {
  const cut = (amount: number, from: number, to: number, whole: number) =>
    shareOfRial(amount, to, whole) - shareOfRial(amount, from, whole);
  const netTotal = sale.lines.reduce((s, l) => s + l.netRial, 0);
  let netBefore = 0;
  const open = sale.lines.map((line) => {
    const start = netBefore;
    netBefore += line.netRial;
    // The line's own discount and its share, by value, of the discount on the whole invoice.
    const discountRial = (line.discountRial ?? 0) + (netTotal > 0 ? cut(sale.invoiceDiscountRial ?? 0, start, netBefore, netTotal) : 0);
    return { line, discountRial, taken: 0 };
  });
  const take = (productId: string, qty: number, use?: (sold: (typeof open)[number], part: number) => void) => {
    let left = qty;
    for (const sold of open) {
      if (sold.line.productId !== productId || left <= 0) continue;
      const part = Math.min(left, sold.line.qty - sold.taken);
      if (part <= 0) continue;
      use?.(sold, part);
      sold.taken += part;
      left -= part;
    }
    return left;
  };
  for (const [productId, qty] of returned) take(productId, qty);
  const credit: InvoiceLineInput[] = [];
  for (const l of lines) {
    const left = take(l.productId, l.qty, ({ line, discountRial, taken }, part) =>
      credit.push({
        productId: l.productId,
        description: l.productName,
        qty: part,
        unit: line.unit,
        unitPriceRial: line.unitPriceRial,
        discountRial: cut(discountRial, taken, taken + part, line.qty),
      })
    );
    if (left > 0) throw new HttpServiceError(409, `تعداد برگشتی «${l.productName}» از مانده قابل برگشت فاکتور ${sale.number} بیشتر است.`);
  }
  return credit;
}

/** A confirmed return may not credit more than is left of its sale. */
export function assertCreditWithinSale(
  db: DatabaseSync,
  businessId: string,
  invoice: Pick<InvoiceRecord, 'id' | 'type' | 'grandTotalRial'>,
  originalInvoiceId: string | undefined
): void {
  const sale = invoice.type === 'sale_return' && originalInvoiceId ? loadOriginal(db, businessId, originalInvoiceId, 'sale') : undefined;
  if (!sale) return;
  const before = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(json_extract(data_json, '$.grandTotalRial')), 0) AS total FROM invoices
       WHERE business_id = ? AND type = 'sale_return' AND status = 'confirmed' AND id <> ?
         AND json_valid(data_json) AND json_extract(data_json, '$.originalInvoiceId') = ?`
    )
    .get(businessId, invoice.id, sale.id) as { n: number; total: number };
  const leftRial = Math.max(0, sale.grandTotalRial - Number(before.total));
  // The tax of each part is rounded on its own, so the parts may pass the whole by a rial each.
  const roundingRial = (sale.taxTotalRial ?? 0) > 0 ? Number(before.n) : 0;
  if (invoice.grandTotalRial > leftRial + roundingRial) {
    throw new HttpServiceError(
      409,
      `مبلغ این برگشت (${formatToman(invoice.grandTotalRial)}) از مانده قابل برگشت فاکتور ${sale.number} (${formatToman(leftRial)}) بیشتر است؛ قیمت، تخفیف و مالیات را مطابق فاکتور فروش وارد کنید.`
    );
  }
}

export interface UncreditedReturn {
  id: string;
  number: string;
  partyId: string;
  warehouseId: string;
  originalInvoiceId: string | null;
  lines: Array<{ productId: string; productName: string; qty: number; unitPriceRial: number }>;
}

const CREDITED_BY_INVOICE = `EXISTS (
  SELECT 1 FROM invoices i
  WHERE i.business_id = r.business_id AND i.type = 'sale_return' AND i.status = 'confirmed'
    AND json_valid(i.data_json) AND json_extract(i.data_json, '$.customerReturnId') = r.id)`;

/**
 * Warehouse returns from customers that no confirmed return invoice has credited yet.
 * A failed delivery that came back was never invoiced, so it waits for no credit.
 */
export function loadUncreditedReturns(db: DatabaseSync, businessId: string, partyId?: string): UncreditedReturn[] {
  return (
    db
      .prepare(
        `SELECT r.id, r.number, r.party_id, r.warehouse_id, r.original_invoice_id, r.lines_json
         FROM customer_returns r
         WHERE r.business_id = ? ${partyId === undefined ? '' : 'AND r.party_id = ?'}
           AND NOT EXISTS (SELECT 1 FROM delivery_orders d WHERE d.business_id = r.business_id AND d.customer_return_id = r.id)
           AND NOT ${CREDITED_BY_INVOICE}
         ORDER BY r.created_at_iso ASC, r.id ASC`
      )
      .all(...(partyId === undefined ? [businessId] : [businessId, partyId])) as Array<Record<string, string | null>>
  ).map((r) => ({
    id: String(r.id),
    number: String(r.number),
    partyId: String(r.party_id),
    warehouseId: String(r.warehouse_id),
    originalInvoiceId: r.original_invoice_id,
    lines: JSON.parse(String(r.lines_json)) as UncreditedReturn['lines'],
  }));
}

/** Quantities of a sale that warehouse returns took back and no invoice has credited yet. */
function waitingWarehouseReturnQty(
  db: DatabaseSync,
  businessId: string,
  sale: Pick<InvoiceRecord, 'id' | 'partyId'>,
  exceptReturnId?: string
): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of loadUncreditedReturns(db, businessId, sale.partyId)) {
    if (r.originalInvoiceId !== sale.id || r.id === exceptReturnId) continue;
    for (const l of r.lines) map.set(l.productId, (map.get(l.productId) ?? 0) + l.qty);
  }
  return map;
}

/**
 * A warehouse return may name the sale its goods come from: that has to be a confirmed sale of these
 * goods to this customer, with at least that many still to take back. Gives what the sale charged for them.
 */
export function assertWarehouseReturnFitsSale(
  db: DatabaseSync,
  businessId: string,
  partyId: string,
  originalInvoiceId: string,
  lines: Array<{ productId: string; productName: string; qty: number }>
): { creditRial: number } {
  const sale = assertReturnSource(db, businessId, partyId, originalInvoiceId);
  const sold = qtyByProduct(sale.lines);
  const returned = returnedQty(db, businessId, sale.id);
  const waiting = waitingWarehouseReturnQty(db, businessId, sale);
  const wanted = new Map<string, { name: string; qty: number }>();
  for (const l of lines) wanted.set(l.productId, { name: l.productName, qty: (wanted.get(l.productId)?.qty ?? 0) + l.qty });
  for (const [productId, { name, qty }] of wanted) {
    const left = (sold.get(productId) ?? 0) - (returned.get(productId) ?? 0) - (waiting.get(productId) ?? 0);
    if (qty > left) {
      throw new HttpServiceError(409, `از «${name}» در فاکتور ${sale.number} فقط ${Math.max(0, left)} عدد قابل برگشت است.`);
    }
  }
  for (const [productId, qty] of waiting) returned.set(productId, (returned.get(productId) ?? 0) + qty);
  const netRial = creditLinesFromSale(sale, returned, lines).reduce((s, l) => s + l.qty * l.unitPriceRial - (l.discountRial ?? 0), 0);
  return { creditRial: netRial + applyBasisPoints(netRial, sale.taxRateBps ?? 0) };
}

export type ReturnCreditState = 'not_needed' | 'waiting_qc' | 'open' | 'draft' | 'credited';

/** Where each warehouse return stands with its credit invoice, for the support desk's list. */
export function loadReturnCreditStates(
  db: DatabaseSync,
  businessId: string
): Map<string, { state: ReturnCreditState; invoiceNumber: string | null }> {
  const open = new Set(loadUncreditedReturns(db, businessId).map((r) => r.id));
  const waiting = new Set(
    (
      db
        .prepare("SELECT DISTINCT source_id FROM quality_inspections WHERE business_id = ? AND source_type = 'sale_return' AND status = 'pending'")
        .all(businessId) as Array<{ source_id: string }>
    ).map((r) => r.source_id)
  );
  const invoices = new Map<string, { number: string; status: string }>();
  for (const row of db
    .prepare(
      `SELECT number, status, json_extract(data_json, '$.customerReturnId') AS return_id FROM invoices
       WHERE business_id = ? AND type = 'sale_return' AND status IN ('draft', 'confirmed') AND json_valid(data_json)
         AND json_extract(data_json, '$.customerReturnId') IS NOT NULL
       ORDER BY status DESC`
    )
    .all(businessId) as Array<{ number: string; status: string; return_id: string }>) {
    // 'draft' sorts after 'confirmed' here, so a confirmed credit is the one that stays.
    if (!invoices.has(row.return_id) || row.status === 'confirmed') invoices.set(row.return_id, row);
  }
  const states = new Map<string, { state: ReturnCreditState; invoiceNumber: string | null }>();
  for (const row of db.prepare('SELECT id FROM customer_returns WHERE business_id = ?').all(businessId) as Array<{ id: string }>) {
    const invoice = invoices.get(row.id);
    const state: ReturnCreditState =
      invoice?.status === 'confirmed'
        ? 'credited'
        : !open.has(row.id)
          ? 'not_needed'
          : invoice
            ? 'draft'
            : waiting.has(row.id)
              ? 'waiting_qc'
              : 'open';
    states.set(row.id, { state, invoiceNumber: invoice?.number ?? null });
  }
  return states;
}

/** A return invoice adds its goods to stock, so it must not repeat goods a warehouse return already took back. */
export function assertNoReturnConflict(
  db: DatabaseSync,
  businessId: string,
  invoice: Pick<InvoiceRecord, 'type' | 'partyId' | 'lines' | 'inventoryReturnManaged'>,
  separateFromReturns?: boolean
): void {
  if (invoice.type !== 'sale_return' || invoice.inventoryReturnManaged || separateFromReturns === true) return;
  const productIds = new Set(invoice.lines.map((l) => l.productId).filter(Boolean));
  const returns = loadUncreditedReturns(db, businessId, invoice.partyId).filter((r) => r.lines.some((l) => productIds.has(l.productId)));
  if (returns.length === 0) return;
  throw new HttpServiceError(
    409,
    `مرجوعی ${returns.map((r) => r.number).join('، ')} همین کالاها را از این مشتری به انبار برگردانده و هنوز فاکتور برگشت ندارد. اگر این فاکتور برای همان مرجوعی است، در بخش پشتیبانی از خود مرجوعی فاکتور برگشت بسازید تا موجودی دو بار بالا نرود؛ اگر برگشت دیگری است، جداگانه بودن آن را تأیید کنید.`,
    { uncreditedCustomerReturns: returns.map((r) => ({ id: r.id, number: r.number })) }
  );
}

function assertInspected(db: DatabaseSync, businessId: string, customerReturnId: string): void {
  const pending = db
    .prepare(
      "SELECT 1 FROM quality_inspections WHERE business_id = ? AND source_type = 'sale_return' AND source_id = ? AND status = 'pending' LIMIT 1"
    )
    .get(businessId, customerReturnId);
  if (pending) {
    throw new HttpServiceError(409, 'تا تعیین تکلیف اقلام قرنطینه در کنترل کیفیت، فاکتور برگشت این مرجوعی صادر نمی‌شود.');
  }
}

/**
 * The credit invoice of a warehouse return moves no goods: quality control already decided what went
 * back on the shelf. Checks the invoice against its return and gives the cost of what was put back.
 */
export function creditOfWarehouseReturn(
  db: DatabaseSync,
  invoice: Pick<InvoiceRecord, 'id' | 'businessId' | 'type' | 'partyId' | 'lines' | 'originalInvoiceId' | 'customerReturnId'>
): { cogsTotalRial: number } {
  const ret = loadUncreditedReturns(db, invoice.businessId, invoice.partyId).find((r) => r.id === invoice.customerReturnId);
  if (!ret) throw new HttpServiceError(409, 'مرجوعی این فاکتور پیدا نشد یا قبلاً فاکتور برگشت گرفته است.');
  assertInspected(db, invoice.businessId, ret.id);
  const wanted = qtyByProduct(invoice.lines);
  const returned = qtyByProduct(ret.lines.map((l) => ({ productId: l.productId, qty: l.qty })) as InvoiceRecord['lines']);
  const same =
    invoice.lines.every((l) => l.productId) &&
    wanted.size === returned.size &&
    [...returned].every(([productId, qty]) => wanted.get(productId) === qty);
  if (!same) throw new HttpServiceError(409, 'اقلام فاکتور برگشت با مرجوعی انبار یکسان نیست.');
  // Never more than the sale still has to give back.
  if (invoice.originalInvoiceId) resolveReturnSource(db, invoice.businessId, invoice);
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(l.initial_qty * l.unit_cost_rial), 0) AS total
       FROM stock_valuation_layers l JOIN quality_inspections q ON q.id = l.source_id AND q.business_id = l.business_id
       WHERE l.business_id = ? AND l.source_type = 'sale_return' AND q.source_type = 'sale_return' AND q.source_id = ?`
    )
    .get(invoice.businessId, ret.id) as { total: number };
  return { cogsTotalRial: Number(row.total) };
}

/** A draft return invoice for a warehouse return, so the customer is credited without the goods being counted again. */
export function createReturnCreditDraftTx(db: DatabaseSync, actor: LifecycleActor, customerReturnId: string): { invoice: InvoiceRecord } {
  return runInTransaction(db, () => {
    const ret = loadUncreditedReturns(db, actor.businessId).find((r) => r.id === customerReturnId);
    if (!ret) throw new HttpServiceError(404, 'مرجوعی‌ای که هنوز فاکتور برگشت نگرفته باشد با این شناسه یافت نشد.');
    assertInspected(db, actor.businessId, ret.id);
    const openDraft = db
      .prepare(
        `SELECT number FROM invoices
         WHERE business_id = ? AND type = 'sale_return' AND status = 'draft' AND json_valid(data_json)
           AND json_extract(data_json, '$.customerReturnId') = ?
         LIMIT 1`
      )
      .get(actor.businessId, ret.id) as { number: string } | undefined;
    if (openDraft) throw new HttpServiceError(409, `برای این مرجوعی پیش‌نویس ${openDraft.number} وجود دارد.`);

    const unit = db.prepare('SELECT unit FROM products WHERE id = ? AND business_id = ?');
    // A return may name a sale that is no longer there (reversed since); the credit then stands on its own.
    const named = ret.originalInvoiceId ? loadOriginal(db, actor.businessId, ret.originalInvoiceId, 'sale') : undefined;
    const sale = named?.partyId === ret.partyId ? named : undefined;
    return createInvoiceTx(db, {
      actor,
      type: 'sale_return',
      partyId: ret.partyId,
      warehouseId: ret.warehouseId,
      issueDateIso: todayIsoDate(),
      customerReturnId: ret.id,
      originalInvoiceId: sale?.id,
      taxRateBps: sale ? (sale.taxRateBps ?? 0) : undefined,
      notes: `فاکتور برگشت مرجوعی ${ret.number}`,
      lines: sale ? creditLinesFromSale(sale, returnedQty(db, actor.businessId, sale.id), ret.lines) : ret.lines.map((l) => ({
        productId: l.productId,
        description: l.productName,
        qty: l.qty,
        unit: (unit.get(l.productId, actor.businessId) as { unit: string } | undefined)?.unit ?? 'عدد',
        unitPriceRial: l.unitPriceRial,
      })),
    });
  });
}
