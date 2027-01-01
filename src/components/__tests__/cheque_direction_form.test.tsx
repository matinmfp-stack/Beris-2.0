// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Party } from '../../engine/types.ts';
import { QuickActionModal } from '../ModalsAndPanels.tsx';

afterEach(cleanup);

const party = (id: string, name: string, type: Party['type']): Party => ({ id, businessId: 'b', name, type, phone: '', creditLimitRial: 0, createdAt: '2026-01-01' });
const parties = [party('p1', 'مشتری یک', 'customer'), party('p2', 'تأمین‌کننده دو', 'supplier')];

const open = (initialPartyId?: string) => {
  const submit = vi.fn(async (_payload: Record<string, unknown>) => {});
  render(
    <QuickActionModal modalType="check" parties={parties} products={[]} initialPartyId={initialPartyId} onClose={() => {}} onSubmitInvoice={vi.fn()} onSubmitCheck={submit} onSubmitExpense={vi.fn()} onSubmitParty={vi.fn()} />
  );
  return submit;
};
const fill = () => {
  fireEvent.change(screen.getByPlaceholderText('4059123456789012'), { target: { value: '4059123456789012' } });
  fireEvent.change(screen.getByPlaceholderText('۸۷۶۵۴۳'), { target: { value: '876543' } });
  fireEvent.change(screen.getByLabelText('نام بانک'), { target: { value: 'ملت' } });
  fireEvent.change(screen.getByLabelText('مبلغ (تومان)'), { target: { value: '5000000' } });
  fireEvent.change(screen.getByLabelText('تعداد روز تا سررسید'), { target: { value: '30' } });
};
const save = () => fireEvent.click(screen.getByRole('button', { name: 'تأیید و ثبت چک' }));
const radio = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement;

it('FIN-18: a cheque we give is recorded as ours, for the person who takes it', async () => {
  const submit = open();
  expect(radio(/دریافت کرده/).checked).toBe(true);
  fireEvent.click(radio(/خودمان/));
  fill();
  save();
  // Nobody is put in the place of the person who takes our money.
  expect((await screen.findByRole('alert')).textContent).toContain('گیرنده');
  expect(submit).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('گیرنده چک'), { target: { value: 'p2' } });
  expect(screen.getByText(/از بدهی شما به «تأمین‌کننده دو» کم می‌شود/)).toBeTruthy();
  save();
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0][0]).toMatchObject({ direction: 'payable', partyId: 'p2', amountRial: 50_000_000 });
});

it('FIN-18: a cheque we take is recorded as before', async () => {
  const submit = open('p1');
  expect(screen.getByText(/از بدهی «مشتری یک» به شما کم می‌شود/)).toBeTruthy();
  fill();
  save();
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0][0]).toMatchObject({ direction: 'receivable', partyId: 'p1' });
});

it('FIN-18: opened for a supplier, the form starts on the cheque we give', () => {
  open('p2');
  expect(radio(/خودمان/).checked).toBe(true);
});
