import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BarChart2,
  Building2,
  ClipboardCheck,
  ClipboardList,
  Package,
  Plus,
  ShieldAlert,
  TrendingUp,
  Warehouse as WarehouseIcon,
} from 'lucide-react';
import { analyzeSupplierPriceHistory, performThreeWayMatch } from '../engine/accounting.ts';
import {
  computeAbcInventoryAnalysis,
  computeInventoryAnalytics,
  computeWarehouseStockMap,
  findExpiringBatches,
  type RecallTraceReport,
} from '../engine/inventory.ts';
import { addDaysIso, todayIsoDate } from '../engine/jalali.ts';
import { createPersianMatcher, formatBpsFa } from '../engine/persian.ts';
import { useI18n } from '../i18n/index.tsx';
import { ApiTimeoutError, createIdempotencyKey, mutateApiJson } from '../lib/apiClient.ts';
import type { RoleId } from '../engine/osContracts.ts';
import type { Product } from '../engine/types.ts';
import type { WorkspaceSnapshot } from '../types/workspace.ts';
import { ProductCatalogView } from './ProductCatalogView.tsx';
import { StockCount } from './goods/StockCount.tsx';
import { ListPager, PagedItems, usePagedList } from './os/ListPager.tsx';
import { MoreDetails } from './os/MoreDetails.tsx';
import { ContractForm } from './ContractForm.tsx';
import { LotForm, TransferForm } from './StockForms.tsx';

/** Dense table rows: one screenful (docs/design-tokens.md, section 14). */
const TABLE_PAGE_SIZE = 12;

interface WarehouseAndMedicalViewProps {
  workspace: WorkspaceSnapshot;
  token: string;
  searchQuery: string;
  activeRoleId?: RoleId;
  initialSelectedProductId?: string | null;
  onClearInitialProduct?: () => void;
  /** The tab to open on, for a person who came for what lives there (a count that waits for them). */
  initialTab?: 'stocktake' | null;
  onClearInitialTab?: () => void;
  onOrderRestock: () => void;
  onAdjustStock: (productId: string, direction: 'in' | 'out', qty: number, reason: string) => Promise<void>;
  onAddProduct: () => void;
  onImportProducts?: () => void;
  onEditProduct: (product: Product) => void;
  onGenerateLowStockDraft: () => Promise<void>;
  onSaveSupplierLink: (productId: string, payload: Record<string, unknown>) => Promise<void>;
  onDeleteSupplierLink: (productId: string, linkId: string) => Promise<void>;
  onOpenSupplierDossier?: (supplierId: string) => void;
  /** Opens the sale prices left to look at after a dearer purchase. */
  onReviewPrices?: () => void;
  /** Stock breakdowns that belong to this page but are not its list. */
  details?: ReactNode;
  onRefreshWorkspace: () => Promise<void>;
}

