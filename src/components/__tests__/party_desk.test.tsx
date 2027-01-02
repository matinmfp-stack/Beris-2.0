// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDaysIso, todayIsoDate } from '../../engine/jalali.ts';
import type { InvoiceRecord, Party, PartyBalanceSummary } from '../../engine/types.ts';
import { PartiesView } from '../PartiesView.tsx';

/** Wide enough for a card beside the rows, or a phone where a row opens the whole page. */
const wideScreen = (wide: boolean) => {
  window.matchMedia = ((query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

const party = (id: string, name: string, over: Partial<Party> = {}): Party =>
  ({ id, businessId: 'b', name, type: 'customer', phone: '', creditLimitRial: 0, organizationType: 'retail', createdAt: '2026-01-01', ...over }) as Party;

const balance = (partyId: string, netReceivableRial = 0, maxOverdueDays = 0, overdue = 0): PartyBalanceSummary =>
  ({
    partyId, partyName: '', partyType: 'customer', netReceivableRial, openChecksCount: 0, bouncedChecksCount: 0, maxOverdueDays,
    aging: { currentRial: Math.max(0, netReceivableRial) - overdue, days1To30Rial: overdue, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0 },
    riskScore: 0, riskLevel: 'کم', trace: { title: '', sourceType: 'journal', sourceIds: [], calculationSteps: [] },
  }) as unknown as PartyBalanceSummary;

const many = (count: number): Party[] =>
  Array.from({ length: count }, (_, index) => party(`c_${index + 1}`, `مشتری ${index + 1}`, { phone: `0912000${String(index + 1).padStart(4, '0')}` }));

/** A few people whose balances differ, and one supplier the business owes. */
const few = [
  party('c_negar', 'خواربار نگار', { phone: '09121112233', city: 'کاشان', customerGroup: 'retail' }),
  party('c_omid', 'سوپر امید', { phone: '09123334455', customerGroup: 'wholesale', nextFollowUpIso: '2020-01-01' }),
  party('c_sara', 'پخش سارا', { phone: '09125556677', customerGroup: 'wholesale' }),
  party('c_plain', 'مغازهٔ بی‌گروه'),
  party('s_alborz', 'پخش البرز', { type: 'supplier', phone: '02144556677' }),
];
const fewBalances = [
  balance('c_negar', 25_000_000),
  balance('c_omid', 80_000_000, 12, 30_000_000),
  balance('c_sara'),
  balance('c_plain'),
  balance('s_alborz', -40_000_000),
];

function show(parties: Party[], over: Record<string, unknown> = {}) {
  const props = {
    parties, invoices: [], checks: [], journalEntries: [], messages: [], paymentPromises: [], products: [], productSuppliers: [], partyActivities: [],
    partyBalances: parties.map((p) => balance(p.id)),
    searchQuery: '', onInspectTrace: vi.fn(), onOpenNewParty: vi.fn(), onOpenSettlement: vi.fn(), onSendMessage: vi.fn(),
    ...over,
  };
  render(<PartiesView {...(props as unknown as Parameters<typeof PartiesView>[0])} />);
  return props as typeof props & { onOpenNewParty: ReturnType<typeof vi.fn> };
}

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-party-row]')];
const names = () => rows().map((row) => row.querySelector('button[data-open]')?.textContent);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const search = (label: string, value: string) => fireEvent.change(screen.getByRole('searchbox', { name: label }), { target: { value } });
const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

describe('the list of customers as a desk', () => {
  it('draws forty, and the next forty when asked, without pages', () => {
    show(many(230));
    expect(rows()).toHaveLength(40);
    expect(screen.queryByRole('button', { name: 'بعدی' })).toBeNull();
    press('۴۰ مشتری دیگر');
    expect(rows()).toHaveLength(80);
    for (let step = 0; step < 3; step++) press('۴۰ مشتری دیگر');
    press('۳۰ مشتری دیگر');
    expect(rows()).toHaveLength(230);
    expect(screen.queryByRole('button', { name: /مشتری دیگر$/ })).toBeNull();
  });

  it('has a search of its own, by the name or by the number in any digits', () => {
    show(many(230));
    search('جست‌وجو در مشتریان', 'مشتری 22');
    expect(rows()).toHaveLength(11);
    expect(names()[0]).toBe('مشتری 22');
    expect(screen.getByRole('status').textContent).toBe('۱۱ مشتری');
    search('جست‌وجو در مشتریان', '۰۹۱۲۰۰۰۰۰۰۷');
    expect(names()).toEqual(['مشتری 7']);
  });

  it('says three things on a row: who, how to reach them, and who owes whom', () => {
    show(few, { partyBalances: fewBalances });
    const negar = rows().find((row) => row.textContent?.includes('خواربار نگار'))!;
    expect(negar.textContent).toContain('۰۹۱۲۱۱۱۲۲۳۳، کاشان');
    expect(negar.textContent).toContain('۲٬۵۰۰٬۰۰۰ تومان');
    expect(negar.textContent).toContain('بدهکار به شما');
    const omid = rows().find((row) => row.textContent?.includes('سوپر امید'))!;
    expect(omid.textContent).toContain('۱۲ روز از سررسید گذشته');
    const list = screen.getByRole('region', { name: 'فهرست مشتریان' });
    expect(list.textContent).not.toMatch(DOT_BESIDE_DIGIT);
    expect(list.textContent).not.toMatch(/ریسک/);
    // Nobody chose a group for the plain shop; the starting value of the server is not shown as one.
    expect(rows().find((row) => row.textContent?.includes('مغازهٔ بی‌گروه'))!.textContent).not.toContain('فروشگاه');
  });

  it('cuts the list down to who owes, who is late and who is to be followed up, the most pressing first', () => {
    show(few, { partyBalances: fewBalances });
    const chips = within(screen.getByRole('group', { name: 'صافی فهرست' }));
    expect(chips.getAllByRole('button').map((b) => b.textContent)).toEqual(['همه', 'بدهکار (۲)', 'سررسید گذشته (۱)', 'پیگیری امروز (۱)']);
    press('بدهکار (۲)');
    expect(names()).toEqual(['سوپر امید', 'خواربار نگار']);
    expect(screen.getByRole('status').textContent).toBe('۲ مشتری، جمع بدهی ۱۰٬۵۰۰٬۰۰۰ تومان');
    press('سررسید گذشته (۱)');
    expect(names()).toEqual(['سوپر امید']);
    expect(screen.getByRole('status').textContent).toBe('۱ مشتری، ۳٬۰۰۰٬۰۰۰ تومان از سررسید گذشته');
    press('همه');
    expect(rows()).toHaveLength(4);
  });

  it('offers the groups that are in the list and no other', () => {
    show(few, { partyBalances: fewBalances });
    const menu = screen.getByRole('combobox', { name: 'گروه' }) as HTMLSelectElement;
    expect([...menu.options].map((o) => o.textContent)).toEqual(['همهٔ گروه‌ها', 'عمده‌فروش (۲)', 'فروشگاه / خرد (۱)']);
    fireEvent.change(menu, { target: { value: 'wholesale' } });
    expect(names()).toEqual(['پخش سارا', 'سوپر امید']);
    cleanup();
    show([party('a', 'الف'), party('b', 'ب')]);
    expect(screen.queryByRole('combobox', { name: 'گروه' })).toBeNull();
  });

  it('walks the rows with the arrow keys, and the card beside follows', () => {
    wideScreen(true);
    show(few, { partyBalances: fewBalances });
    const first = rows()[0].querySelector<HTMLButtonElement>('button[data-open]')!;
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe(names()[1]);
    expect(rows()[1].getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(names()[1]);
  });

  it('walks the rows of a phone without leaving the list, and calls nobody chosen there', () => {
    wideScreen(false);
    show(few, { partyBalances: fewBalances });
    const first = rows()[0].querySelector<HTMLButtonElement>('button[data-open]')!;
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe(names()[1]);
    expect(screen.getByRole('region', { name: 'فهرست مشتریان' })).toBeTruthy();
    expect(document.querySelector('[aria-current]')).toBeNull();
  });
});

describe('customers and suppliers, each in a list of their own', () => {
  it('has two lists for one who has both, and the one who is both stands in each', () => {
    show([...few, party('both', 'بازرگانی دوطرفه', { type: 'both' })], { partyBalances: fewBalances });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('مشتریان و تأمین‌کنندگان');
    expect(within(screen.getByRole('group', { name: 'فهرست' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['مشتریان', 'تأمین‌کنندگان']);
    expect(names()).toContain('بازرگانی دوطرفه');
    press('تأمین‌کنندگان');
    expect(names()).toEqual(['بازرگانی دوطرفه', 'پخش البرز']);
    expect(screen.getByRole('searchbox', { name: 'جست‌وجو در تأمین‌کنندگان' })).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'صافی فهرست' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['همه', 'طلبکار (۱)']);
    press('طلبکار (۱)');
    expect(screen.getByRole('status').textContent).toBe('۱ تأمین‌کننده، جمع طلبشان از شما ۴٬۰۰۰٬۰۰۰ تومان');
  });

  it('shows one who deals with suppliers only their list and nothing to choose between', () => {
    show([party('s1', 'پخش البرز', { type: 'supplier' }), party('s2', 'بازرگانی آفتاب', { type: 'both' })], { mayAdd: { customer: false, supplier: true } });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('تأمین‌کنندگان');
    expect(screen.queryByRole('group', { name: 'فهرست' })).toBeNull();
    expect(names()).toEqual(['بازرگانی آفتاب', 'پخش البرز']);
    expect(screen.getByRole('button', { name: 'تأمین‌کنندهٔ تازه' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'مشتری تازه' })).toBeNull();
  });

  it('says where else a name is when it is not in this list', () => {
    wideScreen(true);
    show(few, { partyBalances: fewBalances });
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);
    search('جست‌وجو در مشتریان', 'البرز');
    expect(rows()).toHaveLength(0);
    expect(screen.getByText('مشتری‌ای با این نشانه پیدا نشد.')).toBeTruthy();
    // With nobody found, nobody is shown beside the empty list: the first of all would be somebody unasked for.
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    press('۱ تأمین‌کننده با این نشانه هست');
    expect(screen.getByRole('button', { name: 'تأمین‌کنندگان' }).getAttribute('aria-pressed')).toBe('true');
    expect(names()).toEqual(['پخش البرز']);
    expect((screen.getByRole('searchbox', { name: 'جست‌وجو در تأمین‌کنندگان' }) as HTMLInputElement).value).toBe('البرز');
  });

  it('offers to add the name that was not found, to one who may add', () => {
    const { onOpenNewParty } = show(few, { partyBalances: fewBalances, mayAdd: { customer: true, supplier: false } });
    search('جست‌وجو در مشتریان', 'لبنیات پگاه');
    press('افزودن «لبنیات پگاه» به مشتریان');
    expect(onOpenNewParty).toHaveBeenCalledWith('customer', 'لبنیات پگاه');
    // A number is not a name, and one who may not add is offered nothing.
    search('جست‌وجو در مشتریان', '0999');
    expect(screen.queryByRole('button', { name: /^افزودن/ })).toBeNull();
    cleanup();
    show(few, { partyBalances: fewBalances });
    search('جست‌وجو در مشتریان', 'لبنیات پگاه');
    expect(screen.queryByRole('button', { name: /^افزودن/ })).toBeNull();
  });

  it('shows a party opened from somewhere else, wherever it stands in the list', () => {
    const all = [...many(120), party('s_far', 'پخش دوردست', { type: 'supplier' })];
    wideScreen(true);
    show(all, { initialSelectedPartyId: 'c_120', onClearInitialParty: vi.fn() });
    // Their whole page first; the list waits behind it with them drawn and chosen, and the hand is back on their row.
    expect(screen.getByRole('heading', { level: 2, name: 'مشتری 120' })).toBeTruthy();
    press('بازگشت به فهرست');
    const chosen = rows().find((row) => row.getAttribute('aria-current') === 'true');
    expect(chosen?.textContent).toContain('مشتری 120');
    expect(document.activeElement?.textContent).toBe('مشتری 120');
    cleanup();
    show(all, { initialSelectedPartyId: 's_far', onClearInitialParty: vi.fn() });
    press('بازگشت به فهرست');
    expect(screen.getByRole('button', { name: 'تأمین‌کنندگان' }).getAttribute('aria-pressed')).toBe('true');
    expect(rows().find((row) => row.getAttribute('aria-current') === 'true')?.textContent).toContain('پخش دوردست');
  });
});

describe('the list of suppliers, and what the business is to pay them', () => {
  const inDays = (days: number) => addDaysIso(todayIsoDate(), days);
  /** A posted purchase with all of it still to be paid, falling due so many days from today. */
  const bought = (id: string, partyId: string, dueIn: number, openRial: number): InvoiceRecord =>
    ({
      id, businessId: 'b', number: id, type: 'purchase', status: 'confirmed', partyId, partyName: '', issueDateIso: inDays(dueIn - 30), dueDateIso: inDays(dueIn),
      grandTotalRial: openRial, openBalanceRial: openRial, remainingCreditRial: openRial, lines: [], createdBy: 'u', createdAt: `${inDays(dueIn - 30)}T08:00:00.000Z`,
    }) as unknown as InvoiceRecord;
  const suppliers = [
    party('s_late', 'پخش البرز', { type: 'supplier' }),
    party('s_later', 'پخش دماوند', { type: 'supplier' }),
    party('s_soon', 'پخش سهند', { type: 'supplier' }),
    party('s_far', 'پخش کارون', { type: 'supplier' }),
    party('s_even', 'پخش بینالود', { type: 'supplier' }),
  ];
  const owing = {
    partyBalances: [balance('s_late', -90_000_000), balance('s_later', -20_000_000), balance('s_soon', -30_000_000), balance('s_far', -70_000_000), balance('s_even')],
    invoices: [bought('P-1', 's_late', -12, 40_000_000), bought('P-2', 's_late', 4, 50_000_000), bought('P-3', 's_later', -46, 20_000_000), bought('P-4', 's_soon', 1, 30_000_000), bought('P-5', 's_far', 40, 70_000_000)],
  };
  const rowOf = (name: string) => rows().find((row) => row.textContent?.includes(name))!;
  const chips = () => within(screen.getByRole('group', { name: 'صافی فهرست' })).getAllByRole('button').map((button) => button.textContent);

  it('says in each row how late the business is, or the day it is to pay', () => {
    show(suppliers, owing);
    expect(rowOf('پخش البرز').textContent).toContain('۹٬۰۰۰٬۰۰۰ تومان');
    expect(within(rowOf('پخش البرز')).getByText('طلبکار از شما، ۱۲ روز از سررسید گذشته').className).toContain('status-danger');
    expect(within(rowOf('پخش دماوند')).getByText('طلبکار از شما، ۴۶ روز از سررسید گذشته')).toBeTruthy();
    const soon = within(rowOf('پخش سهند')).getByText('طلبکار از شما، سررسید فردا');
    expect(soon.className).not.toContain('status-danger');
    expect(within(rowOf('پخش کارون')).getByText(/^طلبکار از شما، سررسید [۰-۹]+ \S+( [۰-۹]+)?$/)).toBeTruthy();
    expect(rowOf('پخش بینالود').textContent).toContain('تسویه');
    for (const row of rows()) expect(row.textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('cuts the list down to whom the business is late with, and whom it is to pay within a week', () => {
    show(suppliers, owing);
    expect(chips()).toEqual(['همه', 'طلبکار (۴)', 'پرداخت دیرشده (۲)', 'سررسید تا ۷ روز دیگر (۲)']);
    press('پرداخت دیرشده (۲)');
    expect(names()).toEqual(['پخش دماوند', 'پخش البرز']);
    expect(screen.getByRole('status').textContent).toBe('۲ تأمین‌کننده، ۶٬۰۰۰٬۰۰۰ تومان از سررسید پرداخت گذشته');
    press('سررسید تا ۷ روز دیگر (۲)');
    expect(names()).toEqual(['پخش سهند', 'پخش البرز']);
    expect(screen.getByRole('status').textContent).toBe('۲ تأمین‌کننده، ۸٬۰۰۰٬۰۰۰ تومان تا ۷ روز دیگر سررسید می‌شود');
    expect(screen.getByRole('status').textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('says «at least» of the sum to somebody who is shown only some of the invoices', () => {
    // 90 is owed to «پخش البرز» and only the late 40 of it is in an invoice this person is shown.
    show(suppliers, { ...owing, invoices: owing.invoices.filter((inv) => inv.id !== 'P-2') });
    press('پرداخت دیرشده (۲)');
    expect(screen.getByRole('status').textContent).toBe('۲ تأمین‌کننده، دست‌کم ۶٬۰۰۰٬۰۰۰ تومان از سررسید پرداخت گذشته');
    press('سررسید تا ۷ روز دیگر (۱)');
    expect(screen.getByRole('status').textContent).toBe('۱ تأمین‌کننده، دست‌کم ۳٬۰۰۰٬۰۰۰ تومان تا ۷ روز دیگر سررسید می‌شود');
    press('طلبکار (۴)');
    expect(screen.getByRole('status').textContent).toBe('۴ تأمین‌کننده، جمع طلبشان از شما ۲۱٬۰۰۰٬۰۰۰ تومان');
  });

  it('offers neither where the business is late with nobody and pays nobody this week', () => {
    show(suppliers, { ...owing, invoices: [bought('P-5', 's_far', 40, 70_000_000)] });
    expect(chips()).toEqual(['همه', 'طلبکار (۴)']);
  });

  it('says none of it to somebody the balances are not shown to', () => {
    // The server sends no balance to one who does not see them, and the invoices alone tell nobody what is owed.
    show(suppliers, { ...owing, partyBalances: [] });
    expect(screen.queryByRole('group', { name: 'صافی فهرست' })).toBeNull();
    expect(document.body.textContent).not.toMatch(/طلبکار|سررسید|دیرشده/);
  });
});

describe('what stands around the list', () => {
  it('says quietly that some may be written twice, and shows them when asked', () => {
    show([party('p_1', 'فروشگاه امید', { phone: '09121112233' }), party('p_2', 'فروشگاه اميد'), party('p_3', 'نانوایی', { phone: '0912 111 2233' })], {
      onPreviewMerge: vi.fn(), onMergeDuplicate: vi.fn(),
    });
    const note = screen.getByRole('note', { name: 'شاید دو بار ثبت شده' });
    expect(note.textContent).toContain('شاید ۲ مورد دو بار ثبت شده باشد.');
    expect(document.body.textContent).not.toMatch(/پروندهٔ تکراری|هشدار هوشمند|نام مشابه در سیستم/);
    expect(screen.queryByText(/نام یکی است/)).toBeNull();
    fireEvent.click(within(note).getByRole('button', { name: 'دیدن' }));
    // The same name in two spellings of one letter, and the same number written two ways.
    expect(screen.getByText(/نام یکی است/)).toBeTruthy();
    expect(screen.getByText(/شماره یکی است/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'ادغام در یک پرونده' })).toHaveLength(2);
  });

  it('draws no such note for a list with nobody written twice', () => {
    show(few, { partyBalances: fewBalances, onPreviewMerge: vi.fn(), onMergeDuplicate: vi.fn() });
    expect(screen.queryByRole('note', { name: 'شاید دو بار ثبت شده' })).toBeNull();
    expect(screen.queryByText(/طرف‌حساب/)).toBeNull();
  });

  it('lets a phone go from a row to the party and back to the list, with the hand on the row it left', () => {
    wideScreen(false);
    show(few, { partyBalances: fewBalances });
    expect(screen.queryByRole('button', { name: 'بازگشت به فهرست' })).toBeNull();
    const name = names()[1];
    fireEvent.click(rows()[1]);
    expect(rows()).toHaveLength(0);
    press('بازگشت به فهرست');
    expect(screen.queryByRole('button', { name: 'بازگشت به فهرست' })).toBeNull();
    expect(document.activeElement?.textContent).toBe(name);
  });

  it('tells an empty list what it is, and offers the way to fill it', () => {
    const { onOpenNewParty } = show([], { mayAdd: { customer: true, supplier: true } });
    expect(screen.getByText('هنوز مشتری‌ای ثبت نشده است.')).toBeTruthy();
    press('تأمین‌کنندگان');
    expect(screen.getByText('هنوز تأمین‌کننده‌ای ثبت نشده است.')).toBeTruthy();
    press('تأمین‌کنندهٔ تازه');
    expect(onOpenNewParty).toHaveBeenCalledWith('supplier');
  });
});
