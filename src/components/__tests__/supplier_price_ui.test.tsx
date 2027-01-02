// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { todayIsoDate } from '../../engine/jalali.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { ProductCatalogView } from '../ProductCatalogView.tsx';
import { appSnapshot } from './appTestKit.tsx';

afterEach(cleanup);

const show = (links: object[] = []) => {
  const save = vi.fn(async (_id: string, _body: Record<string, unknown>) => {});
  render(
    <ProductCatalogView
      workspace={appSnapshot({
        products: [{ id: 'prd_1', name: 'چای', sku: 'S', unit: 'بسته', unitPriceRial: 1_000_000, costPriceRial: 800_000, stockQty: 5, minStockThreshold: 1 }],
        parties: [{ id: 'sup_1', name: 'پخش البرز', type: 'supplier' }],
        productSuppliers: links,
        authContext: { active: true, businessId: 'biz_1', userId: 'usr_1', permissions: [], scopes: { costPriceAllowed: true, customerScope: 'all' } },
      }) as unknown as WorkspaceSnapshot}
      searchQuery=""
      initialSelectedProductId="prd_1"
      onOrderRestock={vi.fn()} onAddProduct={vi.fn()} onEditProduct={vi.fn()} onAdjustStock={vi.fn(async () => {})}
      onGenerateLowStockDraft={vi.fn(async () => {})} onSaveSupplierLink={save} onDeleteSupplierLink={vi.fn(async () => {})}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'افزودن تأمین‌کننده یا قیمت تازه' }));
  return save;
};
const field = (name: RegExp) => screen.getByLabelText(name) as HTMLInputElement;
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'ثبت تأمین‌کننده' }));

it('STK-19: a supplier price left empty is sent as empty, not as what the goods cost today', async () => {
  const save = show();
  expect(field(/قیمت استعلام/).placeholder).not.toMatch(/80000|۸۰/);
  submit();
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][1].lastQuotedPriceRial).toBeNull();
});

it('a typed price is sent in rial, and an emptied number of days is not filled in again', async () => {
  const save = show();
  fireEvent.change(field(/قیمت استعلام/), { target: { value: '۸۵۰۰۰' } });
  fireEvent.change(field(/زمان تأمین/), { target: { value: '' } });
  submit();
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(field(/زمان تأمین/), { target: { value: '۷' } });
  submit();
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][1]).toMatchObject({ lastQuotedPriceRial: 850_000, leadTimeDays: 7, lastQuotedDateIso: todayIsoDate() });
});

it('a supplier without a price says so and stays out of the comparison', () => {
  show([{ id: 'l', productId: 'prd_1', supplierId: 'sup_1', supplierName: 'پخش البرز', lastQuotedPriceRial: 0, minOrderQty: 1, leadTimeDays: 2, paymentTermsDays: 30, isPrimary: false, lastQuotedDateIso: todayIsoDate() }]);
  expect(screen.getByText('قیمت ثبت نشده')).toBeTruthy();
  expect(screen.getByText(/هنوز قیمتی از این تأمین‌کننده ثبت نشده است/)).toBeTruthy();
});
