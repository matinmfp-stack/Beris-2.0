// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { todayIsoDate } from '../../engine/jalali.ts';
import type { CheckRecord } from '../../engine/types.ts';
import { DetailPanel } from '../ModalsAndPanels.tsx';

afterEach(cleanup);

const check = (over: Partial<CheckRecord> = {}): CheckRecord => ({
  id: 'c1', businessId: 'biz_1', direction: 'receivable', partyId: 'p1', partyName: 'مشتری نمونه', sayadId: '1111111111111111', serialNumber: '123',
  bankName: 'بانک نمونه', amountRial: 50_000_000, issueDateIso: '2026-12-01', dueDateIso: '2026-12-20', status: 'deposited', createdAt: '2026-12-01', updatedAt: '2026-12-01', ...over,
});
const open = (c: CheckRecord) => {
  const change = vi.fn(async () => {});
  render(
    <DetailPanel item={{ kind: 'check', check: c }} parties={[]} checks={[c]} onClose={() => {}} onChangeCheckStatus={change} onSendReminder={async () => {}} onConfirmDraft={async () => {}} onReverseInvoice={async () => {}} />
  );
  return change;
};

it('FIN-20: a bounce asks for the reason and the day before anything is sent', async () => {
  const change = open(check());
  fireEvent.click(screen.getByRole('button', { name: 'ثبت برگشت خوردن چک' }));
  expect(change).not.toHaveBeenCalled();
  const form = within(screen.getByRole('form', { name: 'ثبت برگشت چک' }));
  expect(form.getByText(/مشتری نمونه/)).toBeTruthy();
  fireEvent.click(form.getByRole('button', { name: 'بله، برگشت خورد' }));
  expect(form.getByRole('alert').textContent).toContain('دلیل');
  expect(change).not.toHaveBeenCalled();
  fireEvent.change(form.getByLabelText(/دلیل برگشت/), { target: { value: 'کسری موجودی' } });
  fireEvent.click(form.getByRole('button', { name: 'بله، برگشت خورد' }));
  await waitFor(() => expect(change).toHaveBeenCalledWith('c1', 'bounced', undefined, { reason: 'کسری موجودی', dateIso: todayIsoDate() }));
});

it('FIN-20: a bounced cheque says when and why', () => {
  open(check({ status: 'bounced', bounceReason: 'کسری موجودی', bouncedDateIso: '2026-12-22' }));
  expect(screen.getByText(/کسری موجودی/)).toBeTruthy();
  expect(screen.getByText(/۱۴۰۵\/۱۰\/۰?۱/)).toBeTruthy();
});
