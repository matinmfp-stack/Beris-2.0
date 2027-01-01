// @vitest-environment jsdom
// A new product is one short sheet: the name, the unit, the price. Everything else waits behind «بیشتر».
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Product } from '../../engine/types.ts';
import { ProductFormModal } from '../ProductFormModal.tsx';

afterEach(cleanup);

const have = (name: string, over: Partial<Product> = {}) =>
  ({ id: `id_${name}`, businessId: 'b', sku: 'K-7', name, unit: 'عدد', unitPriceRial: 0, costPriceRial: 0, stockQty: 0, minStockThreshold: 0, ...over }) as Product;
const GOODS = [have('برنج طارم ۱۰ کیلویی', { unit: 'کیسه', category: 'برنج' }), have('برنج هاشمی ۱۰ کیلویی', { unit: 'کیسه', category: 'برنج', sku: 'K-8' }), have('روغن مایع', { unit: 'بطری', category: 'روغن' })];

function open(product: Product | null = null, allProducts: Product[] = GOODS) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(<ProductFormModal open product={product} allProducts={allProducts} onClose={onClose} onSave={onSave} />);
  return { onSave, onClose };
}
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const fields = () =>
  [...document.querySelectorAll<HTMLInputElement>('input:not([type=checkbox]):not([type=file])')].map(
    (input) => [...(input.labels ?? [])].map((label) => label.textContent?.trim()).join(' ') || input.getAttribute('aria-label'),
  );

