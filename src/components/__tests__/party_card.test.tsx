// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDaysIso, todayIsoDate } from '../../engine/jalali.ts';
import type { InvoiceRecord, Party, PartyBalanceSummary } from '../../engine/types.ts';
import { PartiesView } from '../PartiesView.tsx';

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
    riskScore: 70, riskLevel: 'زیاد', trace: { title: '', label: 'مانده', sourceType: 'journal', sourceIds: [], calculationSteps: [] },
  }) as unknown as PartyBalanceSummary;

const invoice = (id: string, over: Partial<InvoiceRecord> = {}): InvoiceRecord =>
  ({
    id, businessId: 'b', number: id, type: 'sale', status: 'confirmed', partyId: 'c_omid', partyName: 'سوپر امید', issueDateIso: '2026-01-05', dueDateIso: '2026-02-05',
    grandTotalRial: 12_000_000, remainingCreditRial: 0, lines: [], createdBy: 'u', createdAt: '2026-01-05T08:00:00.000Z', ...over,
  }) as unknown as InvoiceRecord;

const people = [
  party('c_negar', 'خواربار نگار', { phone: '09121112233', city: 'کاشان' }),
  party('c_omid', 'سوپر امید', {
    phone: '09123334455', secondaryPhone: '03155443322', contactPerson: 'آقای امیدی', city: 'قم', customerGroup: 'wholesale' as never,
    creditLimitRial: 500_000_000, assignedSalespersonId: 'u_me', nextFollowUpIso: '2026-01-20', followUpNote: 'قرار شد نیمی را بدهد',
  }),
  party('s_alborz', 'پخش البرز', { type: 'supplier', phone: '02144556677' }),
];
/** What the server sends a buyer or a keeper: no customer. */
const suppliers = people.filter((p) => p.type === 'supplier');
const balances = [balance('c_negar', 0), balance('c_omid', 80_000_000, 12, 30_000_000), balance('s_alborz', -40_000_000)];
const invoices = [
  invoice('F-1', { issueDateIso: '2026-01-02', remainingCreditRial: 5_000_000 }),
  invoice('F-2', { issueDateIso: '2026-01-04' }),
  invoice('F-3', { issueDateIso: '2026-01-06', remainingCreditRial: 12_000_000 }),
  invoice('F-4', { issueDateIso: '2026-01-08', status: 'draft' }),
];

const OWNER = { userId: 'u_owner', businessId: 'b', active: true, isOwnerOrAdmin: true, effectiveRoleId: 'admin', activeRoles: ['admin'], permissions: [], scopes: {} };
const SELLER = { ...OWNER, userId: 'u_me', isOwnerOrAdmin: false, effectiveRoleId: 'sales', activeRoles: ['sales'], permissions: ['sales.customer.manage'] };
const BUYER = { ...OWNER, userId: 'u_buy', isOwnerOrAdmin: false, effectiveRoleId: 'buyer', activeRoles: ['buyer'] };
const KEEPER = { ...OWNER, userId: 'u_keep', isOwnerOrAdmin: false, effectiveRoleId: 'warehouse', activeRoles: ['warehouse'] };

function show(over: Record<string, unknown> = {}) {
  const props = {
    parties: people, invoices, checks: [], journalEntries: [], messages: [], paymentPromises: [], products: [], productSuppliers: [], partyActivities: [],
    partyBalances: balances, authContext: OWNER,
    searchQuery: '', onInspectTrace: vi.fn(), onOpenNewParty: vi.fn(), onOpenSettlement: vi.fn(), onSendMessage: vi.fn(), onEditParty: vi.fn(),
    ...over,
  };
  render(<PartiesView {...(props as unknown as Parameters<typeof PartiesView>[0])} />);
  return props as typeof props & { onOpenSettlement: ReturnType<typeof vi.fn>; onEditParty: ReturnType<typeof vi.fn> };
}

const card = (name = 'برگهٔ مشتری') => screen.getByRole('region', { name });
const row = (name: string) => screen.getByRole('button', { name });
const buttonsOf = (region: HTMLElement) => within(region).getAllByRole('button').map((b) => b.textContent);
const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

