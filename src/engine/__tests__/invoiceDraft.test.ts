import { describe, expect, it } from 'vitest';
import { defaultWarehouse, findGoods, invoiceProfit, priceFor, rowProfit, searchGoods, stockPlaces, usualBasket, goodsIndex } from '../invoiceDraft.ts';
import type { InvoiceRecord as Invoice, Party, Product } from '../types.ts';

const product = (over: Partial<Product>): Product =>
  ({ id: 'p1', name: 'برنج طارم ۱۰ کیلو', sku: 'BR-10', unit: 'کیسه', unitPriceRial: 15_000_000, costPriceRial: 12_000_000, stockQty: 50, minStockThreshold: 20, ...over }) as Product;
const party = (over: Partial<Party>): Party => ({ id: 'c1', name: 'سوپرمارکت نمونه', type: 'customer', phone: '', creditLimitRial: 0, ...over }) as Party;

describe('the price a row starts with, and where it came from', () => {
  it('is the price on the card of the product for an ordinary customer', () => {
    expect(priceFor(product({}), party({}), 'sale')).toEqual({ rial: 15_000_000, source: 'card' });
  });
  it('is the wholesale price for a wholesale customer when the product has one', () => {
    expect(priceFor(product({ wholesalePriceRial: 14_000_000 }), party({ pricingTier: 'wholesale' }), 'sale')).toEqual({ rial: 14_000_000, source: 'wholesale' });
  });
  it('falls back to the card when the product has no price for that tier', () => {
    expect(priceFor(product({}), party({ pricingTier: 'vip' }), 'sale')).toEqual({ rial: 15_000_000, source: 'card' });
  });
  it('is the last cost for a purchase', () => {
    expect(priceFor(product({}), party({ type: 'supplier' }), 'purchase')).toEqual({ rial: 12_000_000, source: 'last_cost' });
  });
  it('is left empty, never zero, when nothing is known', () => {
    expect(priceFor(product({ unitPriceRial: 0 }), undefined, 'sale')).toEqual({ rial: null, source: 'none' });
    expect(priceFor(product({}), undefined, 'purchase_return')).toEqual({ rial: null, source: 'none' });
  });
});

describe('finding goods by a few letters, a code or a barcode', () => {
  const index = goodsIndex([
    product({ id: 'a', name: 'روغن سرخ‌کردنی بامداد', sku: 'OIL-1', barcode: '6260000000011' }),
    product({ id: 'b', name: 'برنج طارم بامداد', sku: 'RI-7', barcode: '6260000000028' }),
    product({ id: 'c', name: 'کنسرو برنج و ماهی', sku: 'CA-3' }),
  ]);
  const ids = (typed: string) => searchGoods(index, typed).map((p) => p.id);

  it('puts names that begin with the text before names that only contain it', () => {
    expect(ids('برن')).toEqual(['b', 'c']);
  });
  it('needs every typed word, in any order, and reads Arabic letters and Latin digits as Persian', () => {
    expect(ids('بامداد برنج')).toEqual(['b']);
    expect(ids('كنسرو')).toEqual(['c']);
  });
  it('finds by barcode and by code', () => {
    expect(ids('6260000000011')).toEqual(['a']);
    expect(ids('ri-7')).toEqual(['b']);
  });
  it('answers nothing for nothing typed', () => {
    expect(ids('  ')).toEqual([]);
  });
});