export function WarehouseAndMedicalView({
  workspace,
  token,
  searchQuery,
  activeRoleId,
  initialSelectedProductId,
  onClearInitialProduct,
  initialTab,
  onClearInitialTab,
  onOrderRestock,
  onAdjustStock,
  onAddProduct,
  onImportProducts,
  onEditProduct,
  onGenerateLowStockDraft,
  onSaveSupplierLink,
  onDeleteSupplierLink,
  onOpenSupplierDossier,
  onReviewPrices,
  details,
  onRefreshWorkspace,
}: WarehouseAndMedicalViewProps) {
  const { t, formatMoney, formatNum, formatDate } = useI18n();
  const today = todayIsoDate();
  const isMedicalEnabled =
    (workspace.business.settings.enabledModules ?? []).includes('medical_supplies') ||
    activeRoleId === 'medical_plugin';

  const [tab, setTab] = useState<'catalog' | 'warehouses' | 'abc' | 'stocktake' | 'batches' | 'contracts'>('catalog');
  useEffect(() => {
    if (initialSelectedProductId) {
      setTab('catalog');
    }
  }, [initialSelectedProductId]);
  useEffect(() => {
    if (!initialTab) return;
    setTab(initialTab);
    onClearInitialTab?.();
  }, [initialTab, onClearInitialTab]);
  const [whName, setWhName] = useState('');
  const [whLocation, setWhLocation] = useState('');


  // A count changes the stock, so its tab is there for the people the server lets do that (the owner and the keeper).
  const who = workspace.authContext;
  const mayCount = !who || (who.active !== false && who.permissions.includes('inventory.adjustment.create'));

  const [recallTrace, setRecallTrace] = useState<RecallTraceReport | null>(null);

  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const stockMap = useMemo(
    () => computeWarehouseStockMap(workspace.products, workspace.warehouses, workspace.warehouseStock),
    [workspace.products, workspace.warehouses, workspace.warehouseStock]
  );
  const expiring = useMemo(
    () => findExpiringBatches(workspace.batches, workspace.products, workspace.warehouses, today, 60),
    [workspace.batches, workspace.products, workspace.warehouses, today]
  );
  const invAnalytics = useMemo(
    () => computeInventoryAnalytics(workspace.products, workspace.invoices),
    [workspace.products, workspace.invoices]
  );
  const isAbcTab = tab === 'abc';
  const abcItems = useMemo(
    () => (isAbcTab ? computeAbcInventoryAnalysis(workspace.products, workspace.invoices) : []),
    [isAbcTab, workspace.products, workspace.invoices]
  );
  const priceDeltas = useMemo(
    () => (isAbcTab ? analyzeSupplierPriceHistory(workspace.invoices, workspace.products) : []),
    [isAbcTab, workspace.invoices, workspace.products]
  );
  const threeWayIssues = useMemo(
    () => (isAbcTab ? performThreeWayMatch(workspace.invoices, workspace.products) : []),
    [isAbcTab, workspace.invoices, workspace.products]
  );

  // The stock-by-warehouse table lists every item, so an item is found by name, not by paging to it.
  const [stockFilter, setStockFilter] = useState('');
  const stockProducts = useMemo(() => {
    const query = stockFilter.trim();
    if (!query) return workspace.products;
    const matches = createPersianMatcher(query);
    return workspace.products.filter((p) => matches([p.name, p.sku, p.barcode ?? ''].join(' ')));
  }, [workspace.products, stockFilter]);
  const abcPages = usePagedList(abcItems, TABLE_PAGE_SIZE, 'abc');
  const stockPages = usePagedList(stockProducts, TABLE_PAGE_SIZE, `stock|${stockFilter}`);
  const batchPages = usePagedList(workspace.batches, TABLE_PAGE_SIZE, 'batches');
  const stockFilterInput = workspace.products.length > TABLE_PAGE_SIZE && (
    <input
      type="search"
      value={stockFilter}
      onChange={(e) => setStockFilter(e.target.value)}
      aria-label={t('پیدا کردن کالا', 'Find an item')}
      placeholder={t('پیدا کردن کالا', 'Find an item')}
      className="min-h-[32px] pointer-coarse:min-h-[44px] px-3 py-1.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs"
    />
  );

  // One idempotency key per form attempt; cleared after the server has answered.
  const idemKeysRef = useRef<Record<string, string>>({});
  const busyRef = useRef(false);
  const [busyForm, setBusyForm] = useState<string | null>(null);

  const runMutation = async (
    formId: string,
    url: string,
    body: unknown,
    onSuccess: (data: Record<string, unknown>) => Promise<void> | void,
    fallbackError: string
  ) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyForm(formId);
    if (!idemKeysRef.current[formId]) idemKeysRef.current[formId] = createIdempotencyKey();
    try {
      const data = await mutateApiJson<Record<string, unknown>>({
        url,
        method: 'POST',
        token,
        body,
        idempotencyKey: idemKeysRef.current[formId],
      });
      delete idemKeysRef.current[formId];
      await onSuccess(data);
    } catch (err) {
      // Keep the key only when the outcome is unknown (timeout / network drop) so a retry is deduplicated.
      if (!(err instanceof ApiTimeoutError) && !(err instanceof TypeError)) delete idemKeysRef.current[formId];
      setStatusMsg(err instanceof Error && err.message ? err.message : fallbackError);
    } finally {
      busyRef.current = false;
      setBusyForm(null);
    }
  };

  const handleAddWarehouse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!whName.trim()) return;
    await runMutation(
      'warehouse',
      '/api/warehouses',
      { name: whName.trim(), location: whLocation.trim() },
      async () => {
        setWhName('');
        setWhLocation('');
        setStatusMsg(t('انبار جدید ثبت شد.', 'Warehouse created.'));
        await onRefreshWorkspace();
      },
      'ثبت انبار انجام نشد.'
    );
  };

  const handleSaved = async (message: string) => {
    setStatusMsg(message);
    await onRefreshWorkspace();
  };

  const handleRecallBatch = async (batchId: string, nextStatus: 'recalled' | 'active') => {
    await runMutation(
      `recall:${batchId}:${nextStatus}`,
      `/api/inventory/batches/${batchId}/recall`,
      {
        status: nextStatus,
        reason: nextStatus === 'recalled' ? 'فراخوان کنترل کیفیت و ردیابی مشتریان' : 'رفع قرنطینه',
      },
      async (data) => {
        setRecallTrace((data.trace as RecallTraceReport | undefined) ?? null);
        await onRefreshWorkspace();
      },
      'تغییر وضعیت بچ انجام نشد.'
    );
  };

  return (
    <div className="space-y-5 pb-8">
      {/* Sub-tabs; the stock summary waits behind the disclosure */}
      <MoreDetails
        pageId="inventory"
        hint={
          expiring.length > 0
            ? `${formatNum(expiring.length)} ${t('بچ نزدیک انقضا (FEFO)', 'expiring batches (FEFO)')}`
            : t('ارزش انبار و تفکیک موجودی', 'Stock value and breakdown')
        }
        trailing={
            <div className="flex max-w-full items-center gap-1 overflow-x-auto p-1 rounded-2xl bg-[var(--bg-surface-muted)]">
              <button
                type="button"
                onClick={() => setTab('catalog')}
                className={`min-h-11 sm:min-h-8 shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                  tab === 'catalog' ? 'bg-[var(--bg-surface)] text-[var(--brand-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
                }`}
              >
                <Package className="w-3.5 h-3.5" />
                <span>{t('کالاها', 'Products')}</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('warehouses')}
                className={`min-h-11 sm:min-h-8 shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                  tab === 'warehouses' ? 'bg-[var(--bg-surface)] text-[var(--brand-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
                }`}
              >
                <WarehouseIcon className="w-3.5 h-3.5" />
                <span>{t('انبارها و انتقال', 'Warehouses')}</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('abc')}
                className={`min-h-11 sm:min-h-8 shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                  tab === 'abc' ? 'bg-[var(--bg-surface)] text-[var(--brand-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
                }`}
              >
                <BarChart2 className="w-3.5 h-3.5" />
                <span>{t('تحلیل ABC و خرید', 'ABC & Supply')}</span>
              </button>
              {mayCount && (
                <button
                  type="button"
                  onClick={() => setTab('stocktake')}
                  className={`min-h-11 sm:min-h-8 shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                    tab === 'stocktake' ? 'bg-[var(--bg-surface)] text-[var(--brand-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <ClipboardCheck className="w-3.5 h-3.5" />
                  <span>{t('انبارگردانی', 'Stocktake')}</span>
                </button>
              )}
              {isMedicalEnabled && (
                <>
                  <button
                    type="button"
                    onClick={() => setTab('batches')}
                    className={`min-h-11 sm:min-h-8 shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                      tab === 'batches' ? 'bg-[var(--bg-surface)] text-[var(--brand-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    <span>{t('بچ و FEFO', 'Batches & FEFO')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('contracts')}
                    className={`min-h-11 sm:min-h-8 shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                      tab === 'contracts' ? 'bg-[var(--bg-surface)] text-[var(--brand-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <Building2 className="w-3.5 h-3.5" />
                    <span>{t('قراردادها', 'Contracts')}</span>
                  </button>
                </>
              )}
            </div>
        }
        sections={[
          {
            id: 'summary',
            label: t('خلاصه', 'Summary'),
            content: () => (
              <>
        {tab === 'catalog' && (
          <p className="page-note">
            {t(
              'مشخصات فنی، ضرایب بسته‌بندی، قیمت‌گذاری چندسطحی، تأمین‌کنندگان و موجودی لحظه‌ای هر کالا',
              'Specifications, pack sizes, tiered pricing, suppliers and live stock of every item'
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div className="px-3.5 py-2 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs">
            <span className="text-[var(--text-secondary)]">{t('ارزش انبار:', 'Inventory Valuation:')} </span>
            <span className="font-bold tabular-nums">{formatMoney(invAnalytics.totalCostValuationRial)}</span>
          </div>
          <div className="px-3.5 py-2 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs">
            <span className="text-[var(--text-secondary)]">{t('انبارها:', 'Warehouses:')} </span>
            <span className="font-bold tabular-nums">{formatNum(workspace.warehouses.length)}</span>
          </div>
        </div>
              </>
            ),
          },
          Boolean(details) && {
            id: 'stock',
            label: t('موجودی و تطبیق', 'Stock and matching'),
            content: () => (
              <>
        {details}
              </>
            ),
          },
        ]}
      />

      {statusMsg && (
        <div className="p-3 rounded-2xl bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] text-xs font-medium flex items-center justify-between">
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg(null)} className="underline cursor-pointer">
            {t('بستن', 'Dismiss')}
          </button>
        </div>
      )}

      {tab === 'catalog' && (
        <ProductCatalogView
          workspace={workspace}
          searchQuery={searchQuery}
          initialSelectedProductId={initialSelectedProductId}
          onClearInitialProduct={onClearInitialProduct}
          onOrderRestock={onOrderRestock}
          onAdjustStock={onAdjustStock}
          onAddProduct={onAddProduct}
          onImportProducts={onImportProducts}
          onEditProduct={onEditProduct}
          onGenerateLowStockDraft={onGenerateLowStockDraft}
          onSaveSupplierLink={onSaveSupplierLink}
          onDeleteSupplierLink={onDeleteSupplierLink}
          onOpenSupplierDossier={onOpenSupplierDossier}
          onReviewPrices={onReviewPrices}
        />
      )}

      {tab === 'abc' && (
        <div className="space-y-5">
          {/* ABC Pareto Table */}
          <div className="soft-card p-5 overflow-x-auto space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold flex items-center gap-2">
                <BarChart2 className="w-4 h-4 text-[var(--brand-primary)]" />
                <span>طبقه‌بندی پارتو (ABC) کالاها بر اساس سهم درآمد/ارزش</span>
              </h2>
              <span className="text-xs text-[var(--text-secondary)]">A: تا ۸۰٪ · B: ۱۵٪ میانی · C: ۵٪ پایانی</span>
            </div>
            <table className="w-full text-xs sm:text-sm tabular-nums">
              <thead>
                <tr className="text-[var(--text-secondary)] border-b border-[var(--border-hairline)] text-start">
                  <th className="py-2 font-medium">کالا</th>
                  <th className="py-2 font-medium">کلاس ABC</th>
                  <th className="py-2 font-medium">سهم فروش</th>
                  <th className="py-2 font-medium">تجمعی</th>
                  <th className="py-2 font-medium">ارزش موجودی</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {abcPages.items.map((item) => (
                  <tr key={item.productId}>
                    <td className="py-2.5 font-medium">{item.productName}</td>
                    <td className="py-2.5 font-bold">
                      <span
                        className={
                          item.abcClass === 'A'
                            ? 'text-[var(--status-success)]'
                            : item.abcClass === 'B'
                              ? 'text-[var(--brand-primary)]'
                              : 'text-[var(--text-secondary)]'
                        }
                      >
                        رده {item.abcClass}
                      </span>
                    </td>
                    <td className="py-2.5">{formatNum(item.revenueSharePct)}%</td>
                    <td className="py-2.5 text-[var(--text-secondary)]">{formatNum(item.cumulativeSharePct)}%</td>
                    <td className="py-2.5 font-semibold">{formatMoney(item.stockValueRial)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ListPager paged={abcPages} />
          </div>

          {/* Supplier Price Comparison & Three-Way Matching Alerts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="soft-card p-5 space-y-3">
              <h3 className="text-sm font-bold flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-[var(--brand-gold)]" />
                <span>تغییر قیمت خرید تأمین‌کنندگان</span>
              </h3>
              {priceDeltas.length === 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">سابقه خرید کافی برای مقایسه قیمت ثبت نشده است.</p>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)] text-xs tabular-nums">
                  <PagedItems items={priceDeltas} pageSize={6}>{(d) => (
                    <div key={d.productId} className="py-2.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold">{d.productName}</div>
                        <div className="text-[var(--text-secondary)]">{d.latestSupplierName}</div>
                      </div>
                      <div className="text-left">
                        <div className="font-bold">{formatMoney(d.latestUnitCostRial)}</div>
                        <div
                          className={
                            d.deltaPct > 0
                              ? 'text-[var(--status-danger)]'
                              : d.deltaPct < 0
                                ? 'text-[var(--status-success)]'
                                : 'text-[var(--text-secondary)]'
                          }
                        >
                          {d.deltaPct > 0 ? `+${formatNum(d.deltaPct)}% افزایش` : d.deltaPct < 0 ? `${formatNum(d.deltaPct)}% کاهش` : 'بدون تغییر'}
                        </div>
                      </div>
                    </div>
                  )}</PagedItems>
                </div>
              )}
            </div>

            <div className="soft-card p-5 space-y-3">
              <h3 className="text-sm font-bold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[var(--status-warning)]" />
                <span>تطبیق سه‌جانبه خرید و هشدار سند تکراری</span>
              </h3>
              {threeWayIssues.length === 0 ? (
                <p className="text-xs text-[var(--status-success)]">هیچ مغایرت قیمت یا سند تکراری در خریدها یافت نشد ✓</p>
              ) : (
                <div className="space-y-2 text-xs">
                  <PagedItems items={threeWayIssues} pageSize={6}>{(iss, idx) => (
                    <div key={`${iss.invoiceId}_${idx}`} className="p-3 rounded-xl bg-[var(--bg-canvas)] space-y-1">
                      <div className="font-semibold text-[var(--status-warning)]">{iss.invoiceNumber} — {iss.partyName}</div>
                      <div>{iss.description}</div>
                    </div>
                  )}</PagedItems>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'stocktake' && mayCount && <StockCount workspace={workspace} token={token} onPosted={handleSaved} />}

      {tab === 'warehouses' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Warehouse Transfer */}
            <TransferForm workspace={workspace} token={token} onSaved={handleSaved} />

            {/* Add Warehouse */}
            <form onSubmit={handleAddWarehouse} className="soft-card p-5 space-y-3">
              <h2 className="text-sm font-bold flex items-center gap-2">
                <Plus className="w-4 h-4 text-[var(--brand-primary)]" />
                <span>{t('افزودن انبار یا سردخانه جدید', 'Add New Warehouse')}</span>
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <input
                  type="text"
                  value={whName}
                  onChange={(e) => setWhName(e.target.value)}
                  placeholder={t('نام انبار (مثلاً سردخانه شماره ۲)', 'Warehouse name')}
                  className="px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                />
                <input
                  type="text"
                  value={whLocation}
                  onChange={(e) => setWhLocation(e.target.value)}
                  placeholder={t('آدرس یا شرایط نگهداری', 'Location / storage notes')}
                  className="px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                />
              </div>
              <button
                type="submit"
                disabled={busyForm !== null}
                className="px-4 py-2 rounded-xl bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {t('ایجاد انبار', 'Create Warehouse')}
              </button>
            </form>
          </div>

          {/* Multi-warehouse stock matrix */}
          <div className="soft-card p-5 overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-bold">{t('موجودی تفکیکی در هر انبار', 'Stock by Warehouse')}</h3>
              {stockFilterInput}
            </div>
            <table className="w-full text-xs sm:text-sm tabular-nums">
              <thead>
                <tr className="text-[var(--text-secondary)] border-b border-[var(--border-hairline)] text-start">
                  <th className="py-2 font-medium">{t('کالا', 'Product')}</th>
                  {workspace.warehouses.map((w) => (
                    <th key={w.id} className="py-2 font-medium">
                      {w.name}
                    </th>
                  ))}
                  <th className="py-2 font-medium">{t('جمع کل', 'Total')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {stockPages.items.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 font-medium">{p.name}</td>
                    {workspace.warehouses.map((w) => (
                      <td key={w.id} className="py-2.5">
                        {formatNum(stockMap[p.id]?.[w.id] ?? 0)}
                      </td>
                    ))}
                    <td className="py-2.5 font-bold">{formatNum(p.stockQty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ListPager paged={stockPages} />
          </div>

          {/* Movement Ledger */}
          <div className="soft-card p-5 space-y-3">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <ClipboardList className="w-4 h-4 text-[var(--brand-primary)]" />
              <span>{t('دفترچه گردش انبار (Inventory Ledger)', 'Traceable Inventory Movements')}</span>
            </h3>
            <div className="divide-y divide-[var(--border-hairline)] text-xs">
              {workspace.inventoryMovements.length === 0 ? (
                <div className="py-4 text-[var(--text-secondary)]">{t('هنوز گردشی ثبت نشده است.', 'No movements recorded yet.')}</div>
              ) : (
                <PagedItems items={workspace.inventoryMovements}>{(m) => {
                  const prod = workspace.products.find((p) => p.id === m.productId);
                  const wh = workspace.warehouses.find((w) => w.id === m.warehouseId);
                  return (
                    <div key={m.id} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold">{prod?.name ?? m.productId}</span> ·{' '}
                        <span className="text-[var(--text-secondary)]">{wh?.name ?? m.warehouseId}</span>
                        {m.notes && <span className="text-[var(--text-secondary)]"> — {m.notes}</span>}
                      </div>
                      <span
                        className={`font-bold tabular-nums ${
                          m.qtyDelta >= 0 ? 'text-[var(--status-success)]' : 'text-[var(--status-danger)]'
                        }`}
                      >
                        {m.qtyDelta >= 0 ? `+${formatNum(m.qtyDelta)}` : formatNum(m.qtyDelta)}
                      </span>
                    </div>
                  );
                }}</PagedItems>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'batches' && isMedicalEnabled && (
        <div className="space-y-5">
          {/* Receive new batch */}
          <LotForm workspace={workspace} token={token} onSaved={handleSaved} />

          {/* Recall Trace Report Banner */}
          {recallTrace && (
            <div className="soft-card p-5 border border-[var(--status-danger)]/40 bg-red-500/5 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[var(--status-danger)]">
                  {t('گزارش ردیابی فراخوان (Recall Trace):', 'Recall Traceability Report:')} {recallTrace.lotNumber} — {recallTrace.productName}
                </h3>
                <button type="button" onClick={() => setRecallTrace(null)} className="text-xs underline cursor-pointer">
                  {t('بستن', 'Close')}
                </button>
              </div>
              <p className="text-xs">
                {t('موجودی قرنطینه در انبار:', 'Quarantined in stock:')} {formatNum(recallTrace.remainingQuarantinedQty)} ·{' '}
                {t('تعداد تحویل‌شده به مشتریان:', 'Delivered to customers:')} {formatNum(recallTrace.totalDeliveredQty)}
              </p>
              {recallTrace.affectedInvoices.length > 0 && (
                <div className="text-xs space-y-1">
                  <PagedItems items={recallTrace.affectedInvoices} pageSize={6} resetKey={recallTrace.lotNumber}>{(ai) => (
                    <div key={ai.invoiceId} className="p-2 rounded-xl bg-[var(--bg-surface)] flex justify-between">
                      <span>
                        {ai.partyName} — {ai.invoiceNumber} ({formatDate(ai.issueDateIso)})
                      </span>
                      <span className="font-bold">{formatNum(ai.qtyDelivered)}</span>
                    </div>
                  )}</PagedItems>
                </div>
              )}
            </div>
          )}

          {/* Batches FEFO table */}
          <div className="soft-card p-5 overflow-x-auto">
            <h3 className="text-sm font-bold mb-3">{t('فهرست بچ‌ها به ترتیب اولویت خروج FEFO', 'Batches Ordered by FEFO Expiry')}</h3>
            <table className="w-full text-xs sm:text-sm tabular-nums">
              <thead>
                <tr className="text-[var(--text-secondary)] border-b border-[var(--border-hairline)] text-start">
                  <th className="py-2 font-medium">{t('شماره لات', 'Lot #')}</th>
                  <th className="py-2 font-medium">{t('کالا', 'Product')}</th>
                  <th className="py-2 font-medium">{t('انبار', 'Warehouse')}</th>
                  <th className="py-2 font-medium">{t('انقضا', 'Expiry')}</th>
                  <th className="py-2 font-medium">{t('موجودی', 'Qty')}</th>
                  <th className="py-2 font-medium">{t('وضعیت / عملیات', 'Action')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {batchPages.items.map((b) => {
                  const prod = workspace.products.find((p) => p.id === b.productId);
                  const wh = workspace.warehouses.find((w) => w.id === b.warehouseId);
                  return (
                    <tr key={b.id}>
                      <td className="py-2.5 font-mono font-semibold">{b.lotNumber}</td>
                      <td className="py-2.5">{prod?.name ?? b.productId}</td>
                      <td className="py-2.5 text-[var(--text-secondary)]">{wh?.name ?? b.warehouseId}</td>
                      <td className="py-2.5">{formatDate(b.expiryDateIso)}</td>
                      <td className="py-2.5 font-bold">{formatNum(b.qtyOnHand)}</td>
                      <td className="py-2.5">
                        {b.recallStatus === 'active' ? (
                          <button
                            type="button"
                            onClick={() => handleRecallBatch(b.id, 'recalled')}
                            disabled={busyForm !== null}
                            className="px-2.5 py-1 rounded-lg bg-red-500/10 text-[var(--status-danger)] text-xs font-medium cursor-pointer"
                          >
                            {t('فراخوان و ردیابی', 'Recall & Trace')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleRecallBatch(b.id, 'active')}
                            disabled={busyForm !== null}
                            className="px-2.5 py-1 rounded-lg bg-amber-500/10 text-[var(--status-warning)] text-xs font-medium cursor-pointer"
                          >
                            {t('قرنطینه (رفع)', 'Quarantined (Restore)')}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <ListPager paged={batchPages} />
          </div>
        </div>
      )}

      {tab === 'contracts' && isMedicalEnabled && (
        <div className="space-y-5">
          <ContractForm workspace={workspace} token={token} onSaved={handleSaved} />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <PagedItems items={workspace.contracts} pageSize={8} pagerClassName="md:col-span-2">{(c) => (
              <div key={c.id} className="soft-card p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-bold text-sm">{c.title}</div>
                  <span className="text-xs font-semibold text-[var(--status-success)]">
                    {t(`${formatBpsFa(c.discountBps)} تخفیف سازمانی`, `${c.discountBps / 100}% Contract Discount`)}
                  </span>
                </div>
                <div className="text-xs text-[var(--text-secondary)]">
                  {c.partyName} · {t('مهلت تسویه:', 'Payment terms:')} {formatNum(c.paymentTermsDays)} {t('روز', 'days')}
                </div>
                {c.notes && <div className="text-xs text-[var(--text-secondary)]">{c.notes}</div>}
              </div>
            )}</PagedItems>
          </div>
        </div>
      )}
    </div>
  );
}
