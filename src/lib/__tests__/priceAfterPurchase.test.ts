import { describe, expect, it } from 'vitest';
import type { PriceReview, Product } from '../../engine/types.ts';
import { priceOffers, roundUpLike } from '../priceAfterPurchase.ts';

const product = (over: Partial<Product>): Product =>
  ({ id: 'p1', businessId: 'b', name: 'برنج طارم', sku: 'K-1', unit: 'کیسه', unitPriceRial: 17_000_000, costPriceRial: 15_000_000, stockQty: 10, minStockThreshold: 0, ...over }) as Product;
const review = (productId: string, boughtAtRial: number, costBeforeRial = 15_000_000): PriceReview => ({
  id: `prv_${productId}`, productId, invoiceId: 'inv_1', invoiceNumber: 'PUR-1001', costBeforeRial, boughtAtRial, createdAtIso: '2026-12-22T08:00:00.000Z',
});

describe('a price raised by the same share keeps the look of the price it replaces', () => {
  it('goes up to the next round amount, and never adds more than a hundredth for the sake of roundness', () => {
    // 1,700,000 toman is round to the hundred thousand; the step is the ten thousand, which is under a hundredth of it
    expect(roundUpLike(18_784_000, 17_000_000)).toBe(18_800_000);
    // 1,598,000 toman is round to the thousand
    expect(roundUpLike(17_578_000, 15_980_000)).toBe(17_580_000);
    // 12,500 toman is round to the hundred
    expect(roundUpLike(137_510, 125_000)).toBe(138_000);
    // a price that is already round stays
    expect(roundUpLike(18_700_000, 17_000_000)).toBe(18_700_000);
    // small prices move by the toman
    expect(roundUpLike(9_351, 8_500)).toBe(9_360);
  });
});

describe('what a dearer purchase means for the prices goods are sold at', () => {
  it('offers, for each price the product has, the price that keeps its share over what the goods cost now', () => {
    const rice = product({ wholesalePriceRial: 15_980_000, vipPriceRial: 0 });
    expect(priceOffers([review('p1', 16_500_000)], [rice])).toEqual([
      {
        reviewId: 'prv_p1', productId: 'p1', name: 'برنج طارم', unit: 'کیسه', invoiceId: 'inv_1', invoiceNumber: 'PUR-1001',
        costBeforeRial: 15_000_000, boughtAtRial: 16_500_000, risePercent: 10,
        prices: [
          { field: 'unitPriceRial', nowRial: 17_000_000, offeredRial: 18_700_000 },
          { field: 'wholesalePriceRial', nowRial: 15_980_000, offeredRial: 17_580_000 },
        ],
      },
    ]);
  });

  it('measures from the cost that was kept with the question, not from what the product says it costs today', () => {
    // after the purchase the product's own cost is the mix of old and new stock
    const [offer] = priceOffers([review('p1', 16_500_000)], [product({ costPriceRial: 15_900_000 })]);
    expect(offer.prices[0].offeredRial).toBe(18_700_000);
  });

  it('has nothing to say about goods that are gone, have no price, or are a service', () => {
    const goods = [product({ id: 'free', unitPriceRial: 0 }), product({ id: 'svc', kind: 'service' })];
    expect(priceOffers([review('gone', 9_000_000), review('free', 16_500_000), review('svc', 16_500_000)], goods)).toEqual([]);
  });

  it('offers no amount for a price that earned nothing before: there is no share to keep', () => {
    const [offer] = priceOffers([review('p1', 16_500_000)], [product({ unitPriceRial: 14_000_000 })]);
    expect(offer.prices).toEqual([{ field: 'unitPriceRial', nowRial: 14_000_000, offeredRial: null }]);
  });

  it('puts the goods that rose most first', () => {
    const goods = [product({}), product({ id: 'p2', name: 'روغن', unitPriceRial: 12_000_000 })];
    const offers = priceOffers([review('p1', 15_500_000), review('p2', 13_000_000, 10_000_000)], goods);
    expect(offers.map((o) => o.productId)).toEqual(['p2', 'p1']);
  });
});
