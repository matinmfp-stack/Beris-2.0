// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { InvoiceType, Party, Product } from '../../engine/types.ts';
import { ConflictHttpError } from '../../lib/apiClient.ts';
import { InvoiceEditor } from '../invoice/InvoiceEditor.tsx';

const context = vi.hoisted(() => ({ warehouses: [] as Array<{ id: string; name: string; isDefault: boolean; createdAt: string }>, authContext: undefined as unknown }));
vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => context }));
const someone = (over: Record<string, unknown> = {}) => ({
  userId: 'usr_1', businessId: 'b', active: true, effectiveRoleId: 'buyer', activeRoles: ['buyer'], isOwnerOrAdmin: false,
  permissions: ['procurement.purchase_order.create'], scopes: { costPriceAllowed: true }, ...over,
});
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
  ({ id, businessId: 'b', name, sku: id.toUpperCase(), unit: 'عدد', unitPriceRial: 1_000_000, costPriceRial: 700_000, stockQty: 50, minStockThreshold: 5, ...over }) as Product;

const shop = party('c1', 'فروشگاه خرده');
const maker = party('s1', 'تولیدی البرز', { type: 'supplier', paymentTermsDays: 45 });
const oil = product('oil', 'روغن مایع', { unitPriceRial: 950_000, costPriceRial: 700_000, stockQty: 5 });
const syrup = product('syr', 'شربت سرفه', { trackBatches: true, costPriceRial: 400_000 });
const fresh = product('new', 'کالای تازه', { costPriceRial: 0 });

type Mock = ReturnType<typeof vi.fn>;
function open(type: InvoiceType, over: { onSubmitInvoice?: Mock; onCreateParty?: Mock } = {}) {
  const onSubmitInvoice: Mock = over.onSubmitInvoice ?? vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <InvoiceEditor
      type={type}
      parties={[shop, maker]}
      products={[oil, syrup, fresh]}
      invoices={[]}
      businessName="پخش نمونه"
      onClose={onClose}
      onSubmitInvoice={onSubmitInvoice as never}
      onCreateParty={over.onCreateParty as never}
    />
  );
  return { onSubmitInvoice, onClose };
}
const choose = (label: string, name: string) => {
  fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value: name.slice(0, 3) } });
  fireEvent.mouseDown(screen.getByRole('option', { name: new RegExp(name) }));
};
const find = () => screen.getByRole('combobox', { name: 'جست‌وجوی کالا' });
const add = (letters: string) => {
  fireEvent.change(find(), { target: { value: letters } });
  fireEvent.keyDown(find(), { key: 'Enter' });
};
const payloadOf = (mock: Mock, call = 0) => mock.mock.calls[call][0] as { lines: Array<Record<string, unknown>> } & Record<string, unknown>;
const refusal = (message: string, payload: Record<string, unknown>) => new ConflictHttpError(message, undefined, undefined, payload);

