// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toJalali, todayIsoDate } from '../../engine/jalali.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { HrAndAssetsView } from '../HrAndAssetsView.tsx';
import { appSnapshot } from './appTestKit.tsx';

const employee = { id: 'e1', businessId: 'biz_1', fullName: 'سارا احمدی', roleTitle: 'صندوق‌دار', phone: '', baseSalaryRial: 100_000_000, advancesRial: 0, hireDateIso: '2026-01-01', status: 'active', createdAt: '2026-01-01' };
const run = (periodJalali: string, status = 'draft') => ({ id: `run_${periodJalali}`, periodJalali, status, policyDisclaimerFa: '', lines: [] });
const page = (over: Record<string, unknown>, props: Partial<Parameters<typeof HrAndAssetsView>[0]> = {}) => (
  <HrAndAssetsView
    workspace={appSnapshot({ enabledModules: ['hr_payroll'], employees: [employee], ...over }) as unknown as WorkspaceSnapshot}
    token="t"
    onRefreshWorkspace={async () => {}}
    onToast={vi.fn()}
    {...props}
  />
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the month of a payroll list', () => {
  it('FIN-01: is picked from a year and a month, starting at this month', async () => {
    const onCreatePayrollRun = vi.fn(async () => {});
    render(page({}, { onCreatePayrollRun }));
    const now = toJalali(todayIsoDate());
    const year = screen.getByLabelText('سال حقوق') as HTMLSelectElement;
    const month = screen.getByLabelText('ماه حقوق') as HTMLSelectElement;
    expect([year.value, month.value]).toEqual([String(now.jy), String(now.jm)]);
    expect(screen.queryByPlaceholderText(/مثلاً ۱۴۰۵/)).toBeNull();

    fireEvent.change(year, { target: { value: String(now.jy - 1) } });
    fireEvent.change(month, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'ایجاد لیست حقوق ماه' }));
    await waitFor(() => expect(onCreatePayrollRun).toHaveBeenCalledWith(`${now.jy - 1}/03`, expect.anything()));
  });

  it('FIN-01: is said by its name, and old text that names no month stays as it was written', () => {
    render(page({ payrollRuns: [run('1405/10'), run('۱۴۰۵/۹'), run('hello')] }));
    expect(screen.getByText(/دوره دی ۱۴۰۵/)).toBeTruthy();
    expect(screen.getByText(/دوره آذر ۱۴۰۵/)).toBeTruthy();
    expect(screen.getByText(/دوره hello/)).toBeTruthy();
  });
});
