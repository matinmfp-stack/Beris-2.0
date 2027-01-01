import { describe, expect, it } from 'vitest';
import type { Party, Product } from '../../engine/types.ts';
import { ageWords, copyStore, keyOfRequest, parseCopy, reviveCopy, type WorkingCopy } from '../invoiceCopies.ts';

/** A browser's storage, as far as the store uses it. `full` makes every write fail, as a full or private one does. */
function memory(full = false): Storage {
  const kept = new Map<string, string>();
  return {
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error('QuotaExceededError');
      kept.set(k, v);
    },
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  } as Storage;
}

const me = { businessId: 'biz_1', userId: 'usr_1' };
const copy = (id: string, over: Partial<WorkingCopy> = {}): WorkingCopy => ({
  id,
  type: 'sale',
  partyId: 'c1',
  warehouseId: '',
  lines: [{ productId: 'rice', qty: 3, unitPriceRial: 15_000_000, typed: false }],
  paymentMode: 'credit',
  createdAt: '2026-12-30T08:00:00.000Z',
  updatedAt: '2026-12-30T08:00:00.000Z',
  ...over,
});

describe('half-written invoices kept on this device', () => {
  it('keeps each one for the person who wrote it, newest first, and gives it back after the page is opened again', () => {
    const storage = memory();
    const mine = copyStore(me, storage)!;
    expect(mine.put(copy('a'))).toBe(true);
    expect(mine.put(copy('b', { updatedAt: '2026-12-31T08:00:00.000Z' }))).toBe(true);
    // a page opened again reads the same storage
    expect(copyStore(me, storage)!.list().map((c) => c.id)).toEqual(['b', 'a']);
    expect(copyStore({ ...me, userId: 'usr_2' }, storage)!.list()).toEqual([]);
    expect(copyStore({ ...me, businessId: 'biz_2' }, storage)!.list()).toEqual([]);
  });

  it('writes over the same one as it grows, and forgets it once it is posted or thrown away', () => {
    const mine = copyStore(me, memory())!;
    mine.put(copy('a'));
    mine.put(copy('a', { lines: [...copy('a').lines, { productId: 'oil', qty: 1, unitPriceRial: 950_000, typed: true }] }));
    expect(mine.list()).toHaveLength(1);
    expect(mine.list()[0].lines).toHaveLength(2);
    mine.drop('a');
    expect(mine.list()).toEqual([]);
  });

  it('says so when the browser keeps nothing, and has no store for somebody it does not know', () => {
    expect(copyStore(me, memory(true))!.put(copy('a'))).toBe(false);
    expect(copyStore(null, memory())).toBeNull();
    expect(copyStore({ businessId: '', userId: 'usr_1' }, memory())).toBeNull();
  });

  it('is not broken by what somebody else left in the storage', () => {
    const storage = memory();
    storage.setItem('beris.invoice_copy.biz_1.usr_1.x', '{not json');
    storage.setItem('beris.invoice_copy.biz_1.usr_1.y', JSON.stringify({ id: 'y', lines: 'none' }));
    storage.setItem('beris.dark_mode', 'dark');
    const mine = copyStore(me, storage)!;
    mine.put(copy('a'));
    expect(mine.list().map((c) => c.id)).toEqual(['a']);
    expect(parseCopy(null)).toBeNull();
    expect(parseCopy('[]')).toBeNull();
  });

  it('holds no more than thirty: the oldest gives way', () => {
    const mine = copyStore(me, memory())!;
    for (let n = 1; n <= 32; n++) mine.put(copy(`c${n}`, { updatedAt: `2026-12-${String(n > 30 ? 30 : n).padStart(2, '0')}T0${n > 30 ? n - 30 : 0}:00:00.000Z` }));
    const kept = mine.list().map((c) => c.id);
    expect(kept).toHaveLength(30);
    expect(kept).not.toContain('c1');
    expect(kept).not.toContain('c2');
  });
});

