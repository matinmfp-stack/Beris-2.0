import { describe, expect, it } from 'vitest';
import { ageOpenBalance } from '../../engine/accounting.ts';
import type { InvoiceRecord, PartyBalanceSummary } from '../../engine/types.ts';
import { SOON_DAYS, dueDayWords, owedAge, owedByParty } from '../partyOwed.ts';

// ۲۰ خرداد ۱۴۰۵
const TODAY = '2026-06-10';

const owes = (partyId: string, netReceivableRial: number): PartyBalanceSummary =>
  ({ partyId, partyName: '', partyType: 'supplier', netReceivableRial, openChecksCount: 0, bouncedChecksCount: 0, maxOverdueDays: 0 }) as unknown as PartyBalanceSummary;

const bought = (id: string, dueDateIso: string, openRial: number, over: Partial<InvoiceRecord> = {}): InvoiceRecord =>
  ({
    id, businessId: 'b', number: id, type: 'purchase', status: 'confirmed', partyId: 's', partyName: 'پخش البرز', issueDateIso: '2026-03-25', dueDateIso,
    grandTotalRial: openRial, openBalanceRial: openRial, remainingCreditRial: openRial, lines: [], ...over,
  }) as unknown as InvoiceRecord;

describe('what the business owes one supplier, by the day it falls due', () => {
  it('puts the thirtieth, sixtieth and ninetieth day of a delay with the days before them', () => {
    const lateBy = (days: number) => {
      const due = new Date(Date.parse(`${TODAY}T00:00:00Z`) - days * 864e5).toISOString().slice(0, 10);
      return owedAge(owes('s', -10_000_000), [bought('P-1', due, 10_000_000)], TODAY)!.aging;
    };
    expect(lateBy(30)).toMatchObject({ days1To30Rial: 10_000_000, days31To60Rial: 0 });
    expect(lateBy(31)).toMatchObject({ days1To30Rial: 0, days31To60Rial: 10_000_000 });
    expect(lateBy(60)).toMatchObject({ days31To60Rial: 10_000_000, days61To90Rial: 0 });
    expect(lateBy(61)).toMatchObject({ days31To60Rial: 0, days61To90Rial: 10_000_000 });
    expect(lateBy(90)).toMatchObject({ days61To90Rial: 10_000_000, over90DaysRial: 0 });
    expect(lateBy(91)).toMatchObject({ days61To90Rial: 0, over90DaysRial: 10_000_000 });
  });

  it('is nothing for somebody the business does not owe', () => {
    const invoices = [bought('P-1', '2026-05-01', 10_000_000)];
    expect(owedAge(undefined, invoices, TODAY)).toBeNull();
    expect(owedAge(owes('s', 0), invoices, TODAY)).toBeNull();
    expect(owedAge(owes('s', 10_000_000), invoices, TODAY)).toBeNull();
  });

  it('says how much is late and since when, what falls due next, and what falls due in a week', () => {
    const invoices = [
      bought('P-1', '2026-04-01', 30_000_000), // 70 days late
      bought('P-2', '2026-05-31', 20_000_000), // 10 days late
      bought('P-3', '2026-06-10', 10_000_000), // today: not late yet
      bought('P-4', '2026-06-15', 40_000_000), // in 5 days
      bought('P-5', '2026-07-20', 50_000_000), // far
    ];
    expect(SOON_DAYS).toBe(7);
    expect(owedAge(owes('s', -150_000_000), invoices, TODAY)).toEqual({
      owedRial: 150_000_000,
      lateRial: 50_000_000,
      lateDays: 70,
      nextDueIso: '2026-06-10',
      nextDueRial: 10_000_000,
      soonRial: 50_000_000,
      undatedRial: 0,
      aging: { currentRial: 100_000_000, days1To30Rial: 20_000_000, days31To60Rial: 0, days61To90Rial: 30_000_000, over90DaysRial: 0 },
    });
  });

  it('adds up what falls due on one day, and counts the seventh day as soon but not the eighth', () => {
    const invoices = [bought('P-1', '2026-06-17', 10_000_000), bought('P-2', '2026-06-17', 5_000_000), bought('P-3', '2026-06-18', 70_000_000)];
    expect(owedAge(owes('s', -85_000_000), invoices, TODAY)).toMatchObject({ lateRial: 0, lateDays: 0, nextDueIso: '2026-06-17', nextDueRial: 15_000_000, soonRial: 15_000_000 });
  });

  it('takes what was paid on account off the oldest purchase first', () => {
    const invoices = [
      bought('P-old', '2026-04-15', 30_000_000, { issueDateIso: '2026-04-01' }),
      bought('P-new', '2026-06-20', 30_000_000, { issueDateIso: '2026-05-20' }),
    ];
    // 60 is open on paper and 40 is owed: the 20 paid without naming an invoice went to the older one.
    expect(owedAge(owes('s', -40_000_000), invoices, TODAY)).toMatchObject({ owedRial: 40_000_000, lateRial: 10_000_000, lateDays: 56, nextDueIso: '2026-06-20', nextDueRial: 30_000_000 });
    // With only 30 owed the older one is paid, and nothing is late.
    expect(owedAge(owes('s', -30_000_000), invoices, TODAY)).toMatchObject({ lateRial: 0, lateDays: 0, nextDueRial: 30_000_000 });
  });

  it('gives no day to what no purchase explains, never calls it late, and says how much that is', () => {
    // Somebody who is shown only some of the invoices, or a balance that started without one.
    expect(owedAge(owes('s', -50_000_000), [bought('P-1', '2026-06-30', 20_000_000)], TODAY)).toEqual({
      owedRial: 50_000_000, lateRial: 0, lateDays: 0, nextDueIso: '2026-06-30', nextDueRial: 20_000_000, soonRial: 0, undatedRial: 30_000_000,
      aging: { currentRial: 50_000_000, days1To30Rial: 0, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0 },
    });
    const bare = owedAge(owes('s', -50_000_000), [], TODAY)!;
    expect(bare.nextDueIso).toBeUndefined();
    expect(bare).toMatchObject({ owedRial: 50_000_000, lateRial: 0, nextDueRial: 0, soonRial: 0, undatedRial: 50_000_000 });
  });

  it('counts posted purchases that still have something to be paid, and nothing else', () => {
    const late = '2026-04-01';
    const invoices = [
      bought('sale', late, 10_000_000, { type: 'sale' }),
      bought('back', late, 10_000_000, { type: 'purchase_return' }),
      bought('draft', late, 10_000_000, { status: 'draft' }),
      bought('order', late, 10_000_000, { docKind: 'order' as never }),
      bought('paid', late, 0),
      bought('other', late, 10_000_000, { partyId: 'somebody-else' }),
    ];
    expect(owedAge(owes('s', -10_000_000), invoices, TODAY)).toMatchObject({ lateRial: 0, lateDays: 0, nextDueRial: 0 });
  });

  it('ages a debt of the business exactly as the engine ages what a customer owes', () => {
    const sets: Array<[number, InvoiceRecord[]]> = [
      [150_000_000, [bought('a', '2026-04-01', 30_000_000), bought('b', '2026-05-31', 20_000_000), bought('c', '2026-06-15', 100_000_000)]],
      [40_000_000, [bought('a', '2026-04-15', 30_000_000, { issueDateIso: '2026-04-01' }), bought('b', '2026-06-20', 30_000_000, { issueDateIso: '2026-05-20' })]],
      [90_000_000, [bought('a', '2026-01-05', 30_000_000, { issueDateIso: '2026-01-01' }), bought('b', '2026-03-01', 30_000_000, { issueDateIso: '2026-02-01' })]],
      [5_000_000, []],
    ];
    for (const [owed, invoices] of sets) {
      const engine = ageOpenBalance(owed, invoices.map((inv) => ({ ...inv })), TODAY);
      const ours = owedAge(owes('s', -owed), invoices, TODAY)!;
      expect(ours.aging).toEqual(engine.aging);
      expect(ours.lateDays).toBe(engine.maxOverdueDays);
    }
  });

  it('works it out for every supplier at once, and only for those the business owes', () => {
    const invoices = [bought('P-1', '2026-05-31', 20_000_000), bought('P-2', '2026-06-12', 5_000_000, { partyId: 't' }), bought('P-3', '2026-05-01', 9_000_000, { partyId: 'c' })];
    const map = owedByParty([owes('s', -20_000_000), owes('t', -5_000_000), owes('c', 9_000_000), owes('e', 0)], invoices, TODAY);
    expect([...map.keys()].sort()).toEqual(['s', 't']);
    expect(map.get('s')).toMatchObject({ lateRial: 20_000_000, lateDays: 10 });
    expect(map.get('t')).toMatchObject({ lateRial: 0, nextDueIso: '2026-06-12', soonRial: 5_000_000 });
  });
});

describe('a due day as a person says it', () => {
  it('says today and tomorrow by name, and any other day by its date', () => {
    expect(dueDayWords('2026-06-10', TODAY)).toBe('امروز');
    expect(dueDayWords('2026-06-11', TODAY)).toBe('فردا');
    expect(dueDayWords('2026-06-15', TODAY)).toBe('۲۵ خرداد');
  });
});
