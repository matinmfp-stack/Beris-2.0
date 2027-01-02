import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { compareSupplierQuotes } from '../engine/supplierQuotes.ts';
import { todayIsoDate } from '../engine/jalali.ts';
import { formatToman } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type { Product } from '../engine/types.ts';
import type { WorkspaceSnapshot } from '../types/workspace.ts';
import { useAsyncAction } from './enterprise/useAsyncAction.ts';
import { GOODS_DESK_START, GoodsDesk, type GoodsDeskState } from './goods/GoodsDesk.tsx';
import { ProductPage } from './goods/ProductPage.tsx';
import { MoneyInput } from './forms/MoneyInput.tsx';
import { QuantityInput } from './forms/QuantityInput.tsx';
import { goToUnreadNumber } from './forms/TypedNumberInput.tsx';

const LINK_FIELD = 'w-full mt-1 min-h-11 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)]';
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
  /** Opens the sale prices left to look at after a dearer purchase. */
  onReviewPrices?: () => void;
  /** Told when the page of one product opens over the list, and when the list is back. */
  onProductPageChange?: (open: boolean) => void;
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
  onReviewPrices,
  onProductPageChange,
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
  /** The product whose supplier form is open; the page of a product is for reading first. */
  const [linkOpenFor, setLinkOpenFor] = useState<string | null>(null);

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
  const pageOpen = selectedProduct !== null;
  useEffect(() => {
    onProductPageChange?.(pageOpen);
  }, [pageOpen, onProductPageChange]);

  // THE PAGE OF ONE PRODUCT
  if (selectedProduct) {
    const productSuppliers = (workspace.productSuppliers ?? []).filter(
      (ps) => ps.productId === selectedProduct.id
    );

    const quoteComparison = compareSupplierQuotes(productSuppliers, todayIsoDate());
    // Prices arrive as 0 for a person who may not see costs; that is not «no price». Fails closed.
    const costHidden = workspace.authContext?.scopes.costPriceAllowed !== true;
    const supplierHighlights = [
      {
        key: 'price',
        title: 'ارزان‌ترین',
        quote: quoteComparison.lowestPrice,
        value: quoteComparison.lowestPrice ? formatToman(quoteComparison.lowestPrice.lastQuotedPriceRial) : null,
      },
      {
        key: 'delivery',
        title: 'زودتر از همه می‌رساند',
        quote: quoteComparison.fastestDelivery,
        value: quoteComparison.fastestDelivery
          ? `${toPersianDigits(quoteComparison.fastestDelivery.leadTimeDays)} روز`
          : null,
      },
      {
        key: 'terms',
        title: 'بیشترین مهلت پرداخت',
        quote: quoteComparison.longestPaymentTerms,
        value: quoteComparison.longestPaymentTerms
          ? `${toPersianDigits(quoteComparison.longestPaymentTerms.paymentTermsDays)} روز`
          : null,
      },
    ];

    // Adding a supplier is giving a purchase price; it is offered to those who work with such prices, and the rest
    // are only told who supplies the product.
    const mayLink = !costHidden && suppliers.length > 0;
    // One supplier is not a comparison; it is only named. What needs asking again is said whenever there is any.
    const compares = productSuppliers.length > 1;
    const asksAgain = !costHidden && quoteComparison.staleQuotes.length + quoteComparison.invalidQuotes.length > 0;
    const suppliersCard = (productSuppliers.length > 0 || mayLink) && (
      <section aria-labelledby="product-suppliers" className="soft-card p-5 space-y-4 text-[13px] leading-6 tabular-nums">
        <h3 id="product-suppliers" className="text-[15px] font-bold">تأمین‌کنندگان این کالا</h3>

        {productSuppliers.length === 0 ? (
          <p className="text-[var(--text-secondary)]">هنوز تأمین‌کننده‌ای برای این کالا ثبت نشده است.</p>
        ) : (
          <ul aria-label="تأمین‌کنندگان این کالا" className="divide-y divide-[var(--border-hairline)]">
            {productSuppliers.map((ps) => (
              <li key={ps.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onOpenSupplierDossier?.(ps.supplierId)}
                    className="font-semibold text-[var(--brand-primary)] hover:underline cursor-pointer"
                  >
                    {ps.supplierName}
                  </button>
                  {ps.isPrimary && (
                    <span className="ms-2 rounded-full bg-[var(--brand-primary-soft)] px-2 py-0.5 text-[12px] font-medium text-[var(--brand-primary)]">اصلی</span>
                  )}
                  <div className="text-[12px] leading-5 text-[var(--text-secondary)]">
                    {`حداقل سفارش ${toPersianDigits(ps.minOrderQty)} ${selectedProduct.unit}، زمان تأمین ${toPersianDigits(ps.leadTimeDays)} روز، مهلت پرداخت ${toPersianDigits(ps.paymentTermsDays)} روز`}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {ps.lastQuotedPriceRial ? (
                    <span className="font-semibold">{formatToman(ps.lastQuotedPriceRial)}</span>
                  ) : (
                    !costHidden && <span className="text-[var(--text-secondary)]">قیمت ثبت نشده</span>
                  )}
                  {!costHidden && (
                    <button
                      type="button"
                      disabled={isBusy(`unlink:${ps.id}`)}
                      onClick={() =>
                        void runShown(`unlink:${ps.id}`, () => onDeleteSupplierLink(selectedProduct.id, ps.id), 'حذف تأمین‌کننده انجام نشد.')
                      }
                      aria-label={`حذف تأمین‌کننده ${ps.supplierName}`}
                      className="inline-flex size-11 items-center justify-center rounded-full text-[var(--status-danger)] hover:bg-red-500/10 cursor-pointer disabled:opacity-40 sm:size-9"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {(compares || asksAgain) && (
          <div className="rounded-2xl bg-[var(--bg-canvas)] p-4 space-y-3">
            {compares && (
              <>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="font-bold">مقایسهٔ قیمت‌های گرفته‌شده</div>
                  <span className="text-[12px] text-[var(--text-secondary)]">قیمتِ تا ۳۰ روز پیش به حساب می‌آید.</span>
                </div>

                {quoteComparison.currentQuotes.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {supplierHighlights.map((item) => {
                      const age = item.quote
                        ? quoteComparison.assessments.find((assessment) => assessment.quote.id === item.quote?.id)?.ageDays
                        : null;
                      return (
                        <div key={item.key} className="rounded-xl bg-[var(--bg-surface)] p-3 min-w-0">
                          <div className="text-[12px] text-[var(--text-secondary)]">{item.title}</div>
                          {item.quote ? (
                            <>
                              <div className="font-bold mt-1 truncate">{item.quote.supplierName}</div>
                              <div className="text-sm font-bold text-[var(--brand-primary)] mt-1 tabular-nums">{item.value}</div>
                              <div className="text-[12px] text-[var(--text-secondary)] mt-1">
                                {age ? `قیمت ${toPersianDigits(age)} روز پیش` : 'قیمت امروز'}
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
                  <p className="text-[12px] leading-5 text-[var(--text-secondary)]">
                    قیمت تازه‌ای برای مقایسه ثبت نشده است. قیمت قدیمی یا ناقص برای خرید پیشنهاد نمی‌شود.
                  </p>
                )}
              </>
            )}

            {asksAgain && (
              <div className={`space-y-1.5 ${compares ? 'border-t border-[var(--border-hairline)] pt-3' : ''}`}>
                <div className="text-[12px] font-semibold text-[var(--status-warning)]">
                  دوباره قیمت بگیرید ({toPersianDigits(quoteComparison.staleQuotes.length + quoteComparison.invalidQuotes.length)})
                </div>
                {quoteComparison.assessments
                  .filter((assessment) => assessment.status !== 'current')
                  .map((assessment) => (
                    <div key={assessment.quote.id} className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                      <span className="font-medium">{assessment.quote.supplierName}</span>
                      <span className="text-[var(--text-secondary)]">{assessment.reasonFa}</span>
                    </div>
                  ))}
              </div>
            )}

            {compares && (
              <p className="text-[12px] leading-5 text-[var(--text-secondary)]">
                این مقایسه فقط قیمت، زمان تأمین و مهلت پرداخت را می‌بیند؛ کرایه، کیفیت و خوش‌قولی را خودتان بسنجید.
              </p>
            )}
          </div>
        )}

        {actionErrorNote('supplier')}

        {mayLink && linkOpenFor !== selectedProduct.id && (
          <button
            type="button"
            onClick={() => setLinkOpenFor(selectedProduct.id)}
            className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-control)] px-4 text-[13px] font-medium"
          >
            <Plus className="size-4" aria-hidden />
            <span>افزودن تأمین‌کننده یا قیمت تازه</span>
          </button>
        )}

        {mayLink && linkOpenFor === selectedProduct.id && (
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
                setLinkOpenFor(null);
              }, 'تأمین‌کننده ثبت نشد.');
              setLinkBusy(false);
            }}
            className="rounded-2xl bg-[var(--bg-canvas)] p-4 grid grid-cols-2 gap-x-3 gap-y-2 items-end text-[13px]"
          >
            <div className="col-span-2 flex items-center justify-between gap-3">
              <span className="font-bold">افزودن تأمین‌کننده یا قیمت تازه</span>
              <button type="button" onClick={() => setLinkOpenFor(null)} className="min-h-11 cursor-pointer px-2 text-[var(--text-secondary)]">بستن</button>
            </div>
            <div className="col-span-2">
              <label htmlFor="link-supplier" className="text-[12px] text-[var(--text-secondary)]">تأمین‌کننده</label>
              <select
                id="link-supplier"
                value={linkSupplierId}
                onChange={(e) => setLinkSupplierId(e.target.value)}
                className={LINK_FIELD}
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
              placeholder="اختیاری"
              className={LINK_FIELD}
              labelClassName={LINK_LABEL}
            />
            <QuantityInput label="حداقل سفارش" unit={selectedProduct.unit} min={1} required value={linkMoq} onChange={setLinkMoq} className={LINK_FIELD} labelClassName={LINK_LABEL} />
            <QuantityInput label="زمان تأمین" unit="روز" required value={linkLeadDays} onChange={setLinkLeadDays} className={LINK_FIELD} labelClassName={LINK_LABEL} />
            <QuantityInput label="مهلت پرداخت" unit="روز" required value={linkTermsDays} onChange={setLinkTermsDays} className={LINK_FIELD} labelClassName={LINK_LABEL} />
            <label className="col-span-2 flex min-h-11 cursor-pointer items-center gap-2 sm:col-span-1">
              <input type="checkbox" checked={linkIsPrimary} onChange={(e) => setLinkIsPrimary(e.target.checked)} />
              <span>تأمین‌کنندهٔ اصلی این کالا</span>
            </label>
            <button
              type="submit"
              disabled={linkBusy}
              className="col-span-2 min-h-11 rounded-full bg-[var(--brand-primary)] px-4 font-semibold text-white cursor-pointer disabled:opacity-50 sm:col-span-1"
            >
              {linkBusy ? '...' : 'ثبت تأمین‌کننده'}
            </button>
          </form>
        )}
      </section>
    );

    return (
      <ProductPage
        product={selectedProduct}
        workspace={workspace}
        onBack={() => {
          setSelectedProductId(null);
          onClearInitialProduct?.();
        }}
        onEdit={() => onEditProduct(selectedProduct)}
        onAdjust={(direction) =>
          void adjustOnce(selectedProduct.id, direction, direction === 'in' ? 'ورود دستی ۱ واحد از صفحه کالا' : 'خروج دستی ۱ واحد از صفحه کالا')
        }
        adjusting={isBusy(`stock:${selectedProduct.id}`)}
        onOpenProduct={setSelectedProductId}
        note={actionErrorNote('stock')}
        suppliers={suppliersCard}
      />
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
        onReviewPrices={onReviewPrices}
      />
    </div>
  );
}
