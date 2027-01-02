import { applyBasisPoints, formatToman } from './money.ts';
import { toPersianDigits } from './persian.ts';

/** A row sold for less than the list gives this customer. */
export interface PriceCutLine {
  description: string;
  /** What the list gives this customer for one. */
  listUnitPriceRial: number;
  /** What one was sold for. */
  unitPriceRial: number;
  /** Taken off the row on top of that. */
  discountRial?: number;
}

/**
 * Where a sale leaves the price list. It is worked out by the server from its own list and kept with the document,
 * so whoever approves the sale or reads it later sees it without comparing prices by hand.
 */
export interface PriceChange {
  lines: PriceCutLine[];
  /** Taken off the whole invoice beyond what the contract of the customer gives. */
  extraDiscountRial: number;
  /** Written by the person who sold below the list. The owner is asked for none. */
  reason?: string;
  byName?: string;
}

export interface PricedLine {
  description: string;
  qty: number;
  unitPriceRial: number;
  discountRial?: number;
  /** Nothing for goods the list has no price for: there is nothing to hold them against. */
  listUnitPriceRial: number | null;
}

/**
 * Rows sold under their list price, and the discount beyond the contract. Nothing when the sale keeps to the list;
 * a price above the list gives nothing away and is not counted.
 */
export function priceChangeOf(lines: readonly PricedLine[], invoiceDiscountRial: number, contractBps: number): Pick<PriceChange, 'lines' | 'extraDiscountRial'> | null {
  const cut: PriceCutLine[] = [];
  let subtotalRial = 0;
  for (const l of lines) {
    const netRial = l.qty * l.unitPriceRial - (l.discountRial ?? 0);
    subtotalRial += netRial;
    if (l.listUnitPriceRial && l.listUnitPriceRial > 0 && l.qty > 0 && netRial < l.qty * l.listUnitPriceRial) {
      cut.push({
        description: l.description,
        listUnitPriceRial: l.listUnitPriceRial,
        unitPriceRial: l.unitPriceRial,
        ...(l.discountRial ? { discountRial: l.discountRial } : {}),
      });
    }
  }
  const bps = Number.isSafeInteger(contractBps) && contractBps > 0 ? Math.min(contractBps, 10000) : 0;
  const contractRial = bps > 0 && Number.isSafeInteger(subtotalRial) && subtotalRial > 0 ? applyBasisPoints(subtotalRial, bps) : 0;
  const extraDiscountRial = Math.max(0, (Number(invoiceDiscountRial) || 0) - contractRial);
  return cut.length > 0 || extraDiscountRial > 0 ? { lines: cut, extraDiscountRial } : null;
}

const PRICE_REASON_MAX = 200;
/** The reason as it is kept: one line, no longer than two hundred letters; empty when it says nothing. */
export function cleanPriceReason(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const text = raw.replace(/\s+/g, ' ').trim().slice(0, PRICE_REASON_MAX);
  return (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 3 ? text : '';
}

const toman = (rial: number) => formatToman(rial, { withUnit: false });
/** The change in the words a person reads, a line for each row and one for the discount. Amounts are in toman. */
export function priceChangeWords(change: Pick<PriceChange, 'lines' | 'extraDiscountRial'>): string[] {
  const rows = change.lines.map((l) => {
    if (l.discountRial) return `${l.description}: ${toman(l.unitPriceRial)} با ${toman(l.discountRial)} تخفیف ردیف (قیمت فهرست ${toman(l.listUnitPriceRial)})`;
    const less = Math.round(((l.listUnitPriceRial - l.unitPriceRial) * 100) / l.listUnitPriceRial);
    return `${l.description}: ${toman(l.unitPriceRial)} به جای ${toman(l.listUnitPriceRial)}${less > 0 ? ` (${toPersianDigits(less)}٪ کمتر)` : ''}`;
  });
  return change.extraDiscountRial > 0 ? [...rows, `تخفیف کل فاکتور ${toman(change.extraDiscountRial)} تومان بیشتر از قرارداد مشتری`] : rows;
}
