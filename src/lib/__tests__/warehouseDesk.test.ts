import { describe, expect, it } from 'vitest';
import type { Product, Warehouse } from '../../engine/types.ts';
import {
  lineState,
  lineWords,
  transferBody,
  transferKey,
  transferStore,
  transferSummary,
  warehouseFacts,
  whyNotReady,
  type TransferDraft,
} from '../warehouseDesk.ts';

const item = (id: string, over: Partial<Product> = {}) =>
  ({ id, businessId: 'b', sku: id, name: `کالای ${id}`, unit: 'عدد', unitPriceRial: 1000, costPriceRial: 500, stockQty: 10, minStockThreshold: 1, ...over }) as Product;
const place = (id: string, name: string, isDefault = false): Warehouse => ({ id, businessId: 'b', name, code: id, location: '', isDefault, createdAt: '' });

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

describe('what each warehouse holds', () => {
  const products = [item('a', { stockQty: 12, costPriceRial: 1_000 }), item('b', { stockQty: 5, costPriceRial: 2_000 }), item('s', { kind: 'service', stockQty: 0 })];
  const stock = [
    { productId: 'a', warehouseId: 'w1', qty: 8 },
    { productId: 'a', warehouseId: 'w2', qty: 4 },
    { productId: 'b', warehouseId: 'w1', qty: 5 },
  ];

  it('counts the goods that are there, their pieces and what they cost', () => {
    expect(warehouseFacts([place('w1', 'مرکزی', true), place('w2', 'شرق')], products, stock)).toEqual([
      { id: 'w1', name: 'مرکزی', location: '', isDefault: true, goods: 2, units: 13, valueRial: 18_000 },
      { id: 'w2', name: 'شرق', location: '', isDefault: false, goods: 1, units: 4, valueRial: 4_000 },
    ]);
  });

  it('gives the only warehouse everything when no stock by warehouse was sent', () => {
    expect(warehouseFacts([place('w1', 'مرکزی', true)], products, undefined)).toMatchObject([{ goods: 2, units: 17, valueRial: 22_000 }]);
  });

  it('does not count what a warehouse owes: a figure below zero is not goods on a shelf', () => {
    expect(warehouseFacts([place('w1', 'مرکزی')], [item('a')], [{ productId: 'a', warehouseId: 'w1', qty: -3 }])).toMatchObject([{ goods: 0, units: 0, valueRial: 0 }]);
  });
});

describe('one line of a load', () => {
  it('is read as a whole number above zero that the source warehouse can give', () => {
    expect(lineState('', 10)).toEqual({ qty: null, tone: 'empty' });
    expect(lineState('۷', 10)).toEqual({ qty: 7, tone: 'ok' });
    expect(lineState('10', 10)).toEqual({ qty: 10, tone: 'ok' });
    expect(lineState('۱۱', 10)).toEqual({ qty: 11, tone: 'over' });
    expect(lineState('0', 10)).toEqual({ qty: null, tone: 'wrong' });
    expect(lineState('سه', 10)).toEqual({ qty: null, tone: 'wrong' });
    expect(lineState('2.5', 10)).toEqual({ qty: null, tone: 'wrong' });
  });

  it('says what is wrong in the words of the person, and nothing when it is right', () => {
    expect(lineWords('ok', 10, 'عدد')).toBe('');
    expect(lineWords('empty', 10, 'عدد')).toBe('');
    expect(lineWords('wrong', 10, 'عدد')).toBe('عدد درست نیست');
    expect(lineWords('over', 10, 'کیسه')).toBe('فقط ۱۰ کیسه در مبدأ هست');
    expect(lineWords('over', 0, 'کیسه')).toBe('در مبدأ نیست');
  });
});

