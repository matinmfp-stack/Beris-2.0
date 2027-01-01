import { useMemo, useRef, useState } from 'react';
import { PackageCheck, Plus, Truck } from 'lucide-react';
import { formatToman } from '../../engine/money.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';
import { mutateApiJson } from '../../lib/apiClient.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { MoneyInput } from '../forms/MoneyInput.tsx';
import { QuantityInput } from '../forms/QuantityInput.tsx';
import { partyOption, productOption, SearchSelect } from '../forms/SearchSelect.tsx';
import { goToUnreadNumber } from '../forms/TypedNumberInput.tsx';
import { GlassCard, GlassSheet } from '../os/GlassPrimitives.tsx';
import { PagedItems } from '../os/ListPager.tsx';
import { useAsyncAction } from './useAsyncAction.ts';

const LINE_FIELD_CLASS =
  'w-full mt-1 min-h-[40px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]';

export interface SalesLogisticsOverview {
  orders: Array<{
    id: string;
    number: string;
    partyId: string;
    partyName: string;
    warehouseId: string;
    status: string;
    lines: Array<{ productId: string; productName: string; qty: number; unitPriceRial: number; deliveredQty?: number }>;
    totalAmountRial: number;
    expectedDeliveryIso: string | null;
    notes: string;
    createdAtIso: string;
    invoiceId: string | null;
    invoiceNumber: string | null;
    /** Delivered units that are on no invoice yet. */
    toInvoiceQty: number;
    invoiceReady: boolean;
  }>;
  reservations: Array<{
    id: string;
    salesOrderId: string;
    productId: string;
    warehouseId: string;
    reservedQty: number;
    releasedQty: number;
    status: string;
  }>;
  deliveries: Array<{
    id: string;
    number: string;
    salesOrderId: string | null;
    partyId: string;
    partyName: string;
    warehouseId: string;
    driverName: string;
    vehicleInfo: string;
    routeLabel: string;
    status: string;
    lines: Array<{ productId: string; productName: string; qty: number }>;
    transportCostRial: number;
    dispatchedAtIso: string | null;
    deliveredAtIso: string | null;
    proofOfDeliveryNote: string;
    failureReason: string;
    customerReturnId: string | null;
  }>;
  permissions: { canCreateOrder: boolean; canDispatch: boolean; canReturnDelivery: boolean };
}

interface Props {
  data: SalesLogisticsOverview | null;
  workspace: WorkspaceSnapshot;
  authToken: string | null;
  onSuccess: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}

const SO_STATUS_LABELS: Record<string, [string, string]> = {
  draft: ['پیش‌نویس (بدون رزرو)', 'Draft (no reservation)'],
  reserved: ['رزروشده', 'Reserved'],
  partially_delivered: ['ارسال جزئی', 'Partially dispatched'],
  in_transit: ['در حال ارسال', 'In transit'],
  delivered: ['تحویل کامل', 'Delivered'],
  cancelled: ['لغوشده', 'Cancelled'],
};

const DLV_STATUS_LABELS: Record<string, [string, string]> = {
  in_transit: ['در حال ارسال', 'In transit'],
  delivered: ['تحویل‌شده', 'Delivered'],
  failed: ['تحویل ناموفق', 'Failed'],
  returned: ['برگشت‌خورده', 'Returned'],
};

