// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDaysIso, todayIsoDate } from '../../engine/jalali.ts';
import type { CheckRecord, InteractionMessage, InvoiceRecord, Party, PartyActivity, PartyBalanceSummary, PaymentPromise } from '../../engine/types.ts';
import { shortDate } from '../../lib/invoiceList.ts';
import { PartiesView } from '../PartiesView.tsx';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const TODAY = todayIsoDate();
const ago = (days: number) => addDaysIso(TODAY, -days);
const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

const party = (id: string, name: string, over: Partial<Party> = {}): Party =>
  ({ id, businessId: 'b', name, type: 'customer', phone: '', creditLimitRial: 0, organizationType: 'retail', createdAt: '2026-01-01', ...over }) as Party;

const balance = (partyId: string, netReceivableRial = 0, aging: Partial<PartyBalanceSummary['aging']> = {}, over: Partial<PartyBalanceSummary> = {}): PartyBalanceSummary =>
  ({
    partyId, partyName: '', partyType: 'customer', netReceivableRial, openChecksCount: 0, bouncedChecksCount: 0, maxOverdueDays: 0,
    aging: { currentRial: 0, days1To30Rial: 0, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0, ...aging },
    riskScore: 70, riskLevel: 'زیاد', trace: { title: '', label: 'مانده', sourceType: 'journal', sourceIds: [], calculationSteps: [] }, ...over,
  }) as unknown as PartyBalanceSummary;

const invoice = (id: string, over: Partial<InvoiceRecord> = {}): InvoiceRecord =>
  ({
    id, businessId: 'b', number: id, type: 'sale', status: 'confirmed', partyId: 'c_omid', partyName: 'سوپر امید', issueDateIso: ago(20), dueDateIso: addDaysIso(TODAY, 10),
    grandTotalRial: 12_000_000, remainingCreditRial: 0, lines: [], createdBy: 'u', createdAt: `${over.issueDateIso ?? ago(20)}T08:00:00.000Z`, ...over,
  }) as unknown as InvoiceRecord;

const omid = party('c_omid', 'سوپر امید', {
  phone: '09123334455', paymentTermsDays: 45, pricingTier: 'wholesale' as never, contractDiscountBps: 250, assignedSalespersonId: 'u_me', assignedSalespersonName: 'رضا کریمی',
});
const negar = party('c_negar', 'خواربار نگار', { paymentTermsDays: 30 });
const alborz = party('s_alborz', 'پخش البرز', { type: 'supplier', paymentTermsDays: 30 });

const balances = [
  balance('c_omid', 80_000_000, { currentRial: 50_000_000, days1To30Rial: 20_000_000, over90DaysRial: 10_000_000 }, { maxOverdueDays: 95 }),
  balance('c_negar', 0),
  balance('s_alborz', -40_000_000),
];
const line = (description: string, qty: number) => ({ productId: `prd_${description}`, description, qty, unit: 'عدد', unitPriceRial: 1_000_000, lineTotalRial: qty * 1_000_000 });
const invoices = [
  invoice('F-1', { issueDateIso: ago(40), dueDateIso: ago(10), remainingCreditRial: 5_000_000, lines: [line('برنج طارم', 6)] as never }),
  invoice('F-2', { issueDateIso: ago(30), lines: [line('برنج طارم', 4), line('روغن مایع', 2)] as never }),
  invoice('F-3', { issueDateIso: ago(5), remainingCreditRial: 12_000_000 }),
  invoice('F-4', { issueDateIso: ago(1), status: 'draft' }),
  invoice('B-1', { type: 'purchase', partyId: 's_alborz', issueDateIso: ago(3), remainingCreditRial: 12_000_000 }),
];
const activities = [
  { id: 'a1', businessId: 'b', partyId: 'c_omid', activityType: 'call', title: 'گفت هفتهٔ بعد می‌دهد', dateIso: ago(4), nextFollowUpIso: addDaysIso(TODAY, 3), createdBy: 'رضا کریمی', createdAt: `${ago(4)}T09:00:00.000Z` },
] as PartyActivity[];
const promises = [
  { id: 'pr1', businessId: 'b', partyId: 'c_omid', partyName: '', promisedDateIso: addDaysIso(TODAY, 5), amountRial: 50_000_000, status: 'open', createdAt: `${ago(2)}T09:00:00.000Z` },
] as PaymentPromise[];
const messages = [
  { id: 'm1', businessId: 'b', partyId: 'c_omid', channel: 'sms', tone: 'رسمی', body: 'یادآوری مانده حساب شما', createdAt: `${ago(3)}T09:00:00.000Z` },
] as InteractionMessage[];
const checks = [
  { id: 'k1', businessId: 'b', direction: 'receivable', partyId: 'c_omid', partyName: '', sayadId: '1', serialNumber: '445566', bankName: 'ملت', amountRial: 70_000_000, issueDateIso: ago(30), dueDateIso: addDaysIso(TODAY, 12), status: 'in_flow' },
] as CheckRecord[];

