// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { InvoiceType, Party, Product } from '../../engine/types.ts';
import { InvoiceEditor } from '../invoice/InvoiceEditor.tsx';

const context = vi.hoisted(() => ({ warehouses: [] as Array<{ id: string; name: string }>, authContext: undefined as unknown }));
vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => context }));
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
const many = (n: number, name: string, over: Partial<Product>) =>
  Array.from({ length: n }, (_, i) => product(`${over.category}-${over.brand}-${i}`, `${name} ${i + 1}`, over));

const shop = party('c1', 'فروشگاه خرده');
const goods = [
  ...many(25, 'برنج طارم', { category: 'برنج', brand: 'بامداد' }),
  ...many(15, 'برنج هاشمی', { category: 'برنج', brand: 'گلستان' }),
  ...many(3, 'آرد برنج', { category: 'آرد', brand: 'گلستان' }),
  product('oil', 'روغن مایع', { category: 'روغن' }),
];

function open(type: InvoiceType = 'sale', products: Product[] = goods) {
  render(<InvoiceEditor type={type} parties={[shop]} products={products} invoices={[]} businessName="پخش نمونه" initialPartyId="c1" onClose={vi.fn()} onSubmitInvoice={vi.fn().mockResolvedValue(undefined)} />);
}
const find = () => screen.getByRole('combobox', { name: 'جست‌وجوی کالا' });
const type = (letters: string) => fireEvent.change(find(), { target: { value: letters } });
const answers = () => within(screen.getByRole('listbox', { name: 'کالاهای پیداشده' })).queryAllByRole('option');
const narrow = () => screen.queryByRole('group', { name: /محدود کردن/ });

describe('many goods under one word in the invoice', () => {
  it('shows thirty of them and says how many there are', () => {
    open();
    type('برنج');
    expect(answers()).toHaveLength(30);
    expect(screen.getByText('۴۳ کالا پیدا شد؛ ۳۰ تای اول آمده است. چند حرف دیگر بنویسید یا از بالا محدود کنید.')).toBeTruthy();
  });

  it('offers the categories the answers are in, and keeps the one that is pressed', () => {
    open();
    type('برنج');
    const chips = within(narrow()!).getAllByRole('button').map((b) => b.textContent);
    expect(chips).toEqual(['همه (۴۳)', 'برنج (۴۰)', 'آرد (۳)']);
    fireEvent.mouseDown(within(narrow()!).getByRole('button', { name: 'آرد (۳)' }));
    expect(answers().map((o) => o.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('آرد برنج 1')]));
    expect(answers()).toHaveLength(3);
    expect(within(narrow()!).getByRole('button', { name: 'آرد (۳)' }).getAttribute('aria-pressed')).toBe('true');
    // the whole answer again
    fireEvent.mouseDown(within(narrow()!).getByRole('button', { name: 'همه (۴۳)' }));
    expect(answers()).toHaveLength(30);
  });

  it('offers the brands when the answers are all in one category', () => {
    open('sale', goods.filter((p) => p.category === 'برنج'));
    type('برنج');
    expect(narrow()!.getAttribute('aria-label')).toBe('محدود کردن به برند');
    fireEvent.mouseDown(within(narrow()!).getByRole('button', { name: 'گلستان (۱۵)' }));
    expect(answers()).toHaveLength(15);
    expect(screen.queryByText(/تای اول آمده است/)).toBeNull();
  });

  it('adds the answer the arrow is on, from the narrowed list', () => {
    open();
    type('برنج');
    fireEvent.mouseDown(within(narrow()!).getByRole('button', { name: 'آرد (۳)' }));
    fireEvent.keyDown(find(), { key: 'ArrowDown' });
    fireEvent.keyDown(find(), { key: 'Enter' });
    expect(screen.getByLabelText('تعداد آرد برنج 2 (عدد)')).toBeTruthy();
  });

  it('offers nothing to narrow a short answer, and says no count', () => {
    open();
    type('آرد');
    expect(answers()).toHaveLength(3);
    expect(narrow()).toBeNull();
    expect(screen.queryByText(/کالا پیدا شد/)).toBeNull();
  });
});

