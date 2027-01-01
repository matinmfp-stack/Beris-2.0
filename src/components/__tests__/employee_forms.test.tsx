// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { todayIsoDate } from '../../engine/jalali.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { HrAndAssetsView } from '../HrAndAssetsView.tsx';
import { appSnapshot, jsonResponse } from './appTestKit.tsx';

const person = (id: string, over: object = {}) => ({ id, businessId: 'biz_1', fullName: `همکار ${id}`, roleTitle: 'انباردار', phone: '02100000001', baseSalaryRial: 150_000_000, advancesRial: 20_000_000, hireDateIso: '2026-01-01', status: 'active', createdAt: '2026-01-01', ...over });
const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
const create = vi.fn(async (_period: string, _adjustments?: Record<string, unknown>) => {});
const open = (employees: object[]) =>
  render(
    <HrAndAssetsView workspace={appSnapshot({ enabledModules: ['hr_payroll'], employees }) as unknown as WorkspaceSnapshot} token="t" onRefreshWorkspace={async () => {}} onToast={() => {}} onCreatePayrollRun={create} />
  );

beforeEach(() => {
  sent.length = 0;
  create.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return jsonResponse({ employee: { id: 'x' } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('FIN-30: a file opens with what it holds and sends the corrected whole', async () => {
  open([person('یک')]);
  fireEvent.click(screen.getByRole('button', { name: 'ویرایش همکار یک' }));
  const form = within(screen.getByRole('form', { name: 'ویرایش همکار یک' }));
  expect((form.getByLabelText(/حقوق پایه/) as HTMLInputElement).value).toBe('15000000');
  expect((form.getByLabelText(/مساعده/) as HTMLInputElement).value).toBe('2000000');
  fireEvent.change(form.getByLabelText(/حقوق پایه/), { target: { value: '12.5' } });
  fireEvent.click(form.getByRole('button', { name: 'ذخیره' }));
  expect(form.getByRole('alert').textContent).toContain('حقوق پایه');
  fireEvent.change(form.getByLabelText(/حقوق پایه/), { target: { value: '18000000' } });
  fireEvent.click(form.getByRole('button', { name: 'ذخیره' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ url: '/api/hr/employees/یک', body: { fullName: 'همکار یک', baseSalaryRial: 180_000_000, advancesRial: 20_000_000, phone: '02100000001', hireDateIso: '2026-01-01' } });
});

it('FIN-30: ending says what follows and asks for the day; the file stays and can be taken up again', async () => {
  open([person('یک'), person('دو', { status: 'inactive', endDateIso: '2026-12-22' })]);
  fireEvent.click(screen.getByRole('button', { name: 'پایان همکاری همکار یک' }));
  const form = within(screen.getByRole('form', { name: 'پایان همکاری همکار یک' }));
  expect(form.getByText(/لیست حقوق/)).toBeTruthy();
  expect(form.getByText(/۲٬۰۰۰٬۰۰۰ تومان/)).toBeTruthy();
  fireEvent.click(form.getByRole('button', { name: 'بله، ثبت شود' }));
  await waitFor(() => expect(sent[0]).toEqual({ url: '/api/hr/employees/یک/status', body: { status: 'inactive', endDateIso: todayIsoDate() } }));
  expect(screen.getByText(/پایان همکاری در ۱۴۰۵/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'بازگشت همکار دو به کار' }));
  fireEvent.click(await screen.findByRole('button', { name: 'بله، برگشت' }));
  await waitFor(() => expect(sent.at(-1)).toEqual({ url: '/api/hr/employees/دو/status', body: { status: 'active' } }));
});

it('FIN-31: the list is made for those who work here and have a salary, and the others are named', async () => {
  open([person('یک'), person('دو', { status: 'inactive' }), person('سه', { baseSalaryRial: 0 })]);
  expect(screen.getByText(/حقوق پایه ندارند.*همکار سه/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'ایجاد لیست حقوق ماه' }));
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(Object.keys(create.mock.calls[0][1]!)).toEqual(['یک']);
  cleanup();
  open([person('سه', { baseSalaryRial: 0 })]);
  expect((screen.getByRole('button', { name: 'ایجاد لیست حقوق ماه' }) as HTMLButtonElement).disabled).toBe(true);
});