const OWNER = { userId: 'u_owner', businessId: 'b', active: true, isOwnerOrAdmin: true, effectiveRoleId: 'admin', activeRoles: ['admin'], permissions: [], scopes: { costPriceAllowed: true } };
const SELLER = { ...OWNER, userId: 'u_me', isOwnerOrAdmin: false, effectiveRoleId: 'sales', activeRoles: ['sales'], permissions: ['sales.customer.manage'], scopes: {} };
const BUYER = { ...OWNER, userId: 'u_buy', isOwnerOrAdmin: false, effectiveRoleId: 'buyer', activeRoles: ['buyer'] };
const KEEPER = { ...OWNER, userId: 'u_keep', isOwnerOrAdmin: false, effectiveRoleId: 'warehouse', activeRoles: ['warehouse'], scopes: {} };

/** The whole page of one party, as it opens when somebody is asked for from elsewhere. */
function open(partyId: string, over: Record<string, unknown> = {}) {
  const props = {
    parties: [omid, negar, alborz], invoices, checks, journalEntries: [], messages, paymentPromises: promises, products: [], productSuppliers: [], partyActivities: activities,
    partyBalances: balances, authContext: OWNER, initialSelectedPartyId: partyId,
    searchQuery: '', onInspectTrace: vi.fn(), onOpenNewParty: vi.fn(), onOpenSettlement: vi.fn(), onEditParty: vi.fn(),
    onSendMessage: vi.fn().mockResolvedValue(undefined), onCreatePromise: vi.fn().mockResolvedValue(undefined),
    onUpdatePromiseStatus: vi.fn().mockResolvedValue(undefined), onLogActivity: vi.fn().mockResolvedValue(undefined), onOpenProductDetail: vi.fn(),
    ...over,
  };
  render(<PartiesView {...(props as unknown as Parameters<typeof PartiesView>[0])} />);
  return props;
}

const part = (name: string) => screen.getByRole('region', { name });
const noPart = (name: string) => expect(screen.queryByRole('region', { name })).toBeNull();
const actions = () => within(part('تماس و پیگیری')).queryAllByRole('button').map((b) => b.textContent).filter((t) => /یادداشت تماس|قول پرداخت|یادآوری بدهی/.test(t ?? ''));

