import { useMemo, type ReactNode } from 'react';
import { todayIsoDate } from '../../engine/jalali.ts';
import { formatToman } from '../../engine/money.ts';
import { formatNumberFa } from '../../engine/persian.ts';
import type { InventoryMovement, Product } from '../../engine/types.ts';
import {
  daysOfStockLeft,
  groupOf,
  lastPurchaseOf,
  movementWords,
  soldLately,
  stockLastsWords,
  stockWords,
  whereItIs,
  type StockTone,
} from '../../lib/goodsList.ts';
import { dayLabel, shortDate } from '../../lib/invoiceList.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';

/**
 * What the sheet beside the list and the page of one product both say about it, in the same words: how many there
 * are and where, who it was last bought from, what it sold.
 */

export const money = (rial: number) => formatToman(rial, { withUnit: false });
export const count = (n: number) => formatNumberFa(n);

export const STOCK_CLASS: Record<StockTone, string> = {
  ok: '',
  low: 'text-[var(--status-warning)]',
  out: 'text-[var(--status-danger)]',
  none: 'text-[var(--text-secondary)] font-normal',
};

export const LINE = 'flex items-baseline justify-between gap-3';
export const QUIET = 'text-[var(--text-secondary)]';

export function useProductFacts(product: Product, workspace: WorkspaceSnapshot, today: string) {
  // Both fail closed: a person is told costs, or what the whole business sold, only when the server says they may see it.
  const seesCost = workspace.authContext?.scopes.costPriceAllowed === true;
  const seesAllSales = workspace.authContext?.scopes.customerScope === 'all';
  const where = useMemo(
    () => whereItIs(product, workspace.warehouses, workspace.warehouseStock, workspace.stockClaims),
    [product, workspace.warehouses, workspace.warehouseStock, workspace.stockClaims]
  );
  // The warehouses are named when there is more than one, or when this person sees one of several; not when there is
  // nothing anywhere, which the stock itself already says.
  const placesNamed =
    (where.places.length > 1 || (where.places.length === 1 && Boolean(workspace.warehouseStock))) &&
    (where.elsewhere > 0 || where.places.some((place) => place.qty > 0));
  const bought = useMemo(() => lastPurchaseOf(product.id, workspace.invoices), [product.id, workspace.invoices]);
  const sold = useMemo(
    () => (seesAllSales ? soldLately(product.id, workspace.invoices, today) : 0),
    [seesAllSales, product.id, workspace.invoices, today]
  );
  const lasts = daysOfStockLeft(where.total, sold);
  const supplier = (workspace.productSuppliers ?? []).find((link) => link.productId === product.id && link.isPrimary);
  const reorderAt = product.reorderPoint ?? product.minStockThreshold;
  const about = [product.sku, product.brand, groupOf(product)].filter(Boolean).join('، ');
  return { seesCost, seesAllSales, where, placesNamed, bought, sold, lasts, supplier, reorderAt, about, stock: stockWords(product) };
}
export type ProductFacts = ReturnType<typeof useProductFacts>;

const ROUND = 'cursor-pointer rounded-full border border-[var(--border-control)] text-[15px] font-semibold text-[var(--text-primary)] disabled:opacity-40';