describe('a purchase on the invoice screen', () => {
  it('is written for a supplier, at what the goods cost last, and says it is a purchase', async () => {
    const { onSubmitInvoice, onClose } = open('purchase');
    expect(screen.getByRole('heading', { name: 'فاکتور خرید' })).toBeTruthy();
    // suppliers come first; nobody is left out
    fireEvent.change(screen.getByRole('combobox', { name: 'تأمین‌کننده' }), { target: { value: ' ' } });
    const offered = screen.getAllByRole('option').map((o) => o.textContent ?? '');
    expect(offered[0]).toContain('تولیدی البرز');
    expect(offered[1]).toContain('فروشگاه خرده');
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('روغن');
    fireEvent.change(screen.getByLabelText('تعداد روغن مایع (عدد)'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت فاکتور' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(payloadOf(onSubmitInvoice)).toMatchObject({ type: 'purchase', partyId: 's1', paidCashRial: 0 });
    expect(payloadOf(onSubmitInvoice).lines).toEqual([{ productId: 'oil', description: 'روغن مایع', qty: 12, unit: 'عدد', unitPriceRial: 700_000 }]);
    // the supplier's own terms: 45 days
    expect((screen.getByLabelText('مهلت تسویه (روز)') as HTMLInputElement).value).toBe('۴۵');
  });

  it('shows what is in stock as a fact: a quantity above it is no warning, and nothing is said of what the row earns', () => {
    context.authContext = someone();
    open('purchase');
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('روغن');
    fireEvent.change(screen.getByLabelText('تعداد روغن مایع (عدد)'), { target: { value: '40' } });
    const row = screen.getByRole('group', { name: 'ردیف ۱: روغن مایع' });
    expect(row.textContent).toContain('موجودی ۵ عدد');
    expect(row.textContent).not.toContain('فقط');
    expect(row.textContent).not.toContain('سود');
  });

  it('says when the price typed is dearer than before, and when it passes the price the goods are sold at', () => {
    open('purchase');
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('روغن');
    const row = screen.getByRole('group', { name: 'ردیف ۱: روغن مایع' });
    const price = within(row).getByLabelText('فی روغن مایع (تومان)');
    expect(row.textContent).not.toContain('گران‌تر');
    fireEvent.change(price, { target: { value: '80000' } });
    expect(row.textContent).toContain('گران‌تر از میانگین خرید (۷۰٬۰۰۰)');
    fireEvent.change(price, { target: { value: '99000' } });
    expect(row.textContent).toContain('بالاتر از قیمت فروش (۹۵٬۰۰۰)');
    fireEvent.change(price, { target: { value: '60000' } });
    expect(row.textContent).not.toContain('گران‌تر');
    expect(row.textContent).not.toContain('بالاتر');
  });

  it('leaves the price empty for goods never bought before, and says so', () => {
    open('purchase');
    add('کالای');
    const row = screen.getByRole('group', { name: 'ردیف ۱: کالای تازه' });
    expect((within(row).getByLabelText('فی کالای تازه (تومان)') as HTMLInputElement).value).toBe('');
    expect(row.textContent).toContain('خرید قبلی ندارد');
  });

  it('asks for the lot and the day it expires of goods kept by lot, and sends them', async () => {
    const { onSubmitInvoice, onClose } = open('purchase');
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('شربت');
    add('روغن');
    const row = screen.getByRole('group', { name: 'ردیف ۱: شربت سرفه' });
    expect(within(screen.getByRole('group', { name: 'ردیف ۲: روغن مایع' })).queryByLabelText(/شماره لات/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ثبت فاکتور' }));
    expect(screen.getByRole('alert').textContent).toContain('شماره لات و تاریخ انقضای «شربت سرفه» را وارد کنید.');
    expect(onSubmitInvoice).not.toHaveBeenCalled();
    fireEvent.change(within(row).getByLabelText('شماره لات شربت سرفه'), { target: { value: ' L-77 ' } });
    const day = within(row).getByLabelText('تاریخ انقضای شربت سرفه');
    fireEvent.change(day, { target: { value: '۱۴۰۷/۰۱/۳۱' } });
    fireEvent.blur(day);
    fireEvent.click(screen.getByRole('button', { name: 'ثبت فاکتور' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(payloadOf(onSubmitInvoice).lines[0]).toMatchObject({ productId: 'syr', lotNumber: 'L-77', expiryDateIso: '2028-04-19' });
    expect(payloadOf(onSubmitInvoice).lines[1]).not.toHaveProperty('lotNumber');
  });

  it('asks when the goods were already received without an invoice, and posts once told it is another purchase', async () => {
    const onSubmitInvoice = vi
      .fn()
      .mockRejectedValueOnce(refusal('این کالاها با رسید انبار GRN-4 رسیده‌اند و فاکتور ندارند.', { uninvoicedReceipts: [{ id: 'g4' }] }))
      .mockResolvedValue(undefined);
    const { onClose } = open('purchase', { onSubmitInvoice });
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('روغن');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت فاکتور' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('GRN-4'));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('note', { name: 'ثبت بی‌پاسخ' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'خرید جداگانه است؛ ثبت شود' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(payloadOf(onSubmitInvoice, 0)).not.toHaveProperty('separateFromReceipts');
    expect(payloadOf(onSubmitInvoice, 1)).toMatchObject({ type: 'purchase', separateFromReceipts: true });
  });

  it('does not ask twice whether free goods are free when another question follows', async () => {
    const onSubmitInvoice = vi.fn().mockRejectedValueOnce(refusal('رسید بی‌فاکتور دارد.', { uninvoicedReceipts: [{ id: 'g4' }] })).mockResolvedValue(undefined);
    const { onClose } = open('purchase', { onSubmitInvoice });
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('روغن');
    fireEvent.change(screen.getByLabelText('فی روغن مایع (تومان)'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت فاکتور' }));
    fireEvent.click(screen.getByRole('button', { name: 'رایگان است؛ ثبت شود' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'خرید جداگانه است؛ ثبت شود' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'خرید جداگانه است؛ ثبت شود' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(payloadOf(onSubmitInvoice, 1)).toMatchObject({ zeroPriceConfirmed: true, separateFromReceipts: true });
  });

  it('keeps a half-written purchase apart from half-written sales, with its lots', () => {
    context.authContext = someone();
    const first = open('purchase');
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('شربت');
    fireEvent.change(screen.getByLabelText('شماره لات شربت سرفه'), { target: { value: 'L-77' } });
    fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
    expect(first.onClose).toHaveBeenCalledWith(true);
    cleanup();
    open('sale');
    expect(screen.queryByRole('region', { name: 'فاکتورهای نیمه‌کارهٔ من' })).toBeNull();
    cleanup();
    open('purchase');
    fireEvent.click(screen.getByRole('button', { name: 'ادامهٔ فاکتور نیمه‌کارهٔ تولیدی البرز' }));
    expect((screen.getByLabelText('شماره لات شربت سرفه') as HTMLInputElement).value).toBe('L-77');
  });

  it('lets a buyer add a supplier who is not in the list, and does not offer it to a seller', async () => {
    context.authContext = someone();
    const onCreateParty = vi.fn().mockResolvedValue('s9');
    open('purchase', { onCreateParty });
    const who = screen.getByRole('combobox', { name: 'تأمین‌کننده' });
    fireEvent.change(who, { target: { value: 'پخش شمال' } });
    fireEvent.mouseDown(screen.getByRole('option', { name: 'ساختن تأمین‌کنندهٔ تازه: پخش شمال' }));
    const form = screen.getByRole('form', { name: 'تأمین‌کنندهٔ تازه' });
    expect((within(form).getByLabelText('نام تأمین‌کننده') as HTMLInputElement).value).toBe('پخش شمال');
    fireEvent.submit(form);
    await waitFor(() => expect(onCreateParty).toHaveBeenCalledWith({ name: 'پخش شمال', phone: '', type: 'supplier' }));
    cleanup();
    context.authContext = someone({ effectiveRoleId: 'sales', activeRoles: ['sales'], permissions: ['sales.customer.manage'] });
    open('purchase', { onCreateParty });
    fireEvent.change(screen.getByRole('combobox', { name: 'تأمین‌کننده' }), { target: { value: 'پخش شمال' } });
    expect(screen.queryByRole('option', { name: /ساختن تأمین‌کنندهٔ تازه/ })).toBeNull();
  });

  it('says which way the goods go through the warehouse', () => {
    context.warehouses = [
      { id: 'w1', name: 'انبار مرکزی', isDefault: true, createdAt: '2026-01-01' },
      { id: 'w2', name: 'انبار شرق', isDefault: false, createdAt: '2026-02-01' },
    ];
    open('purchase');
    expect(screen.getByText('به انبار')).toBeTruthy();
    cleanup();
    open('purchase_return');
    expect(screen.getByText('از انبار')).toBeTruthy();
  });
});

describe('a purchase return on the invoice screen', () => {
  it('leaves the price to the purchase: the server answers with it, it is shown, and the next press posts it', async () => {
    const onSubmitInvoice = vi
      .fn()
      .mockRejectedValueOnce(
        refusal('فی از فاکتور خرید گذاشته شد.', {
          returnOrigin: { id: 'inv_12', number: 'PUR-12' },
          returnLines: [{ productId: 'oil', description: 'روغن مایع', qty: 3, unit: 'عدد', unitPriceRial: 680_000, discountRial: 40_000 }],
        })
      )
      .mockResolvedValue(undefined);
    const { onClose } = open('purchase_return', { onSubmitInvoice });
    expect(screen.getByRole('heading', { name: 'برگشت از خرید' })).toBeTruthy();
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('روغن');
    fireEvent.change(screen.getByLabelText('تعداد روغن مایع (عدد)'), { target: { value: '3' } });
    const price = () => screen.getByLabelText('فی روغن مایع (تومان)') as HTMLInputElement;
    expect(price().value).toBe('');
    expect(price().placeholder).toBe('از فاکتور خرید');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت برگشت' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('فی و تخفیف از فاکتور خرید PUR-12 گذاشته شد'));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(price().value).toBe('۶۸٬۰۰۰');
    expect((screen.getByLabelText(/^تخفیف کل فاکتور/) as HTMLInputElement).value).toBe('۴٬۰۰۰');
    expect(payloadOf(onSubmitInvoice, 0)).not.toHaveProperty('originalInvoiceId');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت برگشت' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(payloadOf(onSubmitInvoice, 1)).toMatchObject({ type: 'purchase_return', originalInvoiceId: 'inv_12', invoiceDiscountRial: 40_000 });
    expect(payloadOf(onSubmitInvoice, 1).lines[0]).toMatchObject({ productId: 'oil', qty: 3, unitPriceRial: 680_000 });
  });

  it('names the button a person really has when it says to press again', async () => {
    // Somebody who prepares a return and may not post it has «فرستادن برای تأیید», not «ثبت برگشت».
    context.authContext = someone();
    const onSubmitInvoice = vi
      .fn()
      .mockRejectedValueOnce(refusal('فی از فاکتور خرید گذاشته شد.', { returnOrigin: { id: 'inv_12', number: 'PUR-12' }, returnLines: [{ productId: 'oil', description: 'روغن مایع', qty: 1, unit: 'عدد', unitPriceRial: 680_000 }] }))
      .mockResolvedValue(undefined);
    open('purchase_return', { onSubmitInvoice });
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('روغن');
    fireEvent.click(screen.getByRole('button', { name: 'فرستادن برای تأیید' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('دکمهٔ «فرستادن برای تأیید» را دوباره بزنید'));
  });

  it('asks which purchase it was, and can be posted without one only at a price that was typed', async () => {
    const candidates = { originalInvoiceCandidates: [{ id: 'inv_12', number: 'PUR-12', issueDateIso: '2026-11-02' }, { id: 'inv_15', number: 'PUR-15', issueDateIso: '2026-12-01' }] };
    const onSubmitInvoice = vi.fn().mockRejectedValueOnce(refusal('کدام خرید؟', candidates)).mockRejectedValueOnce(refusal('کدام خرید؟', candidates)).mockResolvedValue(undefined);
    const { onClose } = open('purchase_return', { onSubmitInvoice });
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('روغن');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت برگشت' }));
    const question = await screen.findByRole('group', { name: 'این کالا با کدام فاکتور خریده شده بود؟' });
    fireEvent.click(within(question).getByRole('button', { name: /PUR-15/ }));
    await waitFor(() => expect(onSubmitInvoice).toHaveBeenCalledTimes(2));
    expect(payloadOf(onSubmitInvoice, 1)).toMatchObject({ originalInvoiceId: 'inv_15' });
    // none of them: the price has to be written then
    fireEvent.click(await screen.findByRole('button', { name: 'در بریس فاکتور خرید ندارد؛ با فی نوشته‌شده ثبت شود' }));
    expect(screen.getByRole('alert').textContent).toContain('فی «روغن مایع» را بنویسید.');
    expect(onSubmitInvoice).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText('فی روغن مایع (تومان)'), { target: { value: '65000' } });
    fireEvent.click(screen.getByRole('button', { name: 'در بریس فاکتور خرید ندارد؛ با فی نوشته‌شده ثبت شود' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(payloadOf(onSubmitInvoice, 2)).toMatchObject({ withoutOriginalInvoice: true });
    expect(payloadOf(onSubmitInvoice, 2)).not.toHaveProperty('originalInvoiceId');
    expect(payloadOf(onSubmitInvoice, 2).lines[0]).toMatchObject({ unitPriceRial: 650_000 });
  });

  it('warns of a quantity above what is in stock, as the goods leave', () => {
    open('purchase_return');
    add('روغن');
    fireEvent.change(screen.getByLabelText('تعداد روغن مایع (عدد)'), { target: { value: '9' } });
    expect(screen.getByRole('group', { name: 'ردیف ۱: روغن مایع' }).textContent).toContain('فقط ۵ عدد هست');
  });

  it('forgets the prices of one supplier’s purchase when another supplier is chosen', async () => {
    const onSubmitInvoice = vi.fn().mockRejectedValueOnce(
      refusal('فی گذاشته شد.', { returnOrigin: { id: 'inv_12', number: 'PUR-12' }, returnLines: [{ productId: 'oil', description: 'روغن مایع', qty: 1, unit: 'عدد', unitPriceRial: 680_000 }] })
    );
    open('purchase_return', { onSubmitInvoice });
    choose('تأمین‌کننده', 'تولیدی البرز');
    add('روغن');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت برگشت' }));
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'تغییر' }));
    choose('تأمین‌کننده', 'فروشگاه خرده');
    expect((screen.getByLabelText('فی روغن مایع (تومان)') as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('a sale return on the invoice screen', () => {
  it('is written for a customer at the sale price, has no cheque among its ways of settling, and asks for lots', async () => {
    const { onSubmitInvoice } = open('sale_return');
    expect(screen.getByRole('heading', { name: 'برگشت از فروش' })).toBeTruthy();
    expect(within(screen.getByRole('radiogroup', { name: 'نحوه تسویه' })).getAllByRole('radio').map((r) => r.textContent)).toEqual(['نسیه', 'نقد', 'کارت یا حواله']);
    choose('مشتری', 'فروشگاه خرده');
    add('شربت');
    expect((screen.getByLabelText('فی شربت سرفه (تومان)') as HTMLInputElement).value).toBe('۱۰۰٬۰۰۰');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت برگشت' }));
    expect(screen.getByRole('alert').textContent).toContain('شماره لات و تاریخ انقضای «شربت سرفه»');
    expect(onSubmitInvoice).not.toHaveBeenCalled();
    // the goods come back: what is in stock is no limit
    fireEvent.change(screen.getByLabelText('تعداد شربت سرفه (عدد)'), { target: { value: '90' } });
    expect(screen.getByRole('group', { name: 'ردیف ۱: شربت سرفه' }).textContent).not.toContain('فقط');
  });

  it('remembers «it is another return» through the question that follows it', async () => {
    const onSubmitInvoice = vi
      .fn()
      .mockRejectedValueOnce(refusal('برگشت RET-3 در انبار ثبت شده و بستانکار نشده است.', { uncreditedCustomerReturns: [{ id: 'r3', number: 'RET-3' }] }))
      .mockRejectedValueOnce(refusal('کدام فروش؟', { originalInvoiceCandidates: [{ id: 'inv_7', number: 'INV-7', issueDateIso: '2026-12-01' }] }))
      .mockResolvedValue(undefined);
    const { onClose } = open('sale_return', { onSubmitInvoice });
    choose('مشتری', 'فروشگاه خرده');
    add('روغن');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت برگشت' }));
    fireEvent.click(await screen.findByRole('button', { name: 'برگشت جداگانه است؛ ثبت شود' }));
    const question = await screen.findByRole('group', { name: 'این کالا با کدام فاکتور فروخته شده بود؟' });
    expect(within(question).getByRole('button', { name: 'هیچ‌کدام؛ با بهای فعلی ثبت شود' })).toBeTruthy();
    fireEvent.click(within(question).getByRole('button', { name: /INV-7/ }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(payloadOf(onSubmitInvoice, 1)).toMatchObject({ separateFromReturns: true });
    expect(payloadOf(onSubmitInvoice, 2)).toMatchObject({ type: 'sale_return', separateFromReturns: true, originalInvoiceId: 'inv_7' });
  });
});