export function SalesLogisticsTab({ data, workspace, authToken, onSuccess, onError }: Props) {
  const { lang, t, formatMoney } = useI18n();
  const isEn = lang === 'en';
  const fmtNum = (n: number) => (isEn ? String(n) : toPersianDigits(n));

  const [onlyToInvoice, setOnlyToInvoice] = useState(false);
  const toInvoiceOrders = (data?.orders ?? []).filter((so) => so.invoiceReady);
  const shownOrders = onlyToInvoice && toInvoiceOrders.length > 0 ? toInvoiceOrders : data?.orders ?? [];
  const [partyId, setPartyId] = useState('');
  const partyOptions = useMemo(() => workspace.parties.map(partyOption), [workspace.parties]);
  const productOptions = useMemo(() => workspace.products.map(productOption), [workspace.products]);
  const [warehouseId, setWarehouseId] = useState('');
  const [orderSheetOpen, setOrderSheetOpen] = useState(false);
  const [orderSubmitting, setOrderSubmitting] = useState(false);
  const [orderFormError, setOrderFormError] = useState<string | null>(null);
  const [orderLines, setOrderLines] = useState<Array<{ id: number; productId: string; qty: number | null; unitPriceRial: number | null }>>([
    { id: 1, productId: '', qty: 1, unitPriceRial: null },
  ]);
  const orderLinesRef = useRef<HTMLDivElement>(null);
  const dispatchLinesRef = useRef<HTMLDivElement>(null);
  const [nextOrderLineId, setNextOrderLineId] = useState(2);

  const [dispatchOrderId, setDispatchOrderId] = useState<string | null>(null);
  const [dispatchSubmitting, setDispatchSubmitting] = useState(false);
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [dispatchQtyBySo, setDispatchQtyBySo] = useState<Record<string, number | null>>({});
  const [driverBySo, setDriverBySo] = useState<Record<string, string>>({});
  const [podByDlv, setPodByDlv] = useState<Record<string, string>>({});
  const [failureReasonByDlv, setFailureReasonByDlv] = useState<Record<string, string>>({});

  const { run, isBusy } = useAsyncAction();
  const [cancelConfirmId, setCancelConfirmId] = useState<string | null>(null);

  // Server rule: only draft/reserved orders with nothing dispatched can be cancelled, and the
  // same roles that may reserve/dispatch (sales.order.manage or inventory.movement.create).
  const canCancelOrder = (order: SalesLogisticsOverview['orders'][number]): boolean =>
    Boolean(data?.permissions.canCreateOrder || data?.permissions.canDispatch) &&
    (order.status === 'draft' || order.status === 'reserved') &&
    !order.lines.some((line) => (line.deliveredQty ?? 0) > 0);

  const warehouses = workspace.warehouses ?? [];
  const selectedDispatchOrder = data?.orders.find((order) => order.id === dispatchOrderId) ?? null;
  const selectedDispatchLines = (selectedDispatchOrder?.lines ?? [])
    .map((line) => ({
      ...line,
      remainingQty: Math.max(0, line.qty - (line.deliveredQty ?? 0)),
      inputKey: `${selectedDispatchOrder?.id ?? ''}:${line.productId}`,
    }))
    .filter((line) => line.remainingQty > 0);
  // Untouched: everything that remains. Emptied by the person: none of this product.
  const dispatchQty = (line: { inputKey: string; remainingQty: number }): number | null =>
    line.inputKey in dispatchQtyBySo ? dispatchQtyBySo[line.inputKey] : line.remainingQty;

  const previewOrderTotalRial = orderLines.reduce((total, line) => {
    const product = workspace.products.find((item) => item.id === line.productId);
    return total + (line.qty ?? 0) * (line.unitPriceRial ?? product?.unitPriceRial ?? 0);
  }, 0);

  const handleCreateOrder = async () => {
    const resolvedParty = partyId;
    const resolvedWh = warehouseId;
    if (!resolvedParty || !resolvedWh) {
      setOrderFormError(t('مشتری و انبار سفارش را انتخاب کنید.', 'Choose a customer and warehouse.'));
      return;
    }
    if (orderLines.length === 0) {
      setOrderFormError(t('حداقل یک کالا به سفارش اضافه کنید.', 'Add at least one product.'));
      return;
    }

    if (goToUnreadNumber(orderLinesRef.current)) return;
    const normalizedLines = orderLines.flatMap((line) => {
      const product = workspace.products.find((item) => item.id === line.productId);
      return product && line.qty !== null
        ? [{ productId: product.id, qty: line.qty, unitPriceRial: line.unitPriceRial ?? product.unitPriceRial }]
        : [];
    });
    if (normalizedLines.length < orderLines.length) {
      setOrderFormError(t('کالا، تعداد و قیمت هر ردیف را بررسی کنید.', 'Check the product, quantity, and price on every line.'));
      return;
    }
    const productIds = normalizedLines.map((line) => line.productId);
    if (new Set(productIds).size !== productIds.length) {
      setOrderFormError(t('یک کالا دوبار انتخاب شده است. هر کالا را فقط در یک ردیف وارد کنید.', 'A product is selected more than once. Keep each product on one line.'));
      return;
    }

    const total = normalizedLines.reduce((sum, line) => sum + line.qty * line.unitPriceRial, 0);
    if (!Number.isSafeInteger(total)) {
      setOrderFormError(t('مبلغ سفارش از محدوده مجاز بیشتر است.', 'The order total exceeds the supported amount.'));
      return;
    }

    setOrderSubmitting(true);
    setOrderFormError(null);
    try {
      const body = {
        partyId: resolvedParty,
        warehouseId: resolvedWh,
        lines: normalizedLines,
      };
      // The same order sent again after a lost connection keeps its key; a changed order gets a new one.
      await run(`order:${JSON.stringify(body)}`, (idempotencyKey) =>
        mutateApiJson({ url: '/api/enterprise/sales-orders', method: 'POST', token: authToken, idempotencyKey, body })
      );
      await onSuccess(t('سفارش فروش ثبت شد. موجودی تا زمان ارسال تغییر نمی‌کند.', 'Sales order created. Stock changes only when goods are dispatched.'));
      setOrderLines([{ id: 1, productId: '', qty: 1, unitPriceRial: null }]);
      setNextOrderLineId(2);
      setOrderSheetOpen(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('ثبت سفارش ناموفق بود. اطلاعات را بررسی و دوباره تلاش کنید.', 'Could not create the order. Check the details and try again.');
      setOrderFormError(message);
      onError(message);
    } finally {
      setOrderSubmitting(false);
    }
  };

  const handleDispatchOrder = async () => {
    if (!selectedDispatchOrder || goToUnreadNumber(dispatchLinesRef.current)) return;
    const lines = selectedDispatchLines.map((line) => ({
      productId: line.productId,
      qty: dispatchQty(line) ?? 0,
      remainingQty: line.remainingQty,
    }));
    if (lines.some((line) => line.qty > line.remainingQty)) {
      setDispatchError(t('مقدار ارسال از مانده سفارش بیشتر است.', 'The dispatch quantity is more than what remains of the order.'));
      return;
    }
    const selectedLines = lines.filter((line) => line.qty > 0);
    if (selectedLines.length === 0) {
      setDispatchError(t('مقدار حداقل یک کالا را برای ارسال وارد کنید.', 'Enter a dispatch quantity for at least one product.'));
      return;
    }

    setDispatchSubmitting(true);
    setDispatchError(null);
    try {
      const body = {
        salesOrderId: selectedDispatchOrder.id,
        driverName: driverBySo[selectedDispatchOrder.id] ?? '',
        lines: selectedLines.map(({ productId, qty }) => ({ productId, qty })),
      };
      await run(`dispatch:${JSON.stringify(body)}`, (idempotencyKey) =>
        mutateApiJson({ url: '/api/enterprise/deliveries', method: 'POST', token: authToken, idempotencyKey, body })
      );
      await onSuccess(
        t(
          `حواله ${selectedDispatchOrder.number} با ${fmtNum(selectedLines.length)} قلم ثبت شد.`,
          `Dispatch for ${selectedDispatchOrder.number} created with ${selectedLines.length} line(s).`
        )
      );
      setDispatchOrderId(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('ارسال کالا انجام نشد. موجودی و مقادیر را بررسی کنید.', 'Dispatch failed. Check stock and quantities.');
      setDispatchError(message);
      onError(message);
    } finally {
      setDispatchSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {data?.permissions.canCreateOrder !== false && (
        <GlassCard as="section" className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-[var(--text-primary)]">
              {t('سفارش فروش', 'Sales orders')}
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
              {t('سفارش مشتری را یک‌بار ثبت کنید؛ ارسال و فاکتور در مراحل بعدی انجام می‌شوند.', 'Create the customer order once. Dispatch and invoicing follow as separate steps.')}
            </p>
            {(workspace.parties.length === 0 || warehouses.length === 0 || workspace.products.length === 0) && (
              <p className="text-[12px] text-[var(--status-warning)] mt-2">
                {t('برای شروع، مشتری، انبار و حداقل یک کالا باید در بریس ثبت شده باشند.', 'Add a customer, warehouse, and at least one product before creating an order.')}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={workspace.parties.length === 0 || warehouses.length === 0 || workspace.products.length === 0}
            onClick={() => {
              setPartyId('');
              setWarehouseId(warehouses.length === 1 ? warehouses[0].id : '');
              setOrderFormError(null);
              setOrderSheetOpen(true);
            }}
            className="min-h-[42px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shrink-0 cursor-pointer transition-colors"
          >
            <Plus className="w-4 h-4" />
            {t('ثبت سفارش جدید', 'New sales order')}
          </button>
        </GlassCard>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <GlassCard as="section" className="space-y-2.5">
          <h3 className="text-sm font-bold flex items-center gap-1.5">
            <PackageCheck className="w-4 h-4 text-[var(--brand-primary)]" />
            <span>
              {t('سفارش‌های فروش و رزرو موجودی', 'Sales Orders & Reservations')} ({fmtNum(data?.orders.length ?? 0)})
            </span>
          </h3>
          {toInvoiceOrders.length > 0 && (
            <button
              type="button"
              aria-pressed={onlyToInvoice}
              onClick={() => setOnlyToInvoice((on) => !on)}
              className={`min-h-[36px] px-3 rounded-xl text-xs font-semibold cursor-pointer transition-colors ${
                onlyToInvoice ? 'bg-[var(--brand-primary)] text-white' : 'bg-[var(--brand-primary-soft)] text-[var(--brand-primary)]'
              }`}
            >
              {t('تحویل‌شدهٔ بدون فاکتور', 'Delivered, not invoiced')} ({fmtNum(toInvoiceOrders.length)})
            </button>
          )}
          {(data?.orders.length ?? 0) === 0 ? (
            <p className="text-xs text-[var(--text-secondary)]">
              {t('هنوز سفارش فروشی ثبت نشده است.', 'No sales orders yet.')}
            </p>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)] text-xs">
              <PagedItems items={shownOrders} pageSize={4}>{(so) => {
                const remainingLines = so.lines
                  .map((line) => ({
                    ...line,
                    remainingQty: Math.max(0, line.qty - (line.deliveredQty ?? 0)),
                    inputKey: `${so.id}:${line.productId}`,
                  }))
                  .filter((line) => line.remainingQty > 0);
                const statusLabel = SO_STATUS_LABELS[so.status]
                  ? isEn
                    ? SO_STATUS_LABELS[so.status][1]
                    : SO_STATUS_LABELS[so.status][0]
                  : so.status;
                return (
                  <div key={so.id} className="py-2.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-bold">{so.number}</span>
                        <span className="text-[var(--text-secondary)]">
                          {' · '}{so.partyName} · {formatToman(so.totalAmountRial)}
                        </span>
                        <div className="text-[12px] text-[var(--text-secondary)]">
                          {statusLabel}
                          {so.invoiceNumber && (
                            <span className="text-[var(--status-success)]">
                              {' · '}{t('فاکتور', 'Invoice')} {so.invoiceNumber}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {so.status === 'draft' && (
                          <button
                            type="button"
                            disabled={isBusy(`reserve:${so.id}`)}
                            onClick={async () => {
                              try {
                                await run(`reserve:${so.id}`, async (idempotencyKey) => {
                                  await mutateApiJson({
                                    url: `/api/enterprise/sales-orders/${so.id}/reserve`,
                                    method: 'POST',
                                    token: authToken,
                                    idempotencyKey,
                                    body: {},
                                  });
                                  await onSuccess(t(`موجودی سفارش ${so.number} رزرو شد ✓`, `Reserved stock for ${so.number} ✓`));
                                });
                              } catch (err) {
                                onError(err instanceof Error ? err.message : t('رزرو ناموفق بود.', 'Reserve failed.'));
                              }
                            }}
                            className="min-h-[30px] px-2.5 rounded-lg bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {t('رزرو موجودی', 'Reserve')}
                          </button>
                        )}
                        {canCancelOrder(so) &&
                          (cancelConfirmId === so.id ? (
                            <span className="inline-flex flex-wrap items-center gap-1.5" role="group" aria-label={t('تأیید لغو سفارش', 'Confirm order cancellation')}>
                              <span className="text-[12px] text-[var(--status-danger)]">
                                {t('سفارش لغو شود؟ این کار قابل بازگشت نیست.', 'Cancel this order? This cannot be undone.')}
                              </span>
                              <button
                                type="button"
                                disabled={isBusy(`cancel:${so.id}`)}
                                onClick={async () => {
                                  try {
                                    await run(`cancel:${so.id}`, async (idempotencyKey) => {
                                      await mutateApiJson({
                                        url: `/api/enterprise/sales-orders/${so.id}/cancel`,
                                        method: 'POST',
                                        token: authToken,
                                        idempotencyKey,
                                        body: {},
                                      });
                                      setCancelConfirmId(null);
                                      await onSuccess(t(`سفارش ${so.number} لغو شد.`, `Order ${so.number} cancelled.`));
                                    });
                                  } catch (err) {
                                    onError(err instanceof Error ? err.message : t('لغو سفارش ناموفق بود.', 'Order cancellation failed.'));
                                  }
                                }}
                                className="min-h-[30px] px-2.5 rounded-lg bg-[var(--status-danger)]/10 text-[var(--status-danger)] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                {t('بله، لغو شود', 'Yes, cancel order')}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy(`cancel:${so.id}`)}
                                onClick={() => setCancelConfirmId(null)}
                                className="min-h-[30px] px-2.5 rounded-lg border border-[var(--border-hairline)] text-[var(--text-secondary)] font-medium cursor-pointer disabled:opacity-50"
                              >
                                {t('انصراف', 'Keep order')}
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setCancelConfirmId(so.id)}
                              className="min-h-[30px] px-2.5 rounded-lg border border-[var(--status-danger)]/40 text-[var(--status-danger)] font-medium cursor-pointer"
                            >
                              {t('لغو سفارش', 'Cancel order')}
                            </button>
                          ))}
                        {so.invoiceReady && data?.permissions.canCreateOrder && (
                          <button
                            type="button"
                            disabled={isBusy(`invoice:${so.id}`)}
                            onClick={async () => {
                              try {
                                await run(`invoice:${so.id}`, async (idempotencyKey) => {
                                  await mutateApiJson({
                                    url: `/api/enterprise/sales-orders/${so.id}/invoice-draft`,
                                    method: 'POST',
                                    token: authToken,
                                    idempotencyKey,
                                    body: {},
                                  });
                                  await onSuccess(
                                    t(
                                      `پیش‌نویس فاکتور سفارش ${so.number} ایجاد شد. موجودی دوباره کسر نشده است.`,
                                      `Invoice draft created for ${so.number}. Stock was not deducted again.`
                                    )
                                  );
                                });
                              } catch (err) {
                                onError(err instanceof Error ? err.message : t('ایجاد پیش‌نویس فاکتور ناموفق بود.', 'Invoice draft creation failed.'));
                              }
                            }}
                            className="min-h-[30px] px-2.5 rounded-lg bg-[var(--status-success)]/15 text-[var(--status-success)] font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {so.status === 'delivered' && !so.invoiceNumber
                              ? t('ایجاد پیش‌نویس فاکتور', 'Create invoice draft')
                              : t(`ایجاد پیش‌نویس فاکتور برای ${fmtNum(so.toInvoiceQty)} عدد تحویل‌شده`, `Create invoice draft for ${fmtNum(so.toInvoiceQty)} delivered`)}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1 rounded-xl bg-[var(--bg-canvas)]/70 px-3 py-2">
                      <PagedItems items={so.lines} pageSize={4}>{(line) => (
                        <div key={line.productId} className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                          <span className="text-[var(--text-secondary)]">{line.productName}</span>
                          <span className="font-medium tabular-nums">
                            {fmtNum(line.deliveredQty ?? 0)} {t('ارسال‌شده', 'dispatched')} / {fmtNum(line.qty)}
                          </span>
                        </div>
                      )}</PagedItems>
                    </div>

                    {data?.permissions.canDispatch &&
                      remainingLines.length > 0 &&
                      so.status !== 'cancelled' &&
                      so.status !== 'delivered' && (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setDispatchQtyBySo({});
                              setDispatchError(null);
                              setDispatchOrderId(so.id);
                            }}
                            className="min-h-[36px] w-full sm:w-auto px-3.5 rounded-xl bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] text-xs font-semibold inline-flex items-center justify-center gap-2 hover:brightness-95 transition cursor-pointer"
                          >
                            <Truck className="w-4 h-4" />
                            {t('آماده‌سازی ارسال', 'Prepare dispatch')}
                            <span className="opacity-70">· {fmtNum(remainingLines.length)} {t('قلم باقی‌مانده', 'remaining item(s)')}</span>
                          </button>
                        </div>
                      )}
                  </div>
                );
              }}</PagedItems>
            </div>
          )}
        </GlassCard>

        <GlassCard as="section" className="space-y-2.5">
          <h3 className="text-sm font-bold flex items-center gap-1.5">
            <Truck className="w-4 h-4 text-[var(--brand-primary)]" />
            <span>
              {t('حواله‌های ارسال و اثبات تحویل (PoD)', 'Deliveries & Proof of Delivery')} ({fmtNum(data?.deliveries.length ?? 0)})
            </span>
          </h3>
          {(data?.deliveries.length ?? 0) === 0 ? (
            <p className="text-xs text-[var(--text-secondary)]">
              {t('هنوز حواله ارسالی صادر نشده است.', 'No delivery orders dispatched yet.')}
            </p>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)] text-xs">
              <PagedItems items={data?.deliveries ?? []} pageSize={4}>{(dlv) => {
                const label = DLV_STATUS_LABELS[dlv.status]
                  ? isEn
                    ? DLV_STATUS_LABELS[dlv.status][1]
                    : DLV_STATUS_LABELS[dlv.status][0]
                  : dlv.status;
                return (
                  <div key={dlv.id} className="py-2.5 space-y-2">
                    <div>
                      <span className="font-bold">{dlv.number}</span>
                      <span className="text-[var(--text-secondary)]">
                        {' · '}{dlv.partyName}
                        {dlv.driverName ? ` · ${dlv.driverName}` : ''}
                      </span>
                      <div className="text-[12px] text-[var(--text-secondary)]">
                        {label}
                        {dlv.proofOfDeliveryNote ? ` · ${t('رسید:', 'PoD:')} ${dlv.proofOfDeliveryNote}` : ''}
                      </div>
                    </div>
                    {dlv.status === 'in_transit' && data?.permissions.canDispatch && (
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-2">
                          <input
                            value={podByDlv[dlv.id] ?? ''}
                            onChange={(e) => setPodByDlv((prev) => ({ ...prev, [dlv.id]: e.target.value }))}
                            placeholder={t('نام گیرنده یا توضیح تحویل (PoD)', 'Receiver / PoD note')}
                            className="min-h-[32px] flex-1 min-w-[140px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-xs"
                          />
                          <button
                            type="button"
                            disabled={isBusy(`dlv:${dlv.id}`)}
                            onClick={async () => {
                              try {
                                await run(`dlv:${dlv.id}`, async (idempotencyKey) => {
                                  await mutateApiJson({
                                    url: `/api/enterprise/deliveries/${dlv.id}/status`,
                                    method: 'POST',
                                    token: authToken,
                                    idempotencyKey,
                                    body: { status: 'delivered', proofOfDeliveryNote: podByDlv[dlv.id] ?? 'تحویل کامل' },
                                  });
                                  await onSuccess(t(`تحویل حواله ${dlv.number} ثبت شد ✓`, `${dlv.number} marked delivered ✓`));
                                });
                              } catch (err) {
                                onError(err instanceof Error ? err.message : t('خطا در ثبت تحویل.', 'Delivery update failed.'));
                              }
                            }}
                            className="min-h-[32px] px-2.5 rounded-lg bg-[var(--status-success)]/15 text-[var(--status-success)] font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {t('تأیید تحویل', 'Mark Delivered')}
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <input
                            value={failureReasonByDlv[dlv.id] ?? ''}
                            onChange={(e) => setFailureReasonByDlv((prev) => ({ ...prev, [dlv.id]: e.target.value }))}
                            placeholder={t('علت عدم تحویل', 'Reason delivery failed')}
                            className="min-h-[32px] flex-1 min-w-[140px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-xs"
                          />
                          <button
                            type="button"
                            disabled={isBusy(`dlv:${dlv.id}`)}
                            onClick={async () => {
                              const reason = (failureReasonByDlv[dlv.id] ?? '').trim();
                              if (reason.length < 2) {
                                onError(t('علت عدم تحویل را وارد کنید.', 'Enter a reason for failed delivery.'));
                                return;
                              }
                              try {
                                await run(`dlv:${dlv.id}`, async (idempotencyKey) => {
                                  await mutateApiJson({
                                    url: `/api/enterprise/deliveries/${dlv.id}/status`,
                                    method: 'POST',
                                    token: authToken,
                                    idempotencyKey,
                                    body: { status: 'failed', failureReason: reason },
                                  });
                                  await onSuccess(t(`عدم تحویل حواله ${dlv.number} ثبت شد.`, `${dlv.number} marked as failed.`));
                                });
                              } catch (err) {
                                onError(err instanceof Error ? err.message : t('ثبت عدم تحویل ناموفق بود.', 'Failed to record failed delivery.'));
                              }
                            }}
                            className="min-h-[32px] px-2.5 rounded-lg bg-[var(--status-danger)]/10 text-[var(--status-danger)] font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {t('ثبت عدم تحویل', 'Mark Failed')}
                          </button>
                        </div>
                      </div>
                    )}
                    {dlv.status === 'failed' && data?.permissions.canReturnDelivery && !dlv.customerReturnId && (
                      <div className="flex flex-wrap gap-2">
                        <input
                          value={failureReasonByDlv[dlv.id] ?? ''}
                          onChange={(e) => setFailureReasonByDlv((prev) => ({ ...prev, [dlv.id]: e.target.value }))}
                          placeholder={t('شرح بازگشت فیزیکی کالا به انبار', 'Describe physical return to warehouse')}
                          className="min-h-[32px] flex-1 min-w-[140px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-xs"
                        />
                        <button
                          type="button"
                          disabled={isBusy(`dlv:${dlv.id}`)}
                          onClick={async () => {
                            const reason = (failureReasonByDlv[dlv.id] ?? '').trim();
                            if (reason.length < 3) {
                              onError(t('شرح بازگشت کالا باید حداقل ۳ نویسه باشد.', 'Enter at least 3 characters describing the return.'));
                              return;
                            }
                            try {
                              await run(`dlv:${dlv.id}`, async (idempotencyKey) => {
                                await mutateApiJson({
                                  url: `/api/enterprise/deliveries/${dlv.id}/status`,
                                  method: 'POST',
                                  token: authToken,
                                  idempotencyKey,
                                  body: { status: 'returned', failureReason: reason },
                                });
                                await onSuccess(t(`حواله ${dlv.number} به قرنطینه کنترل کیفیت منتقل شد.`, `${dlv.number} was routed to quality quarantine.`));
                              });
                            } catch (err) {
                              onError(err instanceof Error ? err.message : t('ثبت بازگشت کالا ناموفق بود.', 'Failed to record the returned goods.'));
                            }
                          }}
                          className="min-h-[32px] px-2.5 rounded-lg bg-[var(--status-warning)]/15 text-[var(--status-warning)] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {t('ثبت بازگشت به قرنطینه', 'Return to quarantine')}
                        </button>
                      </div>
                    )}
                  </div>
                );
              }}</PagedItems>
            </div>
          )}
        </GlassCard>
      </div>
      <GlassSheet
        open={orderSheetOpen}
        title={t('ثبت سفارش فروش', 'Create sales order')}
        subtitle={t('مشتری و انبار را انتخاب کنید، سپس کالاها و تعداد را وارد کنید.', 'Choose a customer and warehouse, then add products and quantities.')}
        onClose={() => {
          if (!orderSubmitting) setOrderSheetOpen(false);
        }}
        maxWidthClass="max-w-[680px]"
        footer={
          <div className="space-y-3">
            {orderFormError && (
              <p role="alert" className="rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 p-3 text-xs leading-relaxed text-[var(--status-danger)]">
                {orderFormError}
              </p>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-[var(--text-secondary)]">{t('جمع برآوردی سفارش', 'Estimated order total')}</span>
              <strong className="text-base tabular-nums text-[var(--text-primary)]">{formatMoney(previewOrderTotalRial)}</strong>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                disabled={orderSubmitting}
                onClick={() => setOrderSheetOpen(false)}
                className="min-h-[40px] px-4 rounded-xl border border-[var(--border-hairline)] text-xs font-semibold text-[var(--text-secondary)] disabled:opacity-50"
              >
                {t('انصراف', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={orderSubmitting}
                onClick={() => void handleCreateOrder()}
                className="min-h-[42px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2"
              >
                {orderSubmitting ? t('در حال ثبت…', 'Creating…') : t('ثبت پیش‌نویس سفارش', 'Create order draft')}
              </button>
            </div>
          </div>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold">{t('مشتری', 'Customer')}</span>
            <SearchSelect
              ariaLabel={t('مشتری', 'Customer')} options={partyOptions} value={partyId} onChange={setPartyId} disabled={orderSubmitting}
              placeholder={t('انتخاب مشتری…', 'Choose customer…')}
              className="w-full min-h-[42px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold">{t('انبار ارسال', 'Dispatch warehouse')}</span>
            <select
              value={warehouseId}
              onChange={(event) => setWarehouseId(event.target.value)}
              disabled={orderSubmitting}
              className="w-full min-h-[42px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
            >
              <option value="">{t('انتخاب انبار…', 'Choose warehouse…')}</option>
              {warehouses.map((warehouse) => (
                <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="rounded-2xl bg-[var(--bg-canvas)]/70 border border-[var(--border-hairline)] p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold">{t('اقلام سفارش', 'Order items')}</h3>
              <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">{t('هر کالا را فقط یک‌بار انتخاب کنید؛ تعداد را همان‌جا تغییر دهید.', 'Add each product once and adjust its quantity on the same line.')}</p>
            </div>
            <button
              type="button"
              disabled={orderSubmitting || orderLines.length >= workspace.products.length}
              onClick={() => {
                setOrderLines((previous) => [...previous, { id: nextOrderLineId, productId: '', qty: 1, unitPriceRial: null }]);
                setNextOrderLineId((value) => value + 1);
              }}
              className="min-h-[34px] px-3 rounded-lg bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] text-xs font-semibold disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5 inline-block me-1" />
              {t('افزودن کالا', 'Add product')}
            </button>
          </div>

          <div ref={orderLinesRef} className="space-y-2.5">
            {orderLines.map((line, index) => {
              const selectedProduct = workspace.products.find((product) => product.id === line.productId);
              const usedElsewhere = new Set(orderLines.filter((other) => other.id !== line.id).map((other) => other.productId));
              const validLineTotal = selectedProduct && line.qty !== null
                ? line.qty * (line.unitPriceRial ?? selectedProduct.unitPriceRial)
                : null;
              const change = (part: Partial<typeof line>) => {
                setOrderLines((previous) => previous.map((item) => item.id === line.id ? { ...item, ...part } : item));
                setOrderFormError(null);
              };

              return (
                <div key={line.id} className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[var(--text-secondary)]">{t('کالای', 'Item')} {fmtNum(index + 1)}</span>
                    <button
                      type="button"
                      disabled={orderSubmitting || orderLines.length === 1}
                      onClick={() => setOrderLines((previous) => previous.filter((item) => item.id !== line.id))}
                      aria-label={t(`حذف کالای ردیف ${index + 1}`, `Remove item ${index + 1}`)}
                      className="w-8 h-8 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--status-danger)] hover:bg-[var(--status-danger)]/10 disabled:opacity-30"
                    >
                      ×
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1.7fr)_minmax(90px,0.7fr)_minmax(130px,1fr)] gap-2">
                    <label className="block space-y-1">
                      <span className="text-[12px] text-[var(--text-secondary)]">{t('کالا', 'Product')}</span>
                      <SearchSelect
                        ariaLabel={t(`کالای ردیف ${fmtNum(index + 1)}`, `Product of row ${index + 1}`)}
                        options={productOptions.filter((product) => product.id === line.productId || !usedElsewhere.has(product.id))}
                        value={line.productId}
                        disabled={orderSubmitting}
                        onChange={(productId) => change({ productId, unitPriceRial: null })}
                        placeholder={t('انتخاب کالا…', 'Choose product…')}
                        className="w-full min-h-[40px] min-w-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-xs"
                      />
                    </label>
                    <QuantityInput
                      label={t('تعداد', 'Quantity')}
                      min={1}
                      value={line.qty}
                      disabled={orderSubmitting}
                      onChange={(qty) => change({ qty })}
                      className={LINE_FIELD_CLASS}
                    />
                    <MoneyInput
                      label={t('قیمت واحد', 'Unit price')}
                      placeholder={t('قیمت پیش‌فرض کالا', 'Product default')}
                      valueRial={line.unitPriceRial}
                      disabled={orderSubmitting}
                      onChange={(unitPriceRial) => change({ unitPriceRial })}
                      className={LINE_FIELD_CLASS}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <span className="text-[var(--text-secondary)]">
                      {selectedProduct && line.unitPriceRial === null
                        ? t(`قیمت پیش‌فرض: ${formatMoney(selectedProduct.unitPriceRial)}`, `Default price: ${formatMoney(selectedProduct.unitPriceRial)}`)
                        : t('قیمت واردشده برای همین سفارش استفاده می‌شود.', 'The entered price applies to this order only.')}
                    </span>
                    <strong className="tabular-nums text-[var(--text-primary)]">
                      {validLineTotal !== null ? formatMoney(validLineTotal) : '—'}
                    </strong>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
          {t('ثبت سفارش به‌تنهایی موجودی را کم نمی‌کند. کاهش موجودی فقط هنگام ارسال واقعی انجام می‌شود.', 'Creating an order does not change stock. Inventory is reduced only when the goods are actually dispatched.')}
        </p>
      </GlassSheet>

      <GlassSheet
        open={Boolean(selectedDispatchOrder)}
        title={selectedDispatchOrder ? t(`ارسال سفارش ${selectedDispatchOrder.number}`, `Dispatch order ${selectedDispatchOrder.number}`) : t('ارسال سفارش', 'Dispatch order')}
        subtitle={t('مقدار هر قلم را بازبینی کنید. می‌توانید همه یا بخشی از سفارش را ارسال کنید.', 'Review each item. You can dispatch the full order or just part of it.')}
        onClose={() => {
          if (!dispatchSubmitting) setDispatchOrderId(null);
        }}
        maxWidthClass="max-w-[620px]"
        footer={
          <div className="space-y-2">
            {dispatchError && (
              <p role="alert" className="rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 p-3 text-xs text-[var(--status-danger)]">
                {dispatchError}
              </p>
            )}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
              <button
                type="button"
                disabled={dispatchSubmitting}
                onClick={() => setDispatchOrderId(null)}
                className="min-h-[40px] px-4 rounded-xl border border-[var(--border-hairline)] text-xs font-semibold text-[var(--text-secondary)]"
              >
                {t('انصراف', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={dispatchSubmitting}
                onClick={() => void handleDispatchOrder()}
                className="min-h-[42px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2"
              >
                <Truck className="w-4 h-4" />
                {dispatchSubmitting ? t('در حال ثبت حواله…', 'Creating dispatch…') : t('ثبت حواله ارسال', 'Create dispatch')}
              </button>
            </div>
          </div>
        }
      >
        <label className="block space-y-1.5">
          <span className="text-xs font-semibold">{t('نام راننده یا پیک', 'Driver / courier')}</span>
          <input
            value={selectedDispatchOrder ? driverBySo[selectedDispatchOrder.id] ?? '' : ''}
            disabled={dispatchSubmitting}
            onChange={(event) => selectedDispatchOrder && setDriverBySo((previous) => ({ ...previous, [selectedDispatchOrder.id]: event.target.value }))}
            placeholder={t('اختیاری', 'Optional')}
            className="w-full min-h-[40px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
          />
        </label>
        <div ref={dispatchLinesRef} className="space-y-2">
          {selectedDispatchLines.map((line) => (
            <div key={line.productId} className="grid grid-cols-[minmax(0,1fr)_112px] items-center gap-3 rounded-xl border border-[var(--border-hairline)] p-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold truncate">{line.productName}</p>
                <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">{t('مانده سفارش', 'Remaining')}: {fmtNum(line.remainingQty)}</p>
              </div>
              <QuantityInput
                label={t('مقدار ارسال', 'Dispatch qty')}
                value={dispatchQty(line)}
                disabled={dispatchSubmitting}
                onChange={(qty) => {
                  setDispatchQtyBySo((previous) => ({ ...previous, [line.inputKey]: qty }));
                  setDispatchError(null);
                }}
                className={LINE_FIELD_CLASS}
              />
            </div>
          ))}
        </div>
        <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
          {t('ارسال فقط پس از بررسی موجودی همان انبار ثبت می‌شود. در صورت خطا، هیچ بخشی از حواله ثبت نخواهد شد.', 'Dispatch is checked against stock in the selected warehouse. On failure, the whole shipment is rolled back.')}
        </p>
      </GlassSheet>
    </div>
  );
}
