import { describe, expect, it } from 'vitest';
import type { Party, PartyBalanceSummary } from '../../engine/types.ts';
import type { OwedAge } from '../partyOwed.ts';
import {
  PARTY_DESK_START,
  balanceWords,
  filterTotalRial,
  findParties,
  groupOfParty,
  groupsOfParties,
  inPartyFilter,
  likelyTwice,
  onSide,
  orderParties,
  partyCounts,
  partyDeskView,
  partyListName,
  partyRows,
  sidesToShow,
} from '../partyList.ts';

const TODAY = '2026-06-10';

const party = (id: string, name: string, over: Partial<Party> = {}): Party =>
  ({ id, businessId: 'b', name, type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01', ...over }) as Party;

const balance = (partyId: string, netReceivableRial: number, maxOverdueDays = 0, overdue = 0): PartyBalanceSummary =>
  ({
    partyId, partyName: '', partyType: 'customer', netReceivableRial, openChecksCount: 0, bouncedChecksCount: 0, maxOverdueDays,
    aging: { currentRial: Math.max(0, netReceivableRial) - overdue, days1To30Rial: overdue, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0 },
    riskScore: 0, riskLevel: 'کم', trace: {},
  }) as unknown as PartyBalanceSummary;

const balances = (...list: PartyBalanceSummary[]) => new Map(list.map((b) => [b.partyId, b]));

/** What the business owes somebody, by due day; see `partyOwed.ts`. */
const owed = (owedRial: number, over: Partial<OwedAge> = {}): OwedAge => ({
  owedRial, lateRial: 0, lateDays: 0, nextDueRial: 0, soonRial: 0, undatedRial: 0,
  aging: { currentRial: owedRial, days1To30Rial: 0, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0 },
  ...over,
});

describe('which list a party stands in', () => {
  it('puts one who is both in both lists', () => {
    expect(onSide(party('a', 'الف'), 'customer')).toBe(true);
    expect(onSide(party('a', 'الف'), 'supplier')).toBe(false);
    expect(onSide(party('a', 'الف', { type: 'supplier' }), 'customer')).toBe(false);
    expect(onSide(party('a', 'الف', { type: 'both' }), 'customer')).toBe(true);
    expect(onSide(party('a', 'الف', { type: 'both' }), 'supplier')).toBe(true);
  });

  it('draws only the lists a person has something in or may add to', () => {
    const suppliers = [party('s', 'پخش', { type: 'supplier' })];
    expect(sidesToShow(suppliers, { customer: false, supplier: true })).toEqual(['supplier']);
    expect(sidesToShow([party('c', 'مشتری')], { customer: true, supplier: false })).toEqual(['customer']);
    expect(sidesToShow([], { customer: true, supplier: true })).toEqual(['customer', 'supplier']);
    expect(sidesToShow([party('c', 'مشتری'), ...suppliers], undefined)).toEqual(['customer', 'supplier']);
    // One who is both opens no list by itself: a buyer is not given customers to look at.
    expect(sidesToShow([party('x', 'دوطرفه', { type: 'both' })], { customer: false, supplier: true })).toEqual(['supplier']);
    // Somebody with nothing at all is not told that the page is for one of the two.
    expect(sidesToShow([], undefined)).toEqual(['customer', 'supplier']);
    expect(partyListName(['supplier'])).toBe('تأمین‌کنندگان');
    expect(partyListName(['customer', 'supplier'])).toBe('مشتریان و تأمین‌کنندگان');
  });
});

describe('the group of a party', () => {
  it('is the one somebody chose, never the starting value of the server', () => {
    expect(groupOfParty(party('a', 'الف', { customerGroup: 'wholesale', organizationType: 'retail' }))).toBe('wholesale');
    expect(groupOfParty(party('a', 'الف', { organizationType: 'retail' }))).toBeNull();
    expect(groupOfParty(party('a', 'الف', { organizationType: 'hospital' }))).toBe('hospital');
    expect(groupOfParty(party('a', 'الف'))).toBeNull();
  });

  it('offers only the groups that are in the list, each with how many it has', () => {
    const list = [
      party('a', 'الف', { customerGroup: 'wholesale' }),
      party('b', 'ب', { customerGroup: 'wholesale' }),
      party('c', 'پ', { customerGroup: 'retail' }),
      party('d', 'ت'),
    ];
    expect(groupsOfParties(list)).toEqual([
      { id: 'wholesale', label: 'عمده‌فروش', count: 2 },
      { id: 'retail', label: 'فروشگاه / خرد', count: 1 },
    ]);
    expect(groupsOfParties([party('d', 'ت')])).toEqual([]);
  });
});

describe('finding a party by what a person remembers of it', () => {
  const list = [
    party('a', 'خواربار نگار', { phone: '09121112233', city: 'کاشان' }),
    party('b', 'سوپر نگارستان', { phone: '021-8800 1122', contactPerson: 'آقای صالحی' }),
    party('c', 'پخش البرز', { phone: '09350000000', secondaryPhone: '02633445566' }),
    party('d', 'نگار پخش', { phone: '09190000000' }),
  ];
  const found = (typed: string) => findParties(list, typed).map((p) => p.id);

  it('finds by a part of the name, and the name that starts with it comes first', () => {
    expect(found('نگار')).toEqual(['d', 'a', 'b']);
    expect(found('پخش')).toEqual(['c', 'd']);
    expect(found('سوپر')).toEqual(['b']);
    expect(found('')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('finds by the number however it is typed', () => {
    expect(found('۰۹۱۲۱۱۱')).toEqual(['a']);
    expect(found('8800 11')).toEqual(['b']);
    expect(found('۰۲۶۳۳۴')).toEqual(['c']);
    // The end of a name and the start of a number are not one word.
    expect(findParties([party('x', 'مغازه 2', { phone: '09120000000' })], '209')).toEqual([]);
  });

  it('finds by the city and by the one they talk to', () => {
    expect(found('كاشان')).toEqual(['a']);
    expect(found('صالحی')).toEqual(['b']);
    expect(found('تبریز')).toEqual([]);
  });
});

describe('cutting the list down to the work of the day', () => {
  const list = [
    party('owes', 'بدهکار', { nextFollowUpIso: '2026-06-10' }),
    party('late', 'دیرکرد', { nextFollowUpIso: '2026-06-20' }),
    party('owed', 'طلبکار', { nextFollowUpIso: '2026-06-01T08:00:00.000Z' }),
    party('even', 'تسویه'),
    party('unknown', 'ندیده'),
  ];
  const rows = partyRows(list, balances(balance('owes', 5_000_000), balance('late', 80_000_000, 12, 30_000_000), balance('owed', -20_000_000), balance('even', 0)), TODAY);
  const ids = (filter: Parameters<typeof inPartyFilter>[1]) => rows.filter((row) => inPartyFilter(row, filter)).map((row) => row.party.id);

  it('knows who owes, who is past the due day, who is owed and who is to be followed up today', () => {
    expect(ids('all')).toEqual(['owes', 'late', 'owed', 'even', 'unknown']);
    expect(ids('owes')).toEqual(['owes', 'late']);
    expect(ids('late')).toEqual(['late']);
    expect(ids('owed')).toEqual(['owed']);
    // The day itself and any day before it; a day still to come is not today's work.
    expect(ids('due')).toEqual(['owes', 'owed']);
  });

  it('calls nobody late who owes nothing, whatever day an old invoice fell due', () => {
    const paid = partyRows([party('paid', 'پرداخته'), party('ahead', 'بستانکار')], balances(balance('paid', 0, 40), balance('ahead', -3_000_000, 40)), TODAY);
    expect(paid.filter((row) => inPartyFilter(row, 'late'))).toEqual([]);
    expect(partyCounts(paid).late).toBe(0);
  });

  it('counts each of them for the buttons', () => {
    expect(partyCounts(rows)).toEqual({ owes: 2, late: 1, due: 2, owed: 1, owedLate: 0, owedSoon: 0 });
  });

  it('adds up what a filter shows, and says nothing when a balance is not known', () => {
    const owing = rows.filter((row) => inPartyFilter(row, 'owes'));
    expect(filterTotalRial(owing, 'owes')).toBe(85_000_000);
    expect(filterTotalRial(rows.filter((row) => inPartyFilter(row, 'late')), 'late')).toBe(30_000_000);
    expect(filterTotalRial(rows.filter((row) => inPartyFilter(row, 'owed')), 'owed')).toBe(20_000_000);
    expect(filterTotalRial(rows, 'all')).toBeNull();
    expect(filterTotalRial(rows, 'due')).toBeNull();
  });

  it('puts the biggest debt first, the longest delay first and the earliest follow-up first', () => {
    const order = (filter: Parameters<typeof orderParties>[1]) => orderParties(rows.filter((row) => inPartyFilter(row, filter)), filter).map((row) => row.party.id);
    expect(order('owes')).toEqual(['late', 'owes']);
    expect(order('due')).toEqual(['owed', 'owes']);
    // With no filter the list is in the order of the alphabet, which a person can predict.
    expect(order('all')).toEqual(['owes', 'even', 'late', 'owed', 'unknown']);
  });

  it('counts in names as a person does', () => {
    const shops = partyRows([party('a', 'مغازه 10'), party('b', 'مغازه 2')], new Map(), TODAY);
    expect(orderParties(shops, 'all').map((row) => row.party.id)).toEqual(['b', 'a']);
  });

  it('keeps what was searched in the order it was found', () => {
    const searched = partyRows([party('b', 'نگارستان'), party('a', 'الف نگار')], new Map(), TODAY);
    expect(orderParties(searched, 'all', true).map((row) => row.party.id)).toEqual(['b', 'a']);
  });
});

describe('suppliers the business is late with, or is to pay within a week', () => {
  const suppliers = [
    party('late', 'پخش البرز', { type: 'supplier' }),
    party('later', 'پخش دماوند', { type: 'supplier' }),
    party('soon', 'پخش سهند', { type: 'supplier' }),
    party('sooner', 'پخش تفتان', { type: 'supplier' }),
    party('far', 'پخش کارون', { type: 'supplier' }),
    party('even', 'پخش بینالود', { type: 'supplier' }),
  ];
  const what = new Map<string, OwedAge>([
    ['late', owed(90_000_000, { lateRial: 40_000_000, lateDays: 12, nextDueIso: '2026-06-14', nextDueRial: 50_000_000, soonRial: 50_000_000 })],
    ['later', owed(20_000_000, { lateRial: 20_000_000, lateDays: 46 })],
    ['soon', owed(30_000_000, { nextDueIso: '2026-06-16', nextDueRial: 10_000_000, soonRial: 10_000_000 })],
    ['sooner', owed(8_000_000, { nextDueIso: '2026-06-11', nextDueRial: 8_000_000, soonRial: 8_000_000 })],
    ['far', owed(70_000_000, { nextDueIso: '2026-08-01', nextDueRial: 70_000_000 })],
  ]);
  const rows = partyRows(
    suppliers,
    balances(balance('late', -90_000_000), balance('later', -20_000_000), balance('soon', -30_000_000), balance('sooner', -8_000_000), balance('far', -70_000_000), balance('even', 0)),
    TODAY,
    what
  );
  const ids = (filter: Parameters<typeof inPartyFilter>[1]) => orderParties(rows.filter((row) => inPartyFilter(row, filter)), filter).map((row) => row.party.id);

  it('keeps what is owed to each with its row', () => {
    expect(rows.find((row) => row.party.id === 'late')?.owed).toBe(what.get('late'));
    expect(rows.find((row) => row.party.id === 'even')?.owed).toBeUndefined();
  });

  it('finds them, the longest delay first and the nearest day first', () => {
    expect(ids('owedLate')).toEqual(['later', 'late']);
    expect(ids('owedSoon')).toEqual(['sooner', 'late', 'soon']);
    // Being late with a supplier is not the supplier being late.
    expect(ids('late')).toEqual([]);
    expect(partyCounts(rows)).toEqual({ owes: 0, late: 0, due: 0, owed: 5, owedLate: 2, owedSoon: 3 });
  });

  it('adds up only the part that is late, or the part that falls due in the week', () => {
    expect(filterTotalRial(rows.filter((row) => inPartyFilter(row, 'owedLate')), 'owedLate')).toBe(60_000_000);
    expect(filterTotalRial(rows.filter((row) => inPartyFilter(row, 'owedSoon')), 'owedSoon')).toBe(68_000_000);
  });

  it('calls the sum «at least» when a part of what is owed to somebody has no day', () => {
    const view = (filter: Parameters<typeof inPartyFilter>[1], extra: Array<[string, OwedAge]> = []) =>
      partyDeskView({
        parties: suppliers,
        balances: balances(balance('late', -90_000_000), balance('later', -20_000_000), balance('soon', -30_000_000), balance('sooner', -8_000_000), balance('far', -70_000_000), balance('even', 0)),
        todayIso: TODAY, side: 'supplier', state: { ...PARTY_DESK_START, filter }, searchQuery: '', owed: new Map([...what, ...extra]),
      });
    expect(view('owedLate').totalAtLeast).toBe(false);
    expect(view('owedSoon').totalAtLeast).toBe(false);
    // 30 of what is owed to «far» is in no invoice given: it may be late, or fall due this week, and nobody here knows.
    const partly: Array<[string, OwedAge]> = [['far', owed(70_000_000, { nextDueIso: '2026-08-01', nextDueRial: 40_000_000, undatedRial: 30_000_000 })]];
    expect(view('owedLate', partly).totalAtLeast).toBe(true);
    expect(view('owedSoon', partly).totalAtLeast).toBe(true);
    // All that is owed is all that is owed, whatever its day.
    expect(view('owed', partly).totalAtLeast).toBe(false);
    expect(view('all', partly).totalAtLeast).toBe(false);
  });

  it('knows nothing of it where nobody worked it out', () => {
    const bare = partyRows(suppliers, balances(balance('late', -90_000_000)), TODAY);
    expect(bare.filter((row) => inPartyFilter(row, 'owedLate') || inPartyFilter(row, 'owedSoon'))).toEqual([]);
  });

  it('says in the row how late the business is, or the day it is to pay', () => {
    expect(balanceWords(balance('late', -90_000_000), what.get('late'), TODAY)).toEqual({ rial: 90_000_000, words: 'طلبکار از شما، ۱۲ روز از سررسید گذشته', tone: 'late' });
    expect(balanceWords(balance('soon', -30_000_000), what.get('soon'), TODAY)).toEqual({ rial: 30_000_000, words: 'طلبکار از شما، سررسید ۲۶ خرداد', tone: 'owed' });
    expect(balanceWords(balance('sooner', -8_000_000), what.get('sooner'), TODAY)).toEqual({ rial: 8_000_000, words: 'طلبکار از شما، سررسید فردا', tone: 'owed' });
    // Nothing waits for a day: only who owes whom.
    expect(balanceWords(balance('x', -5_000_000), owed(5_000_000), TODAY)).toEqual({ rial: 5_000_000, words: 'طلبکار از شما', tone: 'owed' });
    // What a customer owes is said as before, whatever is passed along.
    expect(balanceWords(balance('a', 25_000_000, 12), what.get('late'), TODAY)).toEqual({ rial: 25_000_000, words: '۱۲ روز از سررسید گذشته', tone: 'late' });
  });
});

describe('the balance of a party in words', () => {
  it('says who owes whom, and the delay when there is one', () => {
    expect(balanceWords(balance('a', 25_000_000))).toEqual({ rial: 25_000_000, words: 'بدهکار به شما', tone: 'owes' });
    expect(balanceWords(balance('a', 25_000_000, 12))).toEqual({ rial: 25_000_000, words: '۱۲ روز از سررسید گذشته', tone: 'late' });
    expect(balanceWords(balance('a', -4_000_000))).toEqual({ rial: 4_000_000, words: 'طلبکار از شما', tone: 'owed' });
    expect(balanceWords(balance('a', 0))).toEqual({ rial: 0, words: 'تسویه', tone: 'even' });
  });

  it('says nothing of a balance that is not this person\'s to see', () => {
    expect(balanceWords(undefined)).toBeNull();
  });
});

describe('two that may be one', () => {
  it('leaves out a name inside another when their numbers tell them apart, and puts the surest first', () => {
    const list = [
      party('a', 'پخش البرز', { phone: '09121111111' }),
      // Another number: a second branch, not the same one written twice.
      party('b', 'پخش البرز جنوب', { phone: '09122222222' }),
      party('c', 'خواربار نگار'),
      // One of the two has no number, so nothing tells them apart.
      party('d', 'خواربار نگار شعبه دو', { phone: '09123333333' }),
      party('e', 'سوپر مهر', { phone: '09124444444' }),
      party('f', 'مغازهٔ آقای مهری', { phone: '۰۹۱۲۴۴۴۴۴۴۴' }),
      party('g', 'لبنیات پگاه', { phone: '09125555555' }),
      party('h', 'لبنیات  پگاه', { phone: '09126666666' }),
    ];
    expect(likelyTwice(list).map((m) => [m.primaryPartyId, m.duplicatePartyId, m.why])).toEqual([
      ['e', 'f', 'شماره یکی است'],
      ['g', 'h', 'نام یکی است'],
      ['c', 'd', 'نام شبیه است'],
    ]);
    expect(likelyTwice([])).toEqual([]);
  });
});