describe('the card beside the rows', () => {
  it('says who the one chosen is, how to reach them and who owes whom, and nothing in the words of a machine', () => {
    wideScreen(true);
    show();
    fireEvent.click(row('سوپر امید'));
    const sheet = card();
    expect(within(sheet).getByRole('heading', { level: 2, name: 'سوپر امید' })).toBeTruthy();
    expect(within(sheet).getByText('مشتری، عمده‌فروش')).toBeTruthy();
    // A number on a phone is a call away.
    expect(within(sheet).getByRole('link', { name: '۰۹۱۲۳۳۳۴۴۵۵' }).getAttribute('href')).toBe('tel:09123334455');
    expect(within(sheet).getByRole('link', { name: '۰۳۱۵۵۴۴۳۳۲۲' }).getAttribute('href')).toBe('tel:03155443322');
    expect(sheet.textContent).toContain('آقای امیدی');
    expect(sheet.textContent).toContain('قم');
    expect(sheet.textContent).toContain('۸٬۰۰۰٬۰۰۰ تومان');
    expect(sheet.textContent).toContain('بدهکار به شما');
    expect(within(sheet).getByText('۳٬۰۰۰٬۰۰۰ تومان از سررسید گذشته، قدیمی‌ترین ۱۲ روز')).toBeTruthy();
    expect(within(sheet).getByText('سقف نسیه ۵۰٬۰۰۰٬۰۰۰ تومان، ۴۲٬۰۰۰٬۰۰۰ تومان آن مانده')).toBeTruthy();
    expect(sheet.textContent).toContain('قرار شد نیمی را بدهد');
    expect(sheet.textContent).not.toMatch(/ریسک|منبع|پرونده|تعاملات|LTV|Aging|جزئیات بیشتر/);
    expect(sheet.textContent).not.toMatch(DOT_BESIDE_DIGIT);
    expect(sheet.textContent).not.toMatch(/[A-Za-z]{3,}/);
  });

  it('says the trade with them and shows the newest three documents', () => {
    wideScreen(true);
    show();
    fireEvent.click(row('سوپر امید'));
    const sheet = card();
    expect(within(sheet).getByText(/^آخرین فروش به او:/)).toBeTruthy();
    expect(within(sheet).getByText('۲ فاکتور تسویه‌نشده')).toBeTruthy();
    const shown = [...sheet.querySelectorAll('[data-doc]')].map((el) => el.getAttribute('data-doc'));
    expect(shown).toEqual(['F-4', 'F-3', 'F-2']);
    // The fourth is a tap away, on the whole page.
    expect(within(sheet).getByText('۴ سند دارد؛ بقیه در «همهٔ جزئیات».')).toBeTruthy();
  });

  it('draws no empty box for one with no trade, no limit and no follow-up', () => {
    wideScreen(true);
    show();
    fireEvent.click(row('خواربار نگار'));
    const sheet = card();
    expect(sheet.textContent).toContain('تسویه');
    expect(sheet.textContent).not.toMatch(/آخرین فروش|سقف نسیه|پیگیری|سند دارد/);
    expect(sheet.querySelectorAll('[data-doc]')).toHaveLength(0);
  });

  it('calls a supplier a supplier and offers to pay what the business owes', () => {
    wideScreen(true);
    const props = show();
    fireEvent.click(screen.getByRole('button', { name: 'تأمین‌کنندگان' }));
    const sheet = card('برگهٔ تأمین‌کننده');
    expect(within(sheet).getByText('تأمین‌کننده')).toBeTruthy();
    expect(sheet.textContent).toContain('۴٬۰۰۰٬۰۰۰ تومان');
    expect(sheet.textContent).toContain('طلبکار از شما');
    fireEvent.click(within(sheet).getByRole('button', { name: 'پرداخت وجه' }));
    expect(props.onOpenSettlement).toHaveBeenCalledWith('s_alborz');
  });

  it('says on the card of a supplier how much the business is late with, and the day the rest falls due', () => {
    wideScreen(true);
    const inDays = (days: number) => addDaysIso(todayIsoDate(), days);
    const bought = (id: string, dueIn: number, openRial: number) =>
      invoice(id, { type: 'purchase', partyId: 's_alborz', partyName: 'پخش البرز', issueDateIso: inDays(dueIn - 30), dueDateIso: inDays(dueIn), grandTotalRial: openRial, remainingCreditRial: openRial });
    show({ parties: suppliers, authContext: BUYER, invoices: [bought('P-1', -46, 10_000_000), bought('P-2', 1, 30_000_000)] });
    const sheet = card('برگهٔ تأمین‌کننده');
    expect(sheet.textContent).toContain('۴٬۰۰۰٬۰۰۰ تومان');
    expect(within(sheet).getByText('۱٬۰۰۰٬۰۰۰ تومان از سررسید گذشته، قدیمی‌ترین ۴۶ روز').className).toContain('status-danger');
    expect(within(sheet).getByText('سررسید بعدی فردا، ۳٬۰۰۰٬۰۰۰ تومان')).toBeTruthy();
    expect(sheet.textContent).not.toContain('معلوم نیست');
    cleanup();

    // Shown only the late invoice: the rest is not passed over in silence, which would read as «not yet due».
    show({ parties: suppliers, authContext: BUYER, invoices: [bought('P-1', -46, 10_000_000)] });
    expect(within(card('برگهٔ تأمین‌کننده')).getByText('سررسید ۳٬۰۰۰٬۰۰۰ تومان آن معلوم نیست').className).not.toContain('status-danger');
    cleanup();

    // One the balance is not shown to is told neither.
    show({ parties: suppliers, authContext: KEEPER, partyBalances: [], invoices: [bought('P-1', -46, 10_000_000)] });
    expect(card('برگهٔ تأمین‌کننده').textContent).not.toMatch(/سررسید|طلبکار/);
  });

  it('offers each person what the server takes from them, and nobody a form that would be refused', () => {
    wideScreen(true);
    const props = show();
    fireEvent.click(row('سوپر امید'));
    expect(buttonsOf(card())).toEqual(['دریافت وجه', 'ویرایش', 'همهٔ جزئیات']);
    fireEvent.click(within(card()).getByRole('button', { name: 'دریافت وجه' }));
    expect(props.onOpenSettlement).toHaveBeenCalledWith('c_omid');
    fireEvent.click(within(card()).getByRole('button', { name: 'ویرایش' }));
    expect(props.onEditParty).toHaveBeenCalledWith(expect.objectContaining({ id: 'c_omid' }));
    cleanup();

    // A seller takes no money; they edit the customer that is theirs and no other.
    show({ authContext: SELLER });
    fireEvent.click(row('سوپر امید'));
    expect(buttonsOf(card())).toEqual(['ویرایش', 'همهٔ جزئیات']);
    fireEvent.click(row('خواربار نگار'));
    expect(buttonsOf(card())).toEqual(['همهٔ جزئیات']);
    cleanup();

    show({ authContext: BUYER, parties: suppliers });
    expect(buttonsOf(card('برگهٔ تأمین‌کننده'))).toEqual(['ویرایش', 'همهٔ جزئیات']);
    cleanup();

    show({ authContext: KEEPER, parties: suppliers });
    expect(buttonsOf(card('برگهٔ تأمین‌کننده'))).toEqual(['همهٔ جزئیات']);
    cleanup();

    // When it is not known who is asking, nothing that writes is offered.
    show({ authContext: undefined });
    expect(buttonsOf(card())).toEqual(['همهٔ جزئیات']);
  });

  it('says that the balance is not shown to this person instead of a number', () => {
    wideScreen(true);
    // The server works the balances out for those it shows them to, and sends this person none.
    const bought = [invoice('B-1', { type: 'purchase', partyId: 's_alborz', issueDateIso: '2026-01-03', dueDateIso: '2026-01-04', remainingCreditRial: 12_000_000 })];
    show({ authContext: KEEPER, parties: suppliers, partyBalances: [], invoices: bought });
    const sheet = card('برگهٔ تأمین‌کننده');
    expect(sheet.textContent).toContain('مانده برای نقش شما نمایش داده نمی‌شود');
    expect(sheet.textContent).not.toContain('تومان');
    // What was bought and when is theirs to see; what is still owed for it is the balance by another name.
    expect(within(sheet).getByText(/^آخرین خرید از او:/)).toBeTruthy();
    expect(sheet.querySelectorAll('[data-doc]')).toHaveLength(1);
    expect(sheet.textContent).not.toMatch(/تسویه‌نشده|پرداخت‌نشده|سررسید|مانده ۱/);
  });
});

