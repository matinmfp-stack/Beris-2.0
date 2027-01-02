import { describe, expect, it } from 'vitest';
import type { InvoiceRecord } from '../../engine/types.ts';
import { dayLabel, filterCounts, goodsWords, groupByDay, inFilter, paymentWords, searchInvoices, stateWords } from '../invoiceList.ts';

const TODAY = '2027-01-01';
const line = (description: string) => ({ productId: description, description, qty: 1, unit: 'عدد', unitPriceRial: 10, discountRial: 0, grossRial: 10, netRial: 10 });
const inv = (over: Partial<InvoiceRecord> = {}): InvoiceRecord =>
  ({
    id: 'i', number: 'F-1', type: 'sale', docKind: 'invoice', status: 'confirmed', partyId: 'p', partyName: 'فروشگاه امید',
    issueDateIso: TODAY, dueDateIso: '2027-01-31', grandTotalRial: 10_000_000, paidTotalRial: 0, remainingCreditRial: 10_000_000, lines: [],
    ...over,
  }) as unknown as InvoiceRecord;

describe('what a row says about the money', () => {
  it('a paid invoice is settled and says nothing more', () => {
    expect(paymentWords(inv({ paidTotalRial: 10_000_000, remainingCreditRial: 0 }), TODAY)).toEqual({ words: 'تسویه شد', tone: 'settled' });
  });

  it('an unpaid one does not repeat its own total', () => {
    expect(paymentWords(inv(), TODAY)).toEqual({ words: 'پرداخت‌نشده، سررسید ۱۱ بهمن', tone: 'open' });
  });

  it('a partly paid one says what is left', () => {
    expect(paymentWords(inv({ paidTotalRial: 6_000_000, remainingCreditRial: 4_000_000 }), TODAY).words).toBe('مانده ۴۰۰٬۰۰۰، سررسید ۱۱ بهمن');
  });

  it('what a settlement paid later counts, not only what was paid on the day', () => {
    expect(paymentWords(inv({ openBalanceRial: 0 }), TODAY).tone).toBe('settled');
  });

  it('says how late it is, and today is not late', () => {
    expect(paymentWords(inv({ dueDateIso: '2026-12-20' }), TODAY)).toEqual({ words: 'پرداخت‌نشده، ۱۲ روز از سررسید گذشته', tone: 'late' });
    expect(paymentWords(inv({ dueDateIso: TODAY }), TODAY)).toEqual({ words: 'پرداخت‌نشده، سررسید امروز', tone: 'open' });
  });

  it('a document that is not posted owes nothing yet', () => {
    expect(paymentWords(inv({ status: 'draft' }), TODAY).words).toBe('');
    expect(paymentWords(inv({ status: 'reversed' }), TODAY).words).toBe('');
  });

  it('a return is never late', () => {
    expect(paymentWords(inv({ type: 'sale_return', dueDateIso: '2026-12-01' }), TODAY).tone).not.toBe('late');
  });
});

describe('what a row says about its state', () => {
  it('says nothing about a posted invoice, which is the usual case', () => {
    expect(stateWords(inv(), undefined)).toBeNull();
  });

  it('says who a draft waits for', () => {
    expect(stateWords(inv({ status: 'draft' }), undefined)).toEqual({ words: 'منتظر تأیید شما', tone: 'waiting' });
    expect(stateWords(inv({ status: 'draft' }), { i: { reasonFa: 'فقط مدیر', mayDiscard: true } })).toEqual({ words: 'منتظر تأیید همکار', tone: 'waiting' });
  });

  it('names a quotation, and a document that came back or was taken back', () => {
    expect(stateWords(inv({ status: 'draft', docKind: 'proforma' }), undefined)?.words).toBe('پیش‌فاکتور');
    expect(stateWords(inv({ status: 'draft', approval: { status: 'returned' } as never }), undefined)).toEqual({ words: 'برگشت برای اصلاح', tone: 'back' });
    expect(stateWords(inv({ status: 'rejected' }), undefined)).toEqual({ words: 'ردشده', tone: 'back' });
    expect(stateWords(inv({ status: 'reversed' }), undefined)).toEqual({ words: 'برگردان‌شده', tone: 'gone' });
  });
});

