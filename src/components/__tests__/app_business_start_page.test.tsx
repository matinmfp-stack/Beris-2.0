// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', async () => ({ OsShellLayout: (await import('./appTestKit.tsx')).ShellStub }));
vi.mock('../simple/SimpleExperience.tsx', () => ({ SimpleExperience: (props: { children?: ReactNode }) => props.children }));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));
vi.mock('../WarehouseAndMedicalView.tsx', () => ({ WarehouseAndMedicalView: () => null }));
vi.mock('../HrAndAssetsView.tsx', () => ({ HrAndAssetsView: () => null }));
vi.mock('../OperationsStockAndMatchPanel.tsx', () => ({ OperationsStockAndMatchPanel: () => null }));

import App from '../../App.tsx';
import { buildEffectivePermissionContext } from '../../engine/authorization.ts';
import { createDefaultUserPolicy } from '../../engine/policies.ts';

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const ROLES = { buyer: 'buyer', warehouse: 'warehouse', sales: 'salesperson', hr: 'hr', owner: 'owner' } as const;
async function openAs(role: keyof typeof ROLES) {
  const policy = createDefaultUserPolicy({ id: 'usr_1', name: 'کاربر', role: ROLES[role] as never });
  stubAppServer(appSnapshot({
    enabledModules: ['hr_payroll'], warehouses: [{ id: 'wh_a', businessId: 'biz_1', name: 'انبار', code: 'A', location: '', isDefault: true }],
    activeUserPolicy: policy, userPolicies: [policy], authContext: buildEffectivePermissionContext({ userId: 'usr_1', businessId: 'biz_1', baseUserRole: ROLES[role] as never, effectiveRoleId: policy.role, policy, enabledModules: ['hr_payroll'] as never }),
  }));
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'go:business_space/undefined' }));
  await waitFor(() => expect(screen.getByTestId('place').textContent).toContain('business_space/'));
  await waitFor(() => expect(document.querySelector('.page-tabs button')).toBeTruthy());
  return {
    place: screen.getByTestId('place').textContent,
    tabs: [...document.querySelectorAll('.page-tabs button')].map((b) => b.textContent),
    menu: JSON.parse(screen.getByTestId('menu-names').textContent ?? '{}') as Record<string, string>,
  };
}

describe('SHL-08: the business pages open on, and offer, what the role works with', () => {
  it.each([
    // The page of customers and suppliers is called by what this person has in it.
    ['buyer', 'purchases', ['خرید', 'کالا و انبار', 'تأمین‌کنندگان']],
    ['warehouse', 'inventory', ['خرید', 'کالا و انبار', 'مشتریان و تأمین‌کنندگان']],
    ['sales', 'sales', ['فروش', 'مشتریان', 'چک‌ها', 'دریافتنی و تسویه']],
    ['hr', 'hr_assets', ['پرسنل و دارایی‌ها']],
  ] as const)('%s', async (role, page, tabs) => {
    const seen = await openAs(role);
    expect(seen.place).toBe(`business_space/${page}`);
    expect(seen.tabs).toEqual(tabs);
    // The menu at the side calls the page what the strip above it does.
    if (role !== 'hr') expect(tabs).toContain(seen.menu.biz_parties);
  }, 20000);

  it('offers a keeper no purchase form that the server would refuse, and keeps it for the buyer', async () => {
    const buttons = async (role: 'warehouse' | 'buyer') => {
      await openAs(role);
      fireEvent.click([...document.querySelectorAll<HTMLButtonElement>('.page-tabs button')].find((b) => b.textContent === 'خرید')!);
      await screen.findByText('خرید کالا و هزینه‌ها');
      const names = screen.getAllByRole('button').map((b) => b.textContent);
      cleanup();
      return ['فاکتور خرید جدید', 'ثبت برگشت از خرید', 'ثبت هزینه جدید'].filter((n) => names.includes(n));
    };
    expect(await buttons('warehouse')).toEqual([]);
    expect(await buttons('buyer')).toEqual(['فاکتور خرید جدید', 'ثبت برگشت از خرید']);
  }, 20000);

  it('leaves the owner with every page, sales first', async () => {
    const seen = await openAs('owner');
    expect(seen.place).toBe('business_space/sales');
    expect(seen.tabs).toHaveLength(8);
  }, 20000);
});
