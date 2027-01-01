import { useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { todayIsoDate } from '../../engine/jalali.ts';
import { formatToman } from '../../engine/money.ts';
import { formatNumberFa, toPersianDigits } from '../../engine/persian.ts';
import type { Product } from '../../engine/types.ts';
import {
  daysOfStockLeft,
  findGoods,
  goodsCounts,
  goodsIndexOf,
  groupOf,
  groupsOf,
  inGoodsFilter,
  lastPurchaseOf,
  layOutByGroup,
  movementWords,
  soldLately,
  stockWords,
  whereItIs,
  type GoodsFilter,
  type StockTone,
} from '../../lib/goodsList.ts';
import { dayLabel, shortDate } from '../../lib/invoiceList.ts';
import { marginOf, percentFa } from '../../lib/productDraft.ts';
import { useMediaQuery } from '../../lib/useMediaQuery.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';

/** How many goods are drawn before a person asks for more. */
const STEP = 40;
/** How many movements the sheet shows; the rest are on the page of the product. */
const MOVES_SHOWN = 4;
export const ALL_GROUPS = 'همه';

const money = (rial: number) => formatToman(rial, { withUnit: false });
const count = (n: number) => formatNumberFa(n);

const STOCK_CLASS: Record<StockTone, string> = {
  ok: '',
  low: 'text-[var(--status-warning)]',
  out: 'text-[var(--status-danger)]',
  none: 'text-[var(--text-secondary)] font-normal',
};

/** What the desk remembers while the whole page of one product is open over it. */
export interface GoodsDeskState {
  typed: string;
  filter: GoodsFilter;
  group: string;
  shown: number;
  chosenId?: string;
}
export const GOODS_DESK_START: GoodsDeskState = { typed: '', filter: 'all', group: ALL_GROUPS, shown: STEP };

interface GoodsDeskProps {
  workspace: WorkspaceSnapshot;
  /** What was typed in the search of the whole app; the list has a field of its own as well. */
  searchQuery: string;
  state: GoodsDeskState;
  onState: (next: GoodsDeskState) => void;
  /** Opens everything about a product: its suppliers, its lots, every invoice and movement. */
  onOpenProduct: (id: string) => void;
  onEditProduct: (product: Product) => void;
  onAdjust: (product: Product, direction: 'in' | 'out') => void;
  adjusting: (productId: string) => boolean;
  onOrderDrafts: () => void;
  ordering: boolean;
  /** What the server refused, said beside what was pressed. */
  note?: ReactNode;
}

/**
 * The goods of a business as a desk: the list on one side, found by a word and cut down to what has run low or has no
 * price; the sheet of the chosen product on the other, which answers how many there are and where. On a narrow screen
 * there is only the list, and a row opens the page of the product.
 */
export function GoodsDesk({
  workspace, searchQuery, state, onState, onOpenProduct, onEditProduct, onAdjust, adjusting, onOrderDrafts, ordering, note,
}: GoodsDeskProps) {
  const wide = useMediaQuery('(min-width: 1180px)');
  const today = todayIsoDate();
  const listRef = useRef<HTMLDivElement>(null);
  const seesCost = workspace.authContext?.scopes.costPriceAllowed === true;
  const products = workspace.products;

  const index = useMemo(() => goodsIndexOf(products), [products]);
  const counts = useMemo(() => goodsCounts(products), [products]);
  const groups = useMemo(() => groupsOf(products), [products]);
  const searching = state.typed.trim() !== '' || searchQuery.trim() !== '';
  const found = useMemo(() => {
    const own = state.typed.trim() !== '';
    const alsoIn = own && searchQuery.trim() !== '' ? new Set(findGoods(index, searchQuery).map((p) => p.id)) : null;
    return findGoods(index, own ? state.typed : searchQuery).filter(
      (p) => (!alsoIn || alsoIn.has(p.id)) && inGoodsFilter(p, state.filter) && (state.group === ALL_GROUPS || groupOf(p) === state.group)
    );
  }, [index, state.typed, state.filter, state.group, searchQuery]);
  // What was searched is one list, the best answer first; otherwise goods stand under their group.
  const sections = useMemo(() => (searching ? [{ name: '', products: found }] : layOutByGroup(found)), [searching, found]);
  const ordered = useMemo(() => sections.flatMap((s) => s.products), [sections]);
  const visible = useMemo(() => new Set(ordered.slice(0, state.shown).map((p) => p.id)), [ordered, state.shown]);
  const rest = ordered.length - Math.min(state.shown, ordered.length);
  const chosen = wide ? (ordered.find((p) => p.id === state.chosenId && visible.has(p.id)) ?? ordered[0]) : undefined;
  const narrowed = searching || state.filter !== 'all' || state.group !== ALL_GROUPS;
  const ordersFromHere = state.filter === 'low' && !searching && state.group === ALL_GROUPS;

  // A new word, filter or group starts again from the top of the list.
  const narrow = (change: Partial<GoodsDeskState>) => onState({ ...state, ...change, shown: STEP });
  const choose = (product: Product) => (wide ? onState({ ...state, chosenId: product.id }) : onOpenProduct(product.id));
  const walk = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-open]') ?? [])];
    const next = buttons[buttons.indexOf(event.currentTarget) + (event.key === 'ArrowDown' ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    next.focus();
    if (wide && next.dataset.open) onState({ ...state, chosenId: next.dataset.open });
  };

  const chips: Array<{ id: GoodsFilter; label: string }> = [
    { id: 'all', label: 'همه' },
    { id: 'low', label: 'کم‌موجود' },
    { id: 'out', label: 'تمام‌شده' },
    ...(counts.noprice > 0 || state.filter === 'noprice' ? [{ id: 'noprice' as const, label: 'بی‌قیمت' }] : []),
    ...(seesCost && (counts.nocost > 0 || state.filter === 'nocost') ? [{ id: 'nocost' as const, label: 'بی بهای خرید' }] : []),
  ];

  const row = (product: Product) => {
    const stock = stockWords(product);
    const isChosen = chosen?.id === product.id;
    // The group is in the heading above, unless the list was searched and has none.
    const about = [product.sku, product.brand, searching ? groupOf(product) : null].filter(Boolean).join('، ');
    return (
      <div
        key={product.id}
        data-goods-row
        aria-current={isChosen ? 'true' : undefined}
        onClick={() => choose(product)}
        className={`flex cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors ${
          isChosen ? 'bg-[var(--brand-primary-soft)]' : 'hover:bg-[var(--bg-surface-muted)]'
        }`}
      >
        {product.imageDataUrl && <img src={product.imageDataUrl} alt="" className="size-10 shrink-0 rounded-xl object-cover" />}
        <div className="min-w-0 flex-1">
          <button
            type="button"
            data-open={product.id}
            onClick={(event) => {
              event.stopPropagation();
              choose(product);
            }}
            onKeyDown={walk}
            className="block max-w-full cursor-pointer truncate text-start text-[14px] font-semibold"
          >
            {product.name}
          </button>
          <div className="truncate text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">{about}</div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-x-5 tabular-nums sm:flex-row-reverse sm:items-baseline">
          <div className={`flex items-baseline justify-end gap-1.5 text-[14px] font-bold sm:w-28 ${STOCK_CLASS[stock.tone]}`}>
            {stock.tone === 'low' && (
              <span className="rounded-full bg-[var(--status-warning)]/12 px-2 py-0.5 text-[12px] font-medium">کم</span>
            )}
            <span>{stock.words}</span>
          </div>
          <div className="text-[12px] text-[var(--text-secondary)] sm:w-32 sm:text-end sm:text-[13px]">
            {product.unitPriceRial > 0 ? `${money(product.unitPriceRial)} تومان` : 'بی‌قیمت'}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1 basis-64">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-tertiary)]" aria-hidden />
          <input
            type="search"
            aria-label="جست‌وجو در کالاها"
            placeholder="نام کالا، کد، بارکد یا برند"
            value={state.typed}
            onChange={(e) => narrow({ typed: e.target.value })}
            className="min-h-11 w-full rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] ps-10 pe-4 text-[14px] outline-none focus:border-[var(--brand-primary)]"
          />
        </label>
        {/* One row that slides sideways on a phone: the group first, then what to cut the list down to. */}
        <div className="flex max-w-full items-center gap-1.5 overflow-x-auto py-0.5">
          {groups.length > 1 && (
            <select
              aria-label="دسته‌بندی کالا"
              value={state.group}
              onChange={(e) => narrow({ group: e.target.value })}
              className="min-h-11 max-w-[14rem] shrink-0 cursor-pointer rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium sm:min-h-9"
            >
              <option value={ALL_GROUPS}>همهٔ دسته‌ها</option>
              {groups.map((g) => (
                <option key={g.name} value={g.name}>{`${g.name} (${count(g.count)})`}</option>
              ))}
            </select>
          )}
          <div role="group" aria-label="صافی کالاها" className="flex items-center gap-1.5">
            {chips.map((c) => {
              const n = c.id === 'all' ? 0 : counts[c.id];
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={state.filter === c.id}
                  onClick={() => narrow({ filter: c.id })}
                  className={`min-h-11 cursor-pointer whitespace-nowrap rounded-full border px-3.5 text-[13px] font-medium sm:min-h-9 ${
                    state.filter === c.id
                      ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white'
                      : (c.id === 'out' || c.id === 'low') && n > 0
                        ? `border-[var(--border-hairline)] bg-[var(--bg-surface)] ${c.id === 'out' ? 'text-[var(--status-danger)]' : 'text-[var(--status-warning)]'}`
                        : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                  }`}
                >
                  {n > 0 ? `${c.label} (${count(n)})` : c.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {narrowed && found.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 px-1 text-[13px] text-[var(--text-secondary)]">
          <p role="status" className="tabular-nums">
            {ordersFromHere ? `${count(found.length)} کالا به نقطهٔ سفارش رسیده است.` : `${count(found.length)} کالا`}
          </p>
          {/* What ran low is looked at first; the order drafts are made from that list. */}
          {ordersFromHere && (
            <button
              type="button"
              disabled={ordering}
              onClick={onOrderDrafts}
              className="min-h-11 cursor-pointer rounded-full px-3 text-[13px] font-semibold text-[var(--brand-primary)] disabled:opacity-50 sm:min-h-9"
            >
              {ordering ? 'در حال ساخت…' : 'ساخت پیش‌نویس سفارش خرید'}
            </button>
          )}
        </div>
      )}
      {note}

      <div className={wide ? 'grid grid-cols-[minmax(0,1fr)_360px] items-start gap-4' : ''}>
        <div ref={listRef} className="soft-card space-y-3 p-2">
          {found.length === 0 ? (
            <div className="space-y-3 p-8 text-center text-[14px] text-[var(--text-secondary)]">
              <p>{products.length === 0 ? 'هنوز کالایی ثبت نشده است.' : 'کالایی با این نشانه پیدا نشد.'}</p>
              {products.length > 0 && (state.filter !== 'all' || state.typed !== '' || state.group !== ALL_GROUPS) && (
                <button
                  type="button"
                  onClick={() => onState({ ...GOODS_DESK_START, chosenId: state.chosenId })}
                  className="min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-5 text-[13px] font-medium text-[var(--text-primary)]"
                >
                  نشان دادن همهٔ کالاها
                </button>
              )}
            </div>
          ) : (
            sections.map((section) => {
              const sectionRows = section.products.filter((p) => visible.has(p.id));
              if (sectionRows.length === 0) return null;
              return (
                <section key={section.name}>
                  {section.name && (
                    <h2 className="flex items-baseline justify-between gap-3 px-3 pb-1 pt-2 text-[12px] text-[var(--text-secondary)]">
                      <span className="text-[13px] font-bold text-[var(--text-primary)]">{section.name}</span>
                      <span className="tabular-nums">{`${count(section.products.length)} کالا`}</span>
                    </h2>
                  )}
                  <div className="space-y-0.5">{sectionRows.map(row)}</div>
                </section>
              );
            })
          )}
          {rest > 0 && (
            <div className="flex justify-center pb-2">
              <button
                type="button"
                onClick={() => onState({ ...state, shown: state.shown + STEP })}
                className="min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-5 text-[13px] font-medium"
              >
                {`${count(Math.min(STEP, rest))} کالای دیگر`}
              </button>
            </div>
          )}
        </div>

        {wide && chosen && (
          <section role="region" aria-label="برگهٔ کالا" className="sticky top-24 max-h-[calc(100vh-13rem)] space-y-3 overflow-y-auto rounded-3xl bg-[var(--bg-surface-muted)] p-3">
            <ChosenProduct
              product={chosen}
              workspace={workspace}
              today={today}
              seesCost={seesCost}
              onEdit={() => onEditProduct(chosen)}
              onOpen={() => onOpenProduct(chosen.id)}
              onAdjust={(direction) => onAdjust(chosen, direction)}
              busy={adjusting(chosen.id)}
            />
          </section>
        )}
      </div>
    </div>
  );
}

const CARD = 'rounded-2xl bg-[var(--bg-surface-solid)] px-4 py-3 text-[13px] leading-6';
const LINE = 'flex items-baseline justify-between gap-3';
const QUIET = 'text-[var(--text-secondary)]';

function ChosenProduct({
  product, workspace, today, seesCost, onEdit, onOpen, onAdjust, busy,
}: {
  product: Product;
  workspace: WorkspaceSnapshot;
  today: string;
  seesCost: boolean;
  onEdit: () => void;
  onOpen: () => void;
  onAdjust: (direction: 'in' | 'out') => void;
  busy: boolean;
}) {
  const isService = product.kind === 'service';
  const stock = stockWords(product);
  const unit = product.unit;
  const qty = (n: number) => `${count(n)} ${unit}`;
  const where = useMemo(
    () => whereItIs(product, workspace.warehouses, workspace.warehouseStock, workspace.stockClaims),
    [product, workspace.warehouses, workspace.warehouseStock, workspace.stockClaims]
  );
  // The warehouses are named when there is more than one, or when this person sees one of several; not when there is
  // nothing anywhere, which the line above already says.
  const placesNamed =
    (where.places.length > 1 || (where.places.length === 1 && Boolean(workspace.warehouseStock))) &&
    (where.elsewhere > 0 || where.places.some((place) => place.qty > 0));
  const margin = seesCost ? marginOf(product.unitPriceRial, product.costPriceRial) : null;
  const bought = useMemo(() => lastPurchaseOf(product.id, workspace.invoices), [product.id, workspace.invoices]);
  // Only a person who sees every sale can be told what sold, or that nothing did.
  const seesAllSales = workspace.authContext?.scopes.customerScope === 'all';
  const sold = useMemo(() => (seesAllSales ? soldLately(product.id, workspace.invoices, today) : 0), [seesAllSales, product.id, workspace.invoices, today]);
  const lasts = daysOfStockLeft(where.total, sold);
  const moves = useMemo(
    () =>
      workspace.inventoryMovements
        .filter((m) => m.productId === product.id)
        .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
        .slice(0, MOVES_SHOWN),
    [workspace.inventoryMovements, product.id]
  );
  const supplier = (workspace.productSuppliers ?? []).find((link) => link.productId === product.id && link.isPrimary);
  const reorderAt = product.reorderPoint ?? product.minStockThreshold;
  const about = [product.sku, product.brand, groupOf(product)].filter(Boolean).join('، ');
  const button = 'min-h-10 flex-1 cursor-pointer rounded-full border border-[var(--border-control)] px-4 text-[13px] font-medium';

  return (
    <>
      <div className={`${CARD} space-y-2`}>
        <div className="flex items-start gap-3">
          {product.imageDataUrl && <img src={product.imageDataUrl} alt="" className="size-14 shrink-0 rounded-2xl object-cover" />}
          <div className="min-w-0">
            <h3 className="text-[16px] font-bold leading-7">{product.name}</h3>
            <p className={`${QUIET} text-[12px] leading-5 tabular-nums`}>{about}</p>
            {product.barcode && <p className={`${QUIET} text-[12px] leading-5 tabular-nums`}>{`بارکد ${toPersianDigits(product.barcode)}`}</p>}
          </div>
        </div>
        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onEdit} className={button}>ویرایش</button>
          <button type="button" onClick={onOpen} className={button}>همهٔ جزئیات</button>
        </div>
      </div>

      {!isService && (
        <div className={`${CARD} space-y-1 tabular-nums`}>
          <div className={LINE}>
            <span className={QUIET}>موجودی</span>
            <span className={`text-[20px] font-bold leading-8 ${STOCK_CLASS[stock.tone]}`}>{stock.words}</span>
          </div>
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
          <div className={`${LINE} ${QUIET} pt-1`}>
            <span>{reorderAt > 0 ? `نقطهٔ سفارش: ${qty(reorderAt)}` : 'نقطهٔ سفارش ندارد'}</span>
            <span className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label={`کاهش موجودی ${product.name}`}
                title="یک واحد کم شود"
                disabled={busy || product.stockQty <= 0}
                onClick={() => onAdjust('out')}
                className="size-9 cursor-pointer rounded-full border border-[var(--border-control)] text-[15px] font-semibold text-[var(--text-primary)] disabled:opacity-40"
              >
                −
              </button>
              <button
                type="button"
                aria-label={`افزایش موجودی ${product.name}`}
                title="یک واحد زیاد شود"
                disabled={busy}
                onClick={() => onAdjust('in')}
                className="size-9 cursor-pointer rounded-full border border-[var(--border-control)] text-[15px] font-semibold text-[var(--text-primary)] disabled:opacity-40"
              >
                +
              </button>
            </span>
          </div>
        </div>
      )}

      <div className={`${CARD} space-y-0.5 tabular-nums`}>
        <div className={LINE}>
          <span className={QUIET}>قیمت فروش</span>
          <span className="font-semibold">{product.unitPriceRial > 0 ? `${money(product.unitPriceRial)} تومان` : 'ثبت نشده است'}</span>
        </div>
        {Boolean(product.wholesalePriceRial) && (
          <div className={LINE}>
            <span className={QUIET}>قیمت عمده</span>
            <span>{`${money(product.wholesalePriceRial ?? 0)} تومان`}</span>
          </div>
        )}
        {seesCost && !isService && (
          product.costPriceRial > 0 ? (
            <div className={LINE}>
              <span className={QUIET}>بهای خرید</span>
              <span>{`${money(product.costPriceRial)} تومان`}</span>
            </div>
          ) : (
            <p className="text-[var(--status-warning)]">بهای خرید ثبت نشده است؛ سود این کالا حساب نمی‌شود.</p>
          )
        )}
        {margin && (
          <div className={LINE}>
            <span className={QUIET}>{`سود هر ${unit}`}</span>
            <span className={margin.perUnitRial < 0 ? 'font-semibold text-[var(--status-danger)]' : 'font-semibold text-[var(--status-success)]'}>
              {`${money(margin.perUnitRial)} تومان (${percentFa(margin.percent)})`}
            </span>
          </div>
        )}
      </div>

      {!isService && (bought || seesAllSales || supplier) && (
        <div className={`${CARD} space-y-0.5 tabular-nums`}>
          {bought && (
            <div className={LINE}>
              <span className={`${QUIET} shrink-0`}>آخرین خرید</span>
              <span className="text-end">
                {`${shortDate(bought.dateIso, today)} از ${bought.partyName}${seesCost ? `، هر ${bought.unit} ${money(bought.unitPriceRial)} تومان` : ''}`}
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
              <span>{sold > 0 ? qty(sold) : 'نداشته است'}</span>
            </div>
          )}
          {lasts !== null && <p className={QUIET}>{`با همین فروش، موجودی حدود ${count(lasts)} روز دیگر می‌ماند.`}</p>}
        </div>
      )}

      {moves.length > 0 && (
        <div className={`${CARD} tabular-nums`}>
          <div className={`${QUIET} pb-0.5`}>گردش اخیر</div>
          <ul aria-label="گردش اخیر" className="space-y-0.5">
            {moves.map((m) => (
              <li key={m.id} className={LINE}>
                <span>
                  {movementWords(m)}
                  <span className={QUIET}>{m.createdAt ? `، ${dayLabel(todayIsoDate(new Date(m.createdAt)), today)}` : ''}</span>
                </span>
                <span className={`font-semibold ${m.qtyDelta >= 0 ? 'text-[var(--status-success)]' : 'text-[var(--status-danger)]'}`} dir="ltr">
                  {`${m.qtyDelta >= 0 ? '+' : '−'}${count(Math.abs(m.qtyDelta))}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
