// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: { onCreateAction: (kind: 'sale') => void; liveActivity?: { text: string } | null; children?: ReactNode }) => (
    <div>
      <button type="button" onClick={() => props.onCreateAction('sale')}>new sale</button>
      <output>{props.liveActivity?.text}</output>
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

it('tells the person that the invoice they left is kept, and has it ready when they come back', async () => {
  stubAppServer(
    appSnapshot({
      authContext: { userId: 'usr_1', businessId: 'biz_1', permissions: ['sales.invoice.confirm'], scopes: { costPriceAllowed: true } },
      parties: [{ id: 'p_1', businessId: 'biz_1', name: 'امید', type: 'customer' }],
      products: [{ id: 'prd_1', businessId: 'biz_1', sku: 'S1', name: 'چای', unit: 'بسته', unitPriceRial: 1_000_000, costPriceRial: 1000, stockQty: 100, minStockThreshold: 0 }],
    })
  );
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'new sale' }));
  const find = await screen.findByRole('combobox', { name: 'جست‌وجوی کالا' });
  fireEvent.change(find, { target: { value: 'چای' } });
  fireEvent.keyDown(find, { key: 'Enter' });
  await screen.findByRole('group', { name: 'ردیف ۱: چای' });
  fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.queryByRole('group', { name: 'ردیف ۱: چای' })).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('نیمه‌کاره نگه داشته شد');

  fireEvent.click(screen.getByRole('button', { name: 'new sale' }));
  const kept = await screen.findByRole('region', { name: 'فاکتورهای نیمه‌کارهٔ من' });
  fireEvent.click(within(kept).getByRole('button', { name: /^ادامهٔ فاکتور نیمه‌کارهٔ/ }));
  expect(screen.getByRole('group', { name: 'ردیف ۱: چای' })).toBeTruthy();
}, 30000);

it('adds a customer from inside the invoice and goes on with them', async () => {
  const workspace = appSnapshot({
    authContext: {
      userId: 'usr_1', businessId: 'biz_1', active: true, baseUserRole: 'salesperson', effectiveRoleId: 'sales', activeRoles: ['sales'], isOwnerOrAdmin: false,
      permissions: ['sales.invoice.create', 'sales.customer.manage'],
      scopes: { warehouseScope: 'all', allowedWarehouseIds: [], customerScope: 'all', allowedCustomerGroupIds: [], payrollAllowed: false, costPriceAllowed: false },
      limits: { approvalLimitRial: 0, requiresSecondApproverAboveRial: null, canOverrideAfterHours: false },
      moduleEntitlements: [],
    },
    parties: [{ id: 'p_1', businessId: 'biz_1', name: 'امید', type: 'customer' }],
    products: [{ id: 'prd_1', businessId: 'biz_1', sku: 'S1', name: 'چای', unit: 'بسته', unitPriceRial: 1_000_000, costPriceRial: 0, stockQty: 100, minStockThreshold: 0 }],
  }) as { parties: unknown[] };
  const made: unknown[] = [];
  stubAppServer(workspace, (url, init) => {
    // a new answer each time, as a real server gives: the same object again would look like no change
    if (url.startsWith('/api/workspace')) return JSON.parse(JSON.stringify(workspace));
    if (url !== '/api/parties' || init?.method !== 'POST') return undefined;
    const body = JSON.parse(String(init.body));
    made.push(body);
    // as the real server does: the next workspace holds them
    workspace.parties = [...workspace.parties, { id: 'p_9', businessId: 'biz_1', assignedSalespersonId: 'usr_1', ...body }];
    return { id: 'p_9' };
  });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'new sale' }));
  const who = await screen.findByRole('combobox', { name: 'مشتری' });
  fireEvent.change(who, { target: { value: 'کافه نو' } });
  fireEvent.keyDown(who, { key: 'Enter' });
  fireEvent.submit(screen.getByRole('form', { name: 'مشتری تازه' }));
  await screen.findByRole('button', { name: 'تغییر' });
  expect(made).toEqual([{ name: 'کافه نو', phone: '', type: 'customer' }]);
  expect(screen.getAllByText('کافه نو').length).toBeGreaterThan(0);
}, 30000);
