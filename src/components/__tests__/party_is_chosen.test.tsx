// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Party, Product } from '../../engine/types.ts';
import { QuickActionModal } from '../ModalsAndPanels.tsx';

vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => ({ warehouses: [], authContext: undefined }) }));
afterEach(cleanup);

const parties = [
  { id: 'sup', name: 'پخش نمونه', type: 'supplier' },
  { id: 'cus', name: 'کلینیک نمونه', type: 'customer' },
] as Party[];
const rice = { id: 'a', businessId: 'b', sku: 'a', name: 'برنج', unit: 'کیسه', unitPriceRial: 500_000, costPriceRial: 400_000, stockQty: 50 } as Product;

function open(modalType: 'sale' | 'settlement' | 'expense', initialPartyId?: string) {
  const sent = { invoice: vi.fn().mockResolvedValue(undefined), settlement: vi.fn().mockResolvedValue(undefined), expense: vi.fn().mockResolvedValue(undefined) };
  const view = render(
    <QuickActionModal
      modalType={modalType} parties={parties} products={[rice]} initialPartyId={initialPartyId} onClose={vi.fn()}
      onSubmitInvoice={sent.invoice} onSubmitCheck={vi.fn()} onSubmitExpense={sent.expense} onSubmitParty={vi.fn()} onSubmitSettlement={sent.settlement}
    />
  );
  return { ...sent, ...view };
}
const partyField = () => screen.getByLabelText('طرف‌حساب') as HTMLSelectElement;
const type = (label: string, value: string) => { const field = screen.getByLabelText(label); fireEvent.change(field, { target: { value } }); fireEvent.blur(field); };

describe('FIN-14: money goes only to somebody who was chosen', () => {
  it('a receipt starts without a party and is not saved without one', async () => {
    const { settlement } = open('settlement');
    expect(partyField().value).toBe('');
    type('مبلغ (تومان)', '1000');
    const save = screen.getByRole('button', { name: 'تأیید و صدور سند تسویه' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(partyField(), { target: { value: 'sup' } });
    expect((screen.getByLabelText('نوع تراکنش') as HTMLSelectElement).value).toBe('pay');
    fireEvent.change(partyField(), { target: { value: 'cus' } });
    expect((screen.getByLabelText('نوع تراکنش') as HTMLSelectElement).value).toBe('receive');
    fireEvent.click(save);
    await waitFor(() => expect(settlement).toHaveBeenCalledWith(expect.objectContaining({ partyId: 'cus', direction: 'receive', amountRial: 10_000 })));
  });

  it('a sale says that the customer is missing', async () => {
    const { invoice } = open('sale');
    expect(partyField().value).toBe('');
    fireEvent.change(screen.getByDisplayValue(/انتخاب کالا/), { target: { value: 'a' } });
    expect(screen.getByText('جمع قطعی فاکتور:')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ثبت قطعی' }));
    expect(screen.getByText('طرف‌حساب را انتخاب کنید.')).toBeTruthy();
    expect(invoice).not.toHaveBeenCalled();
    fireEvent.change(partyField(), { target: { value: 'cus' } });
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ثبت قطعی' }));
    await waitFor(() => expect(invoice.mock.calls[0]?.[0]).toMatchObject({ partyId: 'cus' }));
  });

  it('opened from the file of somebody, it is theirs', () => {
    open('settlement', 'sup');
    expect(partyField().value).toBe('sup');
  });
});

describe('FIN-15: the category of an expense', () => {
  it('is seen in the form, and is not called transport unless somebody says so', async () => {
    const { expense } = open('expense');
    expect((screen.getByLabelText('دسته‌بندی (اختیاری)') as HTMLInputElement).value).toBe('');
    type('شرح هزینه', 'اینترنت دفتر');
    type('مبلغ (تومان)', '1000');
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ثبت هزینه' }));
    await waitFor(() => expect(expense).toHaveBeenCalledWith(expect.objectContaining({ category: undefined })));
    type('دسته‌بندی (اختیاری)', 'قبوض و اینترنت');
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ثبت هزینه' }));
    await waitFor(() => expect(expense).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'قبوض و اینترنت' })));
  });
});