describe('the whole page of one party', () => {
  it('opens from the card, takes the place of the list, and comes back to the list as it was', () => {
    wideScreen(true);
    show();
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجو در مشتریان' }), { target: { value: 'امید' } });
    fireEvent.click(within(card()).getByRole('button', { name: 'همهٔ جزئیات' }));
    expect(screen.queryByRole('region', { name: 'برگهٔ مشتری' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'فهرست مشتریان' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'سوپر امید' })).toBeTruthy();
    // What the card could not hold is here.
    expect(screen.getByRole('region', { name: 'فاکتورها' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فهرست' }));
    expect((screen.getByRole('searchbox', { name: 'جست‌وجو در مشتریان' }) as HTMLInputElement).value).toBe('امید');
    expect(document.querySelector('[data-party-row][aria-current="true"]')?.textContent).toContain('سوپر امید');
  });

  it('is what a row opens on a narrow screen, where nothing stands beside the rows', () => {
    wideScreen(false);
    show();
    expect(screen.queryByRole('region', { name: 'برگهٔ مشتری' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    fireEvent.click(row('سوپر امید'));
    expect(screen.getByRole('heading', { level: 2, name: 'سوپر امید' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'فهرست مشتریان' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فهرست' }));
    expect(screen.getByRole('region', { name: 'فهرست مشتریان' })).toBeTruthy();
  });

  it('heads the page in the same words as the card, with the same buttons for the same person', () => {
    wideScreen(false);
    const props = show();
    fireEvent.click(row('سوپر امید'));
    const head = screen.getByRole('region', { name: 'سوپر امید' });
    expect(within(head).getByText('مشتری، عمده‌فروش')).toBeTruthy();
    expect(within(head).getByRole('link', { name: '۰۹۱۲۳۳۳۴۴۵۵' })).toBeTruthy();
    expect(within(head).getByText('۳٬۰۰۰٬۰۰۰ تومان از سررسید گذشته، قدیمی‌ترین ۱۲ روز')).toBeTruthy();
    expect(head.textContent).not.toMatch(/ریسک|ویرایش پرونده|ثبت دریافت \/ پرداخت/);
    expect(head.textContent).not.toMatch(DOT_BESIDE_DIGIT);
    expect(within(head).getAllByRole('button').map((b) => b.textContent)).toEqual(['دریافت وجه', 'ویرایش', 'این مبلغ از کجاست؟']);
    fireEvent.click(within(head).getByRole('button', { name: 'ویرایش' }));
    expect(props.onEditParty).toHaveBeenCalledWith(expect.objectContaining({ id: 'c_omid' }));
    cleanup();

    show({ authContext: KEEPER, parties: suppliers });
    fireEvent.click(row('پخش البرز'));
    expect(within(screen.getByRole('region', { name: 'پخش البرز' })).queryByRole('button', { name: /ویرایش|وجه|دریافت/ })).toBeNull();
  });

  it('is where somebody asked for from elsewhere lands, and the list behind it has them chosen', () => {
    wideScreen(true);
    show({ initialSelectedPartyId: 's_alborz', onClearInitialParty: vi.fn() });
    expect(screen.getByRole('heading', { level: 2, name: 'پخش البرز' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فهرست' }));
    expect(screen.getByRole('button', { name: 'تأمین‌کنندگان' }).getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-party-row][aria-current="true"]')?.textContent).toContain('پخش البرز');
  });
});