describe('opening a half-written invoice again', () => {
  const rice = { id: 'rice', name: 'برنج', unit: 'کیسه', unitPriceRial: 16_000_000, wholesalePriceRial: 14_500_000 } as Product;
  const oil = { id: 'oil', name: 'روغن', unit: 'عدد', unitPriceRial: 990_000 } as Product;
  const buyer = { id: 'c1', name: 'پخش عمده', type: 'customer', pricingTier: 'wholesale' } as Party;

  it('gives the rows back; a price nobody typed follows today’s price for this customer, a typed one stays', () => {
    const revived = reviveCopy(
      copy('a', {
        lines: [
          { productId: 'rice', qty: 3, unitPriceRial: 14_000_000, typed: false },
          { productId: 'oil', qty: null, unitPriceRial: 900_000, typed: true },
        ],
      }),
      [rice, oil],
      [buyer]
    );
    expect(revived.party).toBe(buyer);
    expect(revived.lines).toEqual([
      { product: rice, qty: 3, unitPriceRial: 14_500_000, source: 'wholesale' },
      { product: oil, qty: null, unitPriceRial: 900_000, source: 'typed' },
    ]);
    expect(revived.goneGoods).toBe(0);
  });

  it('keeps the lot and the day it expires of a row, and drops what is not a lot or a day', () => {
    const store = copyStore(me, memory())!;
    store.put(copy('a', { type: 'purchase', lines: [{ productId: 'rice', qty: 3, unitPriceRial: null, typed: false, lotNumber: 'L-77', expiryDateIso: '2028-04-19' }] }));
    expect(store.list()[0].lines[0]).toMatchObject({ lotNumber: 'L-77', expiryDateIso: '2028-04-19' });
    expect(reviveCopy(store.list()[0], [rice], []).lines[0]).toMatchObject({ product: rice, lotNumber: 'L-77', expiryDateIso: '2028-04-19' });
    const odd = parseCopy(JSON.stringify({ ...copy('b'), lines: [{ productId: 'rice', qty: 1, unitPriceRial: 5, typed: true, lotNumber: 7, expiryDateIso: 'soon' }] }))!;
    expect(odd.lines[0]).toEqual({ productId: 'rice', qty: 1, unitPriceRial: 5, typed: true });
  });

  it('leaves out goods and a customer that are no longer there, and counts them', () => {
    const revived = reviveCopy(copy('a', { partyId: 'c9', lines: [...copy('a').lines, { productId: 'gone', qty: 1, unitPriceRial: 1, typed: false }] }), [rice], [buyer]);
    expect(revived.party).toBeUndefined();
    expect(revived.lines.map((l) => l.product.id)).toEqual(['rice']);
    expect(revived.goneGoods).toBe(1);
  });
});

describe('how long ago it was left', () => {
  const at = Date.parse('2027-01-01T12:00:00.000Z');
  it.each([
    ['2027-01-01T11:59:40.000Z', 'همین حالا'],
    ['2027-01-01T11:53:00.000Z', '۷ دقیقه پیش'],
    ['2027-01-01T09:10:00.000Z', '۲ ساعت پیش'],
    ['2026-12-31T10:00:00.000Z', 'دیروز'],
    ['2026-12-27T10:00:00.000Z', '۵ روز پیش'],
    ['not a date', ''],
  ])('%s → %s', (iso, words) => expect(ageWords(iso, at)).toBe(words));
});

describe('the key a posting carries', () => {
  it('is the same for the same invoice with the same contents, whenever it is sent, and another for anything else', () => {
    const body = { type: 'sale', partyId: 'c1', lines: [{ productId: 'rice', qty: 3 }] };
    const key = keyOfRequest('wc_1', body);
    expect(key).toMatch(/^idem_wc_1_[0-9a-z]+$/);
    expect(keyOfRequest('wc_1', JSON.parse(JSON.stringify(body)))).toBe(key);
    expect(keyOfRequest('wc_1', { ...body, acceptOverCredit: true })).not.toBe(key);
    expect(keyOfRequest('wc_2', body)).not.toBe(key);
  });
});
