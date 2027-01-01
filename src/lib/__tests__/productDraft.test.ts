// What a new-product sheet works out by itself, without storing anything a person did not choose.
import { describe, expect, it } from 'vitest';
import type { Product } from '../../engine/types.ts';
import { guessCategory, marginOf, namesLike, usedUnits } from '../productDraft.ts';

const p = (name: string, over: Partial<Product> = {}) => ({ id: name, sku: `K-${name.length}`, name, unit: 'عدد', unitPriceRial: 0, costPriceRial: 0, stockQty: 0, ...over }) as Product;

describe('the units offered for a new product', () => {
  it('are the ones this business uses, most used first, and never more than five', () => {
    const goods = [p('a', { unit: 'کارتن' }), p('b', { unit: 'کارتن' }), p('c', { unit: 'کیلو' }), p('d'), p('e', { unit: 'کارتن' }), p('f', { unit: 'کیلو' })];
    expect(usedUnits(goods)).toEqual(['کارتن', 'کیلو', 'عدد', 'بسته']);
    const many = ['الف', 'ب', 'پ', 'ت', 'ث', 'ج', 'چ'].map((unit, at) => p(`x${at}`, { unit }));
    expect(usedUnits(many)).toHaveLength(5);
  });

  it('start from the common ones where nothing is known yet, and keep the unit of the product being edited', () => {
    expect(usedUnits([])).toEqual(['عدد', 'بسته', 'کارتن', 'کیلو']);
    expect(usedUnits([], 'شاخه')).toEqual(['شاخه', 'عدد', 'بسته', 'کارتن', 'کیلو']);
  });
});

describe('names already in the catalogue', () => {
  const goods = [p('برنج طارم ۱۰ کیلویی'), p('برنج هاشمی ۵ کیلویی'), p('روغن آفتابگردان'), p('برنج طارم ۵ کیلویی')];

  it('finds the very same name whatever the spacing, digits or Arabic letters', () => {
    expect(namesLike('  برنج  طارم 10 كيلويي ', goods).same?.name).toBe('برنج طارم ۱۰ کیلویی');
    expect(namesLike('برنج طارم', goods).same).toBeNull();
  });

  it('lists up to three that hold every word typed, once there is enough to go by', () => {
    expect(namesLike('طارم برنج', goods).alike.map((g) => g.name)).toEqual(['برنج طارم ۱۰ کیلویی', 'برنج طارم ۵ کیلویی']);
    expect(namesLike('بر', goods).alike).toEqual([]);
    expect(namesLike('برنج طارم ۱۰ کیلویی', goods).alike.map((g) => g.name)).toEqual([]);
  });

  it('leaves out the product being edited', () => {
    expect(namesLike('روغن آفتابگردان', goods, 'روغن آفتابگردان').same).toBeNull();
  });
});

describe('the category a name points to', () => {
  const goods = [p('برنج طارم', { category: 'برنج' }), p('برنج هاشمی', { category: 'برنج' }), p('برنج شکسته', { category: 'حبوبات' }), p('چای سیاه', { category: 'چای و قهوه' }), p('نمک')];

  it('is the one most goods with the same first word are in: offered, never filled in', () => {
    expect(guessCategory('برنج دودی ۵ کیلویی', goods)).toBe('برنج');
    expect(guessCategory('چای', goods)).toBe('چای و قهوه');
  });

  it('is none when nothing like it is there', () => {
    expect(guessCategory('ماکارونی', goods)).toBeNull();
    expect(guessCategory('نمک دریا', goods)).toBeNull();
    expect(guessCategory('', goods)).toBeNull();
  });
});

describe('the margin of one unit', () => {
  it('is the sale price less the cost, with its share of the sale price', () => {
    expect(marginOf(1_000_000, 800_000)).toEqual({ perUnitRial: 200_000, percent: 20 });
    expect(marginOf(900_000, 1_000_000)).toEqual({ perUnitRial: -100_000, percent: -11.1 });
  });

  it('is not worked out from a price nobody typed', () => {
    expect(marginOf(null, 800_000)).toBeNull();
    expect(marginOf(1_000_000, null)).toBeNull();
    expect(marginOf(0, 800_000)).toBeNull();
    expect(marginOf(1_000_000, 0)).toBeNull();
  });
});
