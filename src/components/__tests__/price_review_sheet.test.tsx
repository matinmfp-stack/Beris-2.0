// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PriceOffer } from '../../lib/priceAfterPurchase.ts';
import { PriceReviewSheet } from '../goods/PriceReviewSheet.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;
afterEach(cleanup);

const rice: PriceOffer = {
  reviewId: 'prv_1', productId: 'p1', name: 'برنج طارم', unit: 'کیسه', invoiceId: 'inv_1', invoiceNumber: 'PUR-1001',
  costBeforeRial: 15_000_000, boughtAtRial: 16_500_000, risePercent: 10,
  prices: [
    { field: 'unitPriceRial', nowRial: 17_000_000, offeredRial: 18_700_000 },
    { field: 'wholesalePriceRial', nowRial: 15_980_000, offeredRial: 17_580_000 },
  ],
};
const oil: PriceOffer = {
  reviewId: 'prv_2', productId: 'p2', name: 'روغن کنجد', unit: 'عدد', invoiceId: 'inv_1', invoiceNumber: 'PUR-1001',
  costBeforeRial: 10_000_000, boughtAtRial: 10_450_000, risePercent: 4.5,
  prices: [{ field: 'unitPriceRial', nowRial: 12_000_000, offeredRial: 12_540_000 }],
};

type Save = (changes: Array<Record<string, unknown>>, kept: string[]) => Promise<void | false>;
const open = (over: { offers?: PriceOffer[]; onSave?: Save; afterPurchase?: boolean } = {}) => {
  const onSave = over.onSave ?? vi.fn<Save>(async () => undefined);
  const onClose = vi.fn();
  render(<PriceReviewSheet offers={over.offers ?? [rice, oil]} afterPurchase={over.afterPurchase} onSave={onSave} onClose={onClose} />);
  return { onSave, onClose, sheet: screen.getByRole('dialog') };
};
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;

