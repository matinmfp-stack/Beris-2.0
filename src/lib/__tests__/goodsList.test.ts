import { describe, expect, it } from 'vitest';
import type { InventoryMovement, InvoiceRecord, Product } from '../../engine/types.ts';
import {
  daysOfStockLeft,
  stockLastsWords,
  findGoods,
  goodsCounts,
  goodsIndexOf,
  groupsOf,
  inGoodsFilter,
  lastPurchaseOf,
  layOutByGroup,
  movementWords,
  soldLately,
  stockWords,
  whereItIs,
} from '../goodsList.ts';

const product = (over: Partial<Product> = {}): Product =>
  ({
    id: 'p1', businessId: 'b', sku: 'K-1', name: 'روغن آفتابگردان ۱٫۵ لیتر', unit: 'عدد', unitPriceRial: 1_870_000, costPriceRial: 1_500_000,
    stockQty: 40, minStockThreshold: 10, category: 'روغن', brand: 'بامداد', ...over,
  }) as Product;

const sale = (id: string, dateIso: string, qty: number, over: Partial<InvoiceRecord> = {}): InvoiceRecord =>
  ({
    id, number: id, type: 'sale', status: 'confirmed', partyName: 'فروشگاه سپید', issueDateIso: dateIso,
    lines: [{ productId: 'p1', description: 'روغن', qty, unit: 'عدد', unitPriceRial: 1_870_000, netRial: qty * 1_870_000 }],
    ...over,
  }) as unknown as InvoiceRecord;

describe('what the list says about the stock of one product', () => {
  it('says the quantity with its unit, in Persian digits and with the thousands mark', () => {
    expect(stockWords(product({ stockQty: 1250 }))).toEqual({ words: '۱٬۲۵۰ عدد', tone: 'ok' });
  });

  it('marks goods at the reorder point, and says plainly when there is none left', () => {
    expect(stockWords(product({ stockQty: 10 }))).toEqual({ words: '۱۰ عدد', tone: 'low' });
    expect(stockWords(product({ stockQty: 30, reorderPoint: 30 })).tone).toBe('low');
    expect(stockWords(product({ stockQty: 0 }))).toEqual({ words: 'تمام شده', tone: 'out' });
  });

  it('keeps no stock for a service', () => {
    expect(stockWords(product({ kind: 'service', stockQty: 0 }))).toEqual({ words: 'خدمت', tone: 'none' });
  });
});

describe('cutting the list down', () => {
  const goods = [
    product({ id: 'a', stockQty: 40 }),
    product({ id: 'b', stockQty: 10 }),
    product({ id: 'c', stockQty: 0 }),
    product({ id: 'd', unitPriceRial: 0 }),
    product({ id: 'e', costPriceRial: 0 }),
    product({ id: 's', kind: 'service', stockQty: 0, costPriceRial: 0 }),
  ];

  it('counts what has run low, what is gone, and what has no price', () => {
    expect(goodsCounts(goods)).toEqual({ low: 2, out: 1, noprice: 1, nocost: 1 });
  });

  it('puts goods that are gone among the low ones, and leaves services out of both', () => {
    const idsIn = (filter: Parameters<typeof inGoodsFilter>[1]) => goods.filter((p) => inGoodsFilter(p, filter)).map((p) => p.id);
    expect(idsIn('low')).toEqual(['b', 'c']);
    expect(idsIn('out')).toEqual(['c']);
    expect(idsIn('noprice')).toEqual(['d']);
    expect(idsIn('nocost')).toEqual(['e']);
    expect(idsIn('all')).toHaveLength(6);
  });

  it('lists the groups with how many goods each holds, goods without a group last', () => {
    const list = [product({ category: 'روغن' }), product({ category: ' برنج ' }), product({ category: 'روغن' }), product({ category: undefined })];
    expect(groupsOf(list)).toEqual([
      { name: 'برنج', count: 1 },
      { name: 'روغن', count: 2 },
      { name: 'بدون دسته', count: 1 },
    ]);
  });
});