describe('a load as a whole', () => {
  const draft = (over: Partial<TransferDraft> = {}): TransferDraft => ({ id: 'trf_1', from: 'w1', to: 'w2', notes: '', lines: [{ productId: 'a', text: '۳' }, { productId: 'b', text: '2' }], ...over });
  const held = (id: string) => ({ a: 8, b: 5 })[id] ?? 0;
  const cost = (id: string) => ({ a: 1_000, b: 2_000 })[id];

  it('adds up to goods, pieces and their cost, and is ready when every line can go', () => {
    expect(transferSummary(draft(), held, cost)).toEqual({ goods: 2, units: 5, valueRial: 7_000, over: 0, wrong: 0, empty: 0, ready: true });
    expect(whyNotReady(draft(), transferSummary(draft(), held))).toBeNull();
    // Without costs no value is told.
    expect(transferSummary(draft(), held).valueRial).toBe(0);
  });

  it('is not ready, and says why in one line, the first thing first', () => {
    const why = (over: Partial<TransferDraft>) => whyNotReady(draft(over), transferSummary(draft(over), held));
    expect(why({ from: '' })).toBe('انبار مبدأ را انتخاب کنید.');
    expect(why({ to: '' })).toBe('انبار مقصد را انتخاب کنید.');
    expect(why({ to: 'w1' })).toBe('مبدأ و مقصد یک انبار است.');
    expect(why({ lines: [] })).toBe('کالایی را که می‌رود اضافه کنید.');
    expect(why({ lines: [{ productId: 'a', text: '' }, { productId: 'b', text: '' }] })).toBe('تعداد ۲ کالا نوشته نشده است.');
    expect(why({ lines: [{ productId: 'a', text: 'x' }] })).toBe('تعداد ۱ کالا عدد درستی نیست.');
    expect(why({ lines: [{ productId: 'a', text: '9' }, { productId: 'b', text: '1' }] })).toBe('۱ کالا بیشتر از موجودی مبدأ است.');
    expect(transferSummary(draft({ lines: [{ productId: 'a', text: '9' }] }), held).ready).toBe(false);
  });

  it('is sent as whole numbers, with nothing the server did not ask for', () => {
    expect(transferBody(draft({ notes: '  بار صبح ' }))).toEqual({
      fromWarehouseId: 'w1', toWarehouseId: 'w2', notes: 'بار صبح', lines: [{ productId: 'a', qty: 3 }, { productId: 'b', qty: 2 }],
    });
  });

  it('carries the same key when the same load is sent again, and another when anything changed', () => {
    const body = transferBody(draft());
    expect(transferKey('trf_1', body)).toBe(transferKey('trf_1', transferBody(draft())));
    expect(transferKey('trf_1', body)).not.toBe(transferKey('trf_1', transferBody(draft({ lines: [{ productId: 'a', text: '4' }] }))));
    expect(transferKey('trf_1', body)).not.toBe(transferKey('trf_2', body));
  });
});

describe('a load kept on this device', () => {
  const who = { businessId: 'biz', userId: 'usr' };
  const load = { id: 'trf_1', from: 'w1', to: 'w2', notes: 'بار صبح', lines: [{ productId: 'a', text: '۳' }] };

  it('comes back after the page is gone, and is forgotten when emptied or cleared', () => {
    const storage = memory();
    expect(transferStore(who, storage)!.write(load)).toBe(true);
    expect(transferStore(who, storage)!.read()).toEqual(load);
    transferStore(who, storage)!.write({ ...load, lines: [], notes: '' });
    expect(transferStore(who, storage)!.read()).toBeNull();
    transferStore(who, storage)!.write(load);
    transferStore(who, storage)!.clear();
    expect(storage.length).toBe(0);
  });

  it('is nobody else\'s, and is not kept for a person the app does not know', () => {
    const storage = memory();
    transferStore(who, storage)!.write(load);
    expect(transferStore({ businessId: 'biz', userId: 'other' }, storage)!.read()).toBeNull();
    expect(transferStore({ businessId: 'other', userId: 'usr' }, storage)!.read()).toBeNull();
    expect(transferStore(null, storage)).toBeNull();
    expect(transferStore({ businessId: 'biz' }, storage)).toBeNull();
  });

  it('reads nothing from what is not a load, and never throws', () => {
    const storage = memory();
    const key = 'beris.transfer.biz.usr';
    for (const bad of ['', 'x', '[]', '{"lines":3}', '{"id":"t","from":"w1","to":"w2","lines":[{"productId":7}]}']) {
      storage.setItem(key, bad);
      expect(transferStore(who, storage)!.read()).toBeNull();
    }
    const broken = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); }, removeItem: () => { throw new Error('no'); } } as unknown as Storage;
    expect(transferStore(who, broken)!.read()).toBeNull();
    expect(transferStore(who, broken)!.write(load)).toBe(false);
    expect(() => transferStore(who, broken)!.clear()).not.toThrow();
  });
});
