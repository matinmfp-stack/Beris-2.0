import { describe, expect, it } from 'vitest';
import type { Product } from '../../engine/types.ts';
import { countKey, countStore, countSummary, differencesOf, heldSummary, inCountFilter, parseSheet, readCount, rowWords, sheetFromHeld, type CountSheet } from '../stockCount.ts';

const item = (id: string, over: Partial<Product> = {}) =>
  ({ id, businessId: 'b', sku: id, name: `کالای ${id}`, unit: 'عدد', unitPriceRial: 1000, costPriceRial: 500, stockQty: 10, minStockThreshold: 1, ...over }) as Product;

const row = (text: string, systemQty: number, countedAt = '2027-01-02T08:00:00.000Z') => ({ text, qty: readCount(text), countedAt, systemQty });

function memory(): Storage {
  const kept = new Map<string, string>();
  return {
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  } as Storage;
}

describe('a count as it is typed', () => {
  it('reads whole numbers in either script and nothing else', () => {
    expect(readCount('۱۲')).toBe(12);
    expect(readCount(' 7 ')).toBe(7);
    expect(readCount('0')).toBe(0);
    expect(readCount('۱٬۲۰۰')).toBe(1200);
    expect(readCount('12.5')).toBeNull();
    expect(readCount('-3')).toBeNull();
    expect(readCount('دوازده')).toBeNull();
    expect(readCount('')).toBeNull();
  });

  it('says in words what a row found', () => {
    expect(rowWords(undefined, 'عدد')).toEqual({ words: '', tone: 'none' });
    expect(rowWords(row('10', 10), 'عدد')).toEqual({ words: 'درست است', tone: 'same' });
    expect(rowWords(row('7', 10), 'عدد')).toEqual({ words: '۳ عدد کم', tone: 'short' });
    expect(rowWords(row('12', 10), 'کارتن')).toEqual({ words: '۲ کارتن بیشتر', tone: 'over' });
    expect(rowWords(row('1.5', 10), 'عدد')).toEqual({ words: 'عدد درست نیست', tone: 'wrong' });
  });
});

describe('what a count adds up to', () => {
  const goods = [item('a'), item('b'), item('c', { costPriceRial: 2000 }), item('s', { kind: 'service' })];
  const sheet: CountSheet = { a: row('10', 10), b: row('7', 10), c: row('13', 10) };

  it('counts what was counted out of what can be counted, and the two kinds of difference', () => {
    expect(countSummary(goods, sheet)).toEqual({ total: 3, counted: 3, same: 1, short: 1, over: 1, wrong: 0, shortRial: 1500, overRial: 6000 });
    expect(countSummary(goods, {})).toEqual({ total: 3, counted: 0, same: 0, short: 0, over: 0, wrong: 0, shortRial: 0, overRial: 0 });
  });

  it('leaves out of the sum a row that cannot be read, and says so', () => {
    expect(countSummary(goods, { a: row('x', 10) })).toMatchObject({ counted: 1, wrong: 1, same: 0 });
  });

  it('lists the differences, the shortages first and the largest of each first', () => {
    const list = differencesOf(goods, { ...sheet, a: row('4', 10) });
    expect(list.map((d) => [d.product.id, d.delta])).toEqual([['a', -6], ['b', -3], ['c', 3]]);
    expect(list[0]).toMatchObject({ systemQty: 10, countedQty: 4 });
  });

  it('forgets a row whose product is gone from the list', () => {
    expect(countSummary([item('a')], sheet)).toMatchObject({ total: 1, counted: 1 });
    expect(differencesOf([item('a')], sheet)).toEqual([]);
  });

  it('cuts the list down to what is left, what is done and what differs', () => {
    expect(inCountFilter(undefined, 'left')).toBe(true);
    expect(inCountFilter(row('10', 10), 'left')).toBe(false);
    expect(inCountFilter(row('10', 10), 'done')).toBe(true);
    expect(inCountFilter(row('10', 10), 'differs')).toBe(false);
    expect(inCountFilter(row('9', 10), 'differs')).toBe(true);
    // a row that cannot be read is neither done nor left alone: it is shown with what needs a look
    expect(inCountFilter(row('x', 10), 'differs')).toBe(true);
    expect(inCountFilter(undefined, 'all')).toBe(true);
  });
});

