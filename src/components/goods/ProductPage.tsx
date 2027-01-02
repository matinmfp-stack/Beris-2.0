import { useId, useMemo, type ReactNode } from 'react';
import { ArrowRight, Edit3 } from 'lucide-react';
import { computeProductCatalogMetrics } from '../../engine/catalog.ts';
import { toJalali, todayIsoDate } from '../../engine/jalali.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import type { InvoiceRecord, Product } from '../../engine/types.ts';
import { stockWords } from '../../lib/goodsList.ts';
import { shortDate } from '../../lib/invoiceList.ts';
import { marginOf, percentFa } from '../../lib/productDraft.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { ListPager, usePagedList } from '../os/ListPager.tsx';
import { RecordTalkButton } from '../spaces/RecordTalks.tsx';
import { LINE, MovementRow, QUIET, STOCK_CLASS, StockFacts, TradeFacts, count, hasTradeFacts, money, useProductFacts } from './productFacts.tsx';

interface ProductPageProps {
  product: Product;
  workspace: WorkspaceSnapshot;
  onBack: () => void;
  onEdit: () => void;
  onAdjust: (direction: 'in' | 'out') => void;
  adjusting: boolean;
  /** Opens the page of a similar product. */
  onOpenProduct: (id: string) => void;
  /** What the server refused, said under the buttons. */
  note?: ReactNode;
  /** The card of this product's suppliers; its form lives with the screen that owns the saving. */
  suppliers?: ReactNode;
}

const INVOICE_KIND: Record<InvoiceRecord['type'], string> = {
  sale: 'فروش',
  purchase: 'خرید',
  sale_return: 'برگشت از فروش',
  purchase_return: 'برگشت از خرید',
};

const LOT_STATE = { active: '', quarantined: 'قرنطینه', recalled: 'فراخوان‌شده' } as const;

function Card({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="soft-card p-5 text-[13px] leading-6 tabular-nums">
      <h3 id={id} className="pb-2 text-[15px] font-bold">{title}</h3>
      {children}
    </section>
  );
}

/** A label and what was written for it; the list that holds these leaves out whatever was not written. */
const Pair = ({ label, value }: { label: string; value: string }) => (
  <li className={`${LINE} py-1.5`}>
    <span className={`${QUIET} shrink-0`}>{label}</span>
    <span className="text-end font-medium">{value}</span>
  </li>
);

const fullDate = (iso: string) => {
  const day = toJalali(iso);
  return `${toPersianDigits(day.jd)} ${day.monthName} ${toPersianDigits(day.jy)}`;
};

/**
 * Everything about one product, in the order a person asks it: how many there are and where, what it sells for and
 * earns, who it is bought from, then its papers. A card with nothing to say is not drawn.
 */
