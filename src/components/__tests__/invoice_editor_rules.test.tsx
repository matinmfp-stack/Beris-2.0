// @vitest-environment jsdom
// The rules the old quick form kept for an invoice, kept by the invoice screen that replaced it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { addDaysIso } from '../../engine/jalali.ts';
import type { InvoiceType, Party, Product, WarehouseStockRow } from '../../engine/types.ts';
import { InvoiceEditor } from '../invoice/InvoiceEditor.tsx';

const context = vi.hoisted(() => ({ warehouses: [] as Array<{ id: string; name: string; isDefault?: boolean; createdAt?: string }>, authContext: undefined as unknown }));
vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => context }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  context.authContext = undefined;
  context.warehouses = [];
  localStorage.clear();
});

const party = (id: string, name: string, over: Partial<Party> = {}): Party =>
  ({ id, businessId: 'b', name, type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01', ...over }) as Party;
const product = (id: string, name: string, over: Partial<Product> = {}): Product =>
  ({ id, businessId: 'b', name, sku: id.toUpperCase(), unit: 'عدد', unitPriceRial: 500_000, costPriceRial: 400_000, stockQty: 50, minStockThreshold: 5, ...over }) as Product;

const clinic = party('p1', 'کلینیک', { paymentTermsDays: 7, contractDiscountBps: 1000 });
const cashOnly = party('p2', 'نقدی', { paymentTermsDays: 0 });
const plain = party('p3', 'قدیمی');
const maker = party('s1', 'تولیدی البرز', { type: 'supplier' });
const sugar = product('a', 'شکر');

type Mock = ReturnType<typeof vi.fn>;
type Over = { type?: InvoiceType; parties?: Party[]; products?: Product[]; warehouseStock?: WarehouseStockRow[]; initialPartyId?: string };
const props = (over: Over, onSubmitInvoice: Mock, onClose: Mock) => ({
  type: over.type ?? ('sale' as InvoiceType),
  parties: over.parties ?? [clinic, cashOnly, plain, maker],
  products: over.products ?? [sugar],
  warehouseStock: over.warehouseStock,
  initialPartyId: over.initialPartyId,
  invoices: [],
  businessName: 'پخش نمونه',
  onClose: onClose as never,
  onSubmitInvoice: onSubmitInvoice as never,
});
function open(over: Over = {}) {
  const onSubmitInvoice: Mock = vi.fn().mockResolvedValue(undefined);
  const onClose: Mock = vi.fn();
  const view = render(<InvoiceEditor {...props(over, onSubmitInvoice, onClose)} />);
  return { onSubmitInvoice, onClose, again: (next: Over) => view.rerender(<InvoiceEditor {...props({ ...over, ...next }, onSubmitInvoice, onClose)} />) };
}
const choose = (name: string, who = 'مشتری') => {
  const change = screen.queryByRole('button', { name: 'تغییر' });
  if (change) fireEvent.click(change);
  fireEvent.change(screen.getByRole('combobox', { name: who }), { target: { value: name.slice(0, 3) } });
  fireEvent.mouseDown(screen.getByRole('option', { name: new RegExp(name) }));
};
const find = () => screen.getByRole('combobox', { name: 'جست‌وجوی کالا' });
const add = (letters: string) => {
  fireEvent.change(find(), { target: { value: letters } });
  fireEvent.keyDown(find(), { key: 'Enter' });
};
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const valueOf = (label: string | RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;
const post = (name: string | RegExp = 'ثبت فاکتور') => fireEvent.click(screen.getByRole('button', { name }));
const sent = async (mock: Mock) => {
  await waitFor(() => expect(mock).toHaveBeenCalledTimes(1));
  return mock.mock.calls[0][0] as Record<string, unknown> & { lines: Array<Record<string, unknown>> };
};

describe('whose invoice it is', () => {
  it('is theirs when it is opened from the file of somebody', () => {
    open({ initialPartyId: 'p3' });
    expect(screen.getAllByText('قدیمی').length).toBeGreaterThan(0);
    expect(screen.queryByRole('combobox', { name: 'مشتری' })).toBeNull();
  });

  it('stays theirs when the list of parties is read again', () => {
    const { again } = open();
    choose('نقدی');
    again({ parties: [clinic, { ...cashOnly }, plain, maker].map((p) => ({ ...p })) });
    expect(screen.getAllByText('نقدی').length).toBeGreaterThan(0);
    expect(screen.queryByRole('combobox', { name: 'مشتری' })).toBeNull();
  });

  it('offers customers before suppliers in a sale, and leaves nobody out', () => {
    open({ parties: [maker, plain] });
    fireEvent.change(screen.getByRole('combobox', { name: 'مشتری' }), { target: { value: ' ' } });
    fireEvent.focus(screen.getByRole('combobox', { name: 'مشتری' }));
    const names = screen.getAllByRole('option').map((o) => o.textContent ?? '');
    expect(names[0]).toContain('قدیمی');
    expect(names[1]).toContain('تولیدی البرز');
    expect(names[1]).toContain('تأمین‌کننده');
  });
});

describe('the numbers of an invoice', () => {
  it('are sent exactly as typed in Persian digits, in rial', async () => {
    const { onSubmitInvoice } = open();
    choose('قدیمی');
    add('شکر');
    expect(valueOf('فی شکر (تومان)')).toBe('۵۰٬۰۰۰');
    type('تعداد شکر (عدد)', '۵');
    type('فی شکر (تومان)', '۲۵٬۰۰۰');
    type(/^تخفیف کل فاکتور/, '۵۰۰۰');
    post();
    const body = await sent(onSubmitInvoice);
    expect(body).toMatchObject({ lines: [{ productId: 'a', qty: 5, unitPriceRial: 250_000 }], invoiceDiscountRial: 50_000 });
    expect(body.zeroPriceConfirmed).toBeUndefined();
  });

  it('refuse 2.5 with a reason and post nothing, instead of selling 2', () => {
    const { onSubmitInvoice } = open();
    choose('قدیمی');
    add('شکر');
    type('تعداد شکر (عدد)', '2.5');
    fireEvent.blur(screen.getByLabelText('تعداد شکر (عدد)'));
    expect(screen.getByRole('alert').textContent).toContain('عدد صحیح');
    // The reason stands under the row in one line; inside the narrow box of the number it broke into a word a line and hid the number.
    const row = screen.getByRole('group', { name: /^ردیف ۱/ });
    expect(row.contains(screen.getByRole('alert'))).toBe(true);
    expect(row.querySelector('[data-qty]')?.contains(screen.getByRole('alert'))).toBe(false);
    expect(screen.getByRole('alert').textContent).toContain('تعداد');
    type('فی شکر (تومان)', 'abc');
    fireEvent.blur(screen.getByLabelText('فی شکر (تومان)'));
    const reasons = within(row).getAllByRole('alert');
    expect(reasons.some((r) => r.textContent?.startsWith('فی'))).toBe(true);
    expect(reasons.every((r) => r.parentElement === row)).toBe(true);
    post();
    expect(onSubmitInvoice).not.toHaveBeenCalled();
    expect(valueOf('تعداد شکر (عدد)')).toBe('2.5');
    type('تعداد شکر (عدد)', '');
    post();
    expect(onSubmitInvoice).not.toHaveBeenCalled();
    expect(screen.getByText('تعداد «شکر» را بنویسید.')).toBeTruthy();
  });
});

describe('the terms in the file of the party', () => {
  it('fill the days and the contract discount, say where the discount comes from, and are sent', async () => {
    const { onSubmitInvoice } = open();
    choose('کلینیک');
    add('شکر');
    type('تعداد شکر (عدد)', '3');
    expect([valueOf('مهلت تسویه (روز)'), valueOf(/^تخفیف کل فاکتور/)]).toEqual(['۷', '۱۵٬۰۰۰']);
    expect(screen.getByText('تخفیف قرارداد (۱۰٪)')).toBeTruthy();
    post();
    const body = await sent(onSubmitInvoice);
    expect(body).toMatchObject({ invoiceDiscountRial: 150_000, dueDateIso: addDaysIso(body.issueDateIso as string, 7) });
  });

  it('follow the chosen customer until the person types something else', async () => {
    const { onSubmitInvoice } = open();
    choose('قدیمی');
    add('شکر');
    type('تعداد شکر (عدد)', '3');
    expect([valueOf('مهلت تسویه (روز)'), valueOf(/^تخفیف کل فاکتور/)]).toEqual(['۳۰', '']);
    choose('نقدی');
    expect(valueOf('مهلت تسویه (روز)')).toBe('۰');
    choose('کلینیک');
    type(/^تخفیف کل فاکتور/, '');
    type('مهلت تسویه (روز)', '۲۰');
    expect([valueOf('مهلت تسویه (روز)'), valueOf(/^تخفیف کل فاکتور/)]).toEqual(['۲۰', '']);
    post();
    const body = await sent(onSubmitInvoice);
    expect(body).toMatchObject({ invoiceDiscountRial: 0, dueDateIso: addDaysIso(body.issueDateIso as string, 20) });
  });

  it('never give a purchase the discount of a customer', async () => {
    const { onSubmitInvoice } = open({ type: 'purchase' });
    choose('کلینیک', 'تأمین‌کننده');
    add('شکر');
    type('تعداد شکر (عدد)', '3');
    expect([valueOf('مهلت تسویه (روز)'), valueOf(/^تخفیف کل فاکتور/)]).toEqual(['۷', '']);
    post();
    expect(await sent(onSubmitInvoice)).toMatchObject({ invoiceDiscountRial: 0 });
  });
});

describe('who may post', () => {
  const posts = (kind: InvoiceType, held: string) => {
    context.authContext = { userId: 'u', businessId: 'b', active: true, permissions: [held], scopes: { costPriceAllowed: false } };
    open({ type: kind });
    const may = screen.queryByRole('button', { name: /^ثبت (برگشت|فاکتور)$/ }) !== null;
    expect(may || screen.queryByRole('button', { name: 'فرستادن برای تأیید' }) !== null).toBe(true);
    cleanup();
    return may;
  };
  it('a purchase return follows the purchase right', () => {
    expect(posts('purchase_return', 'procurement.purchase_order.approve')).toBe(true);
    expect(posts('purchase_return', 'sales.invoice.confirm')).toBe(false);
  });
  it('a sales return follows the sales right', () => {
    expect(posts('sale_return', 'sales.invoice.confirm')).toBe(true);
    expect(posts('sale_return', 'procurement.purchase_order.approve')).toBe(false);
  });
});

describe('the goods of a large business', () => {
  const goods = Array.from({ length: 300 }, (_, i) => product(`g${i}`, `کالای ${i}`, { sku: `K-${i}`, unit: 'بسته', unitPriceRial: 10_000 + i * 10, stockQty: i }));
  it('are found by their code, with what is in stock and their price', () => {
    open({ products: goods });
    fireEvent.change(find(), { target: { value: 'K-37' } });
    const option = within(screen.getByRole('listbox', { name: 'کالاهای پیداشده' })).getAllByRole('option')[0];
    expect(option.textContent).toContain('کالای 37');
    expect(option.textContent).toContain('۳۷ بسته');
    fireEvent.keyDown(find(), { key: 'Enter' });
    expect(valueOf('فی کالای 37 (تومان)')).toBe('۱٬۰۳۷');
  });

  it('are counted in the chosen warehouse only', () => {
    context.warehouses = [{ id: 'w1', name: 'مرکزی', isDefault: true, createdAt: '2026-01-01' }, { id: 'w2', name: 'شعبه', createdAt: '2026-01-02' }];
    open({ products: goods, warehouseStock: [{ productId: 'g37', warehouseId: 'w1', qty: 30 }, { productId: 'g37', warehouseId: 'w2', qty: 7 }] as WarehouseStockRow[] });
    fireEvent.change(find(), { target: { value: 'K-37' } });
    fireEvent.keyDown(find(), { key: 'Enter' });
    const row = () => screen.getByRole('group', { name: /^ردیف ۱/ });
    expect(row().textContent).toContain('۳۰ بسته');
    fireEvent.change(screen.getByLabelText('انبار'), { target: { value: 'w2' } });
    expect(row().textContent).toContain('۷ بسته');
    expect(row().textContent).not.toContain('۳۰ بسته');
  });
});

describe('an invoice paid by cheque', () => {
  it('is not posted without the Sayad number, the serial and the bank, and carries them when they are there', async () => {
    const { onSubmitInvoice } = open();
    choose('قدیمی');
    add('شکر');
    fireEvent.click(screen.getByRole('radio', { name: 'چک' }));
    post();
    expect(screen.getByRole('alert').textContent).toContain('۱۶ رقم');
    type('شناسه صیادی', '۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶');
    post();
    expect(screen.getByRole('alert').textContent).toContain('شماره سریال و نام بانک چک را وارد کنید.');
    expect(onSubmitInvoice).not.toHaveBeenCalled();
    type('سریال چک', ' ۹۹۱ ');
    type('بانک', 'ملت');
    post();
    const body = await sent(onSubmitInvoice);
    expect(body).toMatchObject({ paidCheckRial: 500_000, paidCashRial: 0, cheque: { sayadId: '1234567890123456', serialNumber: '۹۹۱', bankName: 'ملت' } });
  });
});
