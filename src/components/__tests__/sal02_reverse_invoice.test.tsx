// @vitest-environment jsdom
// SAL-02: a posted invoice is taken back from its own page, after what will change is shown and a reason is written.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InvoiceRecord } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { InvoicesListView } from '../InvoicesAndInventoryView.tsx';
import { DetailPanel } from '../ModalsAndPanels.tsx';
import { reversalEffectsFa } from '../ReverseInvoice.tsx';

const invoice = (over: Partial<InvoiceRecord> = {}) => ({
  id: 'inv_1', number: 'F-1', type: 'sale', docKind: 'invoice', status: 'confirmed', partyId: 'p_1', partyName: 'فروشگاه امید',
  issueDateIso: '2026-12-16', dueDateIso: '2026-12-16', grandTotalRial: 1_000_000, paidTotalRial: 200_000, paidCashRial: 200_000,
  paidBankRial: 0, paidCheckRial: 0, remainingCreditRial: 800_000, openBalanceRial: 500_000, createdBy: 'u1',
  lines: [{ productId: 'prd_1', description: 'کالا', qty: 2, unit: 'عدد', unitPriceRial: 500_000, netRial: 1_000_000 }], ...over,
}) as unknown as InvoiceRecord;

const panel = (inv: InvoiceRecord, onReverseInvoice?: (id: string, reason: string) => Promise<void>, askReverse?: boolean) =>
  render(
    <DetailPanel
      item={{ kind: 'invoice', invoice: inv, askReverse }} parties={[]} checks={[]} onClose={vi.fn()}
      onChangeCheckStatus={vi.fn(async () => {})} onSendReminder={vi.fn(async () => {})} onConfirmDraft={vi.fn(async () => {})}
      onReverseInvoice={onReverseInvoice}
    />
  );

afterEach(cleanup);

describe('SAL-02: taking a posted invoice back', () => {
  it('is not on the list row, where a press meant to open the invoice used to hit it', () => {
    const onSelectInvoice = vi.fn();
    const workspace = { invoices: [invoice({ trace: { label: '', details: [], documentIds: [], timestampIso: '' } } as never)], parties: [], products: [], batches: [], warehouses: [], checks: [], expenses: [], business: { settings: {} } } as unknown as WorkspaceSnapshot;
    render(
      <InvoicesListView
        mode="sales" workspace={workspace} searchQuery="" onCreateInvoice={vi.fn()} onCreateReturn={vi.fn()} onConfirmDraft={vi.fn()}
        onSelectInvoice={onSelectInvoice} onInspectTrace={vi.fn()}
      />
    );
    // One «برگردان» stays on the page: the filter for documents already taken back.
    expect(screen.getAllByRole('button', { name: /^برگردان/ })).toHaveLength(1);
    fireEvent.click(screen.getByText('فروشگاه امید'));
    expect(onSelectInvoice).toHaveBeenCalledTimes(1);
  });

  it('shows what will change and waits for a reason', async () => {
    const onReverse = vi.fn(async () => {});
    panel(invoice(), onReverse);
    fireEvent.click(screen.getByRole('button', { name: 'برگرداندن این فاکتور' }));
    expect(screen.getByText(/به موجودی انبار برمی‌گردد/)).toBeTruthy();
    const go = screen.getByRole('button', { name: 'بله، برگردانده شود' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/دلیل برگرداندن/), { target: { value: '  ' } });
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/دلیل برگرداندن/), { target: { value: ' قیمت اشتباه بود ' } });
    await act(async () => void fireEvent.click(go));
    expect(onReverse).toHaveBeenCalledExactlyOnceWith('inv_1', 'قیمت اشتباه بود');
  });

  it('is not offered to a person who may not do it, and opens on the question when the island asks', () => {
    panel(invoice());
    expect(screen.queryByRole('button', { name: 'برگرداندن این فاکتور' })).toBeNull();
    cleanup();
    panel(invoice(), vi.fn(async () => {}), true);
    expect(screen.getByLabelText(/دلیل برگرداندن/)).toBeTruthy();
  });

  it('tells who took it back and why', () => {
    panel(invoice({ status: 'reversed', reversal: { reason: 'قیمت اشتباه بود', byUserId: 'u', byName: 'مالک', atIso: '2026-12-20T08:00:00Z' } }));
    const step = screen.getByText('برگرداندن').closest('li')!;
    expect(step.textContent).toContain('مالک');
    expect(step.textContent).toContain('قیمت اشتباه بود');
  });

  it('counts the money and the goods the right way round', () => {
    const sale = reversalEffectsFa(invoice()).join('\n');
    expect(sale).toContain('ماندهٔ ۸۰٬۰۰۰ تومان از حساب فروشگاه امید');
    expect(sale).toContain('۳۰٬۰۰۰ تومان که بعداً برای آن پرداخت شده');
    expect(sale).toContain('۲۰٬۰۰۰ تومان پول نقد یا بانکیِ همین سند از صندوق یا بانک کم می‌شود');
    const bill = reversalEffectsFa(invoice({ type: 'purchase' })).join('\n');
    expect(bill).toContain('از موجودی انبار کم می‌شود');
    expect(bill).toContain('به صندوق یا بانک برمی‌گردد');
    expect(reversalEffectsFa(invoice(), [{ id: 'prd_1', kind: 'service' }]).join()).not.toContain('موجودی');
    expect(reversalEffectsFa(invoice(), [], [{ invoiceId: 'inv_1', status: 'in_flow' }]).join()).toContain('چک این سند باطل می‌شود');
  });
});
