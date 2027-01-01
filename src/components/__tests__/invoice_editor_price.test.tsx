// @vitest-environment jsdom
// A price under the list: the seller is told on the spot, writes why, and the reason goes with the invoice.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Party, Product } from '../../engine/types.ts';
import { ConflictHttpError } from '../../lib/apiClient.ts';
import { copyStore } from '../../lib/invoiceCopies.ts';
import { InvoiceEditor } from '../invoice/InvoiceEditor.tsx';

const context = vi.hoisted(() => ({ warehouses: [] as Array<{ id: string; name: string }>, authContext: undefined as unknown }));
vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => context }));
const who = (isOwnerOrAdmin: boolean) => {
  context.authContext = { userId: 'usr_1', businessId: 'b', permissions: ['sales.invoice.create'], scopes: { costPriceAllowed: isOwnerOrAdmin }, isOwnerOrAdmin };
};
const seller = () => who(false);
const owner = () => who(true);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  context.authContext = undefined;
  localStorage.clear();
});

const retail = { id: 'c1', businessId: 'b', name: 'فروشگاه خرده', type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01' } as Party;
const contract = { ...retail, id: 'c2', name: 'شرکت قراردادی', contractDiscountBps: 500 } as Party;
const rice = { id: 'rice', businessId: 'b', name: 'برنج طارم', sku: 'RICE', unit: 'کیسه', unitPriceRial: 15_000_000, costPriceRial: 12_000_000, stockQty: 50, minStockThreshold: 5 } as Product;

function open(onSubmitInvoice = vi.fn().mockResolvedValue(undefined)) {
  render(<InvoiceEditor parties={[retail, contract]} products={[rice]} invoices={[]} businessName="پخش نمونه" onClose={vi.fn()} onSubmitInvoice={onSubmitInvoice} />);
  return onSubmitInvoice;
}
const choose = (name: string) => {
  fireEvent.change(screen.getByRole('combobox', { name: 'مشتری' }), { target: { value: name.slice(0, 3) } });
  fireEvent.mouseDown(screen.getByRole('option', { name: new RegExp(name) }));
};
const addRice = () => {
  const find = screen.getByRole('combobox', { name: 'جست‌وجوی کالا' });
  fireEvent.change(find, { target: { value: 'برنج' } });
  fireEvent.keyDown(find, { key: 'Enter' });
};
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** A seller's invoice goes to somebody who approves it; the owner's is posted. */
const post = () => fireEvent.click(screen.getByRole('button', { name: /^(ثبت فاکتور|فرستادن برای تأیید)$/ }));
const reasonField = () => screen.queryByRole('textbox', { name: 'دلیل قیمت پایین‌تر از فهرست' });
const body = (mock: ReturnType<typeof vi.fn>, call = 0) => mock.mock.calls[call][0] as Record<string, unknown>;

describe('a seller who lowers a price', () => {
  it('sees at once how far under the list it is, and is asked why before anything is sent', async () => {
    seller();
    const onSubmitInvoice = open();
    choose('فروشگاه خرده');
    addRice();
    expect(reasonField()).toBeNull();
    type('فی برنج طارم (تومان)', '۱٬۴۰۰٬۰۰۰');
    expect(screen.getByRole('group', { name: 'ردیف ۱: برنج طارم' }).textContent).toContain('از قیمت فهرست ۷٪ کمتر (۱٬۵۰۰٬۰۰۰)');
    expect(document.body.textContent).not.toMatch(/[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/);
    // On a phone the stock is cut to make room («…۰ · از قیمت»): the words of a row wrap, with no dot between them.
    const words = screen.getByRole('group', { name: 'ردیف ۱: برنج طارم' }).querySelector('[data-row-words]')!;
    expect(words.textContent).not.toContain('·');
    expect(words.className).toContain('flex-wrap');
    expect(reasonField()).not.toBeNull();

    post();
    expect(onSubmitInvoice).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('دلیل');
    expect(document.activeElement).toBe(reasonField());

    type('دلیل قیمت پایین‌تر از فهرست', '  خرید عمده، مشتری قدیمی ');
    post();
    await waitFor(() => expect(onSubmitInvoice).toHaveBeenCalledTimes(1));
    expect(body(onSubmitInvoice)).toMatchObject({ priceChangeReason: 'خرید عمده، مشتری قدیمی', lines: [{ unitPriceRial: 14_000_000 }] });
  });

  it('is asked nothing at the list price or above it, and sends no reason', async () => {
    seller();
    const onSubmitInvoice = open();
    choose('فروشگاه خرده');
    addRice();
    type('فی برنج طارم (تومان)', '۱٬۶۰۰٬۰۰۰');
    expect(reasonField()).toBeNull();
    type('فی برنج طارم (تومان)', '۱٬۵۰۰٬۰۰۰');
    expect(reasonField()).toBeNull();
    post();
    await waitFor(() => expect(onSubmitInvoice).toHaveBeenCalledTimes(1));
    expect(body(onSubmitInvoice).priceChangeReason).toBeUndefined();
  });

  it('is asked about a discount beyond the contract of the customer, and not about the contract itself', () => {
    seller();
    open();
    choose('شرکت قراردادی');
    addRice();
    // Five per cent of 1,500,000 is theirs by contract.
    expect((screen.getByLabelText(/^تخفیف کل فاکتور/) as HTMLInputElement).value).toBe('۷۵٬۰۰۰');
    expect(reasonField()).toBeNull();
    type(/^تخفیف کل فاکتور/, '۱۰۰٬۰۰۰');
    expect(reasonField()).not.toBeNull();
    expect(screen.getByRole('group', { name: 'قیمت پایین‌تر از فهرست' }).textContent).toContain('تخفیف کل فاکتور ۲۵٬۰۰۰ تومان بیشتر از قرارداد مشتری');
  });

  it('does not lose the reason with a half-written invoice', () => {
    seller();
    open();
    choose('فروشگاه خرده');
    addRice();
    type('فی برنج طارم (تومان)', '۱٬۴۰۰٬۰۰۰');
    type('دلیل قیمت پایین‌تر از فهرست', 'خرید عمده');
    expect(copyStore({ businessId: 'b', userId: 'usr_1' })!.list()[0]).toMatchObject({ priceReason: 'خرید عمده' });
  });
});

describe('the owner', () => {
  it('lowers a price without being asked; the row still says how far under the list it is', async () => {
    owner();
    const onSubmitInvoice = open();
    choose('فروشگاه خرده');
    addRice();
    type('فی برنج طارم (تومان)', '۱٬۴۰۰٬۰۰۰');
    expect(screen.getByRole('group', { name: 'ردیف ۱: برنج طارم' }).textContent).toContain('از قیمت فهرست ۷٪ کمتر');
    expect(reasonField()).toBeNull();
    post();
    await waitFor(() => expect(onSubmitInvoice).toHaveBeenCalledTimes(1));
  });
});

describe('when the server asks', () => {
  it('because its list is not the one on this screen, the reason is asked here and the same invoice goes again with it', async () => {
    seller();
    const dearer = { lines: [{ description: 'برنج طارم', listUnitPriceRial: 16_000_000, unitPriceRial: 15_000_000 }], extraDiscountRial: 0 };
    const onSubmitInvoice = vi
      .fn()
      .mockRejectedValueOnce(new ConflictHttpError('قیمت «برنج طارم» کمتر از قیمت فهرست است. دلیلش را بنویسید تا ثبت شود.', undefined, undefined, { priceChange: dearer }))
      .mockResolvedValue(undefined);
    open(onSubmitInvoice);
    choose('فروشگاه خرده');
    addRice();
    expect(reasonField()).toBeNull();
    post();
    await waitFor(() => expect(reasonField()).not.toBeNull());
    const asked = screen.getByRole('group', { name: 'قیمت پایین‌تر از فهرست' });
    expect(asked.textContent).toContain('برنج طارم: ۱٬۵۰۰٬۰۰۰ به جای ۱٬۶۰۰٬۰۰۰');
    type('دلیل قیمت پایین‌تر از فهرست', 'قیمت دیروز به مشتری گفته شده بود');
    post();
    await waitFor(() => expect(onSubmitInvoice).toHaveBeenCalledTimes(2));
    expect(body(onSubmitInvoice, 1)).toMatchObject({ priceChangeReason: 'قیمت دیروز به مشتری گفته شده بود' });
    expect(within(asked).queryByRole('button')).toBeNull();
  });
});
