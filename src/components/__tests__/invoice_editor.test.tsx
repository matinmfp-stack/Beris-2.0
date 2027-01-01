// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Party, Product } from '../../engine/types.ts';
import { InvoiceEditor } from '../invoice/InvoiceEditor.tsx';

const context = vi.hoisted(() => ({ warehouses: [] as Array<{ id: string; name: string }>, authContext: undefined as unknown }));
vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => context }));
/** Somebody who may see what the goods cost (the owner, the accountant), or may not (a seller). */
const as = (costPriceAllowed: boolean, userId = 'usr_1') => {
  context.authContext = { userId, businessId: 'b', permissions: ['sales.invoice.confirm', 'invoices.confirm', 'sales.invoice.create'], scopes: { costPriceAllowed } };
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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

function open() {
  const onSubmitInvoice = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <InvoiceEditor parties={[retail, wholesale]} products={[rice, oil]} invoices={[]} businessName="پخش نمونه" onClose={onClose} onSubmitInvoice={onSubmitInvoice} />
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

describe('the invoice screen', () => {
  it('never puts the separating dot beside a number, where it reads as a Persian zero', () => {
    // «قابل پرداخت · ۴ قلم» is read as «۴۰ قلم»: the dot and «۰» are the same mark at this size.
    as(true);
    localStorage.setItem('beris.invoice_copy.b.usr_1.old', JSON.stringify({ id: 'old', type: 'sale', partyId: 'c1', lines: [{ productId: 'oil', qty: 2, unitPriceRial: 950_000 }], paymentMode: 'credit', updatedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() }));
    open();
    choose('پخش عمده');
    addByTyping('برنج');
    addByTyping('روغن');
    fireEvent.click(screen.getByRole('button', { name: /نیمه‌کاره/ }));
    expect(document.body.textContent).toMatch(/قلم/);
    expect(document.body.textContent).not.toMatch(/[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/);
  });

  it('finds goods by two letters, adds them with Enter, and leaves the quantity ready to be typed over', async () => {
    open();
    fireEvent.change(find(), { target: { value: 'بر' } });
    const option = screen.getByRole('option', { name: /برنج طارم/ });
    expect(option.textContent).toContain('۵۰ عدد');
    fireEvent.keyDown(find(), { key: 'Enter' });
    const row = screen.getByRole('group', { name: 'ردیف ۱: برنج طارم' });
    await waitFor(() => expect(document.activeElement).toBe(within(row).getByLabelText('تعداد برنج طارم (عدد)')));
    expect((find() as HTMLInputElement).value).toBe('');
  });

  it('posts what is on the screen: the goods, the quantity typed and the price of this customer', async () => {
    const { onSubmitInvoice, onClose } = open();
    choose('پخش عمده');
    addByTyping('برنج');
    fireEvent.change(screen.getByLabelText('تعداد برنج طارم (عدد)'), { target: { value: '4' } });
    post();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const payload = sent(onSubmitInvoice);
    expect(payload).toMatchObject({ type: 'sale', partyId: 'c2', confirmNow: true, paidCashRial: 0 });
    expect(payload.lines).toEqual([{ productId: 'rice', description: 'برنج طارم', qty: 4, unit: 'عدد', unitPriceRial: 14_000_000 }]);
    expect(onSubmitInvoice.mock.calls[0][1]).toMatchObject({ grandTotalRial: 56_000_000 });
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
    expect(within(row()).getByText('خرید ۷۰٬۰۰۰، سود ۲۶٪')).toBeTruthy();
    expect(screen.getByText('سود این فاکتور').closest('dt')?.nextElementSibling?.textContent).toBe('۲۵٬۰۰۰ (۲۶٪)');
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
    expect(within(row()).getByText('خرید ۷۰٬۰۰۰، سود ۲۶٪')).toBeTruthy();
  });
});

describe('a half-written invoice', () => {
  const list = () => screen.queryByRole('region', { name: 'فاکتورهای نیمه‌کارهٔ من' });
  const keptOnes = () => within(list()!).getAllByRole('button', { name: /^ادامهٔ فاکتور نیمه‌کارهٔ/ });
  const rowsNow = () => screen.queryAllByRole('group', { name: /^ردیف/ });
  const close = () => fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
  /** A wholesale customer, four of one thing, and one of another at a price typed by hand. */
  const writeOne = () => {
    choose('پخش عمده');
    addByTyping('برنج');
    fireEvent.change(screen.getByLabelText('تعداد برنج طارم (عدد)'), { target: { value: '4' } });
    addByTyping('روغن');
    fireEvent.change(screen.getByLabelText('فی روغن مایع (تومان)'), { target: { value: '90000' } });
  };

  it('is kept when the screen is closed, without a question, and comes back whole the next time', async () => {
    as(false);
    const first = open();
    expect(list()).toBeNull();
    writeOne();
    close();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(first.onClose).toHaveBeenCalledWith(true);
    cleanup();

    // as after a closed browser: nothing but what this device kept
    const again = open();
    const kept = within(list()!).getByRole('button', { name: /^ادامهٔ فاکتور نیمه‌کارهٔ پخش عمده/ });
    expect(kept.textContent).toContain('۲ قلم');
    fireEvent.click(kept);
    expect(rowsNow()).toHaveLength(2);
    expect(within(screen.getByRole('group', { name: 'ردیف ۲: روغن مایع' })).getByText('دستی')).toBeTruthy();
    post();
    await waitFor(() => expect(again.onClose).toHaveBeenCalledWith(false));
    expect(sent(again.onSubmitInvoice)).toMatchObject({ partyId: 'c2' });
    expect(sent(again.onSubmitInvoice).lines.map((l) => [l.productId, l.qty, l.unitPriceRial])).toEqual([
      ['rice', 4, 14_000_000],
      ['oil', 1, 900_000],
    ]);
    cleanup();

    // once posted it is an invoice, no longer something half-written
    open();
    expect(list()).toBeNull();
  });

  it('belongs to the person who wrote it', () => {
    as(false);
    open();
    writeOne();
    cleanup();
    as(false, 'usr_2');
    open();
    expect(list()).toBeNull();
  });

  it('leaves nothing behind when no row was written, and closes without a question', () => {
    as(false);
    const { onClose } = open();
    choose('پخش عمده');
    close();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).toHaveBeenCalledWith(false);
    cleanup();
    open();
    expect(list()).toBeNull();
  });

  it('asks before closing when this browser kept nothing, or the app does not know who is writing', () => {
    as(false);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const full = open();
    writeOne();
    close();
    expect(screen.getByRole('alertdialog').textContent).toContain('پاک می‌شود');
    expect(full.onClose).not.toHaveBeenCalled();
    cleanup();
    vi.restoreAllMocks();

    context.authContext = undefined;
    const nobody = open();
    writeOne();
    close();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(nobody.onClose).not.toHaveBeenCalled();
  });

  it('is thrown away only after a yes', () => {
    as(false);
    open();
    writeOne();
    fireEvent.click(screen.getByRole('button', { name: 'دور ریختن این فاکتور' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'ادامهٔ نوشتن' }));
    expect(rowsNow()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'دور ریختن این فاکتور' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'دور ریختن' }));
    expect(rowsNow()).toHaveLength(0);
    cleanup();
    open();
    expect(list()).toBeNull();
  });

  it('stays while another one is written, and can be thrown away from the list', () => {
    as(false);
    open();
    writeOne();
    cleanup();

    open();
    choose('فروشگاه خرده');
    addByTyping('روغن');
    // while rows are on the screen the kept ones are behind a button
    expect(list()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^نیمه‌کاره‌ها/ }));
    expect(keptOnes()).toHaveLength(1);
    cleanup();

    open();
    expect(keptOnes()).toHaveLength(2);
    fireEvent.click(within(list()!).getByRole('button', { name: 'دور ریختن فاکتور نیمه‌کارهٔ فروشگاه خرده' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'دور ریختن' }));
    expect(keptOnes()).toHaveLength(1);
    expect(keptOnes()[0].textContent).toContain('پخش عمده');
  });

  it('moves to a kept one without losing the one on the screen', () => {
    as(false);
    open();
    writeOne();
    cleanup();

    open();
    choose('فروشگاه خرده');
    addByTyping('روغن');
    fireEvent.click(screen.getByRole('button', { name: /^نیمه‌کاره‌ها/ }));
    fireEvent.click(keptOnes()[0]);
    expect(rowsNow()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /^نیمه‌کاره‌ها/ }));
    expect(keptOnes().map((b) => b.getAttribute('aria-label'))).toEqual(['ادامهٔ فاکتور نیمه‌کارهٔ فروشگاه خرده']);
  });

  it('says so when an earlier posting got no answer, and sends the same invoice under the same name again', async () => {
    as(false);
    const first = open();
    first.onSubmitInvoice.mockRejectedValueOnce(new Error('پاسخی از سرور نرسید'));
    writeOne();
    post();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('پاسخی از سرور نرسید'));
    close();
    cleanup();

    const again = open();
    fireEvent.click(keptOnes()[0]);
    expect(screen.getByRole('note', { name: 'ثبت بی‌پاسخ' }).textContent).toContain('شاید ثبت شده باشد');
    post();
    await waitFor(() => expect(again.onSubmitInvoice).toHaveBeenCalled());
    const seed = (mock: ReturnType<typeof vi.fn>) => (mock.mock.calls[0][1] as { requestSeed: string }).requestSeed;
    expect(seed(again.onSubmitInvoice)).toMatch(/^wc_/);
    expect(seed(again.onSubmitInvoice)).toBe(seed(first.onSubmitInvoice));
  });

  it('does not call a refusal an unanswered posting', async () => {
    as(false);
    const { onSubmitInvoice } = open();
    onSubmitInvoice.mockRejectedValueOnce(Object.assign(new Error('موجودی کافی نیست'), { status: 400 }));
    writeOne();
    post();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('موجودی کافی نیست'));
    expect(screen.queryByRole('note', { name: 'ثبت بی‌پاسخ' })).toBeNull();
  });

  it('says which goods are no longer there when it is opened again', () => {
    as(false);
    open();
    writeOne();
    cleanup();
    const onSubmitInvoice = vi.fn();
    render(<InvoiceEditor parties={[retail, wholesale]} products={[rice]} invoices={[]} businessName="پخش نمونه" onClose={vi.fn()} onSubmitInvoice={onSubmitInvoice} />);
    fireEvent.click(keptOnes()[0]);
    expect(rowsNow()).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('۱ کالا');
  });
});

