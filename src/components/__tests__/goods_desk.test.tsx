// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDaysIso, todayIsoDate } from '../../engine/jalali.ts';
import type { Product } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { ProductCatalogView } from '../ProductCatalogView.tsx';
import { appSnapshot } from './appTestKit.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;
const today = todayIsoDate();

const goods = (over: Partial<Product> = {}): Product =>
  ({
    id: 'p1', businessId: 'b', sku: 'K-104', name: 'روغن آفتابگردان', unit: 'عدد', category: 'روغن', brand: 'بامداد',
    unitPriceRial: 1_870_000, costPriceRial: 1_500_000, stockQty: 50, minStockThreshold: 10, ...over,
  }) as Product;

const list = [
  goods(),
  goods({ id: 'p2', sku: 'K-105', name: 'روغن ذرت', stockQty: 8 }),
  goods({ id: 'p3', sku: 'K-7', name: 'برنج طارم', category: 'برنج', brand: 'گلستان', stockQty: 0 }),
  goods({ id: 'p4', sku: 'K-8', name: 'چای سیاه', category: 'چای', brand: undefined, unitPriceRial: 0, costPriceRial: 0 }),
];

const auth = (cost: boolean, allSales = true) => ({
  active: true, businessId: 'biz_1', userId: 'usr_1', permissions: [], scopes: { costPriceAllowed: cost, customerScope: allSales ? 'all' : 'assigned_only' },
});

const workspaceOf = (over: Record<string, unknown> = {}) =>
  appSnapshot({
    products: list,
    warehouses: [
      { id: 'w1', businessId: 'b', name: 'انبار مرکزی', code: 'A', location: '', isDefault: true },
      { id: 'w2', businessId: 'b', name: 'فروشگاه', code: 'B', location: '', isDefault: false },
    ],
    warehouseStock: [
      { productId: 'p1', warehouseId: 'w1', qty: 30 },
      { productId: 'p1', warehouseId: 'w2', qty: 20 },
      { productId: 'p2', warehouseId: 'w1', qty: 8 },
    ],
    stockClaims: [
      { productId: 'p1', warehouseId: 'w1', reservedQty: 7, quarantinedQty: 0, onTheWayQty: 0 },
      { productId: 'p1', warehouseId: null, reservedQty: 0, quarantinedQty: 0, onTheWayQty: 12 },
    ],
    invoices: [
      {
        id: 'b1', number: 'B-1', type: 'purchase', status: 'confirmed', partyName: 'پخش البرز', issueDateIso: addDaysIso(today, -12),
        lines: [{ productId: 'p1', description: 'روغن', qty: 24, unit: 'عدد', unitPriceRial: 1_500_000, netRial: 36_000_000 }],
      },
      {
        id: 's1', number: 'S-1', type: 'sale', status: 'confirmed', partyName: 'فروشگاه سپید', issueDateIso: addDaysIso(today, -2),
        lines: [{ productId: 'p1', description: 'روغن', qty: 100, unit: 'عدد', unitPriceRial: 1_870_000, netRial: 187_000_000 }],
      },
    ],
    inventoryMovements: [
      { id: 'm1', businessId: 'b', productId: 'p1', warehouseId: 'w1', movementType: 'sale_deduction', qtyDelta: -3, unitCostRial: 0, createdBy: 'u', createdAt: `${addDaysIso(today, -1)}T08:00:00.000Z` },
    ],
    authContext: auth(true),
    ...over,
  }) as unknown as WorkspaceSnapshot;

const handlers = () => ({
  onOrderRestock: vi.fn(),
  onAdjustStock: vi.fn(async () => {}),
  onAddProduct: vi.fn(),
  onEditProduct: vi.fn(),
  onGenerateLowStockDraft: vi.fn(async () => {}),
  onSaveSupplierLink: vi.fn(async () => {}),
  onDeleteSupplierLink: vi.fn(async () => {}),
});

function show(workspace: WorkspaceSnapshot = workspaceOf(), over: Partial<ReturnType<typeof handlers>> & { onReviewPrices?: () => void } = {}) {
  const h = { ...handlers(), ...over };
  const view = render(<ProductCatalogView workspace={workspace} searchQuery="" {...h} />);
  return { ...view, h };
}

