import { describe, expect, it } from 'vitest';
import { defaultWarehouse, priceFor, searchGoods, stockPlaces, usualBasket, goodsIndex } from '../invoiceDraft.ts';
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
