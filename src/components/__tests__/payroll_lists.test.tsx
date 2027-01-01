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

describe('FIN-32: overtime, commission and loan of each person', () => {
  const other = { ...employee, id: 'e2', fullName: 'رضا کریمی' };
  const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
  const type = (name: string, value: string) => { fireEvent.change(field(name), { target: { value } }); fireEvent.blur(field(name)); };
  const create = () => fireEvent.click(screen.getByRole('button', { name: 'ایجاد لیست حقوق ماه' }));

  it('a number typed for one person is not given to the others', async () => {
    const onCreatePayrollRun = vi.fn(async (_period: string, _extras?: unknown) => {});
    render(page({ employees: [employee, other] }, { onCreatePayrollRun }));
    type('اضافه‌کار سارا احمدی (تومان)', '۲٬۵۰۰٬۰۰۰');
    type('پورسانت رضا کریمی (تومان)', '۱٬۰۰۰٬۰۰۰');
    type('کسر وام رضا کریمی (تومان)', '۵۰۰٬۰۰۰');
    create();
    await waitFor(() => expect(onCreatePayrollRun).toHaveBeenCalledTimes(1));
    expect(onCreatePayrollRun.mock.calls[0][1]).toEqual({
      e1: { overtimePayRial: 25_000_000, commissionRial: 0, loanDeductionRial: 0 },
      e2: { overtimePayRial: 0, commissionRial: 10_000_000, loanDeductionRial: 5_000_000 },
    });
  });

  it('makes no list while a number cannot be read', () => {
    const onCreatePayrollRun = vi.fn(async () => {});
    render(page({}, { onCreatePayrollRun }));
    type('اضافه‌کار سارا احمدی (تومان)', '-5');
    create();
    expect(onCreatePayrollRun).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('منفی');
  });

  it('starts from the draft of the month, so correcting one person keeps the rest', async () => {
    const onCreatePayrollRun = vi.fn(async (_period: string, _extras?: unknown) => {});
    const now = toJalali(todayIsoDate());
    const line = { employeeId: 'e1', employeeName: 'سارا احمدی', baseSalaryRial: 100_000_000, overtimePayRial: 30_000_000, commissionRial: 0, advanceDeductionRial: 0, loanDeductionRial: 7_000_000, taxAndInsuranceEstimateRial: 0, netPayableRial: 123_000_000 };
    const draft = { ...run(`${now.jy}/${String(now.jm).padStart(2, '0')}`), lines: [line] };
    render(page({ employees: [employee, other], payrollRuns: [draft] }, { onCreatePayrollRun }));
    expect(field('اضافه‌کار سارا احمدی (تومان)').value).toBe('۳٬۰۰۰٬۰۰۰');
    type('کسر وام سارا احمدی (تومان)', '');
    type('اضافه‌کار رضا کریمی (تومان)', '۱٬۰۰۰٬۰۰۰');
    create();
    await waitFor(() => expect(onCreatePayrollRun).toHaveBeenCalledTimes(1));
    expect(onCreatePayrollRun.mock.calls[0][1]).toMatchObject({
      e1: { overtimePayRial: 30_000_000, loanDeductionRial: 0 },
      e2: { overtimePayRial: 10_000_000 },
    });
    // Another month has its own numbers.
    fireEvent.change(screen.getByLabelText('سال حقوق'), { target: { value: String(now.jy - 1) } });
    expect(field('اضافه‌کار سارا احمدی (تومان)').value).toBe('');
  });
});

describe('taking a payroll list back', () => {
  const settled = (status: string, over: object = {}) => ({ payrollRuns: [{ ...run('1405/10', status), ...over }] });

  it('MEM-05f: an approved, paid or posted list is taken back with a reason, and it says what follows', async () => {
    for (const [status, says] of [
      ['approved', /هنوز سندی در دفتر ندارد/],
      ['batch_paid', /پولی که به همکاران داده‌اید/],
      ['posted', /مساعده‌ای که این لیست کم کرده بود برمی‌گردد/],
    ] as const) {
      const onReversePayrollRun = vi.fn(async () => {});
      render(page(settled(status), { onReversePayrollRun }));
      fireEvent.click(screen.getByRole('button', { name: 'برگرداندن لیست حقوق دی ۱۴۰۵' }));
      expect(screen.getByText(says)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'بله، برگردانده شود' }));
      expect(screen.getByRole('alert').textContent).toContain('دلیل');
      fireEvent.change(screen.getByLabelText('دلیل'), { target: { value: 'حقوق یک نفر اشتباه بود' } });
      fireEvent.click(screen.getByRole('button', { name: 'بله، برگردانده شود' }));
      await waitFor(() => expect(onReversePayrollRun).toHaveBeenCalledWith('run_1405/10', status, 'حقوق یک نفر اشتباه بود'));
      cleanup();
    }
  });

  it('MEM-05f: is offered only for a settled list and only to who may do it; a reversed list says why', () => {
    render(page(settled('accountant_review'), { onReversePayrollRun: async () => {} }));
    expect(screen.queryByRole('button', { name: /برگرداندن لیست/ })).toBeNull();
    cleanup();
    render(page(settled('posted')));
    expect(screen.queryByRole('button', { name: /برگرداندن لیست/ })).toBeNull();
    cleanup();
    render(page(settled('reversed', { reversalReason: 'حقوق یک نفر اشتباه بود' }), { onReversePayrollRun: async () => {} }));
    expect(screen.getByText(/دوره دی ۱۴۰۵ · برگردانده‌شده/)).toBeTruthy();
    expect(screen.getByText(/حقوق یک نفر اشتباه بود/)).toBeTruthy();
    expect(screen.queryByText('نهایی‌شده')).toBeNull();
    expect(screen.queryByRole('button', { name: /برگرداندن لیست/ })).toBeNull();
  });
});
