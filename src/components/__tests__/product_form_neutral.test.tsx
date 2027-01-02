// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BusinessSettings, Product } from '../../engine/types.ts';
import { ProductFormModal } from '../ProductFormModal.tsx';

afterEach(cleanup);

const settings = (trade: string, enabledModules: BusinessSettings['enabledModules'] = []): BusinessSettings => ({
  enableMoadianPrep: false, defaultTaxRateBps: 0, lockedUntilIso: null, currencyDisplay: 'toman', enabledModules, trade: { id: trade, withoutGoods: false },
});

function open(s: BusinessSettings, product: Product | null = null) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(<ProductFormModal open product={product} allProducts={[]} settings={s} onClose={() => {}} onSave={onSave} />);
  return onSave;
}
const more = () => fireEvent.click(screen.getByRole('button', { name: /^بیشتر/ }));
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: /^ثبت کالا$|ذخیره تغییرات/ }));

describe('STK-03: the new product form of a grocery', () => {
  it('opens empty, says nothing medical, and sends a name without any figure', async () => {
    const onSave = open(settings('supermarket'));
    const dialogText = () => document.body.textContent ?? '';
    expect(screen.getByRole('heading', { name: 'کالای جدید' })).toBeTruthy();
    // Closed and open: the short sheet, and everything behind «بیشتر».
    for (const open of [false, true]) {
      if (open) more();
      expect(dialogText()).not.toMatch(/پزشکی|بیمارستان|دستکش|نیتریل|استریل/);
      const filled = [...document.querySelectorAll('input')].filter((i) => i.type !== 'checkbox' && i.value);
      expect(filled.map((i) => i.value)).toEqual([]);
      for (const i of document.querySelectorAll('input')) expect(i.placeholder).not.toMatch(/آنژیوکت|گیج|استریل|لوئرلاک|MED/);
    }
    expect(screen.getByLabelText('قیمت سازمانی (تومان)')).toBeTruthy();
    type(/نام کالا/, 'شکر');
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const sent = onSave.mock.calls[0][0];
    expect(sent.name).toBe('شکر');
    for (const key of ['stockQty', 'costPriceRial', 'unitPriceRial', 'minStockThreshold', 'safetyStock', 'reorderPoint', 'leadTimeDays', 'unitsPerBox', 'boxesPerCarton']) {
      expect([key, sent[key] || 0]).toEqual([key, 0]);
    }
    expect(sent.technicalSpecs).toEqual([]);
    expect(sent.trackBatches).toBe(false);
    for (const key of ['category', 'storageCondition', 'packagingType', 'purchaseUnit']) expect([key, sent[key]]).toEqual([key, undefined]);
  });

  it('takes any category the shop uses', async () => {
    const onSave = open(settings('supermarket'));
    type(/نام کالا/, 'شکر');
    type(/دسته/, 'مواد غذایی');
    save();
    await waitFor(() => expect(onSave.mock.calls[0][0].category).toBe('مواد غذایی'));
  });

  it('asks for the cost of an opening stock, and lets a person say it is not known', async () => {
    const onSave = open(settings('supermarket'));
    type(/نام کالا/, 'شکر');
    type(/موجودی اولیه/, '20');
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('بهای خرید هر واحد');
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('بهای آن را نمی‌دانم'));
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ stockQty: 20, costUnknown: true });
  });
});

describe('the same form of a medical supplier', () => {
  it('offers its categories and follows batches, and asks the lot of an opening stock', async () => {
    const onSave = open(settings('medical_supply', ['medical_supplies']));
    type(/نام کالا/, 'سرم');
    type(/موجودی اولیه/, '20');
    type(/بهای خرید/, '180000');
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('شماره لات و تاریخ انقضا');
    expect(onSave).not.toHaveBeenCalled();
    type('شماره لات', 'L-1');
    type('تاریخ انقضا', '2099-01-01');
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ stockQty: 20, costPriceRial: 1_800_000, trackBatches: true, lotNumber: 'L-1', expiryDateIso: '2099-01-01' });
  });

  it('a template names the details to fill in and leaves their values empty', () => {
    open(settings('medical_supply', ['medical_supplies']));
    type(/دسته/, 'دستکش');
    more();
    fireEvent.click(screen.getByRole('button', { name: /الگوی/ }));
    expect((screen.getByDisplayValue('جنس') as HTMLInputElement).value).toBe('جنس');
    expect(screen.queryByDisplayValue(/نیتریل/)).toBeNull();
  });
});

describe('editing a product', () => {
  it('does not round or resend a cost nobody touched', async () => {
    const product = { id: 'p1', businessId: 'b', sku: 'K-1', name: 'شکر', unit: 'کیلو', unitPriceRial: 500_000, costPriceRial: 123_456, stockQty: 7, minStockThreshold: 0, version: 3 } as Product;
    const onSave = open(settings('supermarket'), product);
    type(/نام کالا/, 'شکر سفید');
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].costPriceRial).toBeUndefined();
    expect(onSave.mock.calls[0][0]).toMatchObject({ unitPriceRial: 500_000, expectedVersion: 3 });
  });
});