describe('a customer who is not in the list yet', () => {
  const MAY_ADD = { userId: 'usr_1', businessId: 'b', active: true, effectiveRoleId: 'sales', permissions: ['sales.invoice.create', 'sales.customer.manage'], scopes: { costPriceAllowed: false } };
  const who = () => screen.getByRole('combobox', { name: 'مشتری' });
  const openWith = (onCreateParty: (party: { name: string; phone: string; type: 'customer' | 'supplier' }) => Promise<string | null | undefined>, parties = [retail, wholesale]) => {
    const props = { products: [rice, oil], invoices: [], businessName: 'پخش نمونه', onClose: vi.fn(), onSubmitInvoice: vi.fn().mockResolvedValue(undefined), onCreateParty };
    const view = render(<InvoiceEditor parties={parties} {...props} />);
    return { ...props, again: (next: Party[]) => view.rerender(<InvoiceEditor parties={next} {...props} />) };
  };
  const offer = (typed: string) => screen.queryByRole('option', { name: `ساختن مشتری تازه: ${typed}` });

  it('is added from the invoice with the name already typed, and is the customer of this invoice at once', async () => {
    context.authContext = MAY_ADD;
    const onCreateParty = vi.fn().mockResolvedValue('c9');
    const { again } = openWith(onCreateParty);
    fireEvent.change(who(), { target: { value: 'کافه نو' } });
    expect(screen.getByRole('status').textContent).toContain('پیدا نشد');
    // nothing else is in the list, so Enter goes straight to adding them
    fireEvent.keyDown(who(), { key: 'Enter' });
    const form = screen.getByRole('form', { name: 'مشتری تازه' });
    expect((within(form).getByLabelText('نام مشتری') as HTMLInputElement).value).toBe('کافه نو');
    await waitFor(() => expect(document.activeElement).toBe(within(form).getByLabelText('موبایل (اختیاری)')));
    fireEvent.change(within(form).getByLabelText('موبایل (اختیاری)'), { target: { value: '۰۹۱۲۱۱۱۲۲۳۳' } });
    fireEvent.submit(form);
    await waitFor(() => expect(onCreateParty).toHaveBeenCalledWith({ name: 'کافه نو', phone: '09121112233', type: 'customer' }));
    again([retail, wholesale, party('c9', 'کافه نو', { phone: '09121112233' })]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'تغییر' })).toBeTruthy());
    expect(screen.getAllByText('کافه نو').length).toBeGreaterThan(0);
    await waitFor(() => expect(document.activeElement).toBe(find()));
  });

  it('is offered below the customers that were found too, and a number typed in the search is taken as their phone', () => {
    context.authContext = MAY_ADD;
    openWith(vi.fn());
    fireEvent.change(who(), { target: { value: 'پخش' } });
    expect(screen.getByRole('option', { name: /پخش عمده/ })).toBeTruthy();
    fireEvent.mouseDown(offer('پخش')!);
    fireEvent.click(screen.getByRole('button', { name: 'انصراف' }));
    fireEvent.change(who(), { target: { value: '09351234567' } });
    fireEvent.mouseDown(offer('09351234567')!);
    const form = screen.getByRole('form', { name: 'مشتری تازه' });
    expect((within(form).getByLabelText('نام مشتری') as HTMLInputElement).value).toBe('');
    expect((within(form).getByLabelText('موبایل (اختیاری)') as HTMLInputElement).value).toBe('09351234567');
  });

  it('is not made twice: a phone that is already somebody’s points at them', () => {
    context.authContext = MAY_ADD;
    const onCreateParty = vi.fn();
    openWith(onCreateParty, [retail, party('c3', 'سوپر امید', { phone: '09121112233' })]);
    fireEvent.change(who(), { target: { value: 'امید مارکت' } });
    fireEvent.mouseDown(offer('امید مارکت')!);
    const form = screen.getByRole('form', { name: 'مشتری تازه' });
    fireEvent.change(within(form).getByLabelText('موبایل (اختیاری)'), { target: { value: '0912 111 2233' } });
    fireEvent.submit(form);
    expect(within(form).getByRole('alert').textContent).toContain('سوپر امید');
    expect(onCreateParty).not.toHaveBeenCalled();
    fireEvent.click(within(form).getByRole('button', { name: 'انتخاب «سوپر امید»' }));
    expect(screen.getByRole('button', { name: 'تغییر' })).toBeTruthy();
    expect(screen.getAllByText('سوپر امید').length).toBeGreaterThan(0);
  });

  it('asks for a name, refuses a phone that is not one, and says why the server refused', async () => {
    context.authContext = MAY_ADD;
    const onCreateParty = vi.fn().mockRejectedValue(new Error('این طرف‌حساب در محدوده کاری شما نیست.'));
    openWith(onCreateParty);
    fireEvent.change(who(), { target: { value: '0935' } });
    fireEvent.mouseDown(offer('0935')!);
    const form = screen.getByRole('form', { name: 'مشتری تازه' });
    fireEvent.submit(form);
    expect(within(form).getByRole('alert').textContent).toContain('نام مشتری را بنویسید');
    fireEvent.change(within(form).getByLabelText('نام مشتری'), { target: { value: 'کافه نو' } });
    fireEvent.submit(form);
    expect(within(form).getByRole('alert').textContent).toContain('شماره');
    expect(onCreateParty).not.toHaveBeenCalled();
    fireEvent.change(within(form).getByLabelText('موبایل (اختیاری)'), { target: { value: '' } });
    fireEvent.submit(form);
    await waitFor(() => expect(within(form).getByRole('alert').textContent).toContain('محدوده کاری شما نیست'));
    expect((within(form).getByLabelText('نام مشتری') as HTMLInputElement).value).toBe('کافه نو');
  });

  it('is not sent twice while the list has not shown them yet, or while the request waits to be sent', async () => {
    context.authContext = MAY_ADD;
    const made = vi.fn().mockResolvedValue('c9');
    openWith(made);
    fireEvent.change(who(), { target: { value: 'کافه نو' } });
    fireEvent.mouseDown(offer('کافه نو')!);
    let form = screen.getByRole('form', { name: 'مشتری تازه' });
    fireEvent.submit(form);
    await waitFor(() => expect(within(form).getByRole('status').textContent).toContain('ساخته شد'));
    fireEvent.submit(form);
    fireEvent.click(within(form).getByRole('button', { name: /ساخته شد/ }));
    expect(made).toHaveBeenCalledTimes(1);
    cleanup();
    const queued = vi.fn().mockResolvedValue(null);
    openWith(queued);
    fireEvent.change(who(), { target: { value: 'کافه نو' } });
    fireEvent.mouseDown(offer('کافه نو')!);
    form = screen.getByRole('form', { name: 'مشتری تازه' });
    fireEvent.submit(form);
    await waitFor(() => expect(within(form).getByRole('status').textContent).toContain('صف ارسال'));
    fireEvent.submit(form);
    expect(queued).toHaveBeenCalledTimes(1);
    fireEvent.click(within(form).getByRole('button', { name: 'باشد' }));
    expect(who()).toBeTruthy();
  });

  it('is not offered to somebody who may not add customers, or when the app cannot tell', () => {
    context.authContext = { ...MAY_ADD, effectiveRoleId: 'warehouse', permissions: ['sales.invoice.create'] };
    openWith(vi.fn());
    fireEvent.change(who(), { target: { value: 'کافه نو' } });
    expect(offer('کافه نو')).toBeNull();
    cleanup();
    context.authContext = { ...MAY_ADD, active: false };
    openWith(vi.fn());
    fireEvent.change(who(), { target: { value: 'کافه نو' } });
    expect(offer('کافه نو')).toBeNull();
    cleanup();
    context.authContext = undefined;
    openWith(vi.fn());
    fireEvent.change(who(), { target: { value: 'کافه نو' } });
    expect(offer('کافه نو')).toBeNull();
  });

  it('is offered to the owner and to an accountant, who work with every customer', () => {
    for (const whoever of [{ isOwnerOrAdmin: true }, { activeRoles: ['warehouse', 'accountant'] }]) {
      context.authContext = { ...MAY_ADD, effectiveRoleId: 'warehouse', permissions: ['sales.invoice.create'], ...whoever };
      openWith(vi.fn());
      fireEvent.change(who(), { target: { value: 'کافه نو' } });
      expect(offer('کافه نو')).toBeTruthy();
      cleanup();
    }
  });

  it('does not speak of the Enter key to somebody on a phone', () => {
    const real = window.matchMedia;
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => (query === '(pointer: fine)' ? ({ ...real(query), matches: false } as MediaQueryList) : real(query)));
    open();
    const hint = screen.getByText(/به فاکتور می‌آید/);
    expect(hint.textContent).not.toContain('Enter');
    expect(hint.textContent).toContain('لمس');
  });

  it('leaves the goods search ready once a customer is chosen', async () => {
    open();
    choose('فروشگاه خرده');
    await waitFor(() => expect(document.activeElement).toBe(find()));
  });
});