describe('finding goods', () => {
  const goods = [
    product({ id: 'a', name: 'روغن آفتابگردان بامداد', sku: 'K-104', barcode: '6261000023757' }),
    product({ id: 'b', name: 'برنج طارم', sku: 'K-7', category: 'برنج', brand: 'گلستان' }),
    product({ id: 'c', name: 'آب‌معدنی', sku: 'K-8', category: 'نوشیدنی', brand: 'روغن‌کده' }),
  ];
  const index = goodsIndexOf(goods);

  it('gives every product back when nothing is typed', () => {
    expect(findGoods(index, '  ').map((p) => p.id)).toEqual(['a', 'b', 'c']);
  });

  it('finds by name, brand, group, code and barcode, in Persian or Latin digits', () => {
    expect(findGoods(index, 'طارم').map((p) => p.id)).toEqual(['b']);
    expect(findGoods(index, 'گلستان').map((p) => p.id)).toEqual(['b']);
    expect(findGoods(index, 'K-104').map((p) => p.id)).toEqual(['a']);
    expect(findGoods(index, '۶۲۶۱۰۰۰۰۲۳۷۵۷').map((p) => p.id)).toEqual(['a']);
  });

  it('puts a name that begins with the word before one that only mentions it', () => {
    expect(findGoods(index, 'روغن').map((p) => p.id)).toEqual(['a', 'c']);
  });

  it('is not held to eight answers', () => {
    const many = Array.from({ length: 60 }, (_, n) => product({ id: `m${n}`, name: `چای ${n}` }));
    expect(findGoods(goodsIndexOf(many), 'چای')).toHaveLength(60);
  });
});

describe('laying the list out', () => {
  it('puts goods under their group, groups and names in the order of the alphabet', () => {
    const list = [
      product({ id: 'a', name: 'روغن ذرت', category: 'روغن' }),
      product({ id: 'b', name: 'برنج هاشمی', category: 'برنج' }),
      product({ id: 'c', name: 'روغن آفتابگردان', category: 'روغن' }),
      product({ id: 'd', name: 'کبریت', category: '' }),
    ];
    expect(layOutByGroup(list).map((g) => [g.name, g.products.map((p) => p.id)])).toEqual([
      ['برنج', ['b']],
      ['روغن', ['c', 'a']],
      ['بدون دسته', ['d']],
    ]);
  });
});

describe('where the goods are', () => {
  const warehouses = [{ id: 'w1', name: 'انبار مرکزی' }, { id: 'w2', name: 'فروشگاه' }];

  it('says what each warehouse holds, what is held for orders, and what is free', () => {
    const where = whereItIs(
      product({ stockQty: 50 }),
      warehouses,
      [{ productId: 'p1', warehouseId: 'w1', qty: 30 }, { productId: 'p1', warehouseId: 'w2', qty: 20 }, { productId: 'other', warehouseId: 'w1', qty: 9 }],
      [{ productId: 'p1', warehouseId: 'w1', reservedQty: 5, quarantinedQty: 2, onTheWayQty: 0 }, { productId: 'p1', warehouseId: null, reservedQty: 0, quarantinedQty: 0, onTheWayQty: 12 }]
    );
    expect(where).toEqual({
      places: [
        { id: 'w1', name: 'انبار مرکزی', qty: 30, held: 7, free: 23 },
        { id: 'w2', name: 'فروشگاه', qty: 20, held: 0, free: 20 },
      ],
      total: 50, elsewhere: 0, held: 7, free: 43, onTheWay: 12,
    });
  });

  it('puts all of it in the only warehouse of a business that has one', () => {
    const where = whereItIs(product({ stockQty: 8 }), [warehouses[0]], undefined, undefined);
    expect(where.places).toEqual([{ id: 'w1', name: 'انبار مرکزی', qty: 8, held: 0, free: 8 }]);
    expect(where.total).toBe(8);
  });

  it('still says the total for a person who sees no warehouse', () => {
    expect(whereItIs(product({ stockQty: 8 }), [], undefined, undefined)).toEqual({ places: [], total: 8, elsewhere: 0, held: 0, free: 8, onTheWay: 0 });
  });

  it('says how much is in warehouses a person does not see', () => {
    const where = whereItIs(product({ stockQty: 50 }), [warehouses[0]], [{ productId: 'p1', warehouseId: 'w1', qty: 30 }], undefined);
    expect(where.places).toEqual([{ id: 'w1', name: 'انبار مرکزی', qty: 30, held: 0, free: 30 }]);
    expect(where.elsewhere).toBe(20);
  });
});