describe('goods that are not in the list yet, while a purchase is being written', () => {
  const maker = party('s1', 'تولیدی البرز', { type: 'supplier' });
  const buyer = { userId: 'usr_1', businessId: 'b', active: true, effectiveRoleId: 'buyer', activeRoles: ['buyer'], isOwnerOrAdmin: false, permissions: [], scopes: { costPriceAllowed: true } };
  const seller = { ...buyer, effectiveRoleId: 'sales', activeRoles: ['sales'], scopes: { costPriceAllowed: false } };
  const oil = product('oil', 'روغن مایع', { category: 'روغن', unit: 'بطری' });
  const ghee = product('ghee', 'روغن حیوانی', { category: 'روغن', unit: 'حلب' });
  type Create = NonNullable<Parameters<typeof InvoiceEditor>[0]['onCreateProduct']>;
  const openWith = (onCreateProduct: Create | undefined, kind: InvoiceType = 'purchase', who: unknown = buyer) => {
    context.authContext = who;
    const props = { type: kind, parties: [maker, shop], invoices: [], businessName: 'پخش نمونه', initialPartyId: kind === 'purchase' ? 's1' : 'c1', onClose: vi.fn(), onSubmitInvoice: vi.fn().mockResolvedValue(undefined), onCreateProduct };
    const view = render(<InvoiceEditor {...props} products={[oil, ghee]} />);
    return { again: (products: Product[]) => view.rerender(<InvoiceEditor {...props} products={products} />) };
  };
  const offer = (typed: string) => screen.queryByRole('option', { name: `ساختن کالای تازه: ${typed}` });
  const form = () => screen.getByRole('form', { name: 'کالای تازه' });

  it('is made from what was typed, with its unit, and joins the invoice as soon as it exists', async () => {
    const onCreateProduct = vi.fn().mockResolvedValue('p9');
    const { again } = openWith(onCreateProduct);
    type('روغن زیتون');
    // nothing is called «روغن زیتون»: the offer is all there is
    expect(answers()).toHaveLength(1);
    fireEvent.mouseDown(offer('روغن زیتون')!);
    expect((within(form()).getByLabelText('نام کالا') as HTMLInputElement).value).toBe('روغن زیتون');
    // the units this business uses, and the plain piece, which is chosen until another is
    const units = within(form()).getAllByRole('radio');
    expect(units.map((u) => u.textContent)).toEqual(expect.arrayContaining(['بطری', 'حلب', 'عدد']));
    expect(within(form()).getByRole('radio', { name: 'عدد' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(form()).getByRole('radio', { name: 'بطری' }));
    // the category most goods that begin the same way are in: offered, never taken unasked
    fireEvent.click(within(form()).getByRole('button', { name: 'دسته: روغن' }));
    fireEvent.change(within(form()).getByLabelText('قیمت فروش، اختیاری (تومان)'), { target: { value: '450000' } });
    fireEvent.click(within(form()).getByRole('button', { name: 'ساختن و افزودن' }));
    await waitFor(() => expect(onCreateProduct).toHaveBeenCalledWith({ name: 'روغن زیتون', unit: 'بطری', category: 'روغن', unitPriceRial: 4_500_000 }));
    // the list of goods comes back from the server with it
    again([oil, ghee, product('p9', 'روغن زیتون', { unit: 'بطری', costPriceRial: 0, stockQty: 0, unitPriceRial: 4_500_000 })]);
    expect(await screen.findByLabelText('تعداد روغن زیتون (بطری)')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'کالای تازه' })).toBeNull();
  });

  it('comes after the goods that were found, and the arrows reach it', () => {
    openWith(vi.fn());
    type('روغن');
    const all = answers();
    expect(all).toHaveLength(3);
    expect(all[2]).toBe(offer('روغن'));
    fireEvent.keyDown(find(), { key: 'ArrowDown' });
    fireEvent.keyDown(find(), { key: 'ArrowDown' });
    fireEvent.keyDown(find(), { key: 'Enter' });
    expect(form()).toBeTruthy();
  });

  it('keeps a barcode that was read and found nothing, and asks for the name', () => {
    const onCreateProduct = vi.fn().mockResolvedValue(null);
    openWith(onCreateProduct);
    type('6260000000995');
    fireEvent.mouseDown(offer('6260000000995')!);
    expect((within(form()).getByLabelText('نام کالا') as HTMLInputElement).value).toBe('');
    expect((within(form()).getByLabelText('بارکد') as HTMLInputElement).value).toBe('6260000000995');
    fireEvent.click(within(form()).getByRole('button', { name: 'ساختن و افزودن' }));
    expect(within(form()).getByRole('alert').textContent).toBe('نام کالا را بنویسید.');
    expect(onCreateProduct).not.toHaveBeenCalled();
  });

  it('is not made twice: the one with the same name is offered instead', () => {
    const onCreateProduct = vi.fn();
    openWith(onCreateProduct);
    // written with the Arabic letter, as some keyboards do
    type('روغن مايع');
    fireEvent.mouseDown(offer('روغن مايع')!);
    fireEvent.click(within(form()).getByRole('button', { name: 'ساختن و افزودن' }));
    expect(within(form()).getByRole('alert').textContent).toContain('کالایی با همین نام هست (کد OIL).');
    expect(onCreateProduct).not.toHaveBeenCalled();
    fireEvent.click(within(form()).getByRole('button', { name: 'افزودن «روغن مایع»' }));
    expect(screen.getByLabelText('تعداد روغن مایع (بطری)')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'کالای تازه' })).toBeNull();
  });

  it('says why the server refused, and what was written stays', async () => {
    openWith(vi.fn().mockRejectedValue(new Error('نقش کاربری شما مجوز انجام این عملیات را ندارد.')));
    type('روغن زیتون');
    fireEvent.mouseDown(offer('روغن زیتون')!);
    fireEvent.click(within(form()).getByRole('button', { name: 'ساختن و افزودن' }));
    expect((await within(form()).findByRole('alert')).textContent).toBe('نقش کاربری شما مجوز انجام این عملیات را ندارد.');
    expect((within(form()).getByLabelText('نام کالا') as HTMLInputElement).value).toBe('روغن زیتون');
  });

  it('says it is waiting when there is no connection, and is not sent a second time', async () => {
    const onCreateProduct = vi.fn().mockResolvedValue(null);
    openWith(onCreateProduct);
    type('روغن زیتون');
    fireEvent.mouseDown(offer('روغن زیتون')!);
    fireEvent.click(within(form()).getByRole('button', { name: 'ساختن و افزودن' }));
    expect((await within(form()).findByRole('status')).textContent).toContain('در صف ارسال ماند');
    expect(within(form()).queryByRole('button', { name: 'ساختن و افزودن' })).toBeNull();
    fireEvent.click(within(form()).getByRole('button', { name: 'باشد' }));
    expect(find()).toBeTruthy();
    expect(onCreateProduct).toHaveBeenCalledTimes(1);
  });

  it('is offered only in a purchase, and only to somebody the server lets add goods', () => {
    openWith(vi.fn(), 'sale');
    type('روغن زیتون');
    expect(offer('روغن زیتون')).toBeNull();
    cleanup();
    openWith(vi.fn(), 'purchase', seller);
    type('روغن زیتون');
    expect(offer('روغن زیتون')).toBeNull();
    cleanup();
    openWith(undefined);
    type('روغن زیتون');
    expect(offer('روغن زیتون')).toBeNull();
    expect(screen.getByText('کالایی با «روغن زیتون» پیدا نشد.')).toBeTruthy();
  });
});