describe('the filters', () => {
  const list = [
    inv({ id: 'paid', paidTotalRial: 10_000_000, remainingCreditRial: 0 }),
    inv({ id: 'open' }),
    inv({ id: 'late', dueDateIso: '2026-12-20' }),
    inv({ id: 'draft', status: 'draft' }),
    inv({ id: 'back', status: 'draft', approval: { status: 'returned' } as never }),
    inv({ id: 'return', type: 'sale_return' }),
    inv({ id: 'gone', status: 'reversed' }),
  ];
  const ids = (filter: Parameters<typeof inFilter>[1]) => list.filter((i) => inFilter(i, filter, TODAY)).map((i) => i.id);

  it('an open invoice is a posted sale or purchase with money left; a late one is open and past its day', () => {
    expect(ids('open')).toEqual(['open', 'late']);
    expect(ids('late')).toEqual(['late']);
  });

  it('a draft that came back is not counted with those that wait', () => {
    expect(ids('waiting')).toEqual(['draft']);
    expect(ids('back')).toEqual(['back']);
    expect(ids('returns')).toEqual(['return']);
    expect(ids('gone')).toEqual(['gone']);
    expect(ids('all')).toHaveLength(7);
  });

  it('are counted in one pass', () => {
    expect(filterCounts(list, TODAY)).toEqual({ all: 7, open: 2, late: 1, waiting: 1, back: 1, returns: 1, gone: 1 });
  });
});

describe('finding an invoice', () => {
  const list = [
    inv({ id: 'a', number: 'F-1152', partyName: 'پخش سپیدار', lines: [line('برنج طارم ۱۰ کیلو'), line('روغن آفتابگردان')] as never }),
    inv({ id: 'b', number: 'F-1034', partyName: 'سوپرمارکت بوستان', lines: [line('چای کیسه‌ای')] as never }),
  ];
  const found = (query: string) => searchInvoices(list, query).map((i) => i.id);

  it('by a part of the name, however the letters were typed', () => {
    expect(found('سپيدار')).toEqual(['a']);
  });

  it('by its number, in either kind of digit', () => {
    expect(found('1034')).toEqual(['b']);
    expect(found('۱۱۵۲')).toEqual(['a']);
  });

  it('by goods on it', () => {
    expect(found('روغن')).toEqual(['a']);
  });

  it('every word has to be somewhere on it', () => {
    expect(found('سپیدار برنج')).toEqual(['a']);
    expect(found('سپیدار چای')).toEqual([]);
    expect(found('  ')).toEqual(['a', 'b']);
  });
});

describe('the days of the list', () => {
  it('are named the way a person says them', () => {
    expect(dayLabel(TODAY, TODAY)).toBe('امروز');
    expect(dayLabel('2026-12-31', TODAY)).toBe('دیروز');
    expect(dayLabel('2026-12-20', TODAY)).toBe('یکشنبه ۲۹ آذر');
    expect(dayLabel('2025-12-20', TODAY)).toBe('شنبه ۲۹ آذر ۱۴۰۴');
  });

  it('come newest first, each with what was sold on it', () => {
    const days = groupByDay(
      [
        inv({ id: 'old', issueDateIso: '2026-12-30' }),
        inv({ id: 'new', issueDateIso: TODAY, createdAt: '2027-01-01T08:00:00Z' }),
        inv({ id: 'newer', issueDateIso: TODAY, createdAt: '2027-01-01T09:00:00Z', grandTotalRial: 5_000_000 }),
        inv({ id: 'draft', issueDateIso: TODAY, status: 'draft', createdAt: '2027-01-01T07:00:00Z' }),
        inv({ id: 'return', issueDateIso: TODAY, type: 'sale_return', createdAt: '2027-01-01T06:00:00Z' }),
      ],
      TODAY
    );
    expect(days.map((d) => [d.label, d.invoices.map((i) => i.id)])).toEqual([
      ['امروز', ['newer', 'new', 'draft', 'return']],
      ['چهارشنبه ۹ دی', ['old']],
    ]);
    // A draft is not a sale yet and a return is not one at all.
    expect(days[0].postedCount).toBe(2);
    expect(days[0].postedTotalRial).toBe(15_000_000);
  });
});

describe('the goods of a row', () => {
  it('counts them first, so that a long name cut off at the end of the line does not take the count with it', () => {
    expect(goodsWords(inv({ lines: [line('برنج')] as never }))).toBe('برنج');
    expect(goodsWords(inv({ lines: [line('برنج'), line('روغن')] as never }))).toBe('برنج و روغن');
    expect(goodsWords(inv({ lines: [line('برنج'), line('روغن'), line('چای'), line('قند')] as never }))).toBe('۴ قلم: برنج، روغن و …');
    expect(goodsWords(inv())).toBe('بدون کالا');
  });
});
