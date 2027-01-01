import { describe, expect, it } from 'vitest';
import type { Product } from '../../engine/types.ts';
import { priceOffersAfterPurchase, roundUpLike } from '../priceAfterPurchase.ts';

const product = (over: Partial<Product>): Product =>
  ({ id: 'p1', businessId: 'b', name: 'برنج طارم', sku: 'K-1', unit: 'کیسه', unitPriceRial: 17_000_000, costPriceRial: 15_000_000, stockQty: 10, minStockThreshold: 0, ...over }) as Product;
const line = (productId: string, unitPriceRial: number, qty = 10) => ({ productId, qty, unitPriceRial });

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
    const offers = priceOffersAfterPurchase([line('p1', 16_500_000)], [rice]);
    expect(offers).toEqual([
      {
        productId: 'p1', name: 'برنج طارم', unit: 'کیسه', costBeforeRial: 15_000_000, boughtAtRial: 16_500_000, risePercent: 10,
        prices: [
          { field: 'unitPriceRial', nowRial: 17_000_000, offeredRial: 18_700_000 },
          { field: 'wholesalePriceRial', nowRial: 15_980_000, offeredRial: 17_580_000 },
        ],
      },
    ]);
  });

  it('says nothing when the purchase was not dearer, or dearer by less than a hundredth', () => {
    expect(priceOffersAfterPurchase([line('p1', 15_000_000)], [product({})])).toEqual([]);
    expect(priceOffersAfterPurchase([line('p1', 14_000_000)], [product({})])).toEqual([]);
    expect(priceOffersAfterPurchase([line('p1', 15_100_000)], [product({})])).toEqual([]);
  });

  it('has nothing to go by for goods bought for the first time, goods with no price, a service, or a row without goods', () => {
    const lines = [line('new', 9_000_000), line('free', 9_000_000), line('svc', 9_000_000), { productId: null, qty: 1, unitPriceRial: 5_000_000 }, line('gone', 1)];
    const goods = [
      product({ id: 'new', costPriceRial: 0 }),
      product({ id: 'free', unitPriceRial: 0, costPriceRial: 5_000_000 }),
      product({ id: 'svc', kind: 'service', costPriceRial: 5_000_000 }),
    ];
    expect(priceOffersAfterPurchase(lines, goods)).toEqual([]);
  });

  it('takes the goods bought in several rows at what they cost on the whole', () => {
    // 10 at 16,000,000 and 30 at 17,000,000: 16,750,000 each
    const [offer] = priceOffersAfterPurchase([line('p1', 16_000_000, 10), line('p1', 17_000_000, 30)], [product({})]);
    expect(offer.boughtAtRial).toBe(16_750_000);
    expect(offer.risePercent).toBeCloseTo(11.67, 2);
  });

  it('offers no amount for a price that earned nothing before: there is no share to keep', () => {
    const [offer] = priceOffersAfterPurchase([line('p1', 16_500_000)], [product({ unitPriceRial: 14_000_000 })]);
    expect(offer.prices).toEqual([{ field: 'unitPriceRial', nowRial: 14_000_000, offeredRial: null }]);
  });

  it('puts the goods that rose most first', () => {
    const goods = [product({}), product({ id: 'p2', name: 'روغن', costPriceRial: 10_000_000, unitPriceRial: 12_000_000 })];
    const offers = priceOffersAfterPurchase([line('p1', 15_500_000), line('p2', 13_000_000)], goods);
    expect(offers.map((o) => o.productId)).toEqual(['p2', 'p1']);
  });
});