/** Everything under the number itself: each warehouse, what is held back, what is on the way, and the one-unit correction. */
export function StockFacts({
  product, facts, busy, onAdjust, roomy = false,
}: {
  product: Product;
  facts: ProductFacts;
  busy: boolean;
  onAdjust: (direction: 'in' | 'out') => void;
  /** Bigger buttons, for the page, which is also what a phone shows. */
  roomy?: boolean;
}) {
  const { where, placesNamed, reorderAt, stock } = facts;
  const qty = (n: number) => `${count(n)} ${product.unit}`;
  const round = `${ROUND} ${roomy ? 'size-11' : 'size-9'}`;
  return (
    <>
      {stock.tone === 'low' && <p className="text-[var(--status-warning)]">به نقطهٔ سفارش رسیده است.</p>}
      {placesNamed && (
        <ul aria-label="موجودی هر انبار" className="space-y-0.5">
          {where.places.map((place) => (
            <li key={place.id} className={LINE}>
              <span>{place.name}</span>
              <span className={place.qty > 0 ? 'font-semibold' : QUIET}>{qty(place.qty)}</span>
            </li>
          ))}
        </ul>
      )}
      {where.elsewhere > 0 && <p className={QUIET}>{`${qty(where.elsewhere)} در انبارهای دیگر است.`}</p>}
      {where.held > 0 && <p className={QUIET}>{`${qty(where.held)} برای سفارش‌ها کنار گذاشته شده و ${qty(where.free)} آزاد است.`}</p>}
      {where.onTheWay > 0 && <p className={QUIET}>{`${qty(where.onTheWay)} در راه است.`}</p>}
      <div className={`${LINE} ${QUIET} items-center pt-1`}>
        <span>{reorderAt > 0 ? `نقطهٔ سفارش: ${qty(reorderAt)}` : 'نقطهٔ سفارش ندارد'}</span>
        <span className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label={`کاهش موجودی ${product.name}`}
            title="یک واحد کم شود"
            disabled={busy || product.stockQty <= 0}
            onClick={() => onAdjust('out')}
            className={round}
          >
            −
          </button>
          <button
            type="button"
            aria-label={`افزایش موجودی ${product.name}`}
            title="یک واحد زیاد شود"
            disabled={busy}
            onClick={() => onAdjust('in')}
            className={round}
          >
            +
          </button>
        </span>
      </div>
    </>
  );
}

/** Whether there is anything to say about buying and selling this product to this person. */
export const hasTradeFacts = (facts: ProductFacts) => Boolean(facts.bought || facts.seesAllSales || facts.supplier);

/** Who it was last bought from, who supplies it, and what it sold in a month; `children` come before the closing sentence. */
export function TradeFacts({ product, facts, today, children }: { product: Product; facts: ProductFacts; today: string; children?: ReactNode }) {
  const { bought, supplier, seesCost, seesAllSales, sold, lasts } = facts;
  return (
    <>
      {bought && (
        <div className={LINE}>
          <span className={`${QUIET} shrink-0`}>آخرین خرید</span>
          <span className="text-end">
            {`${shortDate(bought.dateIso, today)} از ${bought.partyName}${seesCost ? '، ' : ''}`}
            {seesCost && <span className="whitespace-nowrap">{`هر ${bought.unit} ${money(bought.unitPriceRial)} تومان`}</span>}
          </span>
        </div>
      )}
      {supplier && (!bought || bought.partyName !== supplier.supplierName) && (
        <div className={LINE}>
          <span className={`${QUIET} shrink-0`}>تأمین‌کنندهٔ اصلی</span>
          <span className="text-end">{supplier.supplierName}</span>
        </div>
      )}
      {seesAllSales && (
        <div className={LINE}>
          <span className={QUIET}>فروش ۳۰ روز گذشته</span>
          <span>{sold > 0 ? `${count(sold)} ${product.unit}` : 'نداشته است'}</span>
        </div>
      )}
      {children}
      {lasts !== null && <p className={QUIET}>{stockLastsWords(lasts)}</p>}
    </>
  );
}

/**
 * One movement of stock as a person would say it: what happened, where when that is worth saying, which day, what was
 * written for it (the paper it came from, or the reason someone gave), and how many.
 */
export function MovementRow({ movement, today, place, note }: { movement: InventoryMovement; today: string; place?: string; note?: string }) {
  const when = movement.createdAt ? dayLabel(todayIsoDate(new Date(movement.createdAt)), today) : '';
  const after = [place, when].filter(Boolean).join('، ');
  return (
    <li className={LINE}>
      <span>
        {movementWords(movement)}
        <span className={QUIET}>{after ? `، ${after}` : ''}</span>
        {note && (
          <>
            <span className={QUIET}>، </span>
            <span className={QUIET}>{note}</span>
          </>
        )}
      </span>
      <span className={`font-semibold ${movement.qtyDelta >= 0 ? 'text-[var(--status-success)]' : 'text-[var(--status-danger)]'}`} dir="ltr">
        {`${movement.qtyDelta >= 0 ? '+' : '−'}${count(Math.abs(movement.qtyDelta))}`}
      </span>
    </li>
  );
}
