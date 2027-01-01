// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { AccountantView } from '../AccountantView.tsx';
import { HrAndAssetsView } from '../HrAndAssetsView.tsx';
import { appSnapshot } from './appTestKit.tsx';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const save = vi.fn(async (_payload: { lines: Array<{ debitRial: number; creditRial: number }> }) => {});
const open = () => {
  save.mockClear();
  render(
    <AccountantView
      workspace={appSnapshot({}) as unknown as WorkspaceSnapshot}
      token={null}
      onUpdatePeriodLock={async () => {}}
      onCreateManualJournal={save}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'ثبت سند دستی تراز' }));
  fireEvent.change(screen.getByLabelText('شرح سند'), { target: { value: 'انتقال بین حساب‌ها' } });
};
const amounts = () => screen.getAllByLabelText(/^مبلغ ردیف/);
const typeBoth = (a: string, b = a) => [a, b].forEach((value, i) => fireEvent.change(amounts()[i], { target: { value } }));
const submit = () => fireEvent.submit(amounts()[0].closest('form')!);

describe('the manual entry form', () => {
  it('FIN-03: refuses an amount it cannot read exactly and never posts another one', () => {
    open();
    for (const bad of ['12.5', '-125', '۱۲٫۵', '12abc']) {
      typeBoth(bad);
      expect(amounts()[0].getAttribute('aria-invalid'), bad).toBe('true');
      expect(screen.getAllByText(/با عدد صحیح/).length, bad).toBeGreaterThan(0);
      expect((screen.getByRole('button', { name: 'ثبت قطعی سند تراز' }) as HTMLButtonElement).disabled, bad).toBe(true);
      submit();
    }
    // One readable side does not hide the other.
    typeBoth('125', '12.5');
    submit();
    expect(save).not.toHaveBeenCalled();
  });

  it('posts exactly what was typed', async () => {
    open();
    typeBoth('۱٬۲۵۰٬۰۰۰', '1250000');
    submit();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].lines.map((l) => [l.debitRial, l.creditRial])).toEqual([[12_500_000, 0], [0, 12_500_000]]);
  });
});

it('FIN-03: a payroll amount that cannot be read stops the list instead of becoming another number', async () => {
  const create = vi.fn(async () => {});
  const onToast = vi.fn();
  const employee = { id: 'e1', businessId: 'biz_1', fullName: 'مریم', roleTitle: '', phone: '', baseSalaryRial: 150_000_000, advancesRial: 0, hireDateIso: '2026-01-01', status: 'active', createdAt: '2026-01-01' };
  render(
    <HrAndAssetsView
      workspace={appSnapshot({ enabledModules: ['hr_payroll'], employees: [employee] }) as unknown as WorkspaceSnapshot}
      token="t"
      onRefreshWorkspace={async () => {}}
      onToast={onToast}
      onCreatePayrollRun={create}
    />
  );
  const overtime = screen.getByLabelText('اضافه‌کار مریم (تومان)');
  fireEvent.change(overtime, { target: { value: '12.55' } });
  fireEvent.blur(overtime);
  fireEvent.click(screen.getByRole('button', { name: 'ایجاد لیست حقوق ماه' }));
  await waitFor(() => expect(document.activeElement).toBe(overtime));
  expect(screen.getByRole('alert').textContent).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
});
