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

describe('SAL-07: the terms in the file of the customer reach the document', () => {
  const file = (id: string, name: string, over: Partial<Party>) => ({ id, name, type: 'customer', ...over }) as Party;
  const show = (modalType: 'sale' | 'purchase' | 'check') => {
    const onSubmitInvoice = vi.fn().mockResolvedValue(undefined);
    render(
      <QuickActionModal
        modalType={modalType}
        parties={[
          file('p1', 'کلینیک', { paymentTermsDays: 7, contractDiscountBps: 1000 }),
          file('p2', 'نقدی', { paymentTermsDays: 0 }),
          file('p3', 'قدیمی', {}),
        ]}
        products={[product('a', 'شکر', 500_000, 400_000)]}
        onClose={vi.fn()} onSubmitInvoice={onSubmitInvoice} onSubmitCheck={vi.fn()} onSubmitExpense={vi.fn()} onSubmitParty={vi.fn()}
      />
    );
    return onSubmitInvoice;
  };
  const days = () => screen.getByLabelText(/مهلت تسویه/) as HTMLInputElement;
  const discount = () => screen.getByLabelText('تخفیف کل فاکتور (تومان)') as HTMLInputElement;
  const party = (id: string) => fireEvent.change(screen.getByLabelText('طرف‌حساب'), { target: { value: id } });
  const goods = (qty: string) => {
    fireEvent.change(screen.getByDisplayValue(/انتخاب کالا/), { target: { value: 'a' } });
    type(quantity(), qty);
  };
  const sent = async (submit: ReturnType<typeof show>) => {
    save();
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    return submit.mock.calls[0][0];
  };

  it('fills the days and the contract discount, says where they come from, and sends them', async () => {
    const submit = show('sale');
    party('p1');
    goods('3');
    expect([days().value, discount().value]).toEqual(['۷', '۱۵٬۰۰۰']);
    expect(screen.getByText(/از پروندهٔ «کلینیک»: مهلت ۷ روز، تخفیف قراردادی ۱۰٪/)).toBeTruthy();
    const body = await sent(submit);
    expect(body).toMatchObject({ invoiceDiscountRial: 150_000, dueDateIso: addDaysIso(body.issueDateIso as string, 7) });
  });

  it('follows the chosen customer until the person types something else', async () => {
    const submit = show('sale');
    goods('3');
    party('p3');
    expect([days().value, discount().value]).toEqual(['۳۰', '']);
    party('p2');
    expect(days().value).toBe('۰');
    party('p1');
    type(discount(), '');
    type(days(), '۲۰');
    expect([days().value, discount().value]).toEqual(['۲۰', '']);
    const body = await sent(submit);
    expect(body).toMatchObject({ invoiceDiscountRial: 0, dueDateIso: addDaysIso(body.issueDateIso as string, 20) });
  });

  it('a purchase takes the days of the supplier and never the discount of a customer', async () => {
    const submit = show('purchase');
    party('p1');
    goods('3');
    expect([days().value, discount().value]).toEqual(['۷', '']);
    expect(await sent(submit)).toMatchObject({ invoiceDiscountRial: 0 });
  });

  it('a received cheque starts without a due date, which is written on the cheque', () => {
    show('check');
    expect((screen.getByLabelText('تعداد روز تا سررسید') as HTMLInputElement).value).toBe('');
  });
});

describe('the numbers in the file of a customer', () => {
  it('are typed in toman and Persian digits, and an emptied or too large one is not replaced', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<PartyFormModal open party={{ id: 'p', name: 'کلینیک', type: 'customer', creditLimitRial: 1_000_005, paymentTermsDays: 0, contractDiscountBps: 250 } as Party} users={[]} onClose={vi.fn()} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: /اعتبار، تعرفه/ }));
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
        onInspectTrace={vi.fn()} onOpenNewParty={vi.fn()} onOpenSettlement={vi.fn()} onSendMessage={vi.fn()} onCreatePromise={onCreatePromise}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /قول پرداخت/ }));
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
