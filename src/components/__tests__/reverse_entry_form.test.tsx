// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { JournalEntry } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { AccountantView } from '../AccountantView.tsx';
import { InvoicesListView } from '../InvoicesAndInventoryView.tsx';
import { appSnapshot } from './appTestKit.tsx';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const entry = (over: Partial<JournalEntry>): JournalEntry => ({
  id: 'jrn_man_1', businessId: 'biz_1', dateIso: '2026-12-25', referenceType: 'manual', referenceId: 'manual_1', description: 'انتقال به بانک', createdBy: 'u', createdAt: '2026-12-25',
  lines: [{ accountCode: '1020', accountName: 'بانک', debitRial: 100, creditRial: 0 }, { accountCode: '1010', accountName: 'صندوق', debitRial: 0, creditRial: 100 }], ...over,
});
const expense = { id: 'exp_1', businessId: 'biz_1', title: 'اجاره', category: 'اجاره', amountRial: 100, paymentSource: 'bank', dateIso: '2026-12-25', status: 'confirmed', notes: '', createdAt: '2026-12-25' };
const workspace = (over: Record<string, unknown>) => appSnapshot(over) as unknown as WorkspaceSnapshot;
const reverseButtons = () => screen.queryAllByRole('button', { name: /^برگرداندن/ });

const ledger = (journalEntries: JournalEntry[], expenses: object[] = []) => {
  const reverse = vi.fn(async (_id: string, _reason: string) => {});
  render(<AccountantView workspace={workspace({ journalEntries, expenses })} token={null} onUpdatePeriodLock={async () => {}} onReverseEntry={reverse} />);
  return reverse;
};

it('FIN-16: a manual entry is taken back only after the reason is given', async () => {
  const reverse = ledger([entry({})]);
  fireEvent.click(reverseButtons()[0]);
  const form = within(screen.getByRole('form'));
  fireEvent.click(form.getByRole('button', { name: 'بله، برگردانده شود' }));
  expect(form.getByRole('alert').textContent).toContain('دلیل');
  expect(reverse).not.toHaveBeenCalled();
  reverse.mockRejectedValueOnce(new Error('دوره بسته است'));
  fireEvent.change(form.getByLabelText(/دلیل/), { target: { value: 'اشتباه ثبت شده بود' } });
  fireEvent.click(form.getByRole('button', { name: 'بله، برگردانده شود' }));
  // A refusal stays beside the form, with what was typed.
  await waitFor(() => expect(form.getByRole('alert').textContent).toContain('دوره بسته است'));
  fireEvent.click(form.getByRole('button', { name: 'بله، برگردانده شود' }));
  await waitFor(() => expect(reverse).toHaveBeenLastCalledWith('jrn_man_1', 'اشتباه ثبت شده بود'));
  await waitFor(() => expect(screen.queryByRole('form')).toBeNull());
});

it('FIN-16: only manual entries and expenses offer it, and not twice', () => {
  ledger(
    [
      entry({ id: 'a', reversedByEntryId: 'b' }),
      entry({ id: 'b', referenceType: 'reversal', isReversal: true, reversesEntryId: 'a', description: 'برگردان سند (اشتباه): انتقال به بانک', dateIso: '2026-12-26' }),
      entry({ id: 'c', referenceType: 'invoice' }),
      // Payroll posts with the kind of an expense, but there is no expense behind it.
      entry({ id: 'd', referenceType: 'expense', referenceId: 'run_1' }),
    ],
    [expense]
  );
  expect(reverseButtons()).toHaveLength(0);
  expect(screen.getByText(/برگردانده شد/)).toBeTruthy();
});

it('FIN-16: an expense is taken back from the list of expenses', async () => {
  const reverse = vi.fn(async () => {});
  const noop = () => {};
  render(
    <InvoicesListView mode="purchases" workspace={workspace({ expenses: [expense, { ...expense, id: 'exp_2', title: 'قبض برق', status: 'reversed' }] })} searchQuery="" onCreateInvoice={noop} onCreateReturn={noop} onConfirmDraft={noop} onReverseInvoice={noop} onSelectInvoice={noop} onInspectTrace={noop} onReverseExpense={reverse} />
  );
  fireEvent.click(screen.getByRole('button', { name: /هزینه‌های عملیاتی/ }));
  expect(screen.getByText('برگردانده شد')).toBeTruthy();
  expect(reverseButtons()).toHaveLength(1);
  fireEvent.click(reverseButtons()[0]);
  fireEvent.change(screen.getByLabelText(/دلیل/), { target: { value: 'تکراری بود' } });
  fireEvent.click(screen.getByRole('button', { name: 'بله، برگردانده شود' }));
  await waitFor(() => expect(reverse).toHaveBeenCalledWith('exp_1', 'تکراری بود'));
});