describe('the page of a customer, under its head', () => {
  it('is a few parts in plain words, and none of the old machine ones', () => {
    open('c_omid');
    for (const name of ['فاکتورها', 'تماس و پیگیری', 'شرایط همکاری', 'خرید او', 'چک‌ها']) expect(part(name)).toBeTruthy();
    const page = document.body.textContent ?? '';
    expect(page).not.toMatch(/نمایش جزئیات بیشتر|راهنمای دستیار|تعاملات|پرونده|الگوی خرید|ریسک|تعرفه|شاخص|\(۰\)/);
    expect(page).not.toMatch(DOT_BESIDE_DIGIT);
    // Only the numbers of the documents are in Latin letters.
    expect((page.match(/[A-Za-z]{2,}/g) ?? [])).toEqual([]);
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('says how old the debt is, right under who owes whom', () => {
    open('c_omid');
    const age = within(part('سوپر امید')).getByRole('list', { name: 'سررسید بدهی' });
    expect(within(age).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'هنوز سررسید نشده۵٬۰۰۰٬۰۰۰ تومان',
      'تا ۳۰ روز گذشته۲٬۰۰۰٬۰۰۰ تومان',
      'بیش از ۶۰ روز گذشته۱٬۰۰۰٬۰۰۰ تومان',
    ]);
    cleanup();
    open('c_negar');
    expect(screen.queryByRole('list', { name: 'سررسید بدهی' })).toBeNull();
  });

  it('lists the documents the newest first, and the unpaid alone when asked', () => {
    open('c_omid');
    const docs = part('فاکتورها');
    const shown = () => [...docs.querySelectorAll('[data-doc]')].map((el) => el.getAttribute('data-doc'));
    expect(shown()).toEqual(['F-4', 'F-3', 'F-2', 'F-1']);
    expect(within(docs).getByText('هنوز ثبت نشده')).toBeTruthy();
    expect(within(docs).getByText(/^مانده ۵۰۰٬۰۰۰، ۱۰ روز از سررسید گذشته$/)).toBeTruthy();
    fireEvent.click(within(docs).getByRole('button', { name: 'تسویه‌نشده (۲)' }));
    expect(shown()).toEqual(['F-3', 'F-1']);
    fireEvent.click(within(docs).getByRole('button', { name: 'همه (۴)' }));
    expect(shown()).toHaveLength(4);
  });

  it('opens a document from its row, where the page it stands in can open one', () => {
    const onOpenInvoice = vi.fn();
    open('c_omid', { onOpenInvoice });
    fireEvent.click(within(part('فاکتورها')).getByRole('button', { name: /F-۳/ }));
    expect(onOpenInvoice).toHaveBeenCalledWith(expect.objectContaining({ id: 'F-3' }));
    cleanup();
    open('c_omid');
    expect(within(part('فاکتورها')).queryByRole('button', { name: /F-۳/ })).toBeNull();
  });

  it('says what was agreed, and the buying with what is bought most', () => {
    const props = open('c_omid');
    const terms = [...part('شرایط همکاری').querySelectorAll('dt')].map((dt) => `${dt.textContent}: ${dt.nextElementSibling?.textContent}`);
    expect(terms).toEqual(['مهلت تسویه: ۴۵ روز', 'قیمتی که برایش می‌آید: قیمت عمده / همکار', 'تخفیف قراردادی: ۲٫۵٪', 'فروشنده: رضا کریمی']);
    const buying = part('خرید او');
    expect(within(buying).getByText('تا امروز ۳٬۶۰۰٬۰۰۰ تومان خرید کرده، در ۳ فاکتور')).toBeTruthy();
    fireEvent.click(within(buying).getByRole('button', { name: /برنج طارم/ }));
    expect(props.onOpenProductDetail).toHaveBeenCalledWith('prd_برنج طارم');
    expect(within(buying).getByRole('button', { name: /برنج طارم/ }).textContent).toContain('۱۰ عدد');
  });

  it('lists the cheques with their day and where they stand', () => {
    open('c_omid');
    const cheques = part('چک‌ها');
    expect(within(cheques).getByText('چک دریافتی، بانک ملت')).toBeTruthy();
    expect(within(cheques).getByText(/^سررسید .*، در جریان$/)).toBeTruthy();
    expect(cheques.textContent).toContain('۷٬۰۰۰٬۰۰۰');
  });

  it('draws no part that has nothing to say', () => {
    open('c_negar', { authContext: KEEPER });
    for (const name of ['فاکتورها', 'خرید او', 'چک‌ها', 'تماس و پیگیری']) noPart(name);
    expect([...part('شرایط همکاری').querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual(['مهلت تسویه']);
    cleanup();
    open('c_bare', { parties: [party('c_bare', 'بقالی ساده')], authContext: KEEPER });
    noPart('شرایط همکاری');
    expect(screen.getAllByRole('region').map((el) => el.getAttribute('aria-label'))).toEqual(['بقالی ساده']);
  });

  it('says nothing about what is owed to somebody the server tells no balance', () => {
    // An empty list of balances is what the server sends to one who does not see them.
    open('c_omid', { partyBalances: [], authContext: SELLER });
    expect(within(part('سوپر امید')).getByText('مانده برای نقش شما نمایش داده نمی‌شود')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'سررسید بدهی' })).toBeNull();
    const docs = part('فاکتورها');
    expect(docs.querySelectorAll('[data-doc]')).toHaveLength(4);
    expect(within(docs).queryByRole('button', { name: /تسویه‌نشده/ })).toBeNull();
    expect(docs.textContent).not.toMatch(/پرداخت‌نشده|مانده|سررسید|تسویه/);
    // Nobody is reminded of, or promises, a debt that is not seen.
    expect(actions()).toEqual(['یادداشت تماس']);
  });
});

describe('calls, promises and reminders in one list', () => {
  it('shows them the newest first, each in a sentence', () => {
    open('c_omid');
    const log = within(part('تماس و پیگیری')).getByRole('list');
    const titles = within(log).getAllByRole('listitem').map((item) => item.querySelector('[data-title]')?.textContent);
    expect(titles[0]).toMatch(/^قول پرداخت ۵٬۰۰۰٬۰۰۰ تومان تا /);
    expect(titles[1]).toBe('متن یادآوری بدهی، برای پیامک');
    expect(titles[2]).toBe('تماس تلفنی: گفت هفتهٔ بعد می‌دهد');
    expect(log.textContent).toContain('رضا کریمی');
    expect(log.textContent).toContain('پیگیری بعدی:');
    expect(log.textContent).toContain('یادآوری مانده حساب شما');
  });

  it('offers each person only what the server takes from them', () => {
    open('c_omid');
    expect(actions()).toEqual(['یادداشت تماس', 'قول پرداخت', 'یادآوری بدهی']);
    cleanup();
    open('c_omid', { authContext: SELLER });
    expect(actions()).toEqual(['یادداشت تماس', 'قول پرداخت', 'یادآوری بدهی']);
    cleanup();
    // Somebody who owes nothing promises nothing and is reminded of nothing.
    open('c_negar');
    expect(actions()).toEqual(['یادداشت تماس']);
    cleanup();
    open('s_alborz', { authContext: BUYER });
    expect(actions()).toEqual(['یادداشت تماس']);
    cleanup();
    // A keeper reads what was said and writes nothing.
    open('c_omid', { authContext: KEEPER });
    expect(actions()).toEqual([]);
    expect(within(part('تماس و پیگیری')).queryByRole('button', { name: /پرداخت شد|پرداخت نشد/ })).toBeNull();
    cleanup();
    open('c_omid', { authContext: undefined });
    expect(actions()).toEqual([]);
  });

  it('notes a call in two fields and a day, and closes the form', async () => {
    const props = open('c_omid');
    const log = part('تماس و پیگیری');
    expect(within(log).queryByRole('form')).toBeNull();
    fireEvent.click(within(log).getByRole('button', { name: 'یادداشت تماس' }));
    const form = within(log).getByRole('form', { name: 'یادداشت تماس' });
    const save = within(form).getByRole('button', { name: 'ثبت یادداشت' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText('چه بود'), { target: { value: 'visit' } });
    fireEvent.change(within(form).getByLabelText('چه گفته شد'), { target: { value: 'سفارش تازه می‌خواهد' } });
    fireEvent.click(save);
    await waitFor(() => expect(props.onLogActivity).toHaveBeenCalledWith('c_omid', { activityType: 'visit', title: 'سفارش تازه می‌خواهد', notes: undefined, dateIso: TODAY, nextFollowUpIso: undefined }));
    await waitFor(() => expect(within(log).queryByRole('form')).toBeNull());
  });

  it('opens one form at a time, and «انصراف» closes it', () => {
    open('c_omid');
    const log = part('تماس و پیگیری');
    fireEvent.click(within(log).getByRole('button', { name: 'یادداشت تماس' }));
    fireEvent.click(within(log).getByRole('button', { name: 'قول پرداخت' }));
    expect(within(log).getAllByRole('form')).toHaveLength(1);
    expect(within(log).getByRole('form', { name: 'قول پرداخت' })).toBeTruthy();
    fireEvent.click(within(log).getByRole('button', { name: 'یادآوری بدهی' }));
    expect(within(log).queryByRole('form')).toBeNull();
    expect(within(log).getByRole('textbox', { name: 'متن یادآوری' })).toBeTruthy();
    fireEvent.click(within(log).getByRole('button', { name: 'انصراف' }));
    expect(within(log).queryByRole('textbox', { name: 'متن یادآوری' })).toBeNull();
    // The button that opened a form puts it away too.
    fireEvent.click(within(log).getByRole('button', { name: 'قول پرداخت' }));
    expect(within(log).getByRole('form', { name: 'قول پرداخت' })).toBeTruthy();
    fireEvent.click(within(log).getByRole('button', { name: 'قول پرداخت' }));
    expect(within(log).queryByRole('form')).toBeNull();
  });

  it('takes no promise without an amount, and says so beside the form', async () => {
    const props = open('c_omid');
    const log = part('تماس و پیگیری');
    fireEvent.click(within(log).getByRole('button', { name: 'قول پرداخت' }));
    fireEvent.click(within(log).getByRole('button', { name: 'ثبت قول پرداخت' }));
    expect((await within(log).findByRole('alert')).textContent).toBe('مبلغ قول پرداخت را بنویسید.');
    expect(props.onCreatePromise).not.toHaveBeenCalled();
    expect(within(log).getByRole('form', { name: 'قول پرداخت' })).toBeTruthy();
  });

  it('lets one who may say whether a promise was kept', () => {
    const props = open('c_omid');
    const log = part('تماس و پیگیری');
    expect(within(log).getByText('منتظر')).toBeTruthy();
    fireEvent.click(within(log).getByRole('button', { name: 'پرداخت شد' }));
    expect(props.onUpdatePromiseStatus).toHaveBeenCalledWith('pr1', 'kept');
    fireEvent.click(within(log).getByRole('button', { name: 'پرداخت نشد' }));
    expect(props.onUpdatePromiseStatus).toHaveBeenCalledWith('pr1', 'broken');
  });

  it('lets a slip of the finger on a promise be taken back', () => {
    const props = open('c_omid', { paymentPromises: [{ ...promises[0], status: 'broken' }] });
    const log = part('تماس و پیگیری');
    expect(within(log).queryByRole('button', { name: 'پرداخت شد' })).toBeNull();
    fireEvent.click(within(log).getByRole('button', { name: 'برگرداندن' }));
    expect(props.onUpdatePromiseStatus).toHaveBeenCalledWith('pr1', 'open');
    cleanup();
    open('c_omid', { paymentPromises: [{ ...promises[0], status: 'broken' }], authContext: KEEPER });
    expect(within(part('تماس و پیگیری')).queryByRole('button', { name: 'برگرداندن' })).toBeNull();
  });

  it('says so when nothing has been noted yet, to one who can note', () => {
    open('c_negar');
    expect(within(part('تماس و پیگیری')).getByText('هنوز چیزی یادداشت نشده است.')).toBeTruthy();
  });
});

describe('the page of a supplier, under its head', () => {
  it('says the buying from them, and nothing about selling', () => {
    open('s_alborz');
    expect(within(part('خرید از او')).getByText('تا امروز ۱٬۲۰۰٬۰۰۰ تومان از او خرید شده، در ۱ فاکتور')).toBeTruthy();
    noPart('خرید او');
    expect([...part('شرایط همکاری').querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual(['مهلت تسویه']);
    expect(document.body.textContent).not.toMatch(/نرخ تحقق|عملکرد تأمین|پرونده/);
  });

  it('lists the goods bought from them with what is known of each, and a changed price only to one who sees what goods cost', () => {
    const bought = (id: string, day: number, rice: number) =>
      invoice(id, { type: 'purchase', partyId: 's_alborz', partyName: 'پخش البرز', issueDateIso: ago(day), lines: [
        { productId: 'prd_rice', description: 'برنج طارم', qty: 5, unit: 'کیسه', unitPriceRial: rice, lineTotalRial: 5 * rice },
        { productId: 'prd_oil', description: 'روغن مایع', qty: 5, unit: 'عدد', unitPriceRial: 500_000, lineTotalRial: 2_500_000 },
      ] as never });
    const over = {
      invoices: [bought('B-1', 30, 1_000_000), bought('B-2', 3, 1_200_000)],
      products: [{ id: 'prd_rice', name: 'برنج طارم', costPriceRial: 1_000_000 }, { id: 'prd_oil', name: 'روغن مایع', costPriceRial: 500_000 }],
      productSuppliers: [{ id: 'l1', businessId: 'b', productId: 'prd_rice', supplierId: 's_alborz', supplierName: 'پخش البرز', lastQuotedPriceRial: 1_200_000, minOrderQty: 10, leadTimeDays: 3, paymentTermsDays: 30, isPrimary: true, lastQuotedDateIso: ago(3), updatedAt: '' }],
    };
    const props = open('s_alborz', over);
    const supply = part('خرید از او');
    // What was really bought, not only what somebody tied to the supplier by hand.
    expect(within(supply).getByText('کالاهایی که از او می‌خرید (۲)')).toBeTruthy();
    const rows = [...supply.querySelectorAll<HTMLElement>('[data-good]')];
    expect(rows.map((row) => row.dataset.good)).toEqual(['برنج طارم', 'روغن مایع']);
    const day = shortDate(ago(3), TODAY);
    expect(within(rows[0]).getByText(`آخرین خرید ${day}، ۵ کیسه، هر کیسه ۱۲۰٬۰۰۰ تومان، کمترین سفارش ۱۰، تحویل ۳ روزه`)).toBeTruthy();
    expect(within(rows[0]).getByText('۲۰٪ گران‌تر از خرید قبل').className).toContain('status-danger');
    expect(within(rows[1]).getByText(`آخرین خرید ${day}، ۵ عدد، هر عدد ۵۰٬۰۰۰ تومان`)).toBeTruthy();
    // What cost the same as before is no news.
    expect(rows[1].textContent).not.toMatch(/گران‌تر|ارزان‌تر/);
    expect(supply.textContent).not.toContain('قیمت این‌ها در آخرین خرید عوض شد');
    expect(supply.textContent).not.toMatch(DOT_BESIDE_DIGIT);
    fireEvent.click(within(supply).getByRole('button', { name: 'برنج طارم' }));
    expect(props.onOpenProductDetail).toHaveBeenCalledWith('prd_rice');
    cleanup();

    // A line of an invoice that nobody tied to a good has no page to open: it is named, not offered as a button.
    const loose = invoice('B-3', { type: 'purchase', partyId: 's_alborz', partyName: 'پخش البرز', issueDateIso: ago(1), lines: [
      { description: 'کارتن خالی', qty: 20, unit: 'عدد', unitPriceRial: 10_000, lineTotalRial: 200_000 },
    ] as never });
    open('s_alborz', { ...over, invoices: [...over.invoices, loose] });
    const withLoose = part('خرید از او');
    expect([...withLoose.querySelectorAll<HTMLElement>('[data-good]')].map((row) => row.dataset.good)).toEqual(['کارتن خالی', 'برنج طارم', 'روغن مایع']);
    expect(within(withLoose).queryByRole('button', { name: 'کارتن خالی' })).toBeNull();
    expect(within(withLoose).getByText('کارتن خالی')).toBeTruthy();
    cleanup();

    open('s_alborz', { ...over, authContext: { ...BUYER, scopes: {} } });
    const unpriced = part('خرید از او');
    expect(unpriced.textContent).not.toMatch(/گران‌تر|ارزان‌تر|هر کیسه|هر عدد/);
    expect(within(unpriced).getByText(`آخرین خرید ${day}، ۵ کیسه، کمترین سفارش ۱۰، تحویل ۳ روزه`)).toBeTruthy();
  });

  it('says at the head how old the debt of the business to them is, and when the rest falls due', () => {
    const bought = (id: string, dueIn: number, openRial: number) =>
      invoice(id, { type: 'purchase', partyId: 's_alborz', partyName: 'پخش البرز', issueDateIso: ago(30 - dueIn), dueDateIso: addDaysIso(TODAY, dueIn), grandTotalRial: openRial, remainingCreditRial: openRial });
    open('s_alborz', { invoices: [bought('P-1', -46, 10_000_000), bought('P-2', -5, 10_000_000), bought('P-3', 9, 20_000_000)] });
    const head = part('پخش البرز');
    expect(within(head).getByText('۲٬۰۰۰٬۰۰۰ تومان از سررسید گذشته، قدیمی‌ترین ۴۶ روز')).toBeTruthy();
    expect(within(head).getByText(`سررسید بعدی ${shortDate(addDaysIso(TODAY, 9), TODAY)} (۹ روز دیگر)، ۲٬۰۰۰٬۰۰۰ تومان`)).toBeTruthy();
    const ages = within(head).getByRole('list', { name: 'سررسید بدهی' });
    expect([...ages.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['هنوز سررسید نشده۲٬۰۰۰٬۰۰۰ تومان', 'تا ۳۰ روز گذشته۱٬۰۰۰٬۰۰۰ تومان', '۳۱ تا ۶۰ روز گذشته۱٬۰۰۰٬۰۰۰ تومان']);
    expect(head.textContent).not.toMatch(DOT_BESIDE_DIGIT);
    cleanup();

    // Somebody shown only one of the invoices is not told that the rest «is not yet due».
    open('s_alborz', { invoices: [bought('P-1', -46, 10_000_000)], authContext: BUYER });
    const partly = within(part('پخش البرز'));
    expect(partly.getByText('۱٬۰۰۰٬۰۰۰ تومان از سررسید گذشته، قدیمی‌ترین ۴۶ روز')).toBeTruthy();
    expect([...partly.getByRole('list', { name: 'سررسید بدهی' }).querySelectorAll('li')].map((li) => li.textContent)).toEqual(['سررسید نامعلوم۳٬۰۰۰٬۰۰۰ تومان', '۳۱ تا ۶۰ روز گذشته۱٬۰۰۰٬۰۰۰ تومان']);
    // Said once: the bar says it here, so the line of the card is left out.
    expect(partly.queryByText('سررسید ۳٬۰۰۰٬۰۰۰ تومان آن معلوم نیست')).toBeNull();
    cleanup();

    // With nothing late no bar is drawn, and then the line says it.
    open('s_alborz', { invoices: [bought('P-3', 9, 10_000_000)], authContext: BUYER });
    const ahead = within(part('پخش البرز'));
    expect(ahead.getByText('سررسید ۳٬۰۰۰٬۰۰۰ تومان آن معلوم نیست')).toBeTruthy();
    expect(ahead.queryByRole('list', { name: 'سررسید بدهی' })).toBeNull();
    cleanup();

    // Nothing late: the day is said, and no bar is drawn.
    open('s_alborz', { invoices: [bought('P-3', 9, 40_000_000)] });
    expect(within(part('پخش البرز')).getByText(`سررسید ${shortDate(addDaysIso(TODAY, 9), TODAY)} (۹ روز دیگر)`)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'سررسید بدهی' })).toBeNull();
  });
});
