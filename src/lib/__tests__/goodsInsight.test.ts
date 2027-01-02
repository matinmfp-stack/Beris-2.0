import { describe, expect, it } from 'vitest';
import type { InvoiceRecord, Product } from '../../engine/types.ts';
import { goodsInsight, lookAlikeInvoices, priceMoves } from '../goodsInsight.ts';

const item = (id: string, name: string, over: Partial<Product> = {}) =>
  ({ id, businessId: 'b', sku: id, name, unit: 'کیسه', unitPriceRial: 1000, costPriceRial: 600, stockQty: 10, minStockThreshold: 1, ...over }) as Product;
const line = (productId: string, qty: number, netRial: number, unitPriceRial = Math.round(netRial / qty)) => ({ productId, description: productId, qty, unitPriceRial, netRial });
const invoice = (id: string, over: Record<string, unknown>) =>
  ({ id, number: id.toUpperCase(), type: 'sale', status: 'confirmed', partyId: 'c1', partyName: 'مشتری یک', issueDateIso: '2027-01-01', grandTotalRial: 0, lines: [], ...over }) as unknown as InvoiceRecord;

describe('which goods make the sales', () => {
  const products = [
    item('a', 'برنج طارم'),
    item('b', 'برنج دودی'),
    item('c', 'چای سیاه', { unit: 'بسته', stockQty: 4 }),
    item('d', 'عدس قرمز', { stockQty: 40, costPriceRial: 500 }),
    item('e', 'نخود', { stockQty: 0 }),
    item('s', 'حمل بار', { kind: 'service', stockQty: 0 }),
  ];
  const invoices = [
    invoice('f1', { lines: [line('a', 70, 700_000), line('b', 15, 150_000)] }),
    invoice('f2', { lines: [line('a', 10, 100_000), line('c', 5, 50_000)] }),
    // A quotation, a reversed invoice and a purchase are not sales.
    invoice('q1', { docKind: 'quote', lines: [line('d', 999, 9_990_000)] }),
    invoice('r1', { status: 'reversed', lines: [line('d', 999, 9_990_000)] }),
    invoice('p1', { type: 'purchase', lines: [line('d', 999, 9_990_000)] }),
  ];

  it('names the few goods that bring most of the sales, with the share of each to one decimal', () => {
    const seen = goodsInsight(products, invoices);
    expect(seen.hasSales).toBe(true);
    expect(seen.goods).toBe(5);
    expect(seen.makers).toEqual({
      rows: [{ id: 'a', name: 'برنج طارم', share: 80, revenueRial: 800_000, stockValueRial: 6_000 }],
      share: 80,
    });
  });

  it('counts the goods that sell little, and what they hold', () => {
    const seen = goodsInsight(products, invoices);
    expect(seen.tail.share).toBe(5);
    expect(seen.tail.rows).toEqual([{ id: 'c', name: 'چای سیاه', share: 5, revenueRial: 50_000, stockValueRial: 2_400 }]);
  });

  it('lists what sits in stock and was never sold, the dearest stock first; what is not in stock is left out', () => {
    const seen = goodsInsight(products, invoices);
    expect(seen.asleep).toEqual({ rows: [{ id: 'd', name: 'عدس قرمز', qty: 40, unit: 'کیسه', stockValueRial: 20_000 }], stockValueRial: 20_000 });
  });

  it('says nothing of sellers or sleepers before anything is sold', () => {
    const seen = goodsInsight(products, []);
    expect(seen).toMatchObject({ hasSales: false, makers: { rows: [], share: 0 }, tail: { rows: [], share: 0 }, asleep: { rows: [], stockValueRial: 0 } });
  });
});

describe('purchase prices that moved', () => {
  const products = [item('a', 'برنج طارم', { costPriceRial: 1_000_000 }), item('b', 'چای سیاه', { costPriceRial: 500_000 }), item('c', 'نخود', { costPriceRial: 200_000 })];
  const buy = (id: string, day: string, who: string, lines: unknown[]) => invoice(id, { type: 'purchase', issueDateIso: day, partyId: who, partyName: who, lines });

  it('compares the last purchase with the one before it, the biggest change first, and leaves out what did not change', () => {
    const moves = priceMoves(
      [
        buy('p1', '2027-01-01', 'تأمین الف', [line('a', 1, 1_000_000), line('b', 1, 500_000), line('c', 1, 200_000)]),
        buy('p2', '2027-01-05', 'تأمین ب', [line('a', 1, 1_250_000), line('b', 1, 450_000), line('c', 1, 200_000)]),
      ],
      products,
    );
    expect(moves).toEqual([
      { id: 'a', name: 'برنج طارم', supplier: 'تأمین ب', fromRial: 1_000_000, toRial: 1_250_000, percent: 25, dateIso: '2027-01-05' },
      { id: 'b', name: 'چای سیاه', supplier: 'تأمین ب', fromRial: 500_000, toRial: 450_000, percent: -10, dateIso: '2027-01-05' },
    ]);
  });

  it('has nothing to say of goods bought once at the price already recorded', () => {
    expect(priceMoves([buy('p1', '2027-01-01', 'تأمین الف', [line('a', 1, 1_000_000)])], products)).toEqual([]);
  });
});

describe('invoices that look like one entered twice', () => {
  it('pairs two of the same kind for the same party, day and amount, and leaves the rest alone', () => {
    const pairs = lookAlikeInvoices([
      invoice('f1', { grandTotalRial: 900_000 }),
      invoice('f2', { grandTotalRial: 900_000 }),
      invoice('f3', { grandTotalRial: 900_000, partyId: 'c2', partyName: 'مشتری دو' }),
      invoice('f4', { grandTotalRial: 900_000, issueDateIso: '2027-01-02' }),
      invoice('f5', { grandTotalRial: 900_000, type: 'purchase' }),
      invoice('f6', { grandTotalRial: 900_000, status: 'reversed' }),
      invoice('f7', { grandTotalRial: 900_000, status: 'converted' }),
    ]);
    expect(pairs).toEqual([{ id: 'f2', number: 'F2', like: 'F1', party: 'مشتری یک', kind: 'sale', amountRial: 900_000, dateIso: '2027-01-01' }]);
  });

  it('does not pair invoices worth nothing: empty drafts all look alike', () => {
    expect(lookAlikeInvoices([invoice('f1', {}), invoice('f2', {})])).toEqual([]);
  });
});