export function ProductPage({ product, workspace, onBack, onEdit, onAdjust, adjusting, onOpenProduct, note, suppliers }: ProductPageProps) {
  const today = todayIsoDate();
  const isService = product.kind === 'service';
  const unit = product.unit;
  const qty = (n: number) => `${count(n)} ${unit}`;
  const facts = useProductFacts(product, workspace, today);
  const { seesCost, seesAllSales, stock } = facts;

  const about = [
    facts.about,
    product.subCategory,
    product.model ? `مدل ${product.model}` : null,
    product.sizeSpec,
  ].filter(Boolean).join('، ');

  const earns = (saleRial: number | undefined) => {
    const margin = seesCost && !isService ? marginOf(saleRial, product.costPriceRial) : null;
    if (!margin) return null;
    return margin.perUnitRial < 0
      ? { words: `زیان ${money(-margin.perUnitRial)} تومان (${percentFa(Math.abs(margin.percent))})`, loss: true }
      : { words: `سود ${money(margin.perUnitRial)} تومان (${percentFa(margin.percent)})`, loss: false };
  };
  const prices = [
    { label: 'قیمت فروش', rial: product.unitPriceRial, always: true },
    { label: 'قیمت عمده', rial: product.wholesalePriceRial ?? 0 },
    { label: 'قیمت سازمانی', rial: product.institutionalPriceRial ?? 0 },
    { label: 'قیمت مشتری ویژه', rial: product.vipPriceRial ?? 0 },
  ].filter((price) => price.always || price.rial > 0);

  const sums = useMemo(
    () => (seesAllSales ? computeProductCatalogMetrics(product, workspace.invoices, workspace.batches, workspace.inventoryMovements) : null),
    [seesAllSales, product, workspace.invoices, workspace.batches, workspace.inventoryMovements]
  );

  const buyBy = product.purchaseUnit;
  const kept = [
    product.saleUnit && product.saleUnit !== unit ? { label: 'واحد فروش', value: product.saleUnit } : null,
    buyBy
      ? { label: 'واحد خرید', value: product.boxesPerCarton ? `${buyBy}، هر ${buyBy} ${qty(product.boxesPerCarton)}` : buyBy }
      : product.boxesPerCarton
        ? { label: 'در هر بستهٔ خرید', value: qty(product.boxesPerCarton) }
        : null,
    product.unitsPerBox ? { label: `در هر ${unit}`, value: `${count(product.unitsPerBox)} عدد` } : null,
    product.packagingType ? { label: 'بسته‌بندی', value: product.packagingType } : null,
    product.storageLocation ? { label: 'جای نگهداری', value: product.storageLocation } : null,
    product.storageCondition ? { label: 'شرایط نگهداری', value: product.storageCondition } : null,
    product.leadTimeDays ? { label: 'زمان تأمین', value: `${count(product.leadTimeDays)} روز` } : null,
    product.safetyStock ? { label: 'موجودی احتیاطی', value: qty(product.safetyStock) } : null,
  ].filter((pair): pair is { label: string; value: string } => pair !== null);

  const specs = product.technicalSpecs ?? [];
  const variants = product.variants ?? [];

  const manyPlaces = workspace.warehouses.length > 1;
  const placeName = (id: string | null | undefined) => (manyPlaces ? workspace.warehouses.find((w) => w.id === id)?.name : undefined);
  const lots = useMemo(() => workspace.batches.filter((b) => b.productId === product.id), [workspace.batches, product.id]);

  const invoices = useMemo(
    () =>
      workspace.invoices
        .filter((inv) => inv.status === 'confirmed' && inv.lines.some((l) => l.productId === product.id))
        .sort((a, b) => b.issueDateIso.localeCompare(a.issueDateIso)),
    [workspace.invoices, product.id]
  );
  const moves = useMemo(
    () =>
      workspace.inventoryMovements
        .filter((m) => m.productId === product.id)
        .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')),
    [workspace.inventoryMovements, product.id]
  );
  const invoicePages = usePagedList(invoices, 6, product.id);
  const movePages = usePagedList(moves, 6, product.id);

  const byId = (ids: string[] | undefined) =>
    (ids ?? []).map((id) => workspace.products.find((p) => p.id === id)).filter((p): p is Product => Boolean(p));
  const alike = [
    ...byId(product.similarProductIds).map((p) => ({ product: p, as: 'مشابه' })),
    ...byId(product.substituteProductIds).map((p) => ({ product: p, as: 'جایگزین' })),
  ];

  const bar = 'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full px-4 text-[13px] font-medium sm:min-h-[38px]';
  const sub = `${QUIET} pb-1 text-[12px] font-semibold`;

  return (
    <div className="space-y-5 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={onBack} className={`${bar} border border-[var(--border-hairline)] bg-[var(--bg-surface)]`}>
          <ArrowRight className="size-4" aria-hidden />
          <span>بازگشت به فهرست کالاها</span>
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <RecordTalkButton type="product" id={product.id} label={product.name} className={`${bar} border border-[var(--border-hairline)] bg-[var(--bg-surface)]`} />
          <button type="button" onClick={onEdit} className={`${bar} bg-[var(--brand-primary)] font-semibold text-white`}>
            <Edit3 className="size-3.5" aria-hidden />
            <span>ویرایش کالا</span>
          </button>
        </div>
      </div>

      {note}

      <header className="flex items-start gap-4 px-1">
        {product.imageDataUrl && (
          <img src={product.imageDataUrl} alt="" className="size-20 shrink-0 rounded-2xl border border-[var(--border-hairline)] object-cover" />
        )}
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-[26px] font-bold leading-10">{product.name}</h2>
          <p className={`${QUIET} text-[13px] leading-6 tabular-nums`}>{about}</p>
          {product.barcode && <p className={`${QUIET} text-[13px] leading-6 tabular-nums`}>{`بارکد ${toPersianDigits(product.barcode)}`}</p>}
          {isService && <p className={`${QUIET} text-[13px] leading-6`}>خدمت است؛ موجودی ندارد.</p>}
        </div>
      </header>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:items-start">
        <div className="space-y-5">
          {!isService && (
            <Card title="موجودی">
              <p className={`pb-1 text-[26px] font-bold leading-10 ${STOCK_CLASS[stock.tone]}`}>{stock.words}</p>
              <div className="space-y-1">
                <StockFacts product={product} facts={facts} busy={adjusting} onAdjust={onAdjust} roomy />
              </div>
            </Card>
          )}

          <Card title="قیمت‌ها">
            <ul className="divide-y divide-[var(--border-hairline)]">
              {prices.map((price) => {
                const earned = price.rial > 0 ? earns(price.rial) : null;
                return (
                  <li key={price.label} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
                    <span className={QUIET}>{price.label}</span>
                    <span className="font-semibold">{price.rial > 0 ? `${money(price.rial)} تومان` : 'ثبت نشده است'}</span>
                    {earned && (
                      <span className={`basis-full text-end text-[12px] leading-5 ${earned.loss ? 'text-[var(--status-danger)]' : 'text-[var(--status-success)]'}`}>
                        {earned.words}
                      </span>
                    )}
                  </li>
                );
              })}
              {seesCost && !isService && product.costPriceRial > 0 && (
                <li className="flex items-baseline justify-between gap-x-3 py-1.5">
                  <span className={QUIET}>بهای خرید</span>
                  <span>{`${money(product.costPriceRial)} تومان`}</span>
                </li>
              )}
            </ul>
            {seesCost && !isService && product.costPriceRial <= 0 && (
              <p className="pt-1 text-[var(--status-warning)]">بهای خرید ثبت نشده است؛ سود این کالا حساب نمی‌شود.</p>
            )}
          </Card>

          {!isService && hasTradeFacts(facts) && (
            <Card title="خرید و فروش">
              <div className="space-y-0.5">
                <TradeFacts product={product} facts={facts} today={today}>
                  {sums && sums.totalSoldQty > 0 && (
                    <div className={LINE}>
                      <span className={`${QUIET} shrink-0`}>فروش تا امروز</span>
                      <span className="text-end">{`${qty(sums.totalSoldQty)}، ${money(sums.totalSoldRevenueRial)} تومان`}</span>
                    </div>
                  )}
                </TradeFacts>
              </div>
            </Card>
          )}

          {kept.length > 0 && (
            <Card title="واحد و نگهداری">
              <ul className="divide-y divide-[var(--border-hairline)]">
                {kept.map((pair) => <Pair key={pair.label} label={pair.label} value={pair.value} />)}
              </ul>
            </Card>
          )}

          {(specs.length > 0 || variants.length > 0) && (
            <Card title="مشخصات">
              {specs.length > 0 && (
                <ul className="divide-y divide-[var(--border-hairline)]">
                  {specs.map((spec, i) => <Pair key={i} label={spec.key} value={spec.value} />)}
                </ul>
              )}
              {variants.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-2">
                  {variants.map((v) => (
                    <span key={v.id} className="rounded-full bg-[var(--bg-canvas)] px-3 py-1 text-[12px]">
                      {v.priceRial ? `${v.label} (${money(v.priceRial)} تومان)` : v.label}
                    </span>
                  ))}
                </div>
              )}
            </Card>
          )}
        </div>

        <div className="space-y-5">
          {lots.length > 0 && (
            <Card title="سری ساخت و انقضا">
              <ul className="divide-y divide-[var(--border-hairline)]">
                {lots.map((lot) => {
                  const gone = lot.expiryDateIso < today;
                  const state = LOT_STATE[lot.recallStatus];
                  const place = placeName(lot.warehouseId);
                  return (
                    <li key={lot.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
                      <span>
                        <span className="font-semibold" dir="ltr">{lot.lotNumber}</span>
                        {place && <span className={QUIET}>{`، ${place}`}</span>}
                      </span>
                      <span className={gone ? 'text-[var(--status-danger)]' : QUIET}>
                        {gone ? `تاریخ گذشته، ${fullDate(lot.expiryDateIso)}` : `انقضا ${fullDate(lot.expiryDateIso)}`}
                      </span>
                      <span className="font-semibold">
                        {qty(lot.qtyOnHand)}
                        {state && <span className="ms-2 text-[12px] font-medium text-[var(--status-danger)]">{state}</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          {suppliers}

          <Card title="فاکتورها و گردش انبار">
            {invoices.length === 0 && moves.length === 0 ? (
              <p className={QUIET}>هنوز خرید، فروش یا جابه‌جایی برای این کالا ثبت نشده است.</p>
            ) : (
              <div className="space-y-4">
                {invoices.length > 0 && (
                  <div>
                    <div className={sub}>فاکتورها</div>
                    <ul aria-label="فاکتورهای این کالا" className="divide-y divide-[var(--border-hairline)]">
                      {invoicePages.items.map((inv) => {
                        const line = inv.lines.find((l) => l.productId === product.id);
                        // What was paid for goods is a cost; a person who may not see costs is not shown it here either.
                        const priced = line && (seesCost || inv.type === 'sale' || inv.type === 'sale_return');
                        return (
                          <li key={inv.id} className="flex items-center justify-between gap-3 py-2">
                            <div className="min-w-0">
                              <span className="font-semibold">{INVOICE_KIND[inv.type]} {inv.number}</span>
                              <span className={QUIET}>{`، ${inv.partyName}`}</span>
                              <div className={`${QUIET} text-[12px] leading-5`}>{shortDate(inv.issueDateIso, today)}</div>
                            </div>
                            {line && (
                              <div className="shrink-0 text-end">
                                <div className="font-semibold">{`${count(line.qty)} ${line.unit}`}</div>
                                {priced && <div className={`${QUIET} text-[12px] leading-5`}>{`هر ${line.unit} ${money(line.unitPriceRial)} تومان`}</div>}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                    <ListPager paged={invoicePages} />
                  </div>
                )}
                {moves.length > 0 && (
                  <div>
                    <div className={sub}>گردش اخیر انبار</div>
                    <ul aria-label="گردش اخیر" className="space-y-1">
                      {movePages.items.map((m) => <MovementRow key={m.id} movement={m} today={today} place={placeName(m.warehouseId)} note={m.notes?.trim() || undefined} />)}
                    </ul>
                    <ListPager paged={movePages} />
                  </div>
                )}
              </div>
            )}
          </Card>

          {alike.length > 0 && (
            <Card title="کالاهای مشابه و جایگزین">
              <ul className="divide-y divide-[var(--border-hairline)]">
                {alike.map(({ product: other, as }) => {
                  const has = stockWords(other);
                  return (
                    <li key={`${as}:${other.id}`}>
                      <button
                        type="button"
                        onClick={() => onOpenProduct(other.id)}
                        className="flex min-h-11 w-full cursor-pointer flex-wrap items-baseline justify-between gap-x-3 py-1.5 text-start"
                      >
                        <span>
                          <span className="font-semibold">{other.name}</span>
                          <span className={`${QUIET} ms-2 text-[12px]`}>{as}</span>
                        </span>
                        <span className="flex items-baseline gap-3">
                          <span className={STOCK_CLASS[has.tone]}>{has.words}</span>
                          <span className={QUIET}>{other.unitPriceRial > 0 ? `${money(other.unitPriceRial)} تومان` : 'بی‌قیمت'}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
