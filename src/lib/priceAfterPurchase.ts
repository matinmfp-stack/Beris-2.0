/**
 * What a dearer purchase means for the prices goods are sold at. Everything here is an offer worked out by one fixed
 * rule, for a person to read, change and confirm: no price is changed by it.
 */
import type { PriceReview, Product } from '../engine/types.ts';

export const SALE_PRICE_FIELDS = ['unitPriceRial', 'wholesalePriceRial', 'institutionalPriceRial', 'vipPriceRial'] as const;
export type SalePriceField = (typeof SALE_PRICE_FIELDS)[number];

export const SALE_PRICE_NAMES: Record<SalePriceField, string> = {
  unitPriceRial: 'قیمت فروش',
  wholesalePriceRial: 'قیمت عمده',
  institutionalPriceRial: 'قیمت سازمانی',
  vipPriceRial: 'قیمت مشتری ویژه',
};

export interface PriceOffer {
  reviewId: string;
  productId: string;
  name: string;
  unit: string;
  invoiceId: string;
  invoiceNumber: string;
  /** What a unit cost on average when the sale price was last looked at. */
  costBeforeRial: number;
  /** What a unit cost in the latest purchase. */
  boughtAtRial: number;
  risePercent: number;
  /** Only the prices the product has. `offeredRial` is none when the price earned nothing before: there is no share to keep. */
  prices: Array<{ field: SalePriceField; nowRial: number; offeredRial: number | null }>;
}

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
 * For each question a dearer purchase left: the prices that keep, over the price of that purchase, the share each
 * price earned over the old cost. The goods that rose most come first.
 */
export function priceOffers(reviews: readonly PriceReview[], products: readonly Product[]): PriceOffer[] {
  const offers: PriceOffer[] = [];
  for (const review of reviews) {
    const product = products.find((p) => p.id === review.productId);
    if (!product || product.kind === 'service') continue;
    const { costBeforeRial, boughtAtRial } = review;
    if (!(costBeforeRial > 0) || !(boughtAtRial > costBeforeRial)) continue;
    const prices: PriceOffer['prices'] = [];
    for (const field of SALE_PRICE_FIELDS) {
      const nowRial = product[field] ?? 0;
      if (!(nowRial > 0)) continue;
      const offeredRial = nowRial > costBeforeRial ? roundUpLike(Math.round((nowRial * boughtAtRial) / costBeforeRial), nowRial) : null;
      prices.push({ field, nowRial, offeredRial });
    }
    if (!prices.length) continue;
    offers.push({
      reviewId: review.id, productId: product.id, name: product.name, unit: product.unit, invoiceId: review.invoiceId, invoiceNumber: review.invoiceNumber,
      costBeforeRial, boughtAtRial, risePercent: ((boughtAtRial - costBeforeRial) / costBeforeRial) * 100, prices,
    });
  }
  return offers.sort((a, b) => b.risePercent - a.risePercent);
}
