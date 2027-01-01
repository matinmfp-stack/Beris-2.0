import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Barcode,
  Edit3,
  MapPin,
  Minus,
  Package,
  Plus,
  Trash2,
  Truck,
} from 'lucide-react';
import { computeProductCatalogMetrics } from '../engine/catalog.ts';
import { compareSupplierQuotes } from '../engine/supplierQuotes.ts';
import { computeWarehouseStockMap } from '../engine/inventory.ts';
import { jalaliDateLabel, todayIsoDate } from '../engine/jalali.ts';
import { formatToman } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type { Product } from '../engine/types.ts';
import type { WorkspaceSnapshot } from '../types/workspace.ts';
import { useAsyncAction } from './enterprise/useAsyncAction.ts';
import { GOODS_DESK_START, GoodsDesk, type GoodsDeskState } from './goods/GoodsDesk.tsx';
import { MoneyInput } from './forms/MoneyInput.tsx';
import { QuantityInput } from './forms/QuantityInput.tsx';
import { goToUnreadNumber } from './forms/TypedNumberInput.tsx';
import { PagedItems } from './os/ListPager.tsx';

const LINK_FIELD = 'w-full mt-1 px-2.5 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)]';
const LINK_LABEL = 'block text-[12px] text-[var(--text-secondary)]';

interface ProductCatalogViewProps {
  workspace: WorkspaceSnapshot;
  searchQuery: string;
  initialSelectedProductId?: string | null;
  onClearInitialProduct?: () => void;
  onOrderRestock: () => void;
  onAddProduct: () => void;
  /** Given to those who may bring in a whole list of goods at once. */
  onImportProducts?: () => void;
  onEditProduct: (product: Product) => void;
  onAdjustStock: (productId: string, mode: 'in' | 'out', qty: number, reason: string) => Promise<void>;
  onGenerateLowStockDraft: () => Promise<void>;
  onSaveSupplierLink: (productId: string, payload: Record<string, unknown>) => Promise<void>;
  onDeleteSupplierLink: (productId: string, linkId: string) => Promise<void>;
  onOpenSupplierDossier?: (supplierId: string) => void;
}

