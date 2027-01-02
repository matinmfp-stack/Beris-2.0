import { describe, expect, it } from 'vitest';
import type { InventoryMovement, Product, Warehouse } from '../../engine/types.ts';
import {
  lineState,
  lineWords,
  movementRows,
  narrowMovements,
  stockRows,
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

describe('what is on the shelves, as a list a person reads', () => {
  const places = [place('w1', 'مرکزی', true), place('w2', 'شرق')];
  const products = [
    item('a', { name: 'برنج طارم', unit: 'کیسه', stockQty: 12 }),
    item('b', { name: 'آرد سفید', unit: 'کیسه', stockQty: 5 }),
    item('c', { name: 'چای سیاه', unit: 'بسته', stockQty: 0 }),
    item('s', { name: 'حمل بار', kind: 'service', stockQty: 0 }),
  ];
  const stock = [
    { productId: 'a', warehouseId: 'w1', qty: 8 },
    { productId: 'a', warehouseId: 'w2', qty: 4 },
    { productId: 'b', warehouseId: 'w1', qty: 5 },
  ];

  it('lists the goods of every warehouse by name, with where each is; goods nobody holds are counted, not listed', () => {
    expect(stockRows(products, places, stock, {})).toEqual({
      rows: [
        { id: 'b', name: 'آرد سفید', unit: 'کیسه', qty: 5, places: [{ name: 'مرکزی', qty: 5 }] },
        { id: 'a', name: 'برنج طارم', unit: 'کیسه', qty: 12, places: [{ name: 'مرکزی', qty: 8 }, { name: 'شرق', qty: 4 }] },
      ],
      none: 1,
    });
  });

  it('lists only what one warehouse holds when one is chosen, and says nothing of the others', () => {
    expect(stockRows(products, places, stock, { warehouseId: 'w2' })).toEqual({
      rows: [{ id: 'a', name: 'برنج طارم', unit: 'کیسه', qty: 4, places: [] }],
      none: 2,
    });
  });

  it('answers a search with the goods that are not held too, so nobody thinks they do not exist', () => {
    expect(stockRows(products, places, stock, { typed: 'چای' })).toEqual({ rows: [{ id: 'c', name: 'چای سیاه', unit: 'بسته', qty: 0, places: [] }], none: 0 });
    expect(stockRows(products, places, stock, { typed: 'حمل' }).rows).toEqual([]);
  });

  it('shows a figure below zero as it is: it is a fault somebody must see', () => {
    const owed = stockRows([item('a', { name: 'برنج' })], places, [{ productId: 'a', warehouseId: 'w1', qty: -3 }], {});
    expect(owed.rows).toMatchObject([{ qty: -3, places: [{ name: 'مرکزی', qty: -3 }] }]);
  });
});

describe('the movements of stock, in the words of a person', () => {
  const places = [place('w1', 'مرکزی', true), place('w2', 'شرق')];
  const products = [item('a', { name: 'برنج طارم', unit: 'کیسه' })];
  const move = (id: string, over: Partial<InventoryMovement>): InventoryMovement =>
    ({ id, businessId: 'b', productId: 'a', warehouseId: 'w1', movementType: 'purchase_receipt', qtyDelta: 1, unitCostRial: 0, createdBy: 'u', createdAt: '2027-01-02T08:00:00.000Z', ...over }) as InventoryMovement;

  it('names the kind, the warehouse and the amount of each, the newest first as they came', () => {
    const rows = movementRows(
      [
        move('m1', { movementType: 'sale_deduction', qtyDelta: -2, notes: 'فاکتور S-12' }),
        move('m2', { movementType: 'purchase_receipt', qtyDelta: 10, warehouseId: 'w2' }),
        move('m3', { movementType: 'stocktake', qtyDelta: 3, notes: 'انبارگردانی دوره‌ای (از 105 به 108)' }),
        move('m4', { movementType: 'adjustment', qtyDelta: 40, referenceType: 'opening' }),
      ],
      products,
      places,
    );
    expect(rows).toEqual([
      { id: 'm1', productId: 'a', name: 'برنج طارم', unit: 'کیسه', kind: 'out', words: 'فروش', where: 'مرکزی', qty: -2, notes: 'فاکتور S-12', at: '2027-01-02T08:00:00.000Z', warehouseIds: ['w1'] },
      { id: 'm2', productId: 'a', name: 'برنج طارم', unit: 'کیسه', kind: 'in', words: 'خرید', where: 'شرق', qty: 10, notes: '', at: '2027-01-02T08:00:00.000Z', warehouseIds: ['w2'] },
      { id: 'm3', productId: 'a', name: 'برنج طارم', unit: 'کیسه', kind: 'count', words: 'انبارگردانی', where: 'مرکزی', qty: 3, notes: 'انبارگردانی دوره‌ای (از ۱۰۵ به ۱۰۸)', at: '2027-01-02T08:00:00.000Z', warehouseIds: ['w1'] },
      { id: 'm4', productId: 'a', name: 'برنج طارم', unit: 'کیسه', kind: 'in', words: 'موجودی اولیه', where: 'مرکزی', qty: 40, notes: '', at: '2027-01-02T08:00:00.000Z', warehouseIds: ['w1'] },
    ]);
  });

  it('tells the two halves of a transfer as one line: from where to where', () => {
    const rows = movementRows(
      [
        move('m1', { movementType: 'transfer_in', qtyDelta: 5, warehouseId: 'w2', referenceType: 'transfer', referenceId: 'trf_1', notes: 'بار صبح' }),
        move('m2', { movementType: 'transfer_out', qtyDelta: -5, warehouseId: 'w1', referenceType: 'transfer', referenceId: 'trf_1', notes: 'بار صبح' }),
      ],
      products,
      places,
    );
    expect(rows).toEqual([
      { id: 'm1', productId: 'a', name: 'برنج طارم', unit: 'کیسه', kind: 'move', words: 'انتقال', where: 'از مرکزی به شرق', qty: 5, notes: 'بار صبح', at: '2027-01-02T08:00:00.000Z', warehouseIds: ['w1', 'w2'] },
    ]);
  });

  it('keeps of a transfer note only what the person wrote: the server puts its own words before it', () => {
    const halves = (notes: string[]) =>
      movementRows(
        [
          move('m1', { movementType: 'transfer_out', qtyDelta: -5, warehouseId: 'w1', referenceId: 'trf_1', notes: notes[0] }),
          move('m2', { movementType: 'transfer_in', qtyDelta: 5, warehouseId: 'w2', referenceId: 'trf_1', notes: notes[1] }),
        ],
        products,
        places,
      )[0].notes;
    expect(halves(['انتقال خروجی: ', 'انتقال ورودی: '])).toBe('');
    expect(halves(['انتقال خروجی: بار صبح', 'انتقال ورودی: بار صبح'])).toBe('بار صبح');
    const half = movementRows([move('m1', { movementType: 'transfer_in', qtyDelta: 5, referenceId: 'trf_9', notes: 'انتقال ورودی: ' })], products, places);
    expect(half[0].notes).toBe('');
  });

  it('tells half a transfer as it is when the other half is not among what this person sees', () => {
    const rows = movementRows([move('m1', { movementType: 'transfer_out', qtyDelta: -5, referenceType: 'transfer', referenceId: 'trf_1' })], products, [places[0]], [{ id: 'w2', name: 'شرق' }]);
    expect(rows).toMatchObject([{ kind: 'move', words: 'فرستاده به انبار دیگر', where: 'مرکزی', qty: -5, warehouseIds: ['w1'] }]);
  });

  it('keeps a movement of goods or of a warehouse it does not know, with a plain word in place of the code', () => {
    const rows = movementRows([move('m1', { productId: 'gone', warehouseId: 'w9' })], products, places);
    expect(rows).toMatchObject([{ name: 'کالای حذف‌شده', unit: '', where: '' }]);
  });

  it('narrows the list to one warehouse, one kind, or both', () => {
    const rows = movementRows(
      [
        move('m1', { movementType: 'sale_deduction', qtyDelta: -2 }),
        move('m2', { movementType: 'purchase_receipt', qtyDelta: 10, warehouseId: 'w2' }),
        move('m3', { movementType: 'transfer_in', qtyDelta: 5, warehouseId: 'w2', referenceId: 'trf_1' }),
        move('m4', { movementType: 'transfer_out', qtyDelta: -5, warehouseId: 'w1', referenceId: 'trf_1' }),
      ],
      products,
      places,
    );
    const ids = (filter: Parameters<typeof narrowMovements>[1]) => narrowMovements(rows, filter).map((r) => r.id);
    expect(ids({})).toEqual(['m1', 'm2', 'm3']);
    expect(ids({ warehouseId: 'w2' })).toEqual(['m2', 'm3']);
    expect(ids({ warehouseId: 'w1' })).toEqual(['m1', 'm3']);
    expect(ids({ kind: 'move' })).toEqual(['m3']);
    expect(ids({ kind: 'in', warehouseId: 'w1' })).toEqual([]);
  });
});
