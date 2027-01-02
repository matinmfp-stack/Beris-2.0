import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Search, X } from 'lucide-react';
import { computeWarehouseStockMap } from '../../engine/inventory.ts';
import type { HeldStockCount, Product } from '../../engine/types.ts';
import { ApiTimeoutError, mutateApiJson } from '../../lib/apiClient.ts';
import { findGoods, goodsIndexOf, groupOf, groupsOf, layOutByGroup } from '../../lib/goodsList.ts';
import { ageWords } from '../../lib/invoiceCopies.ts';
import {
  countKey,
  countStore,
  countSummary,
  countable,
  differencesOf,
  inCountFilter,
  readCount,
  rowWords,
  sheetFromHeld,
  type CountFilter,
  type CountSheet,
  type CountSummary,
  type CountTone,
  type KeptCount,
} from '../../lib/stockCount.ts';
import { useMediaQuery } from '../../lib/useMediaQuery.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { useFormDialog } from '../os/useFormDialog.tsx';
import { HeldCounts } from './HeldCounts.tsx';
import { count, money } from './productFacts.tsx';

/** How many goods are drawn before a person asks for more. */
const STEP = 40;
const ALL_GROUPS = 'همه';
const FILTERS: Array<{ id: CountFilter; label: string }> = [
  { id: 'all', label: 'همه' },
  { id: 'left', label: 'شمرده‌نشده' },
  { id: 'done', label: 'شمرده‌شده' },
  { id: 'differs', label: 'مغایرت' },
];
const TONE: Record<CountTone, string> = {
  none: 'text-[var(--text-secondary)]',
  same: 'text-[var(--status-success)]',
  short: 'text-[var(--status-danger)]',
  over: 'text-[var(--status-warning)]',
  wrong: 'text-[var(--status-danger)]',
};

interface StockCountProps {
  workspace: WorkspaceSnapshot;
  token: string;
  /** The count is in the books: the page is told what to say and brings the new stock. */
  onPosted: (message: string) => Promise<void> | void;
  /** Where a count in progress is kept; the browser's own store when left out. */
  storage?: Storage;
}

interface Working {
  rows: CountSheet;
  notes: string;
}

/** «۱۲ از ۵۰۴ کالا شمرده شد، ۳ مغایرت»: where the count stands, in one line. */
function standing(sum: CountSummary): string {
  const differs = sum.short + sum.over;
  const parts = [`${count(sum.counted)} از ${count(sum.total)} کالا شمرده شد`];
  if (sum.wrong > 0) parts.push(`عدد ${count(sum.wrong)} ردیف درست نیست`);
  else if (sum.counted > 0) parts.push(differs > 0 ? `${count(differs)} مغایرت` : 'بی مغایرت');
  return parts.join('، ');
}

/**
 * A stock count as a desk: the goods of one warehouse under their groups, a figure beside each, and what the count
 * adds up to on the other side. A row is counted by typing what was found or by one press when the program is right.
 * The count is kept on this device from its first row, and nothing reaches the books before the person has read what
 * will change and confirmed it.
 */