describe('a count kept on this device', () => {
  const scope = { businessId: 'biz', userId: 'u1' };

  it('keeps the rows of each warehouse apart and gives them back after the page is gone', () => {
    const box = memory();
    const store = countStore(scope, box)!;
    expect(store.read('wh_a')).toBeNull();
    const kept = store.write('wh_a', { rows: { a: row('7', 10) }, notes: 'شمارش قفسهٔ یک' });
    expect(kept).toBe(true);
    store.write('wh_b', { rows: { a: row('2', 3) }, notes: '' });
    const again = countStore(scope, box)!.read('wh_a')!;
    expect(again.rows).toEqual({ a: row('7', 10) });
    expect(again.notes).toBe('شمارش قفسهٔ یک');
    expect(again.id).toBeTruthy();
    expect(Date.parse(again.startedAt)).toBeGreaterThan(0);
    expect(countStore(scope, box)!.read('wh_b')!.rows.a.text).toBe('2');
  });

  it('keeps the same name and starting time for a count as it grows, and forgets an emptied one', () => {
    const box = memory();
    const store = countStore(scope, box)!;
    store.write('wh_a', { rows: { a: row('7', 10) }, notes: '' });
    const first = store.read('wh_a')!;
    store.write('wh_a', { rows: { a: row('7', 10), b: row('1', 1) }, notes: '' });
    expect(store.read('wh_a')).toMatchObject({ id: first.id, startedAt: first.startedAt });
    store.write('wh_a', { rows: {}, notes: '' });
    expect(store.read('wh_a')).toBeNull();
    store.write('wh_a', { rows: { a: row('7', 10) }, notes: '' });
    expect(store.read('wh_a')!.id).not.toBe(first.id);
    store.clear('wh_a');
    expect(store.read('wh_a')).toBeNull();
  });

  it('is nobody else\'s: another person or business on the same device starts empty', () => {
    const box = memory();
    countStore(scope, box)!.write('wh_a', { rows: { a: row('7', 10) }, notes: '' });
    expect(countStore({ businessId: 'biz', userId: 'u2' }, box)!.read('wh_a')).toBeNull();
    expect(countStore({ businessId: 'other', userId: 'u1' }, box)!.read('wh_a')).toBeNull();
    expect(countStore({ businessId: 'biz' }, box)).toBeNull();
  });

  it('reads nothing from what is not a count, and never throws', () => {
    expect(parseSheet(null)).toBeNull();
    expect(parseSheet('{')).toBeNull();
    expect(parseSheet('{"rows":[]}')).toBeNull();
    expect(parseSheet(JSON.stringify({ id: 'c1', startedAt: '2027-01-02T08:00:00.000Z', notes: 5, rows: { a: { text: '7', countedAt: '2027-01-02T08:00:00.000Z', systemQty: 10 }, b: { text: 7 } } }))).toEqual({
      id: 'c1',
      startedAt: '2027-01-02T08:00:00.000Z',
      notes: '',
      rows: { a: row('7', 10) },
    });
  });

  it('says false when the browser keeps nothing', () => {
    const full = { ...memory(), setItem: () => { throw new Error('full'); } } as Storage;
    expect(countStore(scope, full)!.write('wh_a', { rows: { a: row('7', 10) }, notes: '' })).toBe(false);
  });
});

describe('the key a posting of a count carries', () => {
  const body = { warehouseId: 'wh_a', counts: [{ productId: 'a', countedQty: 7, countedAt: '2027-01-02T08:00:00.000Z' }], notes: 'x' };
  it('is the same for the same count sent again, and another for anything that changed', () => {
    expect(countKey('c1', body)).toBe(countKey('c1', { ...body }));
    expect(countKey('c1', body)).not.toBe(countKey('c2', body));
    expect(countKey('c1', body)).not.toBe(countKey('c1', { ...body, counts: [{ ...body.counts[0], countedQty: 8 }] }));
  });
});

describe('a count that waits for an approval', () => {
  const held = [
    { productId: 'a', name: 'برنج', unit: 'کیسه', bookQty: 10, countedQty: 10, countedAt: '2027-01-02T08:00:00.000Z' },
    { productId: 'b', name: 'روغن', unit: 'حلب', bookQty: 10, countedQty: 7, countedAt: '2027-01-02T08:01:00.000Z' },
    { productId: 'c', name: 'چای', unit: 'بسته', bookQty: 4, countedQty: 6, countedAt: '2027-01-02T08:02:00.000Z' },
    { productId: 'd', name: 'قند', unit: 'کارتن', bookQty: 20, countedQty: 19, countedAt: '2027-01-02T08:03:00.000Z' },
  ];

  it('adds up to what agreed and what differs, shortages first and the largest first', () => {
    const sum = heldSummary(held);
    expect(sum).toMatchObject({ counted: 4, same: 1, short: 2, over: 1, shortRial: 0, overRial: 0 });
    expect(sum.differences.map((d) => [d.name, d.words, d.short])).toEqual([
      ['روغن', '۳ حلب کم', true],
      ['قند', '۱ کارتن کم', true],
      ['چای', '۲ بسته بیشتر', false],
    ]);
  });

  it('is valued at what the goods cost, only with the costs it is given', () => {
    const cost: Record<string, number> = { b: 1_000, c: 500 };
    expect(heldSummary(held, (id) => cost[id])).toMatchObject({ shortRial: 3_000, overRial: 1_000 });
  });

  it('goes back to the desk as the rows it was, each with the moment it was counted', () => {
    const sheet = sheetFromHeld(held.slice(0, 2));
    expect(sheet).toEqual({
      a: { text: '۱۰', qty: 10, countedAt: '2027-01-02T08:00:00.000Z', systemQty: 10 },
      b: { text: '۷', qty: 7, countedAt: '2027-01-02T08:01:00.000Z', systemQty: 10 },
    });
    expect(rowWords(sheet.b, 'حلب').words).toBe('۳ حلب کم');
  });
});
