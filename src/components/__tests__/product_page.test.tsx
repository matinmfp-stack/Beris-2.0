// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
    id: 'p1', businessId: 'b', sku: 'K-104', barcode: '6261000023757', name: 'روغن آفتابگردان', unit: 'عدد', category: 'روغن', brand: 'بامداد',
    unitPriceRial: 1_870_000, wholesalePriceRial: 1_760_000, costPriceRial: 1_500_000, stockQty: 50, minStockThreshold: 10, ...over,
  }) as Product;

const auth = (cost: boolean, allSales = true) => ({
  active: true, businessId: 'biz_1', userId: 'usr_1', permissions: [], scopes: { costPriceAllowed: cost, customerScope: allSales ? 'all' : 'assigned_only' },
});

const workspaceOf = (over: Record<string, unknown> = {}) =>
  appSnapshot({
    products: [goods()],
    warehouses: [
      { id: 'w1', businessId: 'b', name: 'انبار مرکزی', code: 'A', location: '', isDefault: true },
      { id: 'w2', businessId: 'b', name: 'فروشگاه', code: 'B', location: '', isDefault: false },
    ],
    warehouseStock: [
      { productId: 'p1', warehouseId: 'w1', qty: 30 },
      { productId: 'p1', warehouseId: 'w2', qty: 20 },
    ],
    stockClaims: [{ productId: 'p1', warehouseId: 'w1', reservedQty: 7, quarantinedQty: 0, onTheWayQty: 12 }],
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

function open(workspace: WorkspaceSnapshot = workspaceOf()) {
  return render(
    <ProductCatalogView
      workspace={workspace}
      searchQuery=""
      initialSelectedProductId="p1"
      onOrderRestock={vi.fn()}
      onAdjustStock={vi.fn(async () => {})}
      onAddProduct={vi.fn()}
      onEditProduct={vi.fn()}
      onGenerateLowStockDraft={vi.fn(async () => {})}
      onSaveSupplierLink={vi.fn(async () => {})}
      onDeleteSupplierLink={vi.fn(async () => {})}
    />
  );
}
const card = (name: string) => screen.getByRole('region', { name });
const headings = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);

afterEach(cleanup);

describe('The page of one product', () => {
  it('says what it is in one line: code, brand and group, and the barcode under it', () => {
    const { container } = open();
    expect(screen.getByRole('heading', { level: 2, name: 'روغن آفتابگردان' })).toBeTruthy();
    expect(container.textContent).toContain('K-104، بامداد، روغن');
    expect(container.textContent).toContain('بارکد ۶۲۶۱۰۰۰۰۲۳۷۵۷');
  });

  it('answers first how many there are and where: each warehouse, what is held, what is free, what is on the way', () => {
    open();
    const stock = card('موجودی');
    expect(within(within(stock).getByRole('list', { name: 'موجودی هر انبار' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'انبار مرکزی۳۰ عدد',
      'فروشگاه۲۰ عدد',
    ]);
    expect(stock.textContent).toContain('۷ عدد برای سفارش‌ها کنار گذاشته شده و ۴۳ عدد آزاد است.');
    expect(stock.textContent).toContain('۱۲ عدد در راه است.');
    // It stands before the prices and everything else.
    expect(headings()[0]).toBe('موجودی');
  });

  it('lists only the prices that were given, each with what it earns', () => {
    open();
    const prices = card('قیمت‌ها');
    const lines = within(prices).getAllByRole('listitem').map((li) => li.textContent);
    expect(lines).toEqual([
      'قیمت فروش۱۸۷٬۰۰۰ تومانسود ۳۷٬۰۰۰ تومان (۱۹٫۸٪)',
      'قیمت عمده۱۷۶٬۰۰۰ تومانسود ۲۶٬۰۰۰ تومان (۱۴٫۸٪)',
      'بهای خرید۱۵۰٬۰۰۰ تومان',
    ]);
    expect(prices.textContent).not.toContain('تعریف نشده');
    expect(prices.textContent).not.toContain('مبنا');
    expect(within(prices).queryByRole('table')).toBeNull();
  });

  it('does not make up a purchase unit, a shelf or a storage condition', () => {
    const { container } = open();
    expect(container.textContent).not.toContain('کارتن');
    expect(container.textContent).not.toContain('انبار اصلی');
    expect(container.textContent).not.toContain('دمای اتاق');
    expect(headings()).not.toContain('واحد و نگهداری');
  });

  it('says how the goods are packed and kept when that was written', () => {
    open(workspaceOf({ products: [goods({ purchaseUnit: 'کارتن', boxesPerCarton: 12, storageLocation: 'قفسهٔ ۳', storageCondition: 'جای خنک', leadTimeDays: 4 })] }));
    const lines = within(card('واحد و نگهداری')).getAllByRole('listitem').map((li) => li.textContent);
    expect(lines).toEqual(['واحد خریدکارتن، هر کارتن ۱۲ عدد', 'جای نگهداریقفسهٔ ۳', 'شرایط نگهداریجای خنک', 'زمان تأمین۴ روز']);
  });

  it('leaves out the cards that would be empty', () => {
    open();
    expect(headings()).not.toContain('مشخصات');
    expect(headings()).not.toContain('کالاهای مشابه و جایگزین');
    open(workspaceOf({ products: [goods({ technicalSpecs: [{ key: 'جنس', value: 'شیشه' }] })] }));
    expect(within(card('مشخصات')).getByText('شیشه')).toBeTruthy();
  });

  it('names the invoices and movements of the product in words, with a short date', () => {
    open();
    const history = card('فاکتورها و گردش انبار');
    expect(history.textContent).toContain('خرید B-1');
    expect(history.textContent).toContain('پخش البرز');
    expect(within(history).getByText('فروش')).toBeTruthy();
    expect(history.textContent).not.toMatch(/sale_deduction|purchase_receipt/);
    expect(history.textContent).not.toMatch(/[۰-۹]{4}\/[۰-۹]{2}\/[۰-۹]{2}/);
  });

  it('never puts the separating dot beside a digit, and writes decimals the Persian way', () => {
    const { container } = open(workspaceOf({ products: [goods({ model: 'M2', sizeSpec: '۸۱۰ گرم', purchaseUnit: 'کارتن', boxesPerCarton: 12, storageLocation: 'قفسهٔ ۳' })] }));
    expect(container.textContent).not.toMatch(DOT_BESIDE_DIGIT);
    expect(container.textContent).not.toMatch(/[۰-۹]\.[۰-۹]/);
  });

  it('keeps cost and profit from a person who may not see costs', () => {
    const { container } = open(workspaceOf({ authContext: auth(false), products: [goods({ costPriceRial: 0 })] }));
    expect(container.textContent).toContain('قیمت فروش');
    expect(container.textContent).not.toContain('بهای خرید');
    expect(container.textContent).not.toContain('سود');
    expect(container.textContent).not.toContain('۱۰۰٪');
  });

  it('says what sold only to a person who sees every sale', () => {
    const all = open();
    expect(all.container.textContent).toContain('فروش ۳۰ روز گذشته');
    all.unmount();
    const some = open(workspaceOf({ authContext: auth(true, false) }));
    expect(some.container.textContent).not.toContain('فروش ۳۰ روز گذشته');
    expect(some.container.textContent).not.toContain('فروش تا امروز');
  });

  it('says so, in words, when the product has reached its reorder point', () => {
    const { container } = open(workspaceOf({ products: [goods({ stockQty: 8 })], warehouseStock: [{ productId: 'p1', warehouseId: 'w1', qty: 8 }], stockClaims: [] }));
    expect(container.textContent).toContain('به نقطهٔ سفارش رسیده است');
  });

  it('names the suppliers to everyone, and leaves adding one and its price to those who work with purchase prices', () => {
    const withSupplier = (cost: boolean) =>
      workspaceOf({
        authContext: auth(cost),
        parties: [{ id: 'sup_1', name: 'پخش البرز', type: 'supplier' }],
        productSuppliers: [
          { id: 'l1', productId: 'p1', supplierId: 'sup_1', supplierName: 'پخش البرز', lastQuotedPriceRial: cost ? 1_480_000 : 0, minOrderQty: 12, leadTimeDays: 3, paymentTermsDays: 30, isPrimary: true, lastQuotedDateIso: today },
        ],
      });
    const buyer = open(withSupplier(true));
    const card = () => within(screen.getByRole('region', { name: 'تأمین‌کنندگان این کالا' }));
    expect(card().getByRole('list', { name: 'تأمین‌کنندگان این کالا' }).textContent).toBe('پخش البرزاصلیحداقل سفارش ۱۲ عدد، زمان تأمین ۳ روز، مهلت پرداخت ۳۰ روز۱۴۸٬۰۰۰ تومان');
    // The form waits behind one button; the page is for reading first.
    expect(card().queryByRole('button', { name: 'ثبت تأمین‌کننده' })).toBeNull();
    fireEvent.click(card().getByRole('button', { name: 'افزودن تأمین‌کننده یا قیمت تازه' }));
    expect(card().getByRole('button', { name: 'ثبت تأمین‌کننده' })).toBeTruthy();
    fireEvent.click(card().getByRole('button', { name: 'بستن' }));
    expect(card().queryByRole('button', { name: 'ثبت تأمین‌کننده' })).toBeNull();
    expect(card().getByRole('button', { name: 'حذف تأمین‌کننده پخش البرز' })).toBeTruthy();
    buyer.unmount();

    const keeper = open(withSupplier(false));
    expect(card().getByRole('list', { name: 'تأمین‌کنندگان این کالا' }).textContent).toBe('پخش البرزاصلیحداقل سفارش ۱۲ عدد، زمان تأمین ۳ روز، مهلت پرداخت ۳۰ روز');
    expect(card().queryByRole('button', { name: 'افزودن تأمین‌کننده یا قیمت تازه' })).toBeNull();
    expect(card().queryByRole('button', { name: /حذف تأمین‌کننده/ })).toBeNull();
    expect(keeper.container.textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('compares suppliers only when there is more than one to compare', () => {
    const link = (n: number, priceRial: number) => ({
      id: `l${n}`, productId: 'p1', supplierId: `sup_${n}`, supplierName: `پخش ${n}`, lastQuotedPriceRial: priceRial, minOrderQty: 1, leadTimeDays: n, paymentTermsDays: 30, isPrimary: n === 1, lastQuotedDateIso: today,
    });
    const one = open(workspaceOf({ productSuppliers: [link(1, 1_480_000)] }));
    expect(one.container.textContent).not.toContain('ارزان‌ترین');
    one.unmount();
    const two = open(workspaceOf({ productSuppliers: [link(1, 1_480_000), link(2, 1_450_000)] }));
    expect(two.container.textContent).toContain('ارزان‌ترینپخش 2');
  });

  it('has no suppliers card when there is no supplier to name and the person could not add one', () => {
    open(workspaceOf({ authContext: auth(false), parties: [{ id: 'sup_1', name: 'پخش البرز', type: 'supplier' }] }));
    expect(screen.queryByRole('region', { name: 'تأمین‌کنندگان این کالا' })).toBeNull();
  });
});
