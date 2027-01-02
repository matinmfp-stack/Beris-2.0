// Where a sale leaves the price list: which rows, by how much, and whether the discount is more than the customer's contract gives.
import { describe, expect, it } from 'vitest';
import { cleanPriceReason, priceChangeOf, priceChangeWords } from '../priceRule.ts';

const row = (over: Partial<Parameters<typeof priceChangeOf>[0][number]> = {}) => ({
  description: 'برنج طارم', qty: 2, unitPriceRial: 2_500_000, listUnitPriceRial: 2_500_000, ...over,
});

describe('a sale against the price list', () => {
  it('is nothing to speak of when every row has its list price and the discount is the one of the contract', () => {
    expect(priceChangeOf([row(), row({ description: 'روغن' })], 0, 0)).toBeNull();
    // Five per cent of 10,000,000 is the contract; taking exactly that off is not a change of price.
    expect(priceChangeOf([row(), row()], 500_000, 500)).toBeNull();
  });

  it('names a row sold under its list price, with both prices', () => {
    expect(priceChangeOf([row(), row({ description: 'روغن', unitPriceRial: 2_300_000 })], 0, 0)).toEqual({
      lines: [{ description: 'روغن', listUnitPriceRial: 2_500_000, unitPriceRial: 2_300_000 }],
      extraDiscountRial: 0,
    });
  });

  it('leaves a row sold above the list alone: nobody is given anything', () => {
    expect(priceChangeOf([row({ unitPriceRial: 2_700_000 })], 0, 0)).toBeNull();
  });

  it('counts a discount on the row as a lower price', () => {
    expect(priceChangeOf([row({ discountRial: 100_000 })], 0, 0)).toEqual({
      lines: [{ description: 'برنج طارم', listUnitPriceRial: 2_500_000, unitPriceRial: 2_500_000, discountRial: 100_000 }],
      extraDiscountRial: 0,
    });
  });

  it('does not judge goods that have no price in the list', () => {
    expect(priceChangeOf([row({ listUnitPriceRial: null, unitPriceRial: 10 }), row({ listUnitPriceRial: 0, unitPriceRial: 10 })], 0, 0)).toBeNull();
  });

  it('counts what is taken off the whole invoice beyond the contract', () => {
    expect(priceChangeOf([row(), row()], 700_000, 500)).toEqual({ lines: [], extraDiscountRial: 200_000 });
    expect(priceChangeOf([row()], 1, 0)).toEqual({ lines: [], extraDiscountRial: 1 });
    // Less than the contract gives is the seller keeping money, not giving it away.
    expect(priceChangeOf([row(), row()], 300_000, 500)).toBeNull();
  });

  it('is said in plain words, in toman', () => {
    const change = priceChangeOf([row({ description: 'روغن', unitPriceRial: 2_300_000 }), row({ discountRial: 100_000 })], 250_000, 0)!;
    expect(priceChangeWords(change)).toEqual([
      'روغن: ۲۳۰٬۰۰۰ به جای ۲۵۰٬۰۰۰ (۸٪ کمتر)',
      'برنج طارم: ۲۵۰٬۰۰۰ با ۱۰٬۰۰۰ تخفیف ردیف (قیمت فهرست ۲۵۰٬۰۰۰)',
      'تخفیف کل فاکتور ۲۵٬۰۰۰ تومان بیشتر از قرارداد مشتری',
    ]);
  });
});

describe('the reason a person writes', () => {
  it('is kept without spaces around it and never longer than two hundred letters', () => {
    expect(cleanPriceReason('  مشتری   قدیمی \n خرید عمده ')).toBe('مشتری قدیمی خرید عمده');
    expect(cleanPriceReason('آ'.repeat(500))).toHaveLength(200);
  });

  it('is nothing when it says nothing', () => {
    expect(cleanPriceReason('  ')).toBe('');
    expect(cleanPriceReason('..')).toBe('');
    expect(cleanPriceReason(undefined)).toBe('');
    expect(cleanPriceReason(12)).toBe('');
  });
});
