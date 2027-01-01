// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Party, Product } from '../../engine/types.ts';
import { ProductFormModal } from '../ProductFormModal.tsx';
import { QuickActionModal } from '../ModalsAndPanels.tsx';

vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => ({ warehouses: [], authContext: undefined }) }));
afterEach(cleanup);

const product = (id: string, name: string, unitPriceRial: number, costPriceRial = 0) =>
  ({ id, businessId: 'b', sku: id, name, unit: 'کیلو', unitPriceRial, costPriceRial, stockQty: 50, minStockThreshold: 0 }) as Product;

function open(modalType: 'sale' | 'purchase' | 'expense' | 'settlement' = 'sale') {
  const onSubmitInvoice = vi.fn().mockResolvedValue(undefined);
  const onSubmitExpense = vi.fn().mockResolvedValue(undefined);
  render(
    <QuickActionModal
      modalType={modalType}
      initialPartyId="p1"
      parties={[{ id: 'p1', name: 'مشتری', type: 'customer' } as Party]}
      products={[product('a', 'شکر', 500_000), product('b', 'نمونه', 0)]}
      onClose={vi.fn()} onSubmitInvoice={onSubmitInvoice} onSubmitCheck={vi.fn()} onSubmitExpense={onSubmitExpense} onSubmitParty={vi.fn()}
    />
  );
  const pick = (name: string) => fireEvent.change(screen.getByDisplayValue(/انتخاب کالا/), { target: { value: name } });
  return { onSubmitInvoice, onSubmitExpense, pick };
}
const quantity = () => screen.getByLabelText(/^تعداد/) as HTMLInputElement;
const price = () => screen.getByLabelText(/^فی واحد/) as HTMLInputElement;
const type = (field: HTMLInputElement, value: string) => { fireEvent.change(field, { target: { value } }); fireEvent.blur(field); };
const save = () => fireEvent.click(screen.getByRole('button', { name: 'تأیید و ثبت قطعی' }));

describe('DSN-10, DSN-11: numbers of the sale form', () => {
  it('sends exactly what was typed in Persian digits, in rial', async () => {
    const { onSubmitInvoice, pick } = open();
    pick('a');
    expect(price().value).toBe('۵۰٬۰۰۰');
    type(quantity(), '۵');
    type(price(), '۲۵٬۰۰۰');
    type(screen.getByLabelText('تخفیف کل فاکتور (تومان)') as HTMLInputElement, '۵۰۰۰');
    save();
    await waitFor(() => expect(onSubmitInvoice).toHaveBeenCalledTimes(1));
    expect(onSubmitInvoice.mock.calls[0][0]).toMatchObject({
      lines: [{ productId: 'a', qty: 5, unitPriceRial: 250_000 }], invoiceDiscountRial: 50_000,
    });
    expect(onSubmitInvoice.mock.calls[0][0].zeroPriceConfirmed).toBeUndefined();
  });

  it('refuses 2.5 with a reason and posts nothing, instead of selling 2', () => {
    const { onSubmitInvoice, pick } = open();
    pick('a');
    type(quantity(), '2.5');
    expect(screen.getByRole('alert').textContent).toContain('عدد صحیح');
    expect(screen.queryByText('جمع قطعی فاکتور:')).toBeNull();
    save();
    expect(onSubmitInvoice).not.toHaveBeenCalled();
    expect(quantity().value).toBe('2.5');
    type(quantity(), '');
    save();
    expect(onSubmitInvoice).not.toHaveBeenCalled();
    expect(screen.getByText('تعداد «شکر» را بنویسید.')).toBeTruthy();
  });

  it('SAL-07: asks for the price of goods without one, and posts a zero only after a clear answer', async () => {
    const { onSubmitInvoice, pick } = open();
    pick('b');
    expect(price().value).toBe('');
    save();
    expect(screen.getByText('فی واحد «نمونه» را بنویسید.')).toBeTruthy();
    type(price(), '۰');
    save();
    expect(onSubmitInvoice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'رایگان است؛ ثبت شود' }));
    await waitFor(() => expect(onSubmitInvoice).toHaveBeenCalledTimes(1));
    expect(onSubmitInvoice.mock.calls[0][0]).toMatchObject({ lines: [{ unitPriceRial: 0 }], zeroPriceConfirmed: true });
  });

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
  it('keeps a refused number on its tab instead of losing it', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ProductFormModal open allProducts={[]} onClose={() => {}} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText(/نام کامل کالا/), { target: { value: 'پنیر' } });
    fireEvent.click(screen.getByRole('button', { name: /قیمت و نقطه/ }));
    const minimum = screen.getByLabelText('حداقل هشدار') as HTMLInputElement;
    type(minimum, '2.5');
    fireEvent.click(screen.getByRole('button', { name: /اطلاعات پایه/ }));
    expect((screen.getByLabelText('حداقل هشدار') as HTMLInputElement).value).toBe('2.5');
    fireEvent.submit(minimum.form!);
    expect(onSave).not.toHaveBeenCalled();
    type(minimum, '۳');
    type(screen.getByLabelText('قیمت فروش استاندارد (تومان)') as HTMLInputElement, '۱۲٬۰۰۰');
    fireEvent.submit(minimum.form!);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ minStockThreshold: 3, unitPriceRial: 120_000 });
  });
});
