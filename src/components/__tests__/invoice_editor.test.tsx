// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Party, Product } from '../../engine/types.ts';
import { InvoiceEditor, type InvoiceDesign } from '../invoice/InvoiceEditor.tsx';

const context = vi.hoisted(() => ({ warehouses: [] as Array<{ id: string; name: string }>, authContext: undefined as unknown }));
vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => context }));
/** Somebody who may see what the goods cost (the owner, the accountant), or may not (a seller). */
const as = (costPriceAllowed: boolean) => {
  context.authContext = { permissions: ['sales.invoice.confirm', 'invoices.confirm', 'sales.invoice.create'], scopes: { costPriceAllowed } };
};
afterEach(() => {
  cleanup();
  context.authContext = undefined;
  localStorage.clear();
});

const party = (id: string, name: string, over: Partial<Party> = {}): Party =>
  ({ id, businessId: 'b', name, type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01', ...over }) as Party;
const product = (id: string, name: string, over: Partial<Product> = {}): Product =>
  ({ id, businessId: 'b', name, sku: id.toUpperCase(), unit: 'عدد', unitPriceRial: 1_000_000, costPriceRial: 700_000, stockQty: 50, minStockThreshold: 5, ...over }) as Product;

const retail = party('c1', 'فروشگاه خرده');
const wholesale = party('c2', 'پخش عمده', { pricingTier: 'wholesale', paymentTermsDays: 15 });
const rice = product('rice', 'برنج طارم', { unitPriceRial: 15_000_000, wholesalePriceRial: 14_000_000, barcode: '6260000000011' });
const oil = product('oil', 'روغن مایع', { unitPriceRial: 950_000, stockQty: 5 });

function open(design: InvoiceDesign = 'desk') {
  const onSubmitInvoice = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <InvoiceEditor design={design} parties={[retail, wholesale]} products={[rice, oil]} invoices={[]} businessName="پخش نمونه" onClose={onClose} onSubmitInvoice={onSubmitInvoice} />
  );
  return { onSubmitInvoice, onClose };
}
const choose = (name: string) => {
  const change = screen.queryByRole('button', { name: 'تغییر' });
  if (change) fireEvent.click(change);
  fireEvent.change(screen.getByRole('combobox', { name: 'مشتری' }), { target: { value: name.slice(0, 3) } });
  fireEvent.mouseDown(screen.getByRole('option', { name: new RegExp(name) }));
};
const find = () => screen.getByRole('combobox', { name: 'جست‌وجوی کالا' });
const addByTyping = (letters: string) => {
  fireEvent.change(find(), { target: { value: letters } });
  fireEvent.keyDown(find(), { key: 'Enter' });
};
const sent = (mock: ReturnType<typeof vi.fn>) => mock.mock.calls[0][0] as { lines: Array<Record<string, unknown>> } & Record<string, unknown>;
const post = () => fireEvent.click(screen.getByRole('button', { name: 'ثبت فاکتور' }));

describe.each(['desk', 'paper'] as const)('the invoice screen, design «%s»', (design) => {
  it('finds goods by two letters, adds them with Enter, and leaves the quantity ready to be typed over', async () => {
    open(design);
    fireEvent.change(find(), { target: { value: 'بر' } });
    const option = screen.getByRole('option', { name: /برنج طارم/ });
    expect(option.textContent).toContain('۵۰ عدد');
    fireEvent.keyDown(find(), { key: 'Enter' });
    const row = screen.getByRole('group', { name: 'ردیف ۱: برنج طارم' });
    await waitFor(() => expect(document.activeElement).toBe(within(row).getByLabelText('تعداد برنج طارم (عدد)')));
    expect((find() as HTMLInputElement).value).toBe('');
  });

  it('posts what is on the screen: the goods, the quantity typed and the price of this customer', async () => {
    const { onSubmitInvoice, onClose } = open(design);
    choose('پخش عمده');
    addByTyping('برنج');
    fireEvent.change(screen.getByLabelText('تعداد برنج طارم (عدد)'), { target: { value: '4' } });
    post();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const payload = sent(onSubmitInvoice);
    expect(payload).toMatchObject({ type: 'sale', partyId: 'c2', confirmNow: true, paidCashRial: 0 });
    expect(payload.lines).toEqual([{ productId: 'rice', description: 'برنج طارم', qty: 4, unit: 'عدد', unitPriceRial: 14_000_000 }]);
    expect(onSubmitInvoice.mock.calls[0][1]).toEqual({ grandTotalRial: 56_000_000 });
  });
});

describe('prices, stock and refusals on the invoice screen', () => {
  it('moves the prices nobody typed to the price of a new customer, and leaves a typed price alone', async () => {
    const { onSubmitInvoice } = open();
    choose('فروشگاه خرده');
    addByTyping('برنج');
    addByTyping('روغن');
    fireEvent.change(screen.getByLabelText('فی روغن مایع (تومان)'), { target: { value: '90000' } });
    expect(within(screen.getByRole('group', { name: 'ردیف ۲: روغن مایع' })).getByText('دستی')).toBeTruthy();
    choose('پخش عمده');
    post();
    await waitFor(() => expect(onSubmitInvoice).toHaveBeenCalled());
    expect(sent(onSubmitInvoice).lines.map((l) => l.unitPriceRial)).toEqual([14_000_000, 900_000]);
  });

  it('adds to the quantity when the same goods are picked again, and a scanned barcode leaves the search ready for the next one', async () => {
    const { onSubmitInvoice } = open();
    choose('فروشگاه خرده');
    find().focus();
    addByTyping('6260000000011');
    expect(document.activeElement).toBe(find());
    addByTyping('6260000000011');
    expect(screen.getAllByRole('group', { name: /^ردیف/ })).toHaveLength(1);
    post();
    await waitFor(() => expect(onSubmitInvoice).toHaveBeenCalled());
    expect(sent(onSubmitInvoice).lines[0]).toMatchObject({ productId: 'rice', qty: 2, unitPriceRial: 15_000_000 });
  });

  it('says how many there are when the row asks for more', () => {
    open();
    addByTyping('روغن');
    const row = screen.getByRole('group', { name: 'ردیف ۱: روغن مایع' });
    expect(within(row).getByText('۵ عدد')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'یکی بیشتر: روغن مایع' }));
    fireEvent.change(within(row).getByLabelText('تعداد روغن مایع (عدد)'), { target: { value: '9' } });
    expect(within(row).getByText('فقط ۵ عدد هست')).toBeTruthy();
  });

  it('posts nothing without a customer or without goods, and says which is missing', () => {
    const { onSubmitInvoice } = open();
    post();
    expect(screen.getByRole('alert').textContent).toContain('مشتری را انتخاب کنید.');
    choose('فروشگاه خرده');
    post();
    expect(screen.getByRole('alert').textContent).toContain('دست‌کم یک کالا');
    expect(onSubmitInvoice).not.toHaveBeenCalled();
  });

  it('asks before posting a row whose price is zero', async () => {
    const { onSubmitInvoice } = open();
    choose('فروشگاه خرده');
    addByTyping('روغن');
    fireEvent.change(screen.getByLabelText('فی روغن مایع (تومان)'), { target: { value: '0' } });
    post();
    expect(screen.getByRole('alert').textContent).toContain('صفر است');
    expect(onSubmitInvoice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'رایگان است؛ ثبت شود' }));
    await waitFor(() => expect(onSubmitInvoice).toHaveBeenCalled());
    expect(sent(onSubmitInvoice)).toMatchObject({ zeroPriceConfirmed: true });
  });
});

