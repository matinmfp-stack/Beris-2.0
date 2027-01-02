// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../engine/types.ts';
import { buildI18nValue, I18nContext } from '../../i18n/index.tsx';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { WarehouseAndMedicalView } from '../WarehouseAndMedicalView.tsx';
import { appSnapshot } from './appTestKit.tsx';

const product = (n: number) =>
  ({ id: `prd_${n}`, businessId: 'b', sku: `S${n}`, name: `کالا ${n}`, unit: 'عدد', category: 'عمومی', unitPriceRial: 1000, costPriceRial: 500, stockQty: 30, minStockThreshold: 1 }) as Product;
const who = (over: Record<string, unknown> = {}) => ({
  active: true, businessId: 'b', userId: 'u', isOwnerOrAdmin: true, activeRoles: ['admin'],
  permissions: ['inventory.adjustment.create', 'inventory.transfer.create'], scopes: { costPriceAllowed: true }, ...over,
});
const keeper = who({ isOwnerOrAdmin: false, activeRoles: ['warehouse'], scopes: { costPriceAllowed: false } });

const open = (over: Record<string, unknown> = {}, props: Record<string, unknown> = {}) =>
  render(
    <I18nContext.Provider value={buildI18nValue('fa')}>
      <WarehouseAndMedicalView
        workspace={appSnapshot({
          products: [1, 2, 3].map(product),
          warehouses: [{ id: 'wh_a', businessId: 'b', name: 'انبار اصلی', code: 'A', location: '', isDefault: true }],
          authContext: who(),
          ...over,
        }) as unknown as WorkspaceSnapshot}
        token="t" searchQuery="" onOrderRestock={vi.fn()} onAdjustStock={vi.fn()} onAddProduct={vi.fn()} onEditProduct={vi.fn()}
        onGenerateLowStockDraft={vi.fn()} onSaveSupplierLink={vi.fn()} onDeleteSupplierLink={vi.fn()} onRefreshWorkspace={vi.fn().mockResolvedValue(undefined)}
        details={<p>جزئیات موجودی</p>}
        {...props}
      />
    </I18nContext.Provider>
  );

const tabs = () => screen.queryByRole('navigation', { name: 'بخش‌های کالا و انبار' });
const tab = (name: string) => within(tabs()!).getByRole('button', { name });
const more = () => screen.queryByRole('button', { name: /نمایش جزئیات بیشتر|نمایش کمتر/ });

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('the bar above goods and warehouse', () => {
  it('gives the parts of the page a row of their own, and says which one is open', () => {
    open();
    expect(within(tabs()!).getAllByRole('button').map((b) => b.textContent)).toEqual(['کالاها', 'انبارها و انتقال', 'پرفروش و کم‌فروش', 'انبارگردانی']);
    expect(tab('کالاها').getAttribute('aria-current')).toBe('page');
    fireEvent.click(tab('انبارگردانی'));
    expect(tab('انبارگردانی').getAttribute('aria-current')).toBe('page');
    expect(tab('کالاها').getAttribute('aria-current')).toBeNull();
    // The row of parts is not inside the "more details" bar.
    expect(tabs()!.closest('.more-details')).toBeNull();
  });

  it('keeps "more details" to the list of goods: the other parts have nothing behind it', () => {
    open();
    expect(more()).toBeTruthy();
    for (const name of ['انبارها و انتقال', 'پرفروش و کم‌فروش', 'انبارگردانی']) {
      fireEvent.click(tab(name));
      expect(more()).toBeNull();
    }
    fireEvent.click(tab('کالاها'));
    expect(more()).toBeTruthy();
  });

  it('shows neither over the page of one product, and brings them back with the list', () => {
    open({}, { initialSelectedProductId: 'prd_2' });
    expect(screen.getByRole('button', { name: 'بازگشت به فهرست کالاها' })).toBeTruthy();
    expect(tabs()).toBeNull();
    expect(more()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فهرست کالاها' }));
    expect(tabs()).toBeTruthy();
    expect(more()).toBeTruthy();
  });

  it('does not lose the parts when a person is sent to another part while a product was open', () => {
    const view = open({}, { initialSelectedProductId: 'prd_2' });
    expect(tabs()).toBeNull();
    view.rerender(
      <I18nContext.Provider value={buildI18nValue('fa')}>
        <WarehouseAndMedicalView
          workspace={appSnapshot({ products: [1, 2, 3].map(product), warehouses: [], authContext: who() }) as unknown as WorkspaceSnapshot}
          token="t" searchQuery="" onOrderRestock={vi.fn()} onAdjustStock={vi.fn()} onAddProduct={vi.fn()} onEditProduct={vi.fn()}
          onGenerateLowStockDraft={vi.fn()} onSaveSupplierLink={vi.fn()} onDeleteSupplierLink={vi.fn()} onRefreshWorkspace={vi.fn().mockResolvedValue(undefined)}
          initialTab="stocktake"
        />
      </I18nContext.Provider>
    );
    expect(tab('انبارگردانی').getAttribute('aria-current')).toBe('page');
  });

  it('tells what the stock is worth only to one who may see costs: a keeper is not told it is worth nothing', () => {
    open();
    fireEvent.click(more()!);
    expect(document.body.textContent).toContain('ارزش انبار به بهای خرید');
    expect(document.body.textContent).toContain('۴٬۵۰۰ تومان');
    cleanup();
    window.localStorage.clear();
    open({ authContext: keeper });
    expect(document.body.textContent).not.toContain('ارزش انبار');
    fireEvent.click(more()!);
    expect(document.body.textContent).not.toContain('ارزش انبار');
    expect(document.body.textContent).toContain('جزئیات موجودی');
  });

  it('has no "more details" when there is nothing behind it', () => {
    open({ authContext: keeper }, { details: undefined });
    expect(more()).toBeNull();
    expect(tabs()).toBeTruthy();
  });

  it('speaks in plain words: no catalogue talk, no borrowed letters', () => {
    open({
      enabledModules: ['medical_supplies'],
      batches: [{ id: 'b1', productId: 'prd_1', warehouseId: 'wh_a', lotNumber: 'L1', expiryDateIso: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10), qtyOnHand: 2, recallStatus: 'active' }],
    });
    expect(within(tabs()!).getByRole('button', { name: 'سری ساخت و انقضا' })).toBeTruthy();
    expect(document.body.textContent).toContain('۱ سری ساخت نزدیک تاریخ انقضا');
    fireEvent.click(more()!);
    const text = document.body.textContent ?? '';
    for (const word of ['FEFO', 'بچ ', 'قیمت‌گذاری چندسطحی', 'ضرایب بسته‌بندی', 'مشخصات فنی']) expect(text).not.toContain(word);
  });
});
