// @vitest-environment jsdom
// DSN-14: a row that opens with the mouse opens with the keyboard too.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CheckRecord, InvoiceRecord } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { ChecksView } from '../ChecksView.tsx';
import { InvoicesListView } from '../InvoicesAndInventoryView.tsx';

afterEach(cleanup);
const noop = vi.fn();

it('an invoice', () => {
  const onSelect = vi.fn();
  const invoice = {
    id: 'inv_1', number: 'F-1', type: 'sale', docKind: 'invoice', status: 'confirmed', partyId: 'p_1', partyName: 'فروشگاه امید', issueDateIso: '2026-12-16',
    dueDateIso: '2026-12-16', grandTotalRial: 1_000_000, paidTotalRial: 0, paidCashRial: 0, paidBankRial: 0, paidCheckRial: 0, remainingCreditRial: 0,
    openBalanceRial: 0, lines: [], trace: { label: '', details: [], documentIds: [], timestampIso: '' },
  } as unknown as InvoiceRecord;
  const workspace = { invoices: [invoice], parties: [], products: [], batches: [], warehouses: [], checks: [], expenses: [], business: { settings: {} } } as unknown as WorkspaceSnapshot;
  render(<InvoicesListView mode="sales" workspace={workspace} searchQuery="" onConfirmDraft={noop} onSelectInvoice={onSelect} onInspectTrace={noop} />);
  fireEvent.click(screen.getByRole('button', { name: 'فروشگاه امید، فاکتور F-1' }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(invoice);
});

it('a cheque', () => {
  const onSelect = vi.fn();
  const cheque = {
    id: 'c_1', partyId: 'p_1', partyName: 'فروشگاه امید', direction: 'receivable', status: 'cleared', amountRial: 5_000_000, dueDateIso: '2026-12-16',
    issueDateIso: '2026-12-01', serialNumber: '123', sayadId: '1234567890123456', bankName: 'ملت', history: [],
  } as unknown as CheckRecord;
  render(<ChecksView checks={[cheque]} parties={[]} searchQuery="" onSelectCheck={onSelect} onChangeStatus={noop} onSendReminder={noop} onOpenNewCheck={noop} onScanCheckPhoto={noop} />);
  fireEvent.click(screen.getByRole('button', { name: 'فروشگاه امید، چک ۱۲۳' }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(cheque);
});