export function StockCount({ workspace, token, onPosted, storage }: StockCountProps) {
  const wide = useMediaQuery('(min-width: 1180px)');
  const who = workspace.authContext;
  const seesCost = who?.scopes.costPriceAllowed === true;
  const businessId = who?.businessId ?? workspace.business?.id;
  const userId = who?.userId;
  const store = useMemo(() => countStore({ businessId, userId }, storage), [businessId, userId, storage]);

  const warehouses = workspace.warehouses;
  const [chosenWarehouse, setChosenWarehouse] = useState('');
  const warehouseId = warehouses.some((w) => w.id === chosenWarehouse)
    ? chosenWarehouse
    : (warehouses.find((w) => w.isDefault)?.id ?? warehouses[0]?.id ?? '');
  const warehouseName = warehouses.find((w) => w.id === warehouseId)?.name ?? '';

  // What this device kept of each warehouse, read once; what is typed since lives beside it.
  const keptAtOpen = useRef<Record<string, KeptCount | null>>({});
  const keptOf = (id: string): KeptCount | null => {
    if (!(id in keptAtOpen.current)) keptAtOpen.current[id] = store?.read(id) ?? null;
    return keptAtOpen.current[id];
  };
  const [typedCounts, setTypedCounts] = useState<Record<string, Working>>({});
  const working: Working = typedCounts[warehouseId] ?? { rows: keptOf(warehouseId)?.rows ?? {}, notes: keptOf(warehouseId)?.notes ?? '' };
  const [notKept, setNotKept] = useState(false);
  /** The name one count carries when this device keeps nothing: the same for every posting of it. */
  const sessionIds = useRef<Record<string, string>>({});

  const keep = (next: Working, id = warehouseId) => {
    setTypedCounts((was) => ({ ...was, [id]: next }));
    if (store) setNotKept(!store.write(id, next));
  };

  const stockMap = useMemo(
    () => computeWarehouseStockMap(workspace.products, warehouses, workspace.warehouseStock),
    [workspace.products, warehouses, workspace.warehouseStock]
  );
  const systemQtyOf = (product: Product) => stockMap[product.id]?.[warehouseId] ?? 0;

  const products = useMemo(() => countable(workspace.products), [workspace.products]);
  const index = useMemo(() => goodsIndexOf(products), [products]);
  const groups = useMemo(() => groupsOf(products), [products]);

  const [typed, setTyped] = useState('');
  const [filter, setFilter] = useState<CountFilter>('all');
  const [group, setGroup] = useState(ALL_GROUPS);
  const [shown, setShown] = useState(STEP);
  /** Rows written since the list was last cut down: a row does not leave the list under the hand that counts it. */
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const narrow = (change: () => void) => {
    change();
    setShown(STEP);
    setTouched(new Set());
  };

  const found = useMemo(
    () =>
      findGoods(index, typed).filter(
        (p) => (group === ALL_GROUPS || groupOf(p) === group) && (touched.has(p.id) || inCountFilter(working.rows[p.id], filter))
      ),
    [index, typed, group, filter, touched, working.rows]
  );
  const sections = useMemo(() => (typed.trim() ? [{ name: '', products: found }] : layOutByGroup(found)), [typed, found]);
  const visible = useMemo(() => new Set(sections.flatMap((s) => s.products).slice(0, shown).map((p) => p.id)), [sections, shown]);
  const rest = found.length - visible.size;

  const summary = useMemo(() => countSummary(products, working.rows), [products, working.rows]);
  const differences = useMemo(() => differencesOf(products, working.rows), [products, working.rows]);
  const differs = summary.short + summary.over;
  const canReview = summary.counted > 0 && summary.wrong === 0;
  const inFilter: Record<CountFilter, number> = { all: 0, left: summary.total - summary.counted, done: summary.counted, differs: differs + summary.wrong };

  const setCount = (product: Product, text: string) => {
    const rows = { ...working.rows };
    // An emptied box means "not counted", which is not the same as zero.
    if (text.trim() === '') delete rows[product.id];
    else rows[product.id] = { text, qty: readCount(text), countedAt: new Date().toISOString(), systemQty: working.rows[product.id]?.systemQty ?? systemQtyOf(product) };
    setTouched((was) => new Set(was).add(product.id));
    keep({ ...working, rows });
  };

  const listRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const boxes = () => Array.from(listRef.current?.querySelectorAll<HTMLInputElement>('input[data-count]') ?? []);
  const walk = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = event.key === 'Enter' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    // Enter here goes on to the next product; it never posts the count.
    event.preventDefault();
    const all = boxes();
    const next = all[all.indexOf(event.currentTarget) + step];
    if (next) {
      next.focus();
      next.select();
    } else if (step > 0 && rest > 0) setShown((n) => n + STEP);
  };

  const [reviewing, setReviewing] = useState(false);
  const [askDrop, setAskDrop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const forget = () => {
    keptAtOpen.current[warehouseId] = null;
    delete sessionIds.current[warehouseId];
    store?.clear(warehouseId);
    setTypedCounts((was) => ({ ...was, [warehouseId]: { rows: {}, notes: '' } }));
    setTouched(new Set());
    setNotKept(false);
  };

  const post = async () => {
    if (busy || !canReview) return;
    const counts = products
      .filter((p) => working.rows[p.id])
      .map((p) => ({ productId: p.id, countedQty: working.rows[p.id].qty, countedAt: working.rows[p.id].countedAt }));
    const notes = working.notes.trim() || 'انبارگردانی دوره‌ای';
    const body = { warehouseId: warehouseId || undefined, counts, notes };
    const countId = store?.read(warehouseId)?.id ?? (sessionIds.current[warehouseId] ??= `cnt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
    setBusy(true);
    setProblem(null);
    try {
      const answer = await mutateApiJson<{ held?: boolean }>({
        url: '/api/inventory/stocktake',
        method: 'POST',
        token,
        body: { ...body, sentAt: new Date().toISOString() },
        idempotencyKey: countKey(countId, body),
      });
      // Worth more than one person may correct alone: the server kept it for the owner and moved no stock.
      const message = answer?.held
        ? 'شمارش برای تأیید مالک فرستاده شد؛ تا تأیید او موجودی همان می‌ماند.'
        : differs > 0
          ? `شمارش ${count(summary.counted)} کالا ثبت شد و موجودی ${count(differs)} کالا اصلاح شد ✓`
          : `شمارش ${count(summary.counted)} کالا ثبت شد؛ مغایرتی نبود ✓`;
      forget();
      setReviewing(false);
      // The list is empty again and what is said about this count is at the top of the page.
      topRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      await onPosted(message);
    } catch (err) {
      const offline = err instanceof TypeError || err instanceof ApiTimeoutError;
      setProblem(
        offline
          ? store && !notKept
            ? 'جوابی از سرور نیامد. شمارش روی همین دستگاه مانده است؛ وقتی وصل شدید دوباره «ثبت شمارش» را بزنید.'
            : 'جوابی از سرور نیامد. صفحه را نبندید و دوباره «ثبت شمارش» را بزنید.'
          : err instanceof Error && err.message
            ? err.message
            : 'شمارش ثبت نشد. دوباره تلاش کنید.'
      );
    } finally {
      setBusy(false);
    }
  };

  /** A count that waited or came back is on the desk of its warehouse again; what was typed there since stays. */
  const takeBack = (held: HeldStockCount) => {
    const kept = keptOf(held.warehouseId);
    const was: Working = typedCounts[held.warehouseId] ?? { rows: kept?.rows ?? {}, notes: kept?.notes ?? '' };
    keep({ rows: { ...sheetFromHeld(held.rows), ...was.rows }, notes: was.notes || (held.notes === 'انبارگردانی دوره‌ای' ? '' : held.notes) }, held.warehouseId);
    narrow(() => setChosenWarehouse(held.warehouseId));
  };

  const keptBefore = keptOf(warehouseId);
  const keptRows = keptBefore ? Object.keys(keptBefore.rows).length : 0;

  const row = (product: Product) => {
    const mine = working.rows[product.id];
    const said = rowWords(mine, product.unit);
    const systemQty = mine?.systemQty ?? systemQtyOf(product);
    return (
      <div
        key={product.id}
        data-count-row
        // On a phone the name has a line to itself and the figure of the program shares the line of the count.
        className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-2xl px-3 py-2 sm:gap-y-0 ${mine ? 'bg-[var(--bg-surface-muted)]' : ''}`}
      >
        <div className="col-span-2 truncate text-[14px] font-semibold sm:col-span-1">{product.name}</div>
        <div className="row-start-2 text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">{`در برنامه ${count(systemQty)} ${product.unit}`}</div>
        <div className="row-start-2 flex shrink-0 items-center gap-2 sm:col-start-2 sm:row-span-2 sm:row-start-1">
          <div className="flex justify-end sm:min-w-[7.5rem]">
            {mine ? (
              <span className={`flex items-center gap-1 text-[13px] font-medium tabular-nums ${TONE[said.tone]}`}>
                {said.tone === 'same' && <Check className="size-4" aria-hidden />}
                {said.words}
              </span>
            ) : (
              <button
                type="button"
                aria-label={`همین تعداد درست است: ${product.name}`}
                onClick={() => setCount(product, count(systemQty))}
                className="min-h-11 cursor-pointer whitespace-nowrap rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--brand-primary)] sm:min-h-9"
              >
                همین است
              </button>
            )}
          </div>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            data-count
            value={mine?.text ?? ''}
            onChange={(e) => setCount(product, e.target.value)}
            onKeyDown={walk}
            onFocus={(e) => e.currentTarget.select()}
            aria-label={`تعداد شمرده‌شدهٔ ${product.name}`}
            aria-invalid={mine ? mine.qty === null : undefined}
            placeholder="شمرده"
            className="min-h-11 w-20 rounded-2xl border border-[var(--border-control)] bg-[var(--bg-surface)] px-2 text-center text-[15px] font-bold tabular-nums outline-none placeholder:text-[13px] placeholder:font-normal focus:border-[var(--brand-primary)] aria-[invalid=true]:border-[var(--status-danger)] sm:w-24"
          />
        </div>
      </div>
    );
  };

  const reviewButton = (
    <button
      type="button"
      disabled={!canReview}
      onClick={() => {
        setProblem(null);
        setReviewing(true);
      }}
      className="min-h-11 cursor-pointer whitespace-nowrap rounded-full bg-[var(--brand-primary)] px-5 text-[14px] font-bold text-[var(--text-on-brand)] disabled:cursor-not-allowed disabled:opacity-50"
    >
      بازبینی و ثبت شمارش
    </button>
  );
  const dropButton = summary.counted > 0 && (
    <button
      type="button"
      onClick={() => setAskDrop(true)}
      className="min-h-11 cursor-pointer rounded-full px-3 text-[13px] text-[var(--text-secondary)] hover:text-[var(--status-danger)] sm:min-h-9"
    >
      دور ریختن این شمارش
    </button>
  );

  return (
    <div ref={topRef} className="scroll-mt-28 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1 basis-64">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-tertiary)]" aria-hidden />
          <input
            type="search"
            aria-label="پیدا کردن کالا"
            placeholder="نام کالا، کد یا بارکد"
            value={typed}
            onChange={(e) => narrow(() => setTyped(e.target.value))}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              // A scanned barcode ends with Enter: the cursor goes to the count of what was found.
              e.preventDefault();
              const first = boxes()[0];
              if (first) {
                first.focus();
                first.select();
              }
            }}
            className="min-h-11 w-full rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] ps-10 pe-4 text-[14px] outline-none focus:border-[var(--brand-primary)]"
          />
        </label>
        <div className="flex max-w-full items-center gap-1.5 overflow-x-auto py-0.5">
          {warehouses.length > 1 && (
            <select
              aria-label="انبار شمارش‌شده"
              value={warehouseId}
              onChange={(e) => narrow(() => setChosenWarehouse(e.target.value))}
              className="min-h-11 max-w-[12rem] shrink-0 cursor-pointer rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-bold sm:min-h-9"
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
          )}
          {groups.length > 1 && (
            <select
              aria-label="دسته‌بندی کالا"
              value={group}
              onChange={(e) => narrow(() => setGroup(e.target.value))}
              className="min-h-11 max-w-[14rem] shrink-0 cursor-pointer rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium sm:min-h-9"
            >
              <option value={ALL_GROUPS}>همهٔ دسته‌ها</option>
              {groups.map((g) => (
                <option key={g.name} value={g.name}>{`${g.name} (${count(g.count)})`}</option>
              ))}
            </select>
          )}
          <div role="group" aria-label="صافی شمارش" className="flex items-center gap-1.5">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={filter === f.id}
                onClick={() => narrow(() => setFilter(f.id))}
                className={`min-h-11 cursor-pointer whitespace-nowrap rounded-full border px-3.5 text-[13px] font-medium sm:min-h-9 ${
                  filter === f.id
                    ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                }`}
              >
                {f.id !== 'all' && inFilter[f.id] > 0 ? `${f.label} (${count(inFilter[f.id])})` : f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <HeldCounts workspace={workspace} token={token} onDone={onPosted} onTakeBack={takeBack} />

      {keptBefore && keptRows > 0 && summary.counted > 0 && (
        <div role="note" aria-label="شمارش نیمه‌کاره" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-2 text-[13px] leading-6">
          <p>{`شمارش نیمه‌کارهٔ شما همین‌جاست: ${count(keptRows)} کالا، شروع ${ageWords(keptBefore.startedAt)}.`}</p>
        </div>
      )}
      {notKept && (
        <p role="alert" className="rounded-2xl bg-[var(--status-warning)]/12 px-4 py-2 text-[13px] leading-6 text-[var(--status-warning)]">
          این مرورگر شمارش را نگه نمی‌دارد؛ پیش از بستن صفحه ثبتش کنید.
        </p>
      )}

      {!wide && (
        <div className="sticky top-[var(--count-bar-top,5rem)] z-10 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] px-4 py-2 shadow-sm">
          <p role="status" aria-label="پیشرفت شمارش" className="text-[13px] leading-6 tabular-nums">{standing(summary)}</p>
          <div className="flex items-center gap-1">
            {dropButton}
            {reviewButton}
          </div>
        </div>
      )}

      <div className={wide ? 'grid grid-cols-[minmax(0,1fr)_340px] items-start gap-4' : ''}>
        <div ref={listRef} className="soft-card space-y-3 p-2">
          {found.length === 0 ? (
            <div className="space-y-3 p-8 text-center text-[14px] text-[var(--text-secondary)]">
              <p>
                {products.length === 0
                  ? 'کالایی برای شمردن نیست.'
                  : filter === 'left' && !typed.trim() && group === ALL_GROUPS
                    ? 'همهٔ کالاها شمرده شد.'
                    : 'کالایی با این نشانه پیدا نشد.'}
              </p>
              {products.length > 0 && (filter !== 'all' || typed !== '' || group !== ALL_GROUPS) && (
                <button
                  type="button"
                  onClick={() =>
                    narrow(() => {
                      setTyped('');
                      setFilter('all');
                      setGroup(ALL_GROUPS);
                    })
                  }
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
              const done = section.products.filter((p) => working.rows[p.id]).length;
              return (
                <section key={section.name}>
                  {section.name && (
                    <h2 className="flex items-baseline justify-between gap-3 px-3 pb-1 pt-2 text-[12px] text-[var(--text-secondary)]">
                      <span className="text-[13px] font-bold text-[var(--text-primary)]">{section.name}</span>
                      <span className="tabular-nums">
                        {filter === 'all' ? `${count(done)} از ${count(section.products.length)} شمرده شد` : `${count(section.products.length)} کالا`}
                      </span>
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
                onClick={() => setShown((n) => n + STEP)}
                className="min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-5 text-[13px] font-medium"
              >
                {`${count(Math.min(STEP, rest))} کالای دیگر`}
              </button>
            </div>
          )}
        </div>

        {wide && (
          <section role="region" aria-label="این شمارش" className="sticky top-24 max-h-[calc(100vh-13rem)] space-y-3 overflow-y-auto rounded-3xl bg-[var(--bg-surface-muted)] p-3">
            <div className="space-y-3 rounded-2xl bg-[var(--bg-surface-solid)] px-4 py-4">
              <div className="flex items-baseline gap-2 tabular-nums">
                <span className="text-[34px] font-bold leading-none tracking-tight">{count(summary.counted)}</span>
                <span className="text-[13px] text-[var(--text-secondary)]">{`از ${count(summary.total)} کالا شمرده شد`}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-surface-muted)]" aria-hidden>
                <div
                  className="h-full rounded-full bg-[var(--brand-primary)] transition-[width] duration-300"
                  style={{ width: `${summary.total ? Math.round((summary.counted / summary.total) * 100) : 0}%` }}
                />
              </div>
              <p role="status" aria-label="پیشرفت شمارش" className="sr-only">{standing(summary)}</p>
              {summary.counted > 0 && (
                <dl className="space-y-1 text-[13px] leading-6 tabular-nums">
                  <div className="flex justify-between"><dt className="text-[var(--text-secondary)]">درست</dt><dd className="font-semibold">{`${count(summary.same)} کالا`}</dd></div>
                  {summary.short > 0 && (
                    <div className="flex justify-between"><dt className="text-[var(--text-secondary)]">کم</dt><dd className={`font-semibold ${TONE.short}`}>{`${count(summary.short)} کالا`}</dd></div>
                  )}
                  {summary.over > 0 && (
                    <div className="flex justify-between"><dt className="text-[var(--text-secondary)]">بیشتر</dt><dd className={`font-semibold ${TONE.over}`}>{`${count(summary.over)} کالا`}</dd></div>
                  )}
                  {summary.wrong > 0 && (
                    <div className="flex justify-between"><dt className="text-[var(--text-secondary)]">عدد نادرست</dt><dd className={`font-semibold ${TONE.wrong}`}>{`${count(summary.wrong)} ردیف`}</dd></div>
                  )}
                  {seesCost && summary.shortRial > 0 && (
                    <div className="flex justify-between"><dt className="text-[var(--text-secondary)]">ارزش کسری</dt><dd className="font-semibold">{`${money(summary.shortRial)} تومان`}</dd></div>
                  )}
                  {seesCost && summary.overRial > 0 && (
                    <div className="flex justify-between"><dt className="text-[var(--text-secondary)]">ارزش اضافه</dt><dd className="font-semibold">{`${money(summary.overRial)} تومان`}</dd></div>
                  )}
                </dl>
              )}
              <div className="flex flex-col gap-1 pt-1">
                {reviewButton}
                {dropButton}
              </div>
            </div>

            {differences.length > 0 && (
              <div className="space-y-1.5 rounded-2xl bg-[var(--bg-surface-solid)] px-4 py-3 text-[13px] leading-6">
                <h3 className="font-bold">مغایرت‌ها</h3>
                {differences.slice(0, 6).map((d) => (
                  <div key={d.product.id} className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate">{d.product.name}</span>
                    <span className={`shrink-0 tabular-nums ${d.delta < 0 ? TONE.short : TONE.over}`}>{rowWords(working.rows[d.product.id], d.product.unit).words}</span>
                  </div>
                ))}
                {differences.length > 6 && (
                  <button
                    type="button"
                    onClick={() => narrow(() => setFilter('differs'))}
                    className="min-h-9 cursor-pointer text-[13px] font-semibold text-[var(--brand-primary)]"
                  >
                    {`همهٔ ${count(differences.length)} مغایرت`}
                  </button>
                )}
              </div>
            )}

            <p className="px-2 text-[12px] leading-5 text-[var(--text-secondary)]">
              {summary.counted === 0
                ? 'هر کالا را که شمردید عددش را بنویسید؛ اگر با برنامه یکی بود «همین است» را بزنید. کالایی که خالی بماند دست نمی‌خورد.'
                : store && !notKept
                  ? 'این شمارش روی همین دستگاه می‌ماند تا ثبتش کنید؛ فروش و خریدِ میان شمارش هم سر جای خود حساب می‌شود.'
                  : 'فروش و خریدِ میان شمارش سر جای خود حساب می‌شود.'}
            </p>
          </section>
        )}
      </div>

      {askDrop && (
        <div role="alertdialog" aria-label="دور ریختن شمارش" className="fixed inset-x-0 bottom-0 z-50 flex justify-center p-3 sm:bottom-6">
          <div style={{ boxShadow: 'var(--edge-highlight), var(--shadow-floating)' }} className="frosted-surface flex max-w-md flex-wrap items-center gap-3 rounded-3xl border border-[var(--border-hairline)] px-5 py-3 text-[14px]">
            <p className="min-w-0 flex-1 basis-48 leading-6">{`شمارش ${count(summary.counted)} کالا دور ریخته شود؟ برنمی‌گردد.`}</p>
            <button
              type="button"
              onClick={() => {
                forget();
                setAskDrop(false);
              }}
              className="min-h-11 cursor-pointer rounded-full bg-[var(--status-danger)] px-4 text-[13px] font-bold text-white"
            >
              بله، دور بریز
            </button>
            <button type="button" onClick={() => setAskDrop(false)} className="min-h-11 cursor-pointer rounded-full bg-[var(--bg-surface-muted)] px-4 text-[13px]">
              نه، بماند
            </button>
          </div>
        </div>
      )}

      {reviewing && (
        <CountReview
          warehouseName={warehouseName}
          summary={summary}
          differences={differences.map((d) => ({ id: d.product.id, name: d.product.name, systemQty: d.systemQty, countedQty: d.countedQty, words: rowWords(working.rows[d.product.id], d.product.unit).words, short: d.delta < 0 }))}
          seesCost={seesCost}
          notes={working.notes}
          onNotes={(notes) => keep({ ...working, notes })}
          busy={busy}
          problem={problem}
          onPost={post}
          onClose={() => setReviewing(false)}
        />
      )}
    </div>
  );
}

interface ReviewProps {
  warehouseName: string;
  summary: CountSummary;
  differences: Array<{ id: string; name: string; systemQty: number; countedQty: number; words: string; short: boolean }>;
  seesCost: boolean;
  notes: string;
  onNotes: (notes: string) => void;
  busy: boolean;
  problem: string | null;
  onPost: () => void;
  onClose: () => void;
}

/** What the count will change, read before it reaches the books. Closing it loses nothing: the count stays on the desk. */
function CountReview({ warehouseName, summary, differences, seesCost, notes, onNotes, busy, problem, onPost, onClose }: ReviewProps) {
  const panelRef = useRef<HTMLFormElement>(null);
  const { dialogProps, requestClose } = useFormDialog({ open: true, panelRef, onClose, busy, kept: true });
  const left = summary.total - summary.counted;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div onClick={requestClose} className="overlay-scrim scrim-blur fixed inset-0 bg-black/45 backdrop-blur-xs" />
      <form
        ref={panelRef}
        {...dialogProps}
        aria-labelledby="count-review-title"
        onSubmit={(e) => {
          e.preventDefault();
          onPost();
        }}
        style={{ boxShadow: 'var(--edge-highlight), var(--shadow-floating)' }}
        className="frosted-surface relative z-10 flex max-h-[90vh] w-full max-w-lg flex-col rounded-t-3xl border border-[var(--border-hairline)] sm:rounded-3xl"
      >
        <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-5">
          <div>
            <h2 id="count-review-title" className="text-lg font-bold">{warehouseName ? `ثبت شمارش ${warehouseName}` : 'ثبت شمارش'}</h2>
            <p className="mt-1 text-[13px] leading-6 text-[var(--text-secondary)]">
              {`${count(summary.counted)} کالا شمرده شده است. `}
              {differences.length > 0
                ? `${count(summary.same)} کالا درست بود و موجودی ${count(differences.length)} کالا اصلاح می‌شود.`
                : 'مغایرتی پیدا نشد و موجودی‌ها همان می‌ماند.'}
            </p>
          </div>
          <button type="button" onClick={requestClose} aria-label="بستن" className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]">
            <X className="size-5" aria-hidden />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-4">
          {differences.length > 0 && (
            <div className="space-y-0.5 rounded-2xl bg-[var(--bg-surface-muted)] p-2">
              {differences.map((d) => (
                <div key={d.id} className="flex flex-wrap items-baseline justify-between gap-x-3 rounded-xl px-2.5 py-1.5 text-[13px] leading-6">
                  <span className="min-w-0 flex-1 basis-40 font-semibold">{d.name}</span>
                  <span className="text-[var(--text-secondary)] tabular-nums">{`در برنامه ${count(d.systemQty)}، شمرده ${count(d.countedQty)}`}</span>
                  <span className={`w-24 text-end font-medium tabular-nums ${d.short ? TONE.short : TONE.over}`}>{d.words}</span>
                </div>
              ))}
            </div>
          )}
          {seesCost && (summary.shortRial > 0 || summary.overRial > 0) && (
            <p className="text-[13px] leading-6 tabular-nums">
              {[
                summary.shortRial > 0 ? `ارزش کسری ${money(summary.shortRial)} تومان` : '',
                summary.overRial > 0 ? `ارزش اضافه ${money(summary.overRial)} تومان` : '',
              ]
                .filter(Boolean)
                .join('، ')}
              {' به بهای خرید.'}
            </p>
          )}
          {left > 0 && <p className="text-[13px] leading-6 text-[var(--text-secondary)]">{`${count(left)} کالای دیگر شمرده نشده و دست نمی‌خورد.`}</p>}
          <label className="block space-y-1">
            <span className="text-[13px] text-[var(--text-secondary)]">شرح (اختیاری)</span>
            <input
              type="text"
              value={notes}
              maxLength={200}
              onChange={(e) => onNotes(e.target.value)}
              placeholder="مثلاً شمارش پایان ماه"
              className="min-h-11 w-full rounded-2xl border border-[var(--border-control)] bg-[var(--bg-surface)] px-3.5 text-[14px] outline-none focus:border-[var(--brand-primary)]"
            />
          </label>
        </div>

        <div className="shrink-0 border-t border-[var(--border-hairline)] px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {problem && (
            <p role="alert" className="mb-2 text-[13px] leading-6 text-[var(--status-danger)]">
              {problem}
            </p>
          )}
          <div className="flex items-center gap-2">
            <button type="submit" disabled={busy} className="min-h-11 flex-1 cursor-pointer rounded-full bg-[var(--brand-primary)] text-[14px] font-bold text-[var(--text-on-brand)] disabled:opacity-60">
              {busy ? 'در حال ثبت…' : 'ثبت شمارش'}
            </button>
            <button type="button" onClick={requestClose} disabled={busy} className="min-h-11 cursor-pointer rounded-full bg-[var(--bg-surface-muted)] px-5 text-[14px]">
              برگشت
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