export function ProductCatalogView({
  workspace,
  searchQuery,
  initialSelectedProductId,
  onClearInitialProduct,
  onOrderRestock,
  onAddProduct,
  onImportProducts,
  onEditProduct,
  onAdjustStock,
  onGenerateLowStockDraft,
  onSaveSupplierLink,
  onDeleteSupplierLink,
  onOpenSupplierDossier,
}: ProductCatalogViewProps) {
  const [selectedProductId, setSelectedProductId] = useState<string | null>(initialSelectedProductId ?? null);
  // Kept here, so the list is as it was left when the page of one product closes.
  const [desk, setDesk] = useState<GoodsDeskState>(GOODS_DESK_START);

  // Supplier link form state (inside Product Detail)
  const suppliers = useMemo(
    () => workspace.parties.filter((p) => p.type === 'supplier' || p.type === 'both'),
    [workspace.parties]
  );
  const [linkSupplierId, setLinkSupplierId] = useState(suppliers[0]?.id ?? '');
  const [linkPriceRial, setLinkPriceRial] = useState<number | null>(null);
  const [linkMoq, setLinkMoq] = useState<number | null>(1);
  const [linkLeadDays, setLinkLeadDays] = useState<number | null>(3);
  const [linkTermsDays, setLinkTermsDays] = useState<number | null>(30);
  const [linkIsPrimary, setLinkIsPrimary] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);

  // One click, one change: more clicks are ignored while a save is running, and a refusal is shown.
  const { run, isBusy } = useAsyncAction();
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null);
  const runShown = async (id: string, task: () => Promise<void>, failMessage: string) => {
    setActionError(null);
    try {
      await run(id, task);
    } catch (err) {
      setActionError({ id, message: err instanceof Error && err.message ? err.message : failMessage });
    }
  };
  const adjustOnce = (productId: string, mode: 'in' | 'out', reason: string) =>
    runShown(`stock:${productId}`, () => onAdjustStock(productId, mode, 1, reason), 'تغییر موجودی انجام نشد.');
  // Shown beside what was pressed: the stock buttons, or the suppliers card further down.
  const actionErrorNote = (place: 'stock' | 'supplier') =>
    actionError && actionError.id.startsWith('stock:') === (place === 'stock') ? (
      <p role="alert" className="text-xs text-[var(--status-danger)]">
        {actionError.message}
      </p>
    ) : null;

  useEffect(() => {
    if (initialSelectedProductId) {
      setSelectedProductId(initialSelectedProductId);
    }
  }, [initialSelectedProductId]);

  useEffect(() => {
    if (!linkSupplierId && suppliers[0]?.id) {
      setLinkSupplierId(suppliers[0].id);
    }
  }, [linkSupplierId, suppliers]);

  const selectedProduct = selectedProductId
    ? workspace.products.find((p) => p.id === selectedProductId) ?? null
    : null;

  // PRODUCT DETAIL PAGE
  if (selectedProduct) {
    const metrics = computeProductCatalogMetrics(
      selectedProduct,
      workspace.invoices,
      workspace.batches,
      workspace.inventoryMovements
    );
    const stockMap = computeWarehouseStockMap(
      [selectedProduct],
      workspace.warehouses,
      workspace.warehouseStock
    );
    const productSuppliers = (workspace.productSuppliers ?? []).filter(
      (ps) => ps.productId === selectedProduct.id
    );

    const quoteComparison = compareSupplierQuotes(productSuppliers, todayIsoDate());
    // Prices arrive as 0 for a person who may not see costs; that is not «no price».
    const costHidden = workspace.authContext?.scopes.costPriceAllowed === false;
    const supplierHighlights = [
      {
        key: 'price',
        title: 'کمترین قیمت به‌روز',
        quote: quoteComparison.lowestPrice,
        value: quoteComparison.lowestPrice ? formatToman(quoteComparison.lowestPrice.lastQuotedPriceRial) : null,
      },
      {
        key: 'delivery',
        title: 'سریع‌ترین زمان تأمین',
        quote: quoteComparison.fastestDelivery,
        value: quoteComparison.fastestDelivery
          ? `${toPersianDigits(quoteComparison.fastestDelivery.leadTimeDays)} روز`
          : null,
      },
      {
        key: 'terms',
        title: 'بیشترین مهلت تسویه',
        quote: quoteComparison.longestPaymentTerms,
        value: quoteComparison.longestPaymentTerms
          ? `${toPersianDigits(quoteComparison.longestPaymentTerms.paymentTermsDays)} روز`
          : null,
      },
    ];
    const productBatches = workspace.batches.filter((b) => b.productId === selectedProduct.id);
    const productMovements = workspace.inventoryMovements
      .filter((m) => m.productId === selectedProduct.id);
    const relatedInvoices = workspace.invoices
      .filter((inv) => inv.status === 'confirmed' && inv.lines.some((l) => l.productId === selectedProduct.id));

    const similarProducts = (selectedProduct.similarProductIds ?? [])
      .map((id) => workspace.products.find((p) => p.id === id))
      .filter((x): x is Product => Boolean(x));
    const substituteProducts = (selectedProduct.substituteProductIds ?? [])
      .map((id) => workspace.products.find((p) => p.id === id))
      .filter((x): x is Product => Boolean(x));

    const isBelowReorder =
      selectedProduct.stockQty <= (selectedProduct.reorderPoint ?? selectedProduct.minStockThreshold);

    return (
      <div className="space-y-5 pb-8">
        {/* Back + Actions Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setSelectedProductId(null);
              onClearInitialProduct?.();
            }}
            className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs font-medium cursor-pointer"
          >
            <ArrowRight className="w-4 h-4" />
            <span>بازگشت به فهرست کالاها</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isBusy(`stock:${selectedProduct.id}`)}
              onClick={() => void adjustOnce(selectedProduct.id, 'in', 'ورود دستی ۱ واحد از صفحه کالا')}
              className="inline-flex disabled:opacity-40 items-center gap-1 min-h-[38px] px-3.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>ورود ۱ {selectedProduct.unit}</span>
            </button>
            <button
              type="button"
              disabled={selectedProduct.stockQty <= 0 || isBusy(`stock:${selectedProduct.id}`)}
              onClick={() => void adjustOnce(selectedProduct.id, 'out', 'خروج دستی ۱ واحد از صفحه کالا')}
              className="inline-flex items-center gap-1 min-h-[38px] px-3.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs font-medium disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Minus className="w-3.5 h-3.5" />
              <span>خروج ۱ {selectedProduct.unit}</span>
            </button>
            <button
              type="button"
              onClick={() => onEditProduct(selectedProduct)}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-4 rounded-full bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>ویرایش کامل کالا</span>
            </button>
          </div>
        </div>

        {actionErrorNote('stock')}

        {/* Hero Identity Card */}
        <div className="soft-card p-5 flex flex-col md:flex-row gap-5 items-start">
          {selectedProduct.imageDataUrl ? (
            <img
              src={selectedProduct.imageDataUrl}
              alt={selectedProduct.name}
              className="w-24 h-24 rounded-2xl object-cover border border-[var(--border-hairline)] shrink-0"
            />
          ) : (
            <div className="w-24 h-24 rounded-2xl bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] flex items-center justify-center shrink-0">
              <Package className="w-9 h-9" />
            </div>
          )}

          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-xl font-bold">{selectedProduct.name}</h2>
                <div className="text-xs text-[var(--text-secondary)] mt-1 flex flex-wrap items-center gap-2 tabular-nums">
                  <span>کد کالا: {selectedProduct.sku}</span>
                  {selectedProduct.barcode && (
                    <>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        <Barcode className="w-3.5 h-3.5" />
                        {toPersianDigits(selectedProduct.barcode)}
                      </span>
                    </>
                  )}
                  <span>·</span>
                  <span>
                    {selectedProduct.category || 'عمومی'}
                    {selectedProduct.subCategory ? ` / ${selectedProduct.subCategory}` : ''}
                  </span>
                  {selectedProduct.brand && (
                    <>
                      <span>·</span>
                      <span>برند: {selectedProduct.brand}</span>
                    </>
                  )}
                  {selectedProduct.model && (
                    <>
                      <span>·</span>
                      <span>مدل: {selectedProduct.model}</span>
                    </>
                  )}
                  {selectedProduct.sizeSpec && (
                    <>
                      <span>·</span>
                      <span>سایز/گیج: {selectedProduct.sizeSpec}</span>
                    </>
                  )}
                </div>
              </div>

              {isBelowReorder && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--status-warning)]">
                  <AlertTriangle className="w-4 h-4" />
                  <span>زیر نقطه سفارش</span>
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-[var(--border-hairline)] tabular-nums text-xs">
              <div>
                <div className="text-[var(--text-secondary)]">قیمت فروش استاندارد</div>
                <div className="font-bold text-sm mt-0.5">{formatToman(selectedProduct.unitPriceRial)}</div>
                <div className="text-[var(--status-success)] mt-0.5">
                  سود ناخالص: {toPersianDigits(metrics.grossMarginPct)}٪
                </div>
              </div>
              <div>
                <div className="text-[var(--text-secondary)]">موجودی کل انبار</div>
                <div className={`font-bold text-sm mt-0.5 ${isBelowReorder ? 'text-[var(--status-warning)]' : ''}`}>
                  {toPersianDigits(selectedProduct.stockQty)} {selectedProduct.unit}
                </div>
                <div className="text-[var(--text-secondary)] mt-0.5">
                  نقطه سفارش: {toPersianDigits(selectedProduct.reorderPoint ?? selectedProduct.minStockThreshold)}
                </div>
              </div>
              <div>
                <div className="text-[var(--text-secondary)]">مجموع فروش قطعی</div>
                <div className="font-bold text-sm mt-0.5">
                  {toPersianDigits(metrics.totalSoldQty)} {selectedProduct.unit}
                </div>
                <div className="text-[var(--text-secondary)] mt-0.5">
                  ارزش: {formatToman(metrics.totalSoldRevenueRial)}
                </div>
              </div>
              <div>
                <div className="text-[var(--text-secondary)]">آخرین بهای خرید</div>
                <div className="font-bold text-sm mt-0.5">
                  {formatToman(metrics.lastPurchaseUnitCostRial ?? selectedProduct.costPriceRial)}
                </div>
                <div className="text-[var(--text-secondary)] mt-0.5">
                  {metrics.lastPurchaseDateIso ? jalaliDateLabel(metrics.lastPurchaseDateIso) : 'ثبت اولیه'}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Units, Packaging & Multi-tier Pricing */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="soft-card p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold">واحدهای اندازه‌گیری، بسته‌بندی و نگهداری</h3>
            <div className="grid grid-cols-2 gap-3 tabular-nums">
              <div className="p-3 rounded-xl bg-[var(--bg-canvas)]">
                <div className="text-[var(--text-secondary)]">واحد پایه / فروش</div>
                <div className="font-semibold mt-1">
                  {selectedProduct.unit} · فروش با {selectedProduct.saleUnit || selectedProduct.unit}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[var(--bg-canvas)]">
                <div className="text-[var(--text-secondary)]">واحد خرید و ضریب بسته‌بندی</div>
                <div className="font-semibold mt-1">
                  {selectedProduct.purchaseUnit || 'کارتن'}
                  {selectedProduct.boxesPerCarton
                    ? ` (${toPersianDigits(selectedProduct.boxesPerCarton)} ${selectedProduct.unit})`
                    : ''}
                  {selectedProduct.unitsPerBox
                    ? ` · هر ${selectedProduct.unit} ${toPersianDigits(selectedProduct.unitsPerBox)} عدد`
                    : ''}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[var(--bg-canvas)]">
                <div className="text-[var(--text-secondary)]">حداقل / احتیاطی / زمان تأمین</div>
                <div className="font-semibold mt-1">
                  حداقل {toPersianDigits(selectedProduct.minStockThreshold)} · احتیاطی{' '}
                  {toPersianDigits(selectedProduct.safetyStock ?? 0)} · تأمین{' '}
                  {selectedProduct.leadTimeDays === undefined ? 'نوشته نشده' : `${toPersianDigits(selectedProduct.leadTimeDays)} روز`}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[var(--bg-canvas)]">
                <div className="text-[var(--text-secondary)] inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5" />
                  <span>محل قفسه و شرایط نگهداری</span>
                </div>
                <div className="font-semibold mt-1">
                  {selectedProduct.storageLocation || 'انبار اصلی'} ·{' '}
                  {selectedProduct.storageCondition || 'دمای اتاق'}
                </div>
              </div>
            </div>
            {metrics.totalUnitsInCarton && (
              <div className="text-[var(--text-secondary)] tabular-nums">
                معادل کل یک واحد خرید: <strong>{toPersianDigits(metrics.totalUnitsInCarton)}</strong> عدد تک
                {selectedProduct.packagingType ? ` (${selectedProduct.packagingType})` : ''}
              </div>
            )}
          </div>

          <div className="soft-card p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold">سطوح قیمت‌گذاری و تحلیل سود ناخالص</h3>
            <table className="w-full tabular-nums">
              <thead>
                <tr className="text-[var(--text-secondary)] border-b border-[var(--border-hairline)] text-start">
                  <th className="py-2 font-medium">سطح تعرفه</th>
                  <th className="py-2 font-medium">مبلغ</th>
                  <th className="py-2 font-medium">حاشیه سود</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                <tr>
                  <td className="py-2 font-medium">بهای خرید / تمام‌شده</td>
                  <td className="py-2 font-semibold">{formatToman(selectedProduct.costPriceRial)}</td>
                  <td className="py-2 text-[var(--text-secondary)]">مبنا</td>
                </tr>
                <tr>
                  <td className="py-2 font-medium">فروش استاندارد</td>
                  <td className="py-2 font-bold text-[var(--brand-primary)]">
                    {formatToman(selectedProduct.unitPriceRial)}
                  </td>
                  <td className="py-2 text-[var(--status-success)] font-semibold">
                    {formatToman(metrics.grossMarginRial)} ({toPersianDigits(metrics.grossMarginPct)}٪)
                  </td>
                </tr>
                <tr>
                  <td className="py-2 font-medium">عمده / همکار</td>
                  <td className="py-2 font-semibold">
                    {selectedProduct.wholesalePriceRial ? formatToman(selectedProduct.wholesalePriceRial) : 'تعریف نشده'}
                  </td>
                  <td className="py-2">
                    {metrics.wholesaleMarginPct !== null ? `${toPersianDigits(metrics.wholesaleMarginPct)}٪` : '—'}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 font-medium">سازمانی / بیمارستانی</td>
                  <td className="py-2 font-semibold">
                    {selectedProduct.institutionalPriceRial
                      ? formatToman(selectedProduct.institutionalPriceRial)
                      : 'تعریف نشده'}
                  </td>
                  <td className="py-2">
                    {metrics.institutionalMarginPct !== null
                      ? `${toPersianDigits(metrics.institutionalMarginPct)}٪`
                      : '—'}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 font-medium">مشتریان ویژه (VIP)</td>
                  <td className="py-2 font-semibold">
                    {selectedProduct.vipPriceRial ? formatToman(selectedProduct.vipPriceRial) : 'تعریف نشده'}
                  </td>
                  <td className="py-2">—</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Technical Specs & Warehouse Matrix + Batches */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="soft-card p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold">مشخصات فنی و تنوع‌ها</h3>
            {(selectedProduct.technicalSpecs ?? []).length === 0 ? (
              <p className="text-[var(--text-secondary)]">
                مشخصات فنی ثبت نشده است؛ از دکمه «ویرایش کامل کالا» می‌توانید مشخصات پزشکی را اضافه کنید.
              </p>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {selectedProduct.technicalSpecs!.map((sp, i) => (
                  <div key={i} className="py-2 flex items-center justify-between gap-3">
                    <span className="text-[var(--text-secondary)]">{sp.key}</span>
                    <span className="font-semibold">{sp.value}</span>
                  </div>
                ))}
              </div>
            )}

            {(selectedProduct.variants ?? []).length > 0 && (
              <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1.5">
                <div className="font-semibold text-[var(--text-secondary)]">تنوع‌های ثبت‌شده:</div>
                <div className="flex flex-wrap gap-2">
                  {selectedProduct.variants!.map((v) => (
                    <span
                      key={v.id}
                      className="px-2.5 py-1 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] tabular-nums"
                    >
                      {v.label}
                      {v.priceRial ? ` (${formatToman(v.priceRial)})` : ''}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="soft-card p-5 space-y-3 text-xs tabular-nums">
            <h3 className="text-sm font-bold">موجودی به تفکیک انبار و بچ‌های FEFO</h3>
            <div className="grid grid-cols-2 gap-2">
              {workspace.warehouses.map((w) => (
                <div key={w.id} className="p-2.5 rounded-xl bg-[var(--bg-canvas)] flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">{w.name}</span>
                  <span className="font-bold">
                    {toPersianDigits(stockMap[selectedProduct.id]?.[w.id] ?? 0)} {selectedProduct.unit}
                  </span>
                </div>
              ))}
            </div>
            {productBatches.length > 0 && (
              <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1.5">
                <div className="font-semibold text-[var(--text-secondary)]">
                  بچ‌های فعال: {toPersianDigits(metrics.activeBatchQty)} · قرنطینه/فراخوان:{' '}
                  {toPersianDigits(metrics.quarantinedOrRecalledQty)}
                </div>
                <PagedItems items={productBatches} pageSize={6} resetKey={selectedProduct.id}>{(b) => (
                  <div key={b.id} className="flex items-center justify-between py-1">
                    <span className="font-mono font-semibold">{b.lotNumber}</span>
                    <span className="text-[var(--text-secondary)]">انقضا: {jalaliDateLabel(b.expiryDateIso)}</span>
                    <span className={b.recallStatus === 'active' ? 'font-bold' : 'text-[var(--status-danger)] font-bold'}>
                      {toPersianDigits(b.qtyOnHand)} {selectedProduct.unit}
                      {b.recallStatus !== 'active' ? ' (قرنطینه)' : ''}
                    </span>
                  </div>
                )}</PagedItems>
              </div>
            )}
          </div>
        </div>

        {/* Linked Suppliers Management */}
        <div className="soft-card p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Truck className="w-4 h-4 text-[var(--brand-primary)]" />
              <span>تأمین‌کنندگان و استعلام قیمت خرید ({toPersianDigits(productSuppliers.length)})</span>
            </h3>
          </div>

          {productSuppliers.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full tabular-nums">
                <thead>
                  <tr className="text-[var(--text-secondary)] border-b border-[var(--border-hairline)] text-start">
                    <th className="py-2 font-medium">تأمین‌کننده</th>
                    <th className="py-2 font-medium">آخرین قیمت استعلام</th>
                    <th className="py-2 font-medium">حداقل سفارش</th>
                    <th className="py-2 font-medium">زمان تأمین</th>
                    <th className="py-2 font-medium">تسویه</th>
                    <th className="py-2 font-medium">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {productSuppliers.map((ps) => (
                    <tr key={ps.id}>
                      <td className="py-2.5">
                        <button
                          type="button"
                          onClick={() => onOpenSupplierDossier?.(ps.supplierId)}
                          className="font-semibold text-[var(--brand-primary)] hover:underline cursor-pointer"
                        >
                          {ps.supplierName}
                        </button>
                        {ps.isPrimary && (
                          <span className="me-2 text-[var(--status-success)] font-medium">· اصلی</span>
                        )}
                      </td>
                      <td className="py-2.5 font-bold">{ps.lastQuotedPriceRial ? formatToman(ps.lastQuotedPriceRial) : costHidden ? '—' : 'ثبت نشده'}</td>
                      <td className="py-2.5">{toPersianDigits(ps.minOrderQty)} {selectedProduct.unit}</td>
                      <td className="py-2.5">{toPersianDigits(ps.leadTimeDays)} روز</td>
                      <td className="py-2.5">{toPersianDigits(ps.paymentTermsDays)} روزه</td>
                      <td className="py-2.5">
                        <button
                          type="button"
                          disabled={isBusy(`unlink:${ps.id}`)}
                          onClick={() =>
                            void runShown(`unlink:${ps.id}`, () => onDeleteSupplierLink(selectedProduct.id, ps.id), 'حذف تأمین‌کننده انجام نشد.')
                          }
                          aria-label={`حذف تأمین‌کننده ${ps.supplierName}`}
                          className="p-1 text-[var(--status-danger)] hover:bg-red-500/10 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-sm">مقایسه سریع استعلام‌های ثبت‌شده</div>
              <span className="text-[12px] text-[var(--text-secondary)]">
                اعتبار استعلام: حداکثر ۳۰ روز · {toPersianDigits(quoteComparison.currentQuotes.length)} معتبر
              </span>
            </div>

            {quoteComparison.currentQuotes.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {supplierHighlights.map((item) => {
                  const age = item.quote
                    ? quoteComparison.assessments.find((assessment) => assessment.quote.id === item.quote?.id)?.ageDays
                    : null;
                  return (
                    <div key={item.key} className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-3 min-w-0">
                      <div className="text-[12px] text-[var(--text-secondary)]">{item.title}</div>
                      {item.quote ? (
                        <>
                          <div className="font-bold mt-1 truncate">{item.quote.supplierName}</div>
                          <div className="text-sm font-bold text-[var(--brand-primary)] mt-1 tabular-nums">{item.value}</div>
                          <div className="text-[12px] text-[var(--text-secondary)] mt-1">
                            استعلام {toPersianDigits(age ?? 0)} روز قبل
                          </div>
                        </>
                      ) : (
                        <div className="text-xs text-[var(--text-secondary)] mt-2">اطلاعات کافی نیست</div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-[var(--text-secondary)]">
                هنوز استعلام معتبر و به‌روزی برای مقایسه ثبت نشده است. قیمت قدیمی یا ناقص به‌عنوان پیشنهاد خرید انتخاب نمی‌شود.
              </p>
            )}

            {!costHidden && (quoteComparison.staleQuotes.length > 0 || quoteComparison.invalidQuotes.length > 0) && (
              <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-3">
                <div className="text-[12px] font-semibold text-[var(--status-warning)]">
                  نیازمند بازبینی یا استعلام مجدد ({toPersianDigits(quoteComparison.staleQuotes.length + quoteComparison.invalidQuotes.length)})
                </div>
                {quoteComparison.assessments
                  .filter((assessment) => assessment.status !== 'current')
                  .map((assessment) => (
                    <div key={assessment.quote.id} className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                      <span className="font-medium">{assessment.quote.supplierName}</span>
                      <span className="text-[var(--text-secondary)]">
                        {assessment.status === 'stale' ? 'استعلام قدیمی' : assessment.quote.lastQuotedPriceRial ? 'اطلاعات نامعتبر' : 'بدون قیمت'} · {assessment.reasonFa}
                      </span>
                    </div>
                  ))}
              </div>
            )}

            <p className="text-[12px] leading-5 text-[var(--text-secondary)]">
              مقایسه فقط بر اساس قیمت، زمان تأمین و مهلت تسویه ثبت‌شده است؛ هزینه حمل، کیفیت، موجودی قطعی و اعتبار تأمین‌کننده در این رتبه‌بندی محاسبه نمی‌شود. این پیشنهاد جایگزین تأیید سفارش خرید نیست.
            </p>
          </div>

          {actionErrorNote('supplier')}

          {suppliers.length > 0 && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!linkSupplierId || goToUnreadNumber(e.currentTarget)) return;
                setLinkBusy(true);
                await runShown('link', async () => {
                  await onSaveSupplierLink(selectedProduct.id, {
                    supplierId: linkSupplierId,
                    lastQuotedPriceRial: linkPriceRial,
                    minOrderQty: linkMoq,
                    leadTimeDays: linkLeadDays,
                    paymentTermsDays: linkTermsDays,
                    isPrimary: linkIsPrimary,
                    lastQuotedDateIso: todayIsoDate(),
                  });
                  setLinkPriceRial(null);
                }, 'تأمین‌کننده ثبت نشد.');
                setLinkBusy(false);
              }}
              className="p-3 rounded-2xl bg-[var(--bg-canvas)] grid grid-cols-1 sm:grid-cols-6 gap-2 items-end"
            >
              <div className="sm:col-span-2">
                <label className="text-[12px] text-[var(--text-secondary)]">افزودن / به‌روزرسانی تأمین‌کننده</label>
                <select
                  value={linkSupplierId}
                  onChange={(e) => setLinkSupplierId(e.target.value)}
                  className="w-full mt-1 px-2.5 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)]"
                >
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <MoneyInput
                label="قیمت استعلام"
                valueRial={linkPriceRial}
                onChange={setLinkPriceRial}
                placeholder="اگر قیمت نگرفته‌اید، خالی"
                className={LINK_FIELD}
                labelClassName={LINK_LABEL}
              />
              <QuantityInput label="حداقل سفارش" unit={selectedProduct.unit} min={1} required value={linkMoq} onChange={setLinkMoq} className={LINK_FIELD} labelClassName={LINK_LABEL} />
              <QuantityInput label="زمان تأمین" unit="روز" required value={linkLeadDays} onChange={setLinkLeadDays} className={LINK_FIELD} labelClassName={LINK_LABEL} />
              <QuantityInput label="مهلت تسویه" unit="روز" required value={linkTermsDays} onChange={setLinkTermsDays} className={LINK_FIELD} labelClassName={LINK_LABEL} />
              <label className="flex items-center gap-1 cursor-pointer whitespace-nowrap min-h-[38px] sm:col-span-4">
                <input type="checkbox" checked={linkIsPrimary} onChange={(e) => setLinkIsPrimary(e.target.checked)} />
                <span>تأمین‌کنندهٔ اصلی این کالا</span>
              </label>
              <button
                type="submit"
                disabled={linkBusy}
                className="sm:col-span-2 min-h-[38px] px-3 rounded-xl bg-[var(--brand-primary)] text-white font-semibold cursor-pointer"
              >
                {linkBusy ? '...' : 'ثبت تأمین‌کننده'}
              </button>
            </form>
          )}
        </div>

        {/* Similar / Substitute + Recent Invoices & Movements */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
          <div className="soft-card p-5 space-y-3">
            <h3 className="text-sm font-bold">کالاهای مشابه و جایگزین</h3>
            {similarProducts.length === 0 && substituteProducts.length === 0 ? (
              <p className="text-[var(--text-secondary)]">
                کالای مشابه یا جایگزینی متصل نشده است؛ در بخش ویرایش می‌توانید تعریف کنید.
              </p>
            ) : (
              <div className="space-y-2.5">
                <PagedItems items={similarProducts} pageSize={4} resetKey={selectedProduct.id}>{(sp) => (
                  <button
                    key={sp.id}
                    type="button"
                    onClick={() => setSelectedProductId(sp.id)}
                    className="w-full text-start p-2.5 rounded-xl bg-[var(--bg-canvas)] hover:border-[var(--brand-primary)] border border-transparent flex items-center justify-between cursor-pointer"
                  >
                    <span>
                      <strong>مشابه:</strong> {sp.name}
                    </span>
                    <span className="tabular-nums text-[var(--text-secondary)]">
                      {toPersianDigits(sp.stockQty)} {sp.unit} · {formatToman(sp.unitPriceRial)}
                    </span>
                  </button>
                )}</PagedItems>
                <PagedItems items={substituteProducts} pageSize={4} resetKey={selectedProduct.id}>{(sp) => (
                  <button
                    key={sp.id}
                    type="button"
                    onClick={() => setSelectedProductId(sp.id)}
                    className="w-full text-start p-2.5 rounded-xl bg-[var(--bg-canvas)] hover:border-[var(--brand-primary)] border border-transparent flex items-center justify-between cursor-pointer"
                  >
                    <span>
                      <strong className="text-[var(--brand-gold)]">جایگزین:</strong> {sp.name}
                    </span>
                    <span className="tabular-nums text-[var(--text-secondary)]">
                      {toPersianDigits(sp.stockQty)} {sp.unit} · {formatToman(sp.unitPriceRial)}
                    </span>
                  </button>
                )}</PagedItems>
              </div>
            )}
          </div>

          <div className="soft-card p-5 space-y-3 tabular-nums">
            <h3 className="text-sm font-bold">سوابق فاکتور و گردش اخیر این کالا</h3>
            {relatedInvoices.length === 0 && productMovements.length === 0 ? (
              <p className="text-[var(--text-secondary)]">هنوز تراکنشی برای این کالا ثبت نشده است.</p>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                <PagedItems items={relatedInvoices} pageSize={6} resetKey={selectedProduct.id}>{(inv) => {
                  const line = inv.lines.find((l) => l.productId === selectedProduct.id);
                  return (
                    <div key={inv.id} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold">
                          {inv.type === 'purchase' ? 'خرید' : inv.type === 'sale' ? 'فروش' : 'مرجوعی'} {inv.number}
                        </span>{' '}
                        · <span className="text-[var(--text-secondary)]">{inv.partyName}</span>
                        <div className="text-[12px] text-[var(--text-secondary)]">{jalaliDateLabel(inv.issueDateIso)}</div>
                      </div>
                      {line && (
                        <div className="text-left">
                          <div className="font-bold">
                            {toPersianDigits(line.qty)} {line.unit}
                          </div>
                          <div className="text-[12px] text-[var(--text-secondary)]">{formatToman(line.unitPriceRial)}</div>
                        </div>
                      )}
                    </div>
                  );
                }}</PagedItems>
                <PagedItems items={productMovements} pageSize={6} resetKey={selectedProduct.id}>{(m) => (
                  <div key={m.id} className="py-2 flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">{m.notes || m.movementType}</span>
                    <span className={`font-bold ${m.qtyDelta >= 0 ? 'text-[var(--status-success)]' : 'text-[var(--status-danger)]'}`}>
                      {m.qtyDelta >= 0 ? `+${toPersianDigits(m.qtyDelta)}` : toPersianDigits(m.qtyDelta)}
                    </span>
                  </div>
                )}</PagedItems>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // THE LIST: goods as a desk
  return (
    <div className="space-y-4 pb-8">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">کالاها</h1>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {/* Pasting a list and a purchase invoice are work for a wide screen; a phone keeps the one button. */}
          {onImportProducts && (
            <button
              type="button"
              onClick={onImportProducts}
              className="hidden sm:inline-flex items-center justify-center min-h-11 px-4 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] font-medium cursor-pointer whitespace-nowrap"
            >
              ورود گروهی از فهرست
            </button>
          )}
          <button
            type="button"
            onClick={onOrderRestock}
            className="hidden sm:inline-flex items-center justify-center min-h-11 px-4 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] font-medium cursor-pointer whitespace-nowrap"
          >
            فاکتور خرید
          </button>
          <button
            type="button"
            onClick={onAddProduct}
            className="inline-flex items-center justify-center gap-1.5 min-h-11 px-5 rounded-full bg-[var(--brand-primary)] text-white text-[13px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" aria-hidden />
            <span>کالای جدید</span>
          </button>
        </div>
      </div>

      <GoodsDesk
        workspace={workspace}
        searchQuery={searchQuery}
        state={desk}
        onState={setDesk}
        onOpenProduct={setSelectedProductId}
        onEditProduct={onEditProduct}
        onAdjust={(product, direction) =>
          void adjustOnce(product.id, direction, direction === 'in' ? 'ورود دستی ۱ واحد' : 'خروج دستی ۱ واحد')
        }
        adjusting={(productId) => isBusy(`stock:${productId}`)}
        onOrderDrafts={() => void runShown('stock:reorder', onGenerateLowStockDraft, 'پیش‌نویس سفارش ساخته نشد.')}
        ordering={isBusy('stock:reorder')}
        note={actionErrorNote('stock')}
      />
    </div>
  );
}
