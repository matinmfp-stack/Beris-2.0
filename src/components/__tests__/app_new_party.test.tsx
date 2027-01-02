// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: { onCreateAction: (kind: 'party') => void; onSelectPillar: (pillar: string, subTarget?: string) => void; children?: ReactNode }) => (
    <div>
      <button type="button" onClick={() => props.onCreateAction('party')}>add party</button>
      <button type="button" onClick={() => props.onSelectPillar('business_space', 'parties')}>parties</button>
      {props.children}
    </div>
  ),
}));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const party = (id: string, name: string, type: string, phone = '') => ({ id, businessId: 'biz_1', name, type, phone, creditLimitRial: 0, createdAt: '2027-01-01', version: 1 });
const OWNER = { userId: 'usr_1', businessId: 'biz_1', active: true, isOwnerOrAdmin: true, effectiveRoleId: 'admin', activeRoles: ['admin'], permissions: [], scopes: { costPriceAllowed: true } };
const BUYER = { ...OWNER, isOwnerOrAdmin: false, effectiveRoleId: 'buyer', activeRoles: ['buyer'] };
const SELLER = { ...OWNER, isOwnerOrAdmin: false, effectiveRoleId: 'sales', activeRoles: ['sales'], permissions: ['sales.customer.manage'] };
const KEEPER = { ...OWNER, isOwnerOrAdmin: false, effectiveRoleId: 'warehouse', activeRoles: ['warehouse'] };

const TWO = [party('c1', 'خواربار نگار', 'customer', '09121112233'), party('s1', 'پخش البرز', 'supplier')];
async function start(authContext: unknown, parties: unknown[] = TWO, more: Record<string, unknown> = {}) {
  const posts: Array<Record<string, unknown>> = [];
  stubAppServer(
    appSnapshot({ authContext, parties, ...more }),
    (url, init) => {
      if (url !== '/api/parties' || init?.method !== 'POST') return undefined;
      posts.push(JSON.parse(String(init.body)));
      return { id: 'new' };
    }
  );
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'parties' }));
  await screen.findByRole('heading', { level: 1 });
  return posts;
}
const added = () => screen.queryAllByRole('button', { name: /^(مشتری تازه|تأمین‌کنندهٔ تازه)$/ }).map((b) => b.textContent);