describe('what the goods cost and what the sale earns', () => {
  // rice: sold at 1,500,000 toman (1,400,000 wholesale), costs 700,000 rial = 70,000 toman on the card of the test product
  const row = () => screen.getByRole('group', { name: 'ردیف ۱: روغن مایع' });
  it('stands on each row and in the answers of the search, for somebody who may see the cost', () => {
    as(true);
    open();
    fireEvent.change(find(), { target: { value: 'روغن' } });
    expect(screen.getByRole('option', { name: /روغن مایع/ }).textContent).toContain('خرید ۷۰٬۰۰۰');
    fireEvent.keyDown(find(), { key: 'Enter' });
    expect(within(row()).getByText('خرید ۷۰٬۰۰۰ · سود ۲۶٪')).toBeTruthy();
    expect(screen.getByText('سود این فاکتور').closest('dt')?.nextElementSibling?.textContent).toBe('۲۵٬۰۰۰ · ۲۶٪');
  });

  it('turns into a warning on a row priced under its cost', () => {
    as(true);
    open();
    addByTyping('روغن');
    fireEvent.change(screen.getByLabelText('فی روغن مایع (تومان)'), { target: { value: '60000' } });
    expect(within(row()).getByText('زیر قیمت خرید (۷۰٬۰۰۰)')).toBeTruthy();
    expect(screen.getByText('۱ ردیف زیر قیمت خرید است')).toBeTruthy();
  });

  it('is shown to nobody else: not to a seller, and not when the app does not know who is asking', () => {
    for (const who of [() => as(false), () => void (context.authContext = undefined)]) {
      who();
      open();
      fireEvent.change(find(), { target: { value: 'روغن' } });
      fireEvent.keyDown(find(), { key: 'Enter' });
      expect(document.body.textContent).not.toMatch(/خرید ۷۰|سود/);
      cleanup();
    }
  });

  it('never reaches the sheet the customer is shown', () => {
    as(true);
    open();
    addByTyping('روغن');
    fireEvent.click(screen.getByRole('button', { name: 'بزرگ دیدن پیش‌نمایش برگه' }));
    expect(screen.getByRole('region', { name: 'پیش‌نمایش برگه' }).textContent).not.toMatch(/خرید ۷۰|سود/);
  });

  it('can be put out of sight with one press, and stays so the next time', () => {
    as(true);
    open();
    addByTyping('روغن');
    fireEvent.click(screen.getByRole('button', { name: 'پنهان کردن قیمت خرید و سود' }));
    expect(document.body.textContent).not.toMatch(/خرید ۷۰/);
    cleanup();
    open();
    addByTyping('روغن');
    expect(document.body.textContent).not.toMatch(/خرید ۷۰/);
    fireEvent.click(screen.getByRole('button', { name: 'نشان دادن قیمت خرید و سود' }));
    expect(within(row()).getByText('خرید ۷۰٬۰۰۰ · سود ۲۶٪')).toBeTruthy();
  });
});
