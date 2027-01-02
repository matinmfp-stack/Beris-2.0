/**
 * What the sheet of a new product works out from the catalogue, so a person types less. Everything here is an
 * offer or a warning on the screen: nothing is stored that the person did not choose.
 */
import { normalizePersianText, toPersianDigits } from '../engine/persian.ts';
import type { Product } from '../engine/types.ts';

const COMMON_UNITS = ['عدد', 'بسته', 'کارتن', 'کیلو'];
const PLAIN_UNIT = 'عدد';
const MOST_UNITS = 5;

/**
 * The units offered as one-click choices: the ones this business uses, most used first, filled up with the common
 * ones. The unit of the product being edited leads, and the plain piece is always among them.
 */
export function usedUnits(products: ReadonlyArray<Pick<Product, 'unit'>>, own?: string): string[] {
  const counts = new Map<string, number>();
  for (const product of products) {
    const unit = product.unit?.trim();
    if (unit) counts.set(unit, (counts.get(unit) ?? 0) + 1);
  }
  const used = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([unit]) => unit);
  const ownUnit = own?.trim();
  const list = [...new Set([...(ownUnit ? [ownUnit] : []), ...used])].slice(0, MOST_UNITS);
  const fillTo = ownUnit ? MOST_UNITS : COMMON_UNITS.length;
  for (const unit of COMMON_UNITS) {
    if (list.length >= fillTo) break;
    if (!list.includes(unit)) list.push(unit);
  }
  if (!list.includes(PLAIN_UNIT)) list[list.length - 1] = PLAIN_UNIT;
  return list;
}

type Named = Pick<Product, 'id' | 'name' | 'sku'>;

/**
 * Goods the catalogue already has under this name: the very same one, and up to three that hold every word typed.
 * With fewer than three letters there is nothing to go by.
 */
export function namesLike<T extends Named>(typed: string, products: ReadonlyArray<T>, ownId?: string): { same: T | null; alike: T[] } {
  const wanted = normalizePersianText(typed);
  if (wanted.length < 3) return { same: null, alike: [] };
  const words = wanted.split(' ');
  let same: T | null = null;
  const alike: T[] = [];
  for (const product of products) {
    if (product.id === ownId) continue;
    const name = normalizePersianText(product.name);
    if (name === wanted) same ??= product;
    else if (alike.length < 3 && words.every((word) => name.includes(word))) alike.push(product);
  }
  return { same, alike };
}

/** The category most goods beginning with the same word are in, or none. */
export function guessCategory(typed: string, products: ReadonlyArray<Pick<Product, 'name' | 'category'>>): string | null {
  const first = normalizePersianText(typed).split(' ')[0];
  if (!first) return null;
  const counts = new Map<string, number>();
  for (const product of products) {
    const category = product.category?.trim();
    if (category && normalizePersianText(product.name).split(' ')[0] === first) counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [category, count] of counts) if (best === null || count > (counts.get(best) ?? 0)) best = category;
  return best;
}

/** What one unit earns and its share of the sale price. None unless both prices were typed. */
export function marginOf(saleRial: number | null | undefined, costRial: number | null | undefined): { perUnitRial: number; percent: number } | null {
  if (!saleRial || !costRial || saleRial <= 0 || costRial <= 0) return null;
  const perUnitRial = saleRial - costRial;
  return { perUnitRial, percent: Math.round((perUnitRial / saleRial) * 1000) / 10 };
}

/** «۲۲٫۵٪»: Persian digits and the Persian decimal mark. */
export function percentFa(percent: number): string {
  return `${percent < 0 ? '−' : ''}${toPersianDigits(String(Math.abs(percent)).replace('.', '٫'))}٪`;
}