describe('adding a customer or a supplier from the page of both', () => {
  it('has a button for each, and the one for a supplier opens a sheet for a supplier that posts one', async () => {
    const posts = await start(OWNER);
    expect(added()).toEqual(['مشتری تازه', 'تأمین‌کنندهٔ تازه']);
    fireEvent.click(screen.getByRole('button', { name: 'تأمین‌کنندهٔ تازه' }));
    const sheet = await screen.findByRole('dialog', { name: 'تأمین‌کنندهٔ تازه' });
    fireEvent.change(within(sheet).getByLabelText('نام تأمین‌کننده'), { target: { value: 'بازرگانی سپهر' } });
    // The owner sets the terms, so they are offered to them behind «بیشتر».
    fireEvent.click(within(sheet).getByRole('button', { name: /^بیشتر/ }));
    expect(within(sheet).getByLabelText(/مهلت تسویه/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'ثبت تأمین‌کننده' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ name: 'بازرگانی سپهر', type: 'supplier', phone: '' });
    expect(posts[0]).not.toHaveProperty('creditLimitRial');
    expect(posts[0]).not.toHaveProperty('customerGroup');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('lets one who may add both turn the sheet from a customer into a supplier', async () => {
    await start(OWNER);
    fireEvent.click(screen.getByRole('button', { name: 'مشتری تازه' }));
    const sheet = await screen.findByRole('dialog', { name: 'مشتری تازه' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'تأمین‌کننده', pressed: false }));
    expect(screen.getByRole('dialog', { name: 'تأمین‌کنندهٔ تازه' })).toBeTruthy();
    expect(within(sheet).getByLabelText('نام تأمین‌کننده')).toBeTruthy();
  });

  it('offers a buyer suppliers only, wherever they ask from, and a seller customers only', async () => {
    await start(BUYER);
    expect(added()).toEqual(['تأمین‌کنندهٔ تازه']);
    fireEvent.click(screen.getByRole('button', { name: 'add party' }));
    const sheet = await screen.findByRole('dialog', { name: 'تأمین‌کنندهٔ تازه' });
    // Nothing to turn it into, and no terms to set.
    expect(within(sheet).queryByRole('button', { name: 'مشتری' })).toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: /^بیشتر/ }));
    expect(within(sheet).queryByLabelText(/مهلت تسویه/)).toBeNull();
    cleanup();
    vi.unstubAllGlobals();

    await start(SELLER);
    expect(added()).toEqual(['مشتری تازه']);
    fireEvent.click(screen.getByRole('button', { name: 'add party' }));
    expect(await screen.findByRole('dialog', { name: 'مشتری تازه' })).toBeTruthy();
  });

  it('offers nothing to one the server would refuse', async () => {
    await start(KEEPER);
    expect(added()).toEqual([]);
  });

  it('tells of two that may be one only to somebody the server lets join them', async () => {
    const twice = [party('c1', 'خواربار نگار', 'customer', '09121112233'), party('c2', 'سوپر نگار', 'customer', '09121112233')];
    await start(SELLER, twice);
    expect(screen.getAllByText('خواربار نگار').length).toBeGreaterThan(0);
    expect(screen.queryByRole('note', { name: 'شاید دو بار ثبت شده' })).toBeNull();
    cleanup();
    await start({ ...BUYER, effectiveRoleId: 'accountant', activeRoles: ['accountant'] }, twice);
    expect(screen.getByRole('note', { name: 'شاید دو بار ثبت شده' })).toBeTruthy();
  });

  it('opens the sheet with the name that was looked for in the list and not found', async () => {
    await start(OWNER);
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجو در مشتریان' }), { target: { value: 'لبنیات پگاه' } });
    fireEvent.click(screen.getByRole('button', { name: 'افزودن «لبنیات پگاه» به مشتریان' }));
    const sheet = await screen.findByRole('dialog', { name: 'مشتری تازه' });
    expect((within(sheet).getByLabelText('نام مشتری') as HTMLInputElement).value).toBe('لبنیات پگاه');
  });

  it('goes to the one already in the list instead of adding it again', async () => {
    const posts = await start(OWNER);
    fireEvent.click(screen.getByRole('button', { name: 'تأمین‌کنندهٔ تازه' }));
    const sheet = await screen.findByRole('dialog', { name: 'تأمین‌کنندهٔ تازه' });
    fireEvent.change(within(sheet).getByLabelText('شماره تماس (اختیاری)'), { target: { value: '۰۹۱۲۱۱۱۲۲۳۳' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'باز کردن «خواربار نگار»' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts).toHaveLength(0);
    // Their own page, and behind it the list they are in.
    expect(await screen.findByRole('region', { name: 'خواربار نگار' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فهرست' }));
    expect(screen.getByRole('button', { name: 'مشتریان', pressed: true })).toBeTruthy();
  });
});

describe('the page of one party in the app', () => {
  it('offers money and editing only to somebody the server takes them from', async () => {
    await start(OWNER);
    fireEvent.click(screen.getByRole('button', { name: 'خواربار نگار' }));
    const head = await screen.findByRole('region', { name: 'خواربار نگار' });
    expect(within(head).getByRole('button', { name: 'دریافت یا پرداخت' })).toBeTruthy();
    fireEvent.click(within(head).getByRole('button', { name: 'ویرایش' }));
    expect(await screen.findByRole('dialog', { name: /خواربار نگار|ویرایش/ })).toBeTruthy();
    cleanup();

    // A seller records no money, and this customer is not theirs to edit.
    await start(SELLER, [TWO[0]]);
    fireEvent.click(screen.getByRole('button', { name: 'خواربار نگار' }));
    const theirs = await screen.findByRole('region', { name: 'خواربار نگار' });
    expect(within(theirs).queryByRole('button', { name: /دریافت|پرداخت|ویرایش/ })).toBeNull();
    cleanup();

    await start(KEEPER, [TWO[1]]);
    fireEvent.click(screen.getByRole('button', { name: 'پخش البرز' }));
    const keepers = await screen.findByRole('region', { name: 'پخش البرز' });
    expect(within(keepers).queryByRole('button', { name: /دریافت|پرداخت|ویرایش/ })).toBeNull();
  });

  it('opens a document of theirs from its row', async () => {
    const sale = {
      id: 'inv_7', businessId: 'biz_1', number: 'F-7', type: 'sale', status: 'confirmed', partyId: 'c1', partyName: 'خواربار نگار', issueDateIso: '2027-01-01', dueDateIso: '2027-02-01',
      grossTotalRial: 12_000_000, lineDiscountTotalRial: 0, invoiceDiscountRial: 0, taxableBaseRial: 12_000_000, taxRateBps: 0, taxTotalRial: 0, grandTotalRial: 12_000_000,
      paidCashRial: 12_000_000, paidBankRial: 0, paidCheckRial: 0, paidTotalRial: 12_000_000, remainingCreditRial: 0, paymentType: 'cash', lines: [],
      trace: { title: '', label: '', sourceType: 'invoice', sourceIds: [], calculationSteps: [] }, createdBy: 'usr_1', createdAt: '2027-01-01T08:00:00.000Z', version: 1,
    };
    await start(OWNER, TWO, { invoices: [sale] });
    fireEvent.click(screen.getByRole('button', { name: 'خواربار نگار' }));
    fireEvent.click(within(await screen.findByRole('region', { name: 'فاکتورها' })).getByRole('button', { name: /F-۷/ }));
    expect(await screen.findByLabelText('جزئیات انتخاب‌شده')).toBeTruthy();
  });
});

