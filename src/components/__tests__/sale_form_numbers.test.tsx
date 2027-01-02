// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { addDaysIso, jalaliDateLabel, todayIsoDate } from '../../engine/jalali.ts';
import type { Party, Product } from '../../engine/types.ts';
import { PartiesView } from '../PartiesView.tsx';
import { PartyFormModal } from '../PartyFormModal.tsx';
import { ProductFormModal } from '../ProductFormModal.tsx';
import { QuickActionModal } from '../ModalsAndPanels.tsx';

vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => ({ warehouses: [], authContext: undefined }) }));
afterEach(cleanup);

const product = (id: string, name: string, unitPriceRial: number, costPriceRial = 0) =>
  ({ id, businessId: 'b', sku: id, name, unit: 'کیلو', unitPriceRial, costPriceRial, stockQty: 50, minStockThreshold: 0 }) as Product;

function open(modalType: 'expense' | 'settlement') {
  const onSubmitExpense = vi.fn().mockResolvedValue(undefined);
  render(
    <QuickActionModal
      modalType={modalType}
      initialPartyId="p1"
      parties={[{ id: 'p1', name: 'مشتری', type: 'customer' } as Party]}
      products={[product('a', 'شکر', 500_000), product('b', 'نمونه', 0)]}
      onClose={vi.fn()} onSubmitCheck={vi.fn()} onSubmitExpense={onSubmitExpense} onSubmitParty={vi.fn()}
    />
  );
  return { onSubmitExpense };
}
const type = (field: HTMLInputElement, value: string) => { fireEvent.change(field, { target: { value } }); fireEvent.blur(field); };

// The numbers of an invoice are in invoice_editor_rules.test.tsx: it has its own screen.
describe('DSN-10, DSN-11: numbers of the quick forms', () => {
  it('FIN-03: an expense of 12.5 toman is 125 rial, and a negative one is refused', async () => {
    const { onSubmitExpense } = open('expense');
    fireEvent.change(screen.getByPlaceholderText(/کرایه بار/), { target: { value: 'کرایه' } });
    const amount = screen.getByLabelText('مبلغ (تومان)') as HTMLInputElement;
    type(amount, '-125');
    expect((screen.getByText('تأیید و ثبت هزینه') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('منفی');
    type(amount, '12.5');
    fireEvent.click(screen.getByText('تأیید و ثبت هزینه'));
    await waitFor(() => expect(onSubmitExpense.mock.calls[0][0].amountRial).toBe(125));
  });
});

describe('numbers of the product form', () => {
  it('keeps a refused number on the sheet instead of losing it', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ProductFormModal open allProducts={[]} onClose={() => {}} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText(/نام کالا/), { target: { value: 'پنیر' } });
    const more = screen.getByRole('button', { name: /^بیشتر/ });
    fireEvent.click(more);
    const minimum = screen.getByLabelText('حداقل هشدار') as HTMLInputElement;
    type(minimum, '2.5');
    // Folding the rest away would take the unread number with it.
    fireEvent.click(more);
    expect((screen.getByLabelText('حداقل هشدار') as HTMLInputElement).value).toBe('2.5');
    fireEvent.submit(minimum.form!);
    expect(onSave).not.toHaveBeenCalled();
    type(minimum, '۳');
    type(screen.getByLabelText('قیمت فروش (تومان)') as HTMLInputElement, '۱۲٬۰۰۰');
    fireEvent.submit(minimum.form!);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ minStockThreshold: 3, unitPriceRial: 120_000 });
  });
});

describe('a received cheque', () => {
  it('starts without a due date, which is written on the cheque', () => {
    render(
      <QuickActionModal
        modalType="check"
        parties={[{ id: 'p1', name: 'کلینیک', type: 'customer', paymentTermsDays: 7 } as Party]}
        products={[]}
        onClose={vi.fn()} onSubmitCheck={vi.fn()} onSubmitExpense={vi.fn()} onSubmitParty={vi.fn()}
      />
    );
    expect((screen.getByLabelText('تعداد روز تا سررسید') as HTMLInputElement).value).toBe('');
  });
});