describe('many goods under one word: how many there are, and what narrows them', () => {
  const many = (n: number, name: string, over: Partial<Product>) =>
    Array.from({ length: n }, (_, i) => product({ id: `${over.category}-${over.brand}-${i}`, name: `${name} ${i + 1}`, sku: `X-${over.category}-${over.brand}-${i}`, ...over }));
  const index = goodsIndex([
    ...many(25, 'برنج طارم', { category: 'برنج', brand: 'بامداد' }),
    ...many(15, 'برنج هاشمی', { category: 'برنج', brand: 'گلستان' }),
    ...many(3, 'آرد برنج', { category: 'آرد', brand: 'گلستان' }),
    product({ id: 'plain', name: 'برنجک', sku: 'B-1' }),
  ]);

  it('gives the first thirty and says how many there are in all', () => {
    const found = findGoods(index, 'برنج');
    expect(found.goods).toHaveLength(30);
    expect(found.total).toBe(44);
  });

  it('offers the categories the answers are in, the fullest first, when they are in more than one', () => {
    expect(findGoods(index, 'برنج').groups).toEqual({ by: 'category', list: [{ name: 'برنج', count: 40 }, { name: 'آرد', count: 3 }] });
  });

  it('offers the brands when every answer is in one category', () => {
    expect(findGoods(index, 'برنج ط').groups).toBeNull();
    expect(findGoods(index, 'برنج', { by: 'category', name: 'برنج' }).groups).toEqual({ by: 'category', list: [{ name: 'برنج', count: 40 }, { name: 'آرد', count: 3 }] });
    const rice = goodsIndex(index.filter((e) => e.product.category === 'برنج').map((e) => e.product));
    expect(findGoods(rice, 'برنج').groups).toEqual({ by: 'brand', list: [{ name: 'بامداد', count: 25 }, { name: 'گلستان', count: 15 }] });
  });

  it('keeps only the chosen category or brand, and counts what is left', () => {
    const inFlour = findGoods(index, 'برنج', { by: 'category', name: 'آرد' });
    expect(inFlour.goods.map((p) => p.category)).toEqual(['آرد', 'آرد', 'آرد']);
    expect(inFlour.total).toBe(3);
    const rice = goodsIndex(index.filter((e) => e.product.category === 'برنج').map((e) => e.product));
    const ofOne = findGoods(rice, 'برنج', { by: 'brand', name: 'گلستان' });
    expect(ofOne.total).toBe(15);
    expect(ofOne.goods.every((p) => p.brand === 'گلستان')).toBe(true);
  });

  it('says which one is kept, and forgets one the answers no longer have', () => {
    const inFlour = findGoods(index, 'برنج', { by: 'category', name: 'آرد' });
    expect(inFlour).toMatchObject({ chosen: 'آرد', total: 3, ofAll: 44 });
    // «طارم» is only rice: the flour that was chosen is not among the answers any more, so nothing is hidden by it
    const typedOn = findGoods(index, 'برنج طارم', { by: 'category', name: 'آرد' });
    expect(typedOn).toMatchObject({ chosen: null, total: 25, ofAll: 25 });
  });

  it('has nothing to offer for a few answers, or for nothing typed', () => {
    expect(findGoods(index, 'آرد').groups).toBeNull();
    expect(findGoods(index, '  ')).toEqual({ goods: [], total: 0, ofAll: 0, groups: null, chosen: null });
  });

  it('still puts a code typed whole first', () => {
    expect(findGoods(index, 'B-1').goods[0].id).toBe('plain');
  });
});

describe('what can be taken, here and in the other warehouses', () => {
  const warehouses = [{ id: 'w1', name: 'مرکزی' }, { id: 'w2', name: 'شرق' }, { id: 'w3', name: 'فروشگاه' }];
  const stock = [{ productId: 'p1', warehouseId: 'w1', qty: 12 }, { productId: 'p1', warehouseId: 'w2', qty: 40 }, { productId: 'p2', warehouseId: 'w1', qty: 9 }];
  it('takes what is held for an order off what is free, and says what is on the way', () => {
    const claims = [{ productId: 'p1', warehouseId: 'w1', reservedQty: 5, quarantinedQty: 0, onTheWayQty: 30 }];
    expect(stockPlaces(product({}), 'w1', warehouses, stock, claims)).toEqual({ free: 7, elsewhere: [{ id: 'w2', name: 'شرق', free: 40 }], onTheWay: 30, level: 'low' });
  });
  it('calls it out when there is none here, low at or under the threshold of the product, and fine above it', () => {
    expect(stockPlaces(product({}), 'w3', warehouses, stock, [])?.level).toBe('out');
    expect(stockPlaces(product({ minStockThreshold: 5 }), 'w1', warehouses, stock, [])?.level).toBe('ok');
  });
  it('uses the total of the product where the stock of each warehouse is not known', () => {
    expect(stockPlaces(product({ stockQty: 50 }), '', [], undefined, undefined)).toEqual({ free: 50, elsewhere: [], onTheWay: 0, level: 'ok' });
  });
  it('has nothing to say about a service', () => {
    expect(stockPlaces(product({ kind: 'service' }), 'w1', warehouses, stock, [])).toBeNull();
  });
});