describe('the sale prices to look at after a dearer purchase', () => {
  it('says for each product what it cost before and now, and has the new price written already', () => {
    const { sheet } = open();
    const row = within(sheet).getByRole('group', { name: 'برنج طارم' });
    expect(row.textContent).toContain('قبلاً هر کیسه ۱٬۵۰۰٬۰۰۰ تمام می‌شد');
    expect(row.textContent).toContain('این بار ۱٬۶۵۰٬۰۰۰');
    expect(row.textContent).toContain('۱۰٪ گران‌تر');
    expect(row.textContent).toContain('فاکتور خرید PUR-1001');
    expect(field('قیمت فروش برنج طارم (تومان)').value).toBe('۱٬۸۷۰٬۰۰۰');
    expect(field('قیمت عمده برنج طارم (تومان)').value).toBe('۱٬۷۵۸٬۰۰۰');
    // what it sells for now stands beside the field, so the change can be read
    expect(row.textContent).toContain('اکنون ۱٬۷۰۰٬۰۰۰');
    expect(within(sheet).getByRole('group', { name: 'روغن کنجد' }).textContent).toContain('۴٫۵٪ گران‌تر');
    expect(sheet.textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('says what a unit earns at the price that is written, and follows the typing', () => {
    open();
    const row = screen.getByRole('group', { name: 'روغن کنجد' });
    // 1,254,000 − 1,045,000 = 209,000, a sixth of the sale price
    expect(row.textContent).toContain('سود هر عدد ۲۰۹٬۰۰۰ تومان (۱۶٫۷٪)');
    fireEvent.change(field('قیمت فروش روغن کنجد (تومان)'), { target: { value: '1300000' } });
    expect(row.textContent).toContain('سود هر عدد ۲۵۵٬۰۰۰ تومان (۱۹٫۶٪)');
  });

  it('changes nothing until the person confirms, then sends the prices as they stand', async () => {
    const { onSave, onClose } = open();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(field('قیمت فروش روغن کنجد (تومان)'), { target: { value: '1300000' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت قیمت ۲ کالا' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith(
      [
        { productId: 'p1', unitPriceRial: 18_700_000, wholesalePriceRial: 17_580_000 },
        { productId: 'p2', unitPriceRial: 13_000_000 },
      ],
      []
    );
  });

  it('lets a price stay as it is: that product is answered too, and nothing of it is changed', async () => {
    const { onSave } = open();
    const row = screen.getByRole('group', { name: 'برنج طارم' });
    fireEvent.click(within(row).getByRole('button', { name: 'همین قیمت بماند' }));
    expect(field('قیمت فروش برنج طارم (تومان)').disabled).toBe(true);
    expect(field('قیمت فروش برنج طارم (تومان)').value).toBe('۱٬۷۰۰٬۰۰۰');
    expect(screen.getByRole('button', { name: 'ثبت قیمت ۱ کالا' })).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('قیمت ۱ کالا همان می‌ماند');
    // and it can be taken back
    fireEvent.click(within(row).getByRole('button', { name: 'قیمت پیشنهادی' }));
    expect(field('قیمت فروش برنج طارم (تومان)').value).toBe('۱٬۸۷۰٬۰۰۰');
    fireEvent.click(within(row).getByRole('button', { name: 'همین قیمت بماند' }));
    fireEvent.click(screen.getByRole('button', { name: 'ثبت قیمت ۱ کالا' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([{ productId: 'p2', unitPriceRial: 12_540_000 }], ['p1']));
  });

  it('when every price stays, the button says so', async () => {
    const { onSave } = open({ offers: [oil] });
    fireEvent.click(screen.getByRole('button', { name: 'همین قیمت بماند' }));
    fireEvent.click(screen.getByRole('button', { name: 'قیمت‌ها همان بماند' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([], ['p2']));
  });

  it('leaves the question for later without changing or answering anything', () => {
    const { onSave, onClose } = open();
    fireEvent.click(screen.getByRole('button', { name: 'بعداً' }));
    expect(onClose).toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('does not take an empty price, and warns about one below what the goods were bought at', () => {
    const { onSave } = open({ offers: [oil] });
    fireEvent.change(field('قیمت فروش روغن کنجد (تومان)'), { target: { value: '1000000' } });
    expect(screen.getByRole('group', { name: 'روغن کنجد' }).textContent).toContain('کمتر از بهای خرید تازه');
    fireEvent.change(field('قیمت فروش روغن کنجد (تومان)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت قیمت ۱ کالا' }));
    expect(screen.getByRole('alert').textContent).toContain('قیمت فروش روغن کنجد را بنویسید');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('offers no amount for a price that earned nothing before, says so, and starts from the price as it is', () => {
    open({ offers: [{ ...oil, prices: [{ field: 'unitPriceRial', nowRial: 9_000_000, offeredRial: null }] }] });
    expect(field('قیمت فروش روغن کنجد (تومان)').value).toBe('۹۰۰٬۰۰۰');
    expect(screen.getByRole('group', { name: 'روغن کنجد' }).textContent).toContain('از بهای خرید قبلی هم کمتر بود');
  });

  it('shows what the server refused and keeps what was written', async () => {
    const onSave = vi.fn<Save>(async () => { throw new Error('تغییر قیمت فروش فقط با مالک یا حسابدار است.'); });
    const { onClose } = open({ offers: [oil], onSave });
    fireEvent.change(field('قیمت فروش روغن کنجد (تومان)'), { target: { value: '1300000' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت قیمت ۱ کالا' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('فقط با مالک یا حسابدار'));
    expect(onClose).not.toHaveBeenCalled();
    expect(field('قیمت فروش روغن کنجد (تومان)').value).toBe('۱٬۳۰۰٬۰۰۰');
  });

  it('names itself by where it was opened from', () => {
    open({ afterPurchase: true });
    expect(screen.getByRole('dialog').textContent).toContain('۲ کالای این خرید گران‌تر از قبل تمام شد');
    cleanup();
    open();
    expect(screen.getByRole('dialog').textContent).toContain('۲ کالا گران‌تر از قبل خریده شده');
  });
});
