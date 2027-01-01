// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { todayIsoDate } from '../../engine/jalali.ts';
import type { CheckRecord } from '../../engine/types.ts';
import { DetailPanel } from '../ModalsAndPanels.tsx';

afterEach(cleanup);

const check = (over: Partial<CheckRecord> = {}): CheckRecord => ({
  id: 'c1', businessId: 'biz_1', direction: 'receivable', partyId: 'p1', partyName: 'مشتری نمونه', sayadId: '1111111111111111', serialNumber: '123',
  bankName: 'بانک نمونه', amountRial: 50_000_000, issueDateIso: '2026-12-01', dueDateIso: '2026-12-20', status: 'in_flow', createdAt: '2026-12-01', updatedAt: '2026-12-01', ...over,
});
const open = (c: CheckRecord, allowed = true) => {
  const change = vi.fn(async () => {});
  const back = vi.fn(async (_check: CheckRecord, _reason: string) => {});
  render(
    <DetailPanel item={{ kind: 'check', check: c }} parties={[]} checks={[c]} onClose={() => {}} onChangeCheckStatus={change} onStepBackCheck={allowed ? back : undefined} onSendReminder={async () => {}} onConfirmDraft={async () => {}} onReverseInvoice={async () => {}} />
  );
  return { change, back };
};
const takeBack = async (button: string, back: ReturnType<typeof open>['back'], c: CheckRecord, says: RegExp) => {
  fireEvent.click(screen.getByRole('button', { name: button }));
  const form = within(screen.getByRole('form', { name: button }));
  expect(form.getByText(says)).toBeTruthy();
  fireEvent.click(form.getByRole('button', { name: /^بله/ }));
  expect(form.getByRole('alert').textContent).toContain('دلیل');
  expect(back).not.toHaveBeenCalled();
  fireEvent.change(form.getByLabelText(/دلیل/), { target: { value: 'اشتباه زده شد' } });
  fireEvent.click(form.getByRole('button', { name: /^بله/ }));
  await waitFor(() => expect(back).toHaveBeenCalledWith(c, 'اشتباه زده شد'));
};

it('FIN-21: every step that was pressed by mistake can be taken back, and it says what follows', async () => {
  for (const [over, says] of [
    [{ status: 'cleared' }, /از حساب بانک شما کم می‌شود/],
    [{ status: 'cleared', direction: 'payable' }, /به حساب بانک شما برمی‌گردد/],
    [{ status: 'bounced' }, /بدهی.*مشتری نمونه.*کم می‌شود/],
    [{ status: 'endorsed', endorsedToPartyName: 'تأمین‌کننده نمونه' }, /به بدهی شما به «تأمین‌کننده نمونه» اضافه می‌شود/],
    [{ status: 'deposited' }, /پیش از خواباندن/],
    [{ status: 'returned' }, /پیش از پس‌دادن/],
  ] as Array<[Partial<CheckRecord>, RegExp]>) {
    const c = check(over);
    const { back } = open(c);
    await takeBack('اصلاح آخرین گام', back, c, says);
    cleanup();
  }
});

it('FIN-21: a cheque registered by mistake is cancelled here, unless a document brought it', async () => {
  const c = check();
  const { back } = open(c);
  await takeBack('باطل‌کردن ثبت این چک', back, c, /به بدهی «مشتری نمونه» اضافه می‌شود/);
  cleanup();
  open(check({ settlementPaymentId: 's1' }));
  expect(screen.queryByRole('button', { name: 'باطل‌کردن ثبت این چک' })).toBeNull();
  expect(screen.getByText(/همان سند را برگردانید/)).toBeTruthy();
  cleanup();
  open(check({ status: 'cancelled' }));
  expect(screen.queryByRole('button', { name: /اصلاح آخرین گام|باطل‌کردن/ })).toBeNull();
  cleanup();
  open(check({ status: 'cleared' }), false);
  expect(screen.queryByRole('button', { name: 'اصلاح آخرین گام' })).toBeNull();
});

it('FIN-21: an endorsed cheque can bounce, and says that both debts come back', async () => {
  const { change } = open(check({ status: 'endorsed', endorsedToPartyName: 'تأمین‌کننده نمونه' }));
  fireEvent.click(screen.getByRole('button', { name: 'ثبت برگشت خوردن چک' }));
  const form = within(screen.getByRole('form', { name: 'ثبت برگشت چک' }));
  expect(form.getByText(/مشتری نمونه.*تأمین‌کننده نمونه/)).toBeTruthy();
  fireEvent.change(form.getByLabelText(/دلیل برگشت/), { target: { value: 'کسری موجودی' } });
  fireEvent.click(form.getByRole('button', { name: 'بله، برگشت خورد' }));
  await waitFor(() => expect(change).toHaveBeenCalledWith('c1', 'bounced', undefined, { reason: 'کسری موجودی', dateIso: todayIsoDate() }));
});

it('FIN-21: a cheque is given back with the reason and the day, in the words of its direction', async () => {
  for (const [over, button] of [
    [{}, 'پس‌دادن چک به صادرکننده'],
    [{ status: 'bounced' }, 'پس‌دادن چک به صادرکننده'],
    [{ direction: 'payable' }, 'پس‌گرفتن چک از گیرنده'],
  ] as Array<[Partial<CheckRecord>, string]>) {
    const { change } = open(check(over));
    fireEvent.click(screen.getByRole('button', { name: button }));
    const form = within(screen.getByRole('form', { name: button }));
    fireEvent.change(form.getByLabelText(/دلیل/), { target: { value: 'نقد پرداخت شد' } });
    fireEvent.click(form.getByRole('button', { name: /^بله/ }));
    await waitFor(() => expect(change).toHaveBeenCalledWith('c1', 'returned', undefined, { reason: 'نقد پرداخت شد', dateIso: todayIsoDate() }));
    cleanup();
  }
  open(check({ status: 'deposited' }));
  expect(screen.queryByRole('button', { name: /پس‌دادن/ })).toBeNull();
  cleanup();
  open(check({ status: 'returned', returnedReason: 'نقد پرداخت شد', returnedDateIso: '2026-12-22' }));
  expect(screen.getByText(/نقد پرداخت شد/)).toBeTruthy();
});