describe('the usual basket of a customer', () => {
  const sale = (id: string, date: string, lines: Array<[string, number]>, over: Partial<Invoice> = {}): Invoice =>
    ({ id, type: 'sale', docKind: 'invoice', status: 'confirmed', partyId: 'c1', issueDateIso: date, lines: lines.map(([productId, qty]) => ({ productId, qty })), ...over }) as unknown as Invoice;
  const invoices = [
    sale('1', '2026-10-01', [['a', 4], ['b', 2]]),
    sale('2', '2026-11-01', [['a', 6], ['c', 1]]),
    sale('3', '2026-12-01', [['a', 5], ['b', 3]]),
    sale('4', '2026-12-05', [['z', 9]], { partyId: 'other' }),
    sale('5', '2026-12-06', [['y', 9]], { status: 'reversed' as Invoice['status'] }),
    sale('6', '2026-12-07', [['x', 9]], { type: 'purchase' }),
  ];
  it('is what they bought more than once, most often first, in the quantity of the last time', () => {
    expect(usualBasket(invoices, 'c1', 'sale')).toEqual([{ productId: 'a', qty: 5 }, { productId: 'b', qty: 3 }]);
  });
  it('is empty for somebody who bought once or never', () => {
    expect(usualBasket(invoices, 'other', 'sale')).toEqual([]);
    expect(usualBasket(invoices, 'nobody', 'sale')).toEqual([]);
  });
});

describe('the warehouse a document takes from when nobody chose one', () => {
  const east = { id: 'e', name: 'انبار شرق', isDefault: false, createdAt: '2026-03-02T00:00:00Z' };
  const centre = { id: 'c', name: 'انبار مرکزی', isDefault: false, createdAt: '2026-03-01T00:00:00Z' };
  it('is the one marked as default', () => {
    expect(defaultWarehouse([centre, { ...east, isDefault: true }])?.id).toBe('e');
  });
  it('is the oldest one when none is marked, as the server decides, and not the first by name', () => {
    expect(defaultWarehouse([east, centre])?.id).toBe('c');
  });
  it('is nothing for a business without a warehouse', () => {
    expect(defaultWarehouse([])).toBeUndefined();
  });
});

describe('what a row earns over what its goods cost', () => {
  const rice = product({ costPriceRial: 700_000 });
  it('is the price less the cost, for the whole row, and its share of the price', () => {
    expect(rowProfit(rice, 3, 1_000_000)).toEqual({ costRial: 700_000, profitRial: 900_000, marginPct: 30, belowCost: false });
  });
  it('says so when the price is under the cost', () => {
    expect(rowProfit(rice, 3, 600_000)).toEqual({ costRial: 700_000, profitRial: -300_000, marginPct: -17, belowCost: true });
  });
  it('still names the cost before a price or a quantity is typed', () => {
    expect(rowProfit(rice, null, null)).toEqual({ costRial: 700_000, profitRial: null, marginPct: null, belowCost: false });
    expect(rowProfit(rice, 2, 0)).toEqual({ costRial: 700_000, profitRial: -1_400_000, marginPct: null, belowCost: true });
  });
  it('is not known when nobody recorded a cost (or this person is not shown it), and a service has none', () => {
    expect(rowProfit(product({ costPriceRial: 0 }), 3, 1_000_000)).toBeNull();
    expect(rowProfit(product({ kind: 'service', costPriceRial: 0 }), 3, 1_000_000)).toBeNull();
  });
});

describe('what the whole invoice earns', () => {
  const rice = product({ id: 'a', costPriceRial: 700_000 });
  const oil = product({ id: 'b', costPriceRial: 400_000 });
  const delivery = product({ id: 's', kind: 'service', costPriceRial: 0 });
  it('is the rows together less the discount on the invoice; a service is all earned', () => {
    const rows = [
      { product: rice, qty: 3, unitPriceRial: 1_000_000 },
      { product: oil, qty: 2, unitPriceRial: 500_000 },
      { product: delivery, qty: 1, unitPriceRial: 100_000 },
    ];
    expect(invoiceProfit(rows, 0)).toEqual({ profitRial: 1_200_000, marginPct: 29, belowCost: 0 });
    expect(invoiceProfit(rows, 200_000)).toEqual({ profitRial: 1_000_000, marginPct: 26, belowCost: 0 });
  });
  it('counts the rows sold under their cost', () => {
    expect(invoiceProfit([{ product: rice, qty: 1, unitPriceRial: 650_000 }, { product: oil, qty: 1, unitPriceRial: 500_000 }], 0)).toEqual({ profitRial: 50_000, marginPct: 4, belowCost: 1 });
  });
  it('is not known while one of the goods has no known cost, or a row is not finished', () => {
    expect(invoiceProfit([{ product: rice, qty: 1, unitPriceRial: 900_000 }, { product: product({ costPriceRial: 0 }), qty: 1, unitPriceRial: 900_000 }], 0)).toBeNull();
    expect(invoiceProfit([{ product: rice, qty: null, unitPriceRial: 900_000 }], 0)).toBeNull();
    expect(invoiceProfit([], 0)).toBeNull();
  });
});
