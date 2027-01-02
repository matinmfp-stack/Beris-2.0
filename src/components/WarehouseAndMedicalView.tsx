import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  BarChart2,
  Building2,
  ClipboardCheck,
  Package,
  ShieldAlert,
  Warehouse as WarehouseIcon,
} from 'lucide-react';
import {
  computeInventoryAnalytics,
  findExpiringBatches,
  type RecallTraceReport,
} from '../engine/inventory.ts';
import { addDaysIso, todayIsoDate } from '../engine/jalali.ts';
import { formatBpsFa } from '../engine/persian.ts';
import { useI18n } from '../i18n/index.tsx';
import { ApiTimeoutError, createIdempotencyKey, mutateApiJson } from '../lib/apiClient.ts';
import type { RoleId } from '../engine/osContracts.ts';
import type { Product } from '../engine/types.ts';
import type { WorkspaceSnapshot } from '../types/workspace.ts';
import { ProductCatalogView } from './ProductCatalogView.tsx';
import { GoodsInsightView } from './goods/GoodsInsight.tsx';
import { StockCount } from './goods/StockCount.tsx';
import { WarehouseDesk } from './goods/WarehouseDesk.tsx';
import { ListPager, PagedItems, usePagedList } from './os/ListPager.tsx';
import { MoreDetails } from './os/MoreDetails.tsx';
import { ContractForm } from './ContractForm.tsx';
import { LotForm } from './StockForms.tsx';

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


  // A count changes the stock, so its tab is there for the people the server lets do that (the owner and the keeper).
  const who = workspace.authContext;
  const mayCount = !who || (who.active !== false && who.permissions.includes('inventory.adjustment.create'));

  // What sells and what sits is told from all the sales, so it is there for those the server sends all of them to.
  const seesAllSales = !!who && who.active !== false && (who.isOwnerOrAdmin || (who.activeRoles ?? []).some((role) => role === 'admin' || role === 'accountant'));

  const [recallTrace, setRecallTrace] = useState<RecallTraceReport | null>(null);
  const [productOpen, setProductOpen] = useState(Boolean(initialSelectedProductId));
  // On a narrow screen the row of parts scrolls: the part that is open is brought into sight.
  const partsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = partsRef.current;
    const part = strip?.querySelector<HTMLElement>(`[data-part="${tab}"]`);
    if (!strip || !part) return;
    // Only the row moves, sideways: the page itself is never scrolled for this.
    const row = strip.getBoundingClientRect();
    const box = part.getBoundingClientRect();
    if (box.left < row.left) strip.scrollLeft -= row.left - box.left + 4;
    else if (box.right > row.right) strip.scrollLeft += box.right - row.right + 4;
  }, [tab, productOpen]);

  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const expiring = useMemo(
    () => findExpiringBatches(workspace.batches, workspace.products, workspace.warehouses, today, 60),
    [workspace.batches, workspace.products, workspace.warehouses, today]
  );
  const invAnalytics = useMemo(
    () => computeInventoryAnalytics(workspace.products, workspace.invoices),
    [workspace.products, workspace.invoices]
  );
  const batchPages = usePagedList(workspace.batches, TABLE_PAGE_SIZE, 'batches');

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
      'تغییر وضعیت این سری ساخت انجام نشد.'
    );
  };

  type TabId = typeof tab;
  const parts: Array<{ id: TabId; label: string; icon: ReactNode }> = [
    { id: 'catalog', label: t('کالاها', 'Products'), icon: <Package className="w-3.5 h-3.5" /> },
    { id: 'warehouses', label: t('انبارها و انتقال', 'Warehouses'), icon: <WarehouseIcon className="w-3.5 h-3.5" /> },
    ...(seesAllSales ? [{ id: 'abc' as TabId, label: t('پرفروش و کم‌فروش', 'Sellers & sleepers'), icon: <BarChart2 className="w-3.5 h-3.5" /> }] : []),
    ...(mayCount ? [{ id: 'stocktake' as TabId, label: t('انبارگردانی', 'Stocktake'), icon: <ClipboardCheck className="w-3.5 h-3.5" /> }] : []),
    ...(isMedicalEnabled
      ? [
          { id: 'batches' as TabId, label: t('سری ساخت و انقضا', 'Lots & expiry'), icon: <ShieldAlert className="w-3.5 h-3.5" /> },
          { id: 'contracts' as TabId, label: t('قراردادها', 'Contracts'), icon: <Building2 className="w-3.5 h-3.5" /> },
        ]
      : []),
  ];
  // What the stock is worth is a cost: it is told to one who may see costs, and to nobody else as a zero.
  const seesCost = !who || who.scopes?.costPriceAllowed === true;
  // The page of one product stands alone: the parts of the page and its details belong to the list.
  const onList = !(tab === 'catalog' && productOpen);

  return (
    <div className="space-y-5 pb-8">
      {onList && (
        <nav aria-label={t('بخش‌های کالا و انبار', 'Parts of goods and warehouse')} className="flex">
          <div ref={partsRef} className="flex max-w-full items-center gap-1 overflow-x-auto rounded-2xl bg-[var(--bg-surface-muted)] p-1">
            {parts.map((part) => (
              <button
                key={part.id}
                type="button"
                data-part={part.id}
                aria-current={tab === part.id ? 'page' : undefined}
                onClick={() => setTab(part.id)}
                className={`min-h-11 sm:min-h-8 shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                  tab === part.id ? 'bg-[var(--bg-surface)] text-[var(--brand-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
                }`}
              >
                <span aria-hidden="true" className="hidden sm:block">{part.icon}</span>
                <span>{part.label}</span>
              </button>
            ))}
          </div>
        </nav>
      )}

      {/* What else there is to know of the stock waits behind the disclosure, on the list of goods only. */}
      {onList && tab === 'catalog' && (
        <MoreDetails
          pageId="inventory"
          hint={
            expiring.length > 0
              ? `${formatNum(expiring.length)} ${t('سری ساخت نزدیک تاریخ انقضا', 'lots near expiry')}`
              : seesCost
                ? t('ارزش انبار و وضعیت موجودی', 'Stock value and state')
                : t('وضعیت موجودی', 'State of the stock')
          }
          sections={[
            seesCost && {
              id: 'summary',
              label: t('خلاصه', 'Summary'),
              content: () => (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="px-3.5 py-2 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[13px]">
                    <span className="text-[var(--text-secondary)]">{t('ارزش انبار به بهای خرید:', 'Stock at cost:')} </span>
                    <span className="font-bold tabular-nums">{formatMoney(invAnalytics.totalCostValuationRial)}</span>
                  </div>
                </div>
              ),
            },
            Boolean(details) && {
              id: 'stock',
              label: t('موجودی و تطبیق', 'Stock and matching'),
              content: () => <>{details}</>,
            },
          ]}
        />
      )}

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
          onProductPageChange={setProductOpen}
        />
      )}

      {tab === 'abc' && seesAllSales && <GoodsInsightView workspace={workspace} />}

      {tab === 'stocktake' && mayCount && <StockCount workspace={workspace} token={token} onPosted={handleSaved} />}

      {tab === 'warehouses' && (
        <div className="space-y-5">
          <WarehouseDesk workspace={workspace} token={token} onSaved={handleSaved} />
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