describe('the numbers in the file of a customer', () => {
  it('are typed in toman and Persian digits, and an emptied or too large one is not replaced', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<PartyFormModal open party={{ id: 'p', name: 'کلینیک', type: 'customer', creditLimitRial: 1_000_005, paymentTermsDays: 0, contractDiscountBps: 250 } as Party} users={[]} decides onClose={vi.fn()} onSave={onSave} />);
    const field = (name: RegExp) => screen.getByLabelText(name) as HTMLInputElement;
    const keep = () => fireEvent.click(screen.getByRole('button', { name: /ذخیره|ثبت/ }));
    expect(field(/مهلت|تسویه/).value).toBe('۰');
    expect(field(/تخفیف قراردادی/).value).toBe('۲٫۵');
    type(field(/مهلت|تسویه/), '');
    keep();
    type(field(/مهلت|تسویه/), '۱۵');
    type(field(/تخفیف قراردادی/), '۷۰');
    keep();
    expect(onSave).not.toHaveBeenCalled();
    type(field(/تخفیف قراردادی/), '۱۲');
    keep();
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ paymentTermsDays: 15, contractDiscountBps: 1200, creditLimitRial: 1_000_005 });
  });
});

describe('SAL-40: a promise to pay', () => {
  it('is for today or later, in toman, and a refusal stays beside the form', async () => {
    const onCreatePromise = vi.fn().mockRejectedValueOnce(new Error('سرور نپذیرفت')).mockResolvedValue(undefined);
    render(
      <PartiesView
        parties={[{ id: 'p', name: 'کلینیک', type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01' } as Party]}
        invoices={[]} checks={[]} journalEntries={[]} messages={[]} searchQuery="" initialSelectedPartyId="p"
        // A promise is taken from somebody the server takes it from, about somebody who owes.
        authContext={{ userId: 'u', businessId: 'b', active: true, isOwnerOrAdmin: true, effectiveRoleId: 'admin', activeRoles: ['admin'], permissions: [], scopes: {} } as never}
        partyBalances={[{ partyId: 'p', partyName: 'کلینیک', partyType: 'customer', netReceivableRial: 900_000, openChecksCount: 0, bouncedChecksCount: 0, maxOverdueDays: 0,
          aging: { currentRial: 900_000, days1To30Rial: 0, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0 }, riskScore: 0, riskLevel: 'کم', trace: {} } as never]}
        onInspectTrace={vi.fn()} onOpenNewParty={vi.fn()} onOpenSettlement={vi.fn()} onSendMessage={vi.fn()} onCreatePromise={onCreatePromise}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'قول پرداخت' }));
    const day = screen.getByLabelText('تاریخ قول پرداخت') as HTMLInputElement;
    const keep = () => fireEvent.click(screen.getByRole('button', { name: 'ثبت قول پرداخت' }));
    const today = todayIsoDate();
    expect(day.value).toBe(jalaliDateLabel(today));
    type(screen.getByLabelText('مبلغ قول پرداخت (تومان)') as HTMLInputElement, '۱۲۵۰۰');
    fireEvent.change(day, { target: { value: jalaliDateLabel(addDaysIso(today, -1)) } });
    fireEvent.blur(day);
    keep();
    expect(screen.getByRole('alert').textContent).toContain(`از ${jalaliDateLabel(today)} به بعد`);
    expect(onCreatePromise).not.toHaveBeenCalled();
    fireEvent.change(day, { target: { value: jalaliDateLabel(addDaysIso(today, 3)) } });
    keep();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('سرور نپذیرفت'));
    keep();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(onCreatePromise.mock.calls[1][0]).toMatchObject({ amountRial: 125_000, promisedDateIso: addDaysIso(today, 3) });
  });
});
