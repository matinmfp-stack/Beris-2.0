// What the invoices say about the goods, in the words of a shopkeeper and not of an analyst: which few goods make
// the sales, which sell little, what sits unsold, where the purchase price moved, and which invoices look like one
// entered twice. Nothing here draws.
import { analyzeSupplierPriceHistory } from '../engine/accounting.ts';
import { computeInventoryAnalytics } from '../engine/inventory.ts';
import type { InvoiceRecord, Product } from '../engine/types.ts';

/** The share of the sales that counts as "most of it", and the share past which goods sell little. */
const MOST = 0.8;
const NEARLY_ALL = 0.95;

const oneDecimal = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

export interface SellerRow {
  id: string;
  name: string;
  /** Percent of all sales, to one decimal. */
  share: number;
  revenueRial: number;
  stockValueRial: number;
}

export interface SleeperRow {
  id: string;
  name: string;
  qty: number;
  unit: string;
  stockValueRial: number;
}

export interface GoodsInsight {
  hasSales: boolean;
  /** Goods on the shelf: services are not counted. */
  goods: number;
  /** The few goods that bring most of the sales, the best seller first. */
  makers: { rows: SellerRow[]; share: number };
  /** Goods that were sold but bring the last few percent, the dearest stock first. */
  tail: { rows: SellerRow[]; share: number };
  /** In stock and never sold, the dearest stock first. */
  asleep: { rows: SleeperRow[]; stockValueRial: number };
}

/** Which goods make the sales. Before anything is sold there is nothing to say, so nothing is said. */
export function goodsInsight(products: readonly Product[], invoices: readonly InvoiceRecord[]): GoodsInsight {
  const { rows } = computeInventoryAnalytics(products as Product[], invoices as InvoiceRecord[]);
  const total = rows.reduce((sum, row) => sum + Math.max(0, row.salesRevenueRial), 0);
  const seen: GoodsInsight = { hasSales: total > 0, goods: rows.length, makers: { rows: [], share: 0 }, tail: { rows: [], share: 0 }, asleep: { rows: [], stockValueRial: 0 } };
  if (total <= 0) return seen;

  const productOf = new Map(products.map((p) => [p.id, p]));
  const sold = rows.filter((row) => row.salesRevenueRial > 0).sort((a, b) => b.salesRevenueRial - a.salesRevenueRial);
  let before = 0;
  let madeByMakers = 0;
  let madeByTail = 0;
  for (const row of sold) {
    const seller: SellerRow = { id: row.productId, name: row.productName, share: oneDecimal(row.salesRevenueRial, total), revenueRial: row.salesRevenueRial, stockValueRial: row.stockCostValueRial };
    if (before / total < MOST) {
      seen.makers.rows.push(seller);
      madeByMakers += row.salesRevenueRial;
    } else if (before / total >= NEARLY_ALL) {
      seen.tail.rows.push(seller);
      madeByTail += row.salesRevenueRial;
    }
    before += row.salesRevenueRial;
  }
  seen.makers.share = oneDecimal(madeByMakers, total);
  seen.tail.share = oneDecimal(madeByTail, total);
  seen.tail.rows.sort((a, b) => b.stockValueRial - a.stockValueRial);

  for (const row of rows) {
    if (!row.isDeadStock) continue;
    seen.asleep.rows.push({ id: row.productId, name: row.productName, qty: row.stockQty, unit: productOf.get(row.productId)?.unit ?? '', stockValueRial: row.stockCostValueRial });
    seen.asleep.stockValueRial += row.stockCostValueRial;
  }
  seen.asleep.rows.sort((a, b) => b.stockValueRial - a.stockValueRial || b.qty - a.qty);
  return seen;
}

export interface PriceMove {
  id: string;
  name: string;
  supplier: string;
  fromRial: number;
  toRial: number;
  /** Whole percent; above zero is dearer. */
  percent: number;
  dateIso: string;
}

/** Goods whose last purchase cost differently from the one before it, the biggest change first. */
export function priceMoves(invoices: readonly InvoiceRecord[], products: readonly Product[]): PriceMove[] {
  return analyzeSupplierPriceHistory(invoices as InvoiceRecord[], products as Product[])
    .filter((delta) => delta.deltaPct !== 0)
    .map((delta) => ({
      id: delta.productId,
      name: delta.productName,
      supplier: delta.latestSupplierName,
      fromRial: delta.previousUnitCostRial,
      toRial: delta.latestUnitCostRial,
      percent: delta.deltaPct,
      dateIso: delta.latestDateIso,
    }));
}

export interface LookAlike {
  id: string;
  number: string;
  /** The number of the earlier invoice it looks like. */
  like: string;
  party: string;
  kind: InvoiceRecord['type'];
  amountRial: number;
  dateIso: string;
}

/**
 * Invoices that may be one entered twice: the same kind, party, day and amount. Reversed and converted documents,
 * quotations and invoices worth nothing are not compared.
 */
export function lookAlikeInvoices(invoices: readonly InvoiceRecord[]): LookAlike[] {
  const first = new Map<string, InvoiceRecord>();
  const pairs: LookAlike[] = [];
  for (const inv of invoices) {
    if (inv.status === 'reversed' || inv.status === 'converted') continue;
    if (inv.docKind === 'quote' || inv.docKind === 'proforma') continue;
    if (!(inv.grandTotalRial > 0)) continue;
    const key = `${inv.type}:${inv.partyId}:${inv.issueDateIso}:${inv.grandTotalRial}`;
    const earlier = first.get(key);
    if (!earlier) {
      first.set(key, inv);
      continue;
    }
    pairs.push({ id: inv.id, number: inv.number, like: earlier.number, party: inv.partyName, kind: inv.type, amountRial: inv.grandTotalRial, dateIso: inv.issueDateIso });
  }
  return pairs;
}
