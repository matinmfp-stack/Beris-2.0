/**
 * What a dearer purchase means for the prices goods are sold at. Everything here is an offer worked out by one fixed
 * rule, for a person to read, change and confirm: no price is changed by it.
 */
import type { Product } from '../engine/types.ts';

export const SALE_PRICE_FIELDS = ['unitPriceRial', 'wholesalePriceRial', 'institutionalPriceRial', 'vipPriceRial'] as const;
export type SalePriceField = (typeof SALE_PRICE_FIELDS)[number];

export const SALE_PRICE_NAMES: Record<SalePriceField, string> = {
  unitPriceRial: 'قیمت فروش',
  wholesalePriceRial: 'قیمت عمده',
  institutionalPriceRial: 'قیمت سازمانی',
  vipPriceRial: 'قیمت مشتری ویژه',
};

export interface PriceOffer {
  productId: string;
  name: string;
  unit: string;
  /** What a unit cost on average before this purchase. */
  costBeforeRial: number;
  /** What a unit cost in this purchase. */
  boughtAtRial: number;
  risePercent: number;
  /** Only the prices the product has. `offeredRial` is none when the price earned nothing before: there is no share to keep. */
  prices: Array<{ field: SalePriceField; nowRial: number; offeredRial: number | null }>;
}

/** A rise under this share of the old cost is not worth a person's attention. */
const SMALLEST_RISE = 0.01;

/**
 * `rial` rounded up so it looks like `wasRial` did: a price that was round to the thousand toman stays round to the
 * thousand. The step is never more than a hundredth of the old price, so roundness adds next to nothing.
 */
export function roundUpLike(rial: number, wasRial: number): number {
  const toman = rial / 10;
  const was = Math.round(wasRial / 10);
  let step = 1;
  while (was > 0 && was % (step * 10) === 0 && step * 10 <= was / 100) step *= 10;
  return Math.ceil(toman / step - 1e-9) * step * 10;
}

/**
 * For each product of a purchase that cost more than it did on average before: the prices that keep, over the price of
 * this purchase, the share each price earned over the old cost. The goods that rose most come first.
 */
export function priceOffersAfterPurchase(
  lines: ReadonlyArray<{ productId?: string | null; qty: number; unitPriceRial: number }>,
  productsBefore: readonly Product[]
): PriceOffer[] {
  const bought = new Map<string, { qty: number; rial: number }>();
  for (const l of lines) {
    if (!l.productId || !(l.qty > 0) || !(l.unitPriceRial > 0)) continue;
    const sum = bought.get(l.productId) ?? { qty: 0, rial: 0 };
    sum.qty += l.qty;
    sum.rial += l.qty * l.unitPriceRial;
    bought.set(l.productId, sum);
  }
  const offers: PriceOffer[] = [];
  for (const [productId, sum] of bought) {
    const product = productsBefore.find((p) => p.id === productId);
    if (!product || product.kind === 'service') continue;
    const costBeforeRial = product.costPriceRial;
    const boughtAtRial = Math.round(sum.rial / sum.qty);
    if (!(costBeforeRial > 0) || boughtAtRial < costBeforeRial * (1 + SMALLEST_RISE)) continue;
    const prices: PriceOffer['prices'] = [];
    for (const field of SALE_PRICE_FIELDS) {
      const nowRial = product[field] ?? 0;
      if (!(nowRial > 0)) continue;
      const offeredRial = nowRial > costBeforeRial ? roundUpLike(Math.round((nowRial * boughtAtRial) / costBeforeRial), nowRial) : null;
      prices.push({ field, nowRial, offeredRial });
    }
    if (!prices.length) continue;
    offers.push({ productId, name: product.name, unit: product.unit, costBeforeRial, boughtAtRial, risePercent: ((boughtAtRial - costBeforeRial) / costBeforeRial) * 100, prices });
  }
  return offers.sort((a, b) => b.risePercent - a.risePercent);
}