const wideScreen = (wide: boolean) => {
  window.matchMedia = ((query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
};
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-goods-row]')];
const sheet = () => screen.getByRole('region', { name: 'برگهٔ کالا' });

afterEach(() => {
  cleanup();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

describe('The goods as a desk: the list', () => {
  it('shows each product as one row that says its code, its stock and its price', () => {
    wideScreen(true);
    show();
    expect(rows()).toHaveLength(4);
    const oil = rows().find((row) => row.textContent?.includes('روغن آفتابگردان'))!;
    expect(oil.textContent).toContain('K-104، بامداد');
    expect(oil.textContent).toContain('۵۰ عدد');
    expect(oil.textContent).toContain('۱۸۷٬۰۰۰');
    expect(screen.queryByRole('button', { name: 'جزئیات کالا' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'نمای جدولی' })).toBeNull();
  });

  it('puts goods under the heading of their group, with how many it holds', () => {
    wideScreen(true);
    show();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['برنج۱ کالا', 'چای۱ کالا', 'روغن۲ کالا']);
  });

  it('says a product is gone, or has no price, in words', () => {
    wideScreen(true);
    show();
    expect(rows().find((row) => row.textContent?.includes('برنج طارم'))!.textContent).toContain('تمام شده');
    expect(rows().find((row) => row.textContent?.includes('چای سیاه'))!.textContent).toContain('بی‌قیمت');
  });

  it('never puts the separating dot beside a digit', () => {
    wideScreen(true);
    const { container } = show();
    expect(container.textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('finds by a word in the field on the page, and says how many it found', () => {
    wideScreen(true);
    show();
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجو در کالاها' }), { target: { value: 'روغن' } });
    expect(rows()).toHaveLength(2);
    expect(screen.getByRole('status').textContent).toBe('۲ کالا');
    // What was searched is one flat list, the best answer first.
    expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0);
  });

  it('cuts the list down to what has run low, what is gone and what has no price', () => {
    wideScreen(true);
    show();
    const chips = within(screen.getByRole('group', { name: 'صافی کالاها' }));
    fireEvent.click(chips.getByRole('button', { name: 'کم‌موجود (۲)' }));
    expect(rows().map((row) => row.querySelector('button[data-open]')?.textContent)).toEqual(['برنج طارم', 'روغن ذرت']);
    expect(chips.getByRole('button', { name: 'کم‌موجود (۲)' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(chips.getByRole('button', { name: 'تمام‌شده (۱)' }));
    expect(rows()).toHaveLength(1);
    fireEvent.click(chips.getByRole('button', { name: 'بی‌قیمت (۱)' }));
    expect(rows()[0].textContent).toContain('چای سیاه');
    fireEvent.click(chips.getByRole('button', { name: 'بی بهای خرید (۱)' }));
    expect(rows()[0].textContent).toContain('چای سیاه');
  });

  it('offers the groups as one menu that says how many goods each holds', () => {
    wideScreen(true);
    show();
    const menu = screen.getByRole('combobox', { name: 'دسته‌بندی کالا' });
    expect(within(menu).getAllByRole('option').map((o) => o.textContent)).toEqual(['همهٔ دسته‌ها', 'برنج (۱)', 'چای (۱)', 'روغن (۲)']);
    fireEvent.change(menu, { target: { value: 'روغن' } });
    expect(rows()).toHaveLength(2);
  });

  it('draws forty rows, and forty more when asked', () => {
    wideScreen(true);
    show(workspaceOf({ products: Array.from({ length: 95 }, (_, n) => goods({ id: `g${n}`, sku: `K-${n}`, name: `کالای ${String(n).padStart(3, '0')}` })) }));
    expect(rows()).toHaveLength(40);
    fireEvent.click(screen.getByRole('button', { name: '۴۰ کالای دیگر' }));
    expect(rows()).toHaveLength(80);
    fireEvent.click(screen.getByRole('button', { name: '۱۵ کالای دیگر' }));
    expect(rows()).toHaveLength(95);
  });

  it('makes the order drafts from the list of what ran low, after a person has looked at it', async () => {
    wideScreen(true);
    const { h } = show();
    expect(screen.queryByRole('button', { name: 'ساخت پیش‌نویس سفارش خرید' })).toBeNull();
    fireEvent.click(within(screen.getByRole('group', { name: 'صافی کالاها' })).getByRole('button', { name: 'کم‌موجود (۲)' }));
    expect(screen.getByRole('status').textContent).toBe('۲ کالا به نقطهٔ سفارش رسیده است.');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'ساخت پیش‌نویس سفارش خرید' })));
    expect(h.onGenerateLowStockDraft).toHaveBeenCalledTimes(1);
  });
});

describe('The goods as a desk: the sheet beside the list', () => {
  it('opens the first product beside the list, and the one that is clicked after it', () => {
    wideScreen(true);
    show();
    expect(within(sheet()).getByRole('heading', { level: 3 }).textContent).toBe('برنج طارم');
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    expect(within(sheet()).getByRole('heading', { level: 3 }).textContent).toBe('روغن آفتابگردان');
    expect(rows().find((row) => row.getAttribute('aria-current') === 'true')!.textContent).toContain('روغن آفتابگردان');
  });

  it('says where the goods are: each warehouse, what is held for orders, what is free and what is on the way', () => {
    wideScreen(true);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    const where = within(sheet()).getByRole('list', { name: 'موجودی هر انبار' });
    expect(within(where).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['انبار مرکزی۳۰ عدد', 'فروشگاه۲۰ عدد']);
    expect(sheet().textContent).toContain('۷ عدد برای سفارش‌ها کنار گذاشته شده و ۴۳ عدد آزاد است.');
    expect(sheet().textContent).toContain('۱۲ عدد در راه است.');
  });

  it('says the price, the cost and what one unit earns', () => {
    wideScreen(true);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    const text = sheet().textContent ?? '';
    expect(text).toContain('قیمت فروش۱۸۷٬۰۰۰ تومان');
    expect(text).toContain('بهای خرید۱۵۰٬۰۰۰ تومان');
    expect(text).toContain('سود هر عدد۳۷٬۰۰۰ تومان (۱۹٫۸٪)');
  });

  it('says the last purchase, what sold this month and how long the stock lasts', () => {
    wideScreen(true);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    const text = sheet().textContent ?? '';
    expect(text).toMatch(/آخرین خرید.*از پخش البرز، هر عدد ۱۵۰٬۰۰۰ تومان/);
    expect(text).toContain('فروش ۳۰ روز گذشته۱۰۰ عدد');
    expect(text).toContain('با همین فروش، موجودی حدود ۱۵ روز دیگر می‌ماند.');
  });

  it('names the latest movements in Persian, never by their code', () => {
    wideScreen(true);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    const moves = within(sheet()).getByRole('list', { name: 'گردش اخیر' });
    expect(moves.textContent).toContain('فروش');
    expect(moves.textContent).toContain('−۳');
    expect(moves.textContent).not.toMatch(/[a-z_]{4,}/i);
  });

  it('keeps the cost and the profit from a person who may not see costs', () => {
    wideScreen(true);
    show(workspaceOf({ authContext: auth(false), products: list.map((p) => ({ ...p, costPriceRial: 0 })) }));
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    const text = sheet().textContent ?? '';
    expect(text).toContain('قیمت فروش۱۸۷٬۰۰۰ تومان');
    expect(text).not.toContain('بهای خرید');
    expect(text).not.toContain('سود');
    expect(text).not.toContain('هر عدد ۱۵۰٬۰۰۰');
    expect(within(screen.getByRole('group', { name: 'صافی کالاها' })).queryByRole('button', { name: /بی بهای خرید/ })).toBeNull();
  });

  it('says plainly when goods have no cost, to a person who may see costs', () => {
    wideScreen(true);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'چای سیاه' }));
    expect(sheet().textContent).toContain('بهای خرید ثبت نشده است');
  });

  it('edits the product, or opens all of it, from the sheet', () => {
    wideScreen(true);
    const { h } = show();
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'ویرایش' }));
    expect(h.onEditProduct).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'همهٔ جزئیات' }));
    expect(screen.getByRole('heading', { level: 2, name: 'روغن آفتابگردان' })).toBeTruthy();
  });

  it('keeps the search and the chosen product while the whole page of one product is open', () => {
    wideScreen(true);
    show();
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجو در کالاها' }), { target: { value: 'روغن' } });
    fireEvent.click(screen.getByRole('button', { name: 'روغن ذرت' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'همهٔ جزئیات' }));
    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فهرست کالاها' }));
    expect((screen.getByRole('searchbox', { name: 'جست‌وجو در کالاها' }) as HTMLInputElement).value).toBe('روغن');
    expect(rows()).toHaveLength(2);
    expect(within(sheet()).getByRole('heading', { level: 3 }).textContent).toBe('روغن ذرت');
  });

  it('walks the rows with the arrow keys', () => {
    wideScreen(true);
    show();
    const first = screen.getByRole('button', { name: 'برنج طارم' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('چای سیاه');
    expect(within(sheet()).getByRole('heading', { level: 3 }).textContent).toBe('چای سیاه');
  });

  it('opens the page of the product on a narrow screen, where there is no room for a sheet', () => {
    wideScreen(false);
    show();
    expect(screen.queryByRole('region', { name: 'برگهٔ کالا' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    expect(screen.getByRole('heading', { level: 2, name: 'روغن آفتابگردان' })).toBeTruthy();
  });
});

describe('The goods as a desk: what the sheet leaves out', () => {
  it('does not list empty warehouses one by one when there is nothing anywhere', () => {
    wideScreen(true);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'برنج طارم' }));
    expect(sheet().textContent).toContain('تمام شده');
    expect(within(sheet()).queryByRole('list', { name: 'موجودی هر انبار' })).toBeNull();
  });

  it('says how much is in the warehouses a person does not see', () => {
    wideScreen(true);
    const workspace = workspaceOf();
    show({ ...workspace, warehouses: workspace.warehouses.slice(0, 1), warehouseStock: workspace.warehouseStock?.filter((row) => row.warehouseId === 'w1') });
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    expect(within(within(sheet()).getByRole('list', { name: 'موجودی هر انبار' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['انبار مرکزی۳۰ عدد']);
    expect(sheet().textContent).toContain('۲۰ عدد در انبارهای دیگر است.');
  });

  it('says nothing of sales to a person who does not see all of them', () => {
    wideScreen(true);
    show(workspaceOf({ authContext: auth(false, false) }));
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    expect(sheet().textContent).toContain('آخرین خرید');
    expect(sheet().textContent).not.toContain('فروش ۳۰ روز گذشته');
    expect(sheet().textContent).not.toContain('روز دیگر می‌ماند');
  });

  it('says so when goods did not sell in a month, to a person who sees every sale', () => {
    wideScreen(true);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'روغن ذرت' }));
    expect(sheet().textContent).toContain('فروش ۳۰ روز گذشتهنداشته است');
  });
});