describe('what was bought and sold', () => {
  const purchase = (id: string, dateIso: string, price: number, over: Partial<InvoiceRecord> = {}): InvoiceRecord =>
    sale(id, dateIso, 24, { type: 'purchase', partyName: 'پخش البرز', lines: [{ productId: 'p1', description: 'روغن', qty: 24, unit: 'عدد', unitPriceRial: price, netRial: 24 * price }], ...over } as Partial<InvoiceRecord>);

  it('finds the latest posted purchase of the product', () => {
    const invoices = [purchase('B-1', '2026-11-01', 1_400_000), purchase('B-2', '2026-12-10', 1_500_000), purchase('B-3', '2026-12-20', 1_900_000, { status: 'draft' }), sale('S-1', '2026-12-25', 3)];
    expect(lastPurchaseOf('p1', invoices)).toEqual({ dateIso: '2026-12-10', partyName: 'پخش البرز', unitPriceRial: 1_500_000, qty: 24, unit: 'عدد', number: 'B-2' });
    expect(lastPurchaseOf('nobody', invoices)).toBeNull();
  });

  it('adds up what was sold in the last thirty days, less what came back', () => {
    const invoices = [
      sale('S-1', '2026-12-31', 6),
      sale('S-2', '2026-12-05', 4),
      sale('S-3', '2026-11-20', 100),
      sale('S-4', '2026-12-30', 50, { status: 'draft' }),
      sale('R-1', '2026-12-31', 1, { type: 'sale_return' }),
    ];
    expect(soldLately('p1', invoices, '2027-01-01')).toBe(9);
  });

  it('says how long the stock lasts at that pace, and nothing when there is no pace', () => {
    expect(daysOfStockLeft(40, 100)).toBe(12);
    expect(daysOfStockLeft(40, 0)).toBeNull();
    expect(daysOfStockLeft(0, 100)).toBeNull();
  });
});

describe('what a movement is called', () => {
  const movement = (over: Partial<InventoryMovement>): InventoryMovement =>
    ({ id: 'm', businessId: 'b', productId: 'p1', warehouseId: 'w1', movementType: 'sale_deduction', qtyDelta: -3, unitCostRial: 0, createdBy: 'u', createdAt: '2026-12-31T08:00:00.000Z', ...over }) as InventoryMovement;

  it('names every kind in Persian, never by its code', () => {
    expect(movementWords(movement({}))).toBe('فروش');
    expect(movementWords(movement({ movementType: 'purchase_receipt' }))).toBe('خرید');
    expect(movementWords(movement({ movementType: 'stocktake' }))).toBe('انبارگردانی');
    expect(movementWords(movement({ movementType: 'adjustment', referenceType: 'opening' }))).toBe('موجودی اولیه');
    for (const movementType of ['transfer_in', 'transfer_out', 'reservation', 'release', 'return', 'damage', 'adjustment'] as const) {
      expect(movementWords(movement({ movementType }))).not.toMatch(/[a-z_]/i);
    }
  });
});

describe('How long the stock lasts, in words', () => {
  it('says the days when that is a useful number', () => {
    expect(stockLastsWords(15)).toBe('با همین فروش، موجودی حدود ۱۵ روز دیگر می‌ماند.');
  });
  it('does not count out years of days', () => {
    expect(stockLastsWords(2025)).toBe('با همین فروش، موجودی بیش از یک سال می‌ماند.');
  });
  it('does not say zero days', () => {
    expect(stockLastsWords(0)).toBe('با همین فروش، موجودی کمتر از یک روز می‌ماند.');
  });
  it('says nothing when nothing sold or nothing is left', () => {
    expect(stockLastsWords(null)).toBeNull();
  });
});
