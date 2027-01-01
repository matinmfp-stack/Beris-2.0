// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', async () => ({ OsShellLayout: (await import('./appTestKit.tsx')).ShellStub }));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));
vi.mock('../PartiesView.tsx', () => ({ PartiesView: () => <p>parties</p> }));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const payment = { id: 'st_1', partyName: 'فروشگاه امید', direction: 'receive', method: 'cash', totalAmountRial: 5_000_000, unallocatedAmountRial: 0, status: 'posted', dateIso: '2026-12-01' };
const openPage = async (permissions: string[], canReverse: boolean) => {
  let current = payment;
  const fetchMock = stubAppServer(appSnapshot({ authContext: { permissions } }), (url, init) => {
    if (url.endsWith('/st_1/reverse') && init?.method === 'POST') {
      current = { ...payment, status: 'reversed' };
      return { success: true };
    }
    return url === '/api/enterprise/settlements' ? { payments: [current], openInvoices: [], canReverse } : undefined;
  });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'go:business_space/receivables' }));
  await screen.findByText('parties', undefined, { timeout: 10000 });
  return fetchMock;
};

it('FIN-43: what was received and paid is listed, and taken back with a reason, on a page the accountant has', async () => {
  const fetchMock = await openPage(['finance.settlement.read', 'finance.settlement.reverse'], true);
  // Nothing is fetched until somebody asks for the list.
  expect(fetchMock.mock.calls.some(([url]) => url === '/api/enterprise/settlements')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'دریافت‌ها و پرداخت‌های ثبت‌شده' }));
  fireEvent.click(await screen.findByRole('button', { name: 'برگرداندن دریافت از فروشگاه امید' }));
  const form = within(screen.getByRole('form', { name: 'برگرداندن دریافت از فروشگاه امید' }));
  fireEvent.change(form.getByLabelText('دلیل'), { target: { value: 'مبلغ اشتباه بود' } });
  fireEvent.click(form.getByRole('button', { name: 'بله، برگردانده شود' }));
  await waitFor(() => {
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/enterprise/settlements/st_1/reverse');
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ reason: 'مبلغ اشتباه بود' });
  });
  // The list says so afterwards, and does not offer it again.
  expect(await screen.findByText(/^برگردان‌شده/)).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('button', { name: 'برگرداندن دریافت از فروشگاه امید' })).toBeNull());
}, 20000);

it('FIN-43: who may only read has no reverse button, and who may not read has no list', async () => {
  await openPage(['finance.settlement.read'], false);
  fireEvent.click(screen.getByRole('button', { name: 'دریافت‌ها و پرداخت‌های ثبت‌شده' }));
  expect(await screen.findByText('فروشگاه امید')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^برگرداندن دریافت/ })).toBeNull();
  cleanup();
  await openPage([], false);
  expect(screen.queryByRole('button', { name: 'دریافت‌ها و پرداخت‌های ثبت‌شده' })).toBeNull();
}, 20000);