describe('sale prices left to look at after a dearer purchase', () => {
  const review = (productId: string) => ({ id: `prv_${productId}`, productId, invoiceId: 'b9', invoiceNumber: 'B-9', costBeforeRial: 1_500_000, boughtAtRial: 1_700_000, createdAtIso: `${today}T08:00:00.000Z` });

  it('are said above the list to whoever was sent them, with the way to answer', () => {
    const onReviewPrices = vi.fn();
    show(workspaceOf({ priceReviews: [review('p1'), review('p2')] }), { onReviewPrices });
    const note = screen.getByRole('note', { name: 'قیمت‌های بازبینی‌نشده' });
    expect(note.textContent).toContain('قیمت فروش ۲ کالا پس از خرید گران‌تر بازبینی نشده است.');
    expect(note.textContent).not.toMatch(DOT_BESIDE_DIGIT);
    fireEvent.click(within(note).getByRole('button', { name: 'بازبینی قیمت‌ها' }));
    expect(onReviewPrices).toHaveBeenCalledTimes(1);
  });

  it('are not mentioned when there is none, or to somebody who was not sent them', () => {
    show(workspaceOf({ priceReviews: [] }), { onReviewPrices: vi.fn() });
    expect(screen.queryByRole('note', { name: 'قیمت‌های بازبینی‌نشده' })).toBeNull();
    cleanup();
    show(workspaceOf(), { onReviewPrices: vi.fn() });
    expect(screen.queryByRole('note', { name: 'قیمت‌های بازبینی‌نشده' })).toBeNull();
    cleanup();
    // no way to answer, no mention
    show(workspaceOf({ priceReviews: [review('p1')] }));
    expect(screen.queryByRole('note', { name: 'قیمت‌های بازبینی‌نشده' })).toBeNull();
  });
});