describe('the sheet of a new product', () => {
  it('asks six things at most, and only the name is a must', () => {
    open();
    expect(screen.getByRole('heading', { name: 'کالای جدید' })).toBeTruthy();
    expect(fields()).toEqual(['نام کالا *', 'قیمت فروش (تومان)', 'بهای خرید (تومان)', 'دسته', 'موجودی اولیه']);
    expect(screen.getByRole('radiogroup', { name: 'واحد' })).toBeTruthy();
    // The rest is there, one click away, and named so a person knows what is behind it.
    const more = screen.getByRole('button', { name: /^بیشتر/ });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.textContent).toMatch(/بارکد/);
    expect(screen.queryByLabelText(/بارکد/)).toBeNull();
    fireEvent.click(more);
    expect(screen.getByLabelText(/بارکد/)).toBeTruthy();
    expect(screen.getByLabelText(/برند/)).toBeTruthy();
  });

  it('takes the unit with one click, from the units this business already uses', async () => {
    const { onSave } = open();
    const units = screen.getByRole('radiogroup', { name: 'واحد' });
    expect(within(units).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['کیسه', 'بطری', 'عدد', 'بسته', 'واحد دیگر']);
    // Nothing is chosen for the person beyond the plain piece.
    expect(within(units).getByRole('radio', { name: 'عدد' }).getAttribute('aria-checked')).toBe('true');
    type(/نام کالا/, 'برنج دودی');
    fireEvent.click(within(units).getByRole('radio', { name: 'کیسه' }));
    fireEvent.click(screen.getByRole('button', { name: 'ثبت کالا' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ name: 'برنج دودی', unit: 'کیسه' });
  });

  it('takes a unit that is not listed', async () => {
    const { onSave } = open();
    type(/نام کالا/, 'گل رز');
    fireEvent.click(screen.getByRole('radio', { name: 'واحد دیگر' }));
    type('واحد دیگر', 'شاخه');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت کالا' }));
    await waitFor(() => expect(onSave.mock.calls[0][0].unit).toBe('شاخه'));
  });

  it('says so while the name is being typed when the catalogue already has it, or has goods like it', () => {
    open();
    type(/نام کالا/, 'برنج طارم 10 کیلویی');
    expect(screen.getByRole('status').textContent).toMatch(/کالایی با همین نام هست.*K-7/);
    type(/نام کالا/, 'برنج ۱۰ کیلویی');
    expect(screen.getByRole('status').textContent).toMatch(/شبیه.*برنج طارم ۱۰ کیلویی.*برنج هاشمی ۱۰ کیلویی/);
    type(/نام کالا/, 'ماکارونی');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers the category goods of that name are in, and fills it only when it is clicked', async () => {
    const { onSave } = open();
    type(/نام کالا/, 'برنج دودی ۵ کیلویی');
    expect((screen.getByLabelText('دسته') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'دسته: برنج' }));
    expect((screen.getByLabelText('دسته') as HTMLInputElement).value).toBe('برنج');
    expect(screen.queryByRole('button', { name: 'دسته: برنج' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ثبت کالا' }));
    await waitFor(() => expect(onSave.mock.calls[0][0].category).toBe('برنج'));
  });

  it('shows what one unit earns as soon as both prices are there, and warns of a sale under cost', () => {
    open();
    type(/قیمت فروش/, '100000');
    expect(screen.queryByText(/سود هر/)).toBeNull();
    type(/بهای خرید/, '80000');
    expect(screen.getByText(/سود هر عدد/).textContent).toBe('سود هر عدد ۲۰٬۰۰۰ تومان (۲۰٪)');
    type(/بهای خرید/, '120000');
    expect(screen.getByText(/از بهای خرید کمتر است/)).toBeTruthy();
  });

  it('asks the cost of an opening stock right beside it', async () => {
    const { onSave } = open();
    type(/نام کالا/, 'شکر');
    expect(screen.queryByLabelText('بهای آن را نمی‌دانم')).toBeNull();
    type(/موجودی اولیه/, '20');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت کالا' }));
    expect((await screen.findByRole('alert')).textContent).toContain('بهای خرید هر واحد');
    fireEvent.click(screen.getByLabelText('بهای آن را نمی‌دانم'));
    fireEvent.click(screen.getByRole('button', { name: 'ثبت کالا' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ stockQty: 20, costUnknown: true });
  });
});

describe('many goods one after another', () => {
  it('«ثبت و بعدی» saves, stays open, keeps the unit and the category, and empties the rest', async () => {
    const { onSave, onClose } = open();
    type(/نام کالا/, 'برنج دودی');
    fireEvent.click(screen.getByRole('radio', { name: 'کیسه' }));
    type('دسته', 'برنج');
    type(/قیمت فروش/, '950000');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت و بعدی' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ name: 'برنج دودی', unit: 'کیسه', category: 'برنج', unitPriceRial: 9_500_000 });
    await waitFor(() => expect((screen.getByLabelText(/نام کالا/) as HTMLInputElement).value).toBe(''));
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByLabelText(/قیمت فروش/) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('دسته') as HTMLInputElement).value).toBe('برنج');
    expect(screen.getByRole('radio', { name: 'کیسه' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('«برنج دودی» ثبت شد. کالای بعدی را بنویسید.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText(/نام کالا/));
  });

  it('closes without a question while nothing new is written after a save, and asks again once something is', async () => {
    const { onSave, onClose } = open();
    type(/نام کالا/, 'برنج دودی');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت و بعدی' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'پایان' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    type(/نام کالا/, 'برنج قهوه‌ای');
    expect(screen.queryByText(/کالای بعدی را بنویسید/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'انصراف' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('پاک می‌شود');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('is offered for a new product only, and Ctrl+Enter does the same', async () => {
    const { onSave, onClose } = open();
    type(/نام کالا/, 'نمک');
    fireEvent.keyDown(screen.getByLabelText(/نام کالا/), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    cleanup();
    open(have('شکر', { version: 2 }));
    expect(screen.queryByRole('button', { name: 'ثبت و بعدی' })).toBeNull();
    expect(screen.getByRole('button', { name: 'ذخیره تغییرات' })).toBeTruthy();
  });
});

describe('the same sheet for a product that exists', () => {
  it('opens on what is changed most, with its own unit chosen and no opening stock', () => {
    open(have('شکر', { unit: 'شاخه', unitPriceRial: 500_000, category: 'قند و شکر', version: 2 }));
    expect(screen.getByRole('heading', { name: 'ویرایش کالا: شکر' })).toBeTruthy();
    expect(fields()).toEqual(['نام کالا *', 'قیمت فروش (تومان)', 'بهای خرید (تومان)', 'دسته']);
    expect(screen.getByRole('radio', { name: 'شاخه' }).getAttribute('aria-checked')).toBe('true');
    // Its own name is not reported as a double.
    expect(screen.queryByRole('status')).toBeNull();
  });
});
