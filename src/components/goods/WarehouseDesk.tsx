import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Plus, Search, Warehouse as WarehouseIcon, X } from 'lucide-react';
import { computeWarehouseStockMap, isService } from '../../engine/inventory.ts';
import type { Product, Warehouse } from '../../engine/types.ts';
import { ApiTimeoutError, createIdempotencyKey, mutateApiJson } from '../../lib/apiClient.ts';
import { findGoods, goodsIndexOf } from '../../lib/goodsList.ts';
import {
  lineState,
  lineWords,
  newTransferId,
  transferBody,
  transferKey,
  transferStore,
  transferSummary,
  warehouseFacts,
  whyNotReady,
  type TransferDraft,
} from '../../lib/warehouseDesk.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { useMediaQuery } from '../../lib/useMediaQuery.ts';
import { useFormDialog } from '../os/useFormDialog.tsx';
import { count, money } from './productFacts.tsx';
import { StockMoves, WarehouseHoldings } from './WarehouseBooks.tsx';

const FOUND_MAX = 8;
const FIELD =
  'min-h-11 w-full rounded-2xl border border-[var(--border-control)] bg-[var(--bg-surface)] px-3.5 text-[14px] outline-none focus:border-[var(--brand-primary)]';
const QUIET_BUTTON = 'min-h-11 cursor-pointer rounded-full bg-[var(--bg-surface-muted)] px-4 text-[13px] sm:min-h-9';

interface WarehouseDeskProps {
  workspace: WorkspaceSnapshot;
  token: string;
  /** Something was done: the page says it and reads the stock again. */
  onSaved: (message: string) => Promise<void> | void;
  /** Where a half-written load is kept; the browser's own store when not given. */
  storage?: Storage;
}

/**
 * The warehouses of the business and a load that goes from one to another. A load is several goods: they are
 * found by name, each gets its quantity, and the whole load is posted once, so it moves or it does not.
 */
export function WarehouseDesk({ workspace, token, onSaved, storage }: WarehouseDeskProps) {
  const who = workspace.authContext;
  const seesCost = who?.scopes.costPriceAllowed === true;
  // The buttons are there for the people the server lets use them.
  const mayTransfer = !who || (who.active !== false && who.permissions.includes('inventory.transfer.create'));
  const mayAdd = !who || (who.active !== false && (who.isOwnerOrAdmin || (who.activeRoles ?? []).some((role) => role === 'warehouse' || role === 'accountant')));
  const wide = useMediaQuery('(min-width: 1180px)');

  const sources = workspace.warehouses;
  // A keeper may send goods to a warehouse that is not theirs; only the source has to be.
  const targets: ReadonlyArray<Pick<Warehouse, 'id' | 'name'>> = workspace.transferTargets ?? workspace.warehouses;
  const nameOf = (id: string) => targets.find((w) => w.id === id)?.name ?? sources.find((w) => w.id === id)?.name ?? '';

  const goods = useMemo(() => workspace.products.filter((p) => !isService(p)), [workspace.products]);
  const byId = useMemo(() => new Map(goods.map((p) => [p.id, p])), [goods]);
  const index = useMemo(() => goodsIndexOf(goods), [goods]);
  const stockMap = useMemo(() => computeWarehouseStockMap(goods, sources, workspace.warehouseStock), [goods, sources, workspace.warehouseStock]);
  const facts = useMemo(() => warehouseFacts(sources, workspace.products, workspace.warehouseStock), [sources, workspace.products, workspace.warehouseStock]);

  const store = useMemo(() => transferStore({ businessId: who?.businessId, userId: who?.userId }, storage), [who?.businessId, who?.userId, storage]);
  const firstSource = sources.find((w) => w.isDefault)?.id ?? sources[0]?.id ?? '';
  const [restored, setRestored] = useState(false);
  const [draft, setDraft] = useState<TransferDraft>(() => {
    const kept = store?.read();
    if (kept && sources.some((w) => w.id === kept.from)) {
      setRestored(true);
      return { ...kept, lines: kept.lines.filter((line) => byId.has(line.productId)) };
    }
    return { id: newTransferId(), from: firstSource, to: '', lines: [], notes: '' };
  });
  const [notKept, setNotKept] = useState(false);
  const keep = (next: TransferDraft) => {
    setDraft(next);
    if (store) setNotKept(!store.write(next));
  };

  const heldOf = (productId: string) => stockMap[productId]?.[draft.from] ?? 0;
  const summary = transferSummary(draft, heldOf, seesCost ? (id) => byId.get(id)?.costPriceRial : undefined);
  const why = whyNotReady(draft, summary);

  const [typed, setTyped] = useState('');
  const found = useMemo(() => (typed.trim() ? findGoods(index, typed).slice(0, FOUND_MAX) : []), [index, typed]);
  const rootRef = useRef<HTMLDivElement>(null);
  const finderRef = useRef<HTMLInputElement>(null);
  const focusLine = useRef<string | null>(null);
  useEffect(() => {
    if (!focusLine.current) return;
    const box = rootRef.current?.querySelector<HTMLInputElement>(`input[data-qty="${CSS.escape(focusLine.current)}"]`);
    focusLine.current = null;
    box?.focus();
    box?.select();
  });

  const take = (product: Product) => {
    if (heldOf(product.id) <= 0) return;
    setTyped('');
    focusLine.current = product.id;
    // Goods are in a load once: taking them again goes to the line that is there.
    if (draft.lines.some((line) => line.productId === product.id)) setDraft({ ...draft });
    else keep({ ...draft, lines: [...draft.lines, { productId: product.id, text: '' }] });
  };

  // The warehouse whose card is pressed: the two lists under the desk show it alone.
  const [looked, setLooked] = useState('');
  const lookedAt = sources.some((w) => w.id === looked) ? looked : '';
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [askEmpty, setAskEmpty] = useState(false);
  const [adding, setAdding] = useState(false);

  const send = async () => {
    if (busy || !summary.ready) return;
    const body = transferBody(draft);
    setBusy(true);
    setProblem(null);
    try {
      await mutateApiJson({ url: '/api/inventory/transfers', method: 'POST', token, body, idempotencyKey: transferKey(draft.id, body) });
      const message = `${count(summary.goods)} کالا (${count(summary.units)} واحد) از ${nameOf(draft.from)} به ${nameOf(draft.to)} رفت ✓`;
      // The next load goes the same way unless the person says otherwise.
      keep({ id: newTransferId(), from: draft.from, to: draft.to, lines: [], notes: '' });
      setRestored(false);
      await onSaved(message);
    } catch (err) {
      setProblem(
        err instanceof TypeError || err instanceof ApiTimeoutError
          ? 'جوابی از سرور نیامد. فهرست سر جایش است؛ وقتی وصل شدید دوباره «ثبت انتقال» را بزنید.'
          : err instanceof Error && err.message
            ? err.message
            : 'انتقال ثبت نشد. دوباره تلاش کنید.'
      );
    } finally {
      setBusy(false);
    }
  };

  const oneWarehouse = targets.length < 2;

  return (
    <div ref={rootRef} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-bold">انبارها</h2>
        {mayAdd && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] px-4 text-[13px] font-semibold sm:min-h-9"
          >
            <Plus className="size-4" aria-hidden />
            انبار تازه
          </button>
        )}
      </div>

      <ul role="list" aria-label="انبارها" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {facts.map((w) => {
          const inside = (
            <>
              <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-[var(--brand-primary-soft)] text-[var(--brand-primary)]">
                <WarehouseIcon className="size-5" aria-hidden />
              </span>
              <span className="block min-w-0 flex-1 space-y-0.5">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="truncate text-[15px] font-bold">{w.name}</span>
                  {w.isDefault && sources.length > 1 && (
                    <span className="rounded-full bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[12px] text-[var(--text-secondary)]">انبار اصلی</span>
                  )}
                </span>
                <span className="block text-[13px] leading-6 tabular-nums">{w.goods > 0 ? `${count(w.goods)} کالا، ${count(w.units)} واحد` : 'خالی است'}</span>
                {seesCost && w.valueRial > 0 && <span className="block text-[13px] leading-6 text-[var(--text-secondary)] tabular-nums">{`ارزش ${money(w.valueRial)} تومان`}</span>}
                {w.location && <span className="block truncate text-[12px] leading-5 text-[var(--text-secondary)]">{w.location}</span>}
              </span>
            </>
          );
          const pressed = lookedAt === w.id;
          return (
            <li key={w.id}>
              {sources.length > 1 ? (
                <button
                  type="button"
                  aria-pressed={pressed}
                  onClick={() => setLooked(pressed ? '' : w.id)}
                  className={`soft-card flex w-full cursor-pointer items-start gap-3 p-4 text-start transition-shadow ${pressed ? 'ring-2 ring-[var(--brand-primary)]' : ''}`}
                >
                  {inside}
                </button>
              ) : (
                <div className="soft-card flex items-start gap-3 p-4">{inside}</div>
              )}
            </li>
          );
        })}
      </ul>

      {mayTransfer && oneWarehouse && (
        <p className="rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-3 text-[13px] leading-6 text-[var(--text-secondary)]">
          {mayAdd ? 'با یک انبار، انتقالی در کار نیست. انبار دوم را با «انبار تازه» بسازید.' : 'با یک انبار، انتقالی در کار نیست.'}
        </p>
      )}

      {mayTransfer && !oneWarehouse && sources.length > 0 && (
        <>
          {restored && draft.lines.length > 0 && (
            <p role="note" aria-label="انتقال نیمه‌کاره" className="rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-2 text-[13px] leading-6">
              {`انتقال نیمه‌کارهٔ شما همین‌جاست: ${count(draft.lines.length)} کالا.`}
            </p>
          )}
          {notKept && (
            <p role="alert" className="rounded-2xl bg-[var(--status-warning)]/12 px-4 py-2 text-[13px] leading-6 text-[var(--status-warning)]">
              این مرورگر فهرست را نگه نمی‌دارد؛ پیش از بستن صفحه ثبتش کنید.
            </p>
          )}

          <div className={wide ? 'grid grid-cols-[minmax(0,1fr)_340px] items-start gap-4' : 'space-y-3'}>
            <section className="soft-card space-y-3 p-4">
              <h2 className="text-[15px] font-bold">انتقال بین انبارها</h2>
              <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                <label className="block min-w-0 space-y-1">
                  <span className="text-[13px] text-[var(--text-secondary)]">از انبار</span>
                  <select
                    value={draft.from}
                    onChange={(e) => keep({ ...draft, from: e.target.value, to: draft.to === e.target.value ? '' : draft.to })}
                    className={`${FIELD} cursor-pointer font-semibold`}
                  >
                    {sources.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </label>
                <ArrowLeft className="mb-3 hidden size-5 shrink-0 text-[var(--text-tertiary)] sm:block" aria-hidden />
                <label className="block min-w-0 space-y-1">
                  <span className="text-[13px] text-[var(--text-secondary)]">به انبار</span>
                  <select value={draft.to} onChange={(e) => keep({ ...draft, to: e.target.value })} className={`${FIELD} cursor-pointer font-semibold`}>
                    <option value="">انتخاب کنید</option>
                    {targets
                      .filter((w) => w.id !== draft.from)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                  </select>
                </label>
              </div>

              <div className="relative">
                <label className="relative block">
                  <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-tertiary)]" aria-hidden />
                  <input
                    ref={finderRef}
                    type="search"
                    aria-label="کالایی که می‌رود"
                    placeholder="کالایی که می‌رود: نام، کد یا بارکد"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setTyped('');
                      if (e.key !== 'Enter') return;
                      // Enter takes the first that can go; a scanned barcode ends with Enter too.
                      e.preventDefault();
                      const first = found.find((p) => heldOf(p.id) > 0);
                      if (first) take(first);
                    }}
                    className="min-h-11 w-full rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] ps-10 pe-4 text-[14px] outline-none focus:border-[var(--brand-primary)]"
                  />
                </label>
                {typed.trim() !== '' && (
                  <div className="mt-1.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] p-1 shadow-sm">
                    {found.length === 0 ? (
                      <p className="px-3 py-2 text-[13px] text-[var(--text-secondary)]">کالایی با این نام پیدا نشد.</p>
                    ) : (
                      <div role="listbox" aria-label="کالاهای پیداشده">
                        {found.map((p) => {
                          const held = heldOf(p.id);
                          return (
                            <div
                              key={p.id}
                              role="option"
                              aria-selected={false}
                              aria-disabled={held <= 0}
                              onClick={() => take(p)}
                              className={`flex min-h-11 items-center justify-between gap-3 rounded-xl px-3 text-[14px] ${held > 0 ? 'cursor-pointer hover:bg-[var(--bg-surface-muted)]' : 'text-[var(--text-tertiary)]'}`}
                            >
                              <span className="min-w-0 truncate font-semibold">{p.name}</span>
                              <span className="shrink-0 text-[13px] text-[var(--text-secondary)] tabular-nums">{held > 0 ? `${count(held)} ${p.unit} در مبدأ` : 'در مبدأ نیست'}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {draft.lines.length === 0 ? (
                <p className="px-1 py-3 text-[13px] leading-6 text-[var(--text-secondary)]">
                  نام کالا را بنویسید و Enter بزنید، تعدادش را بنویسید و دوباره Enter بزنید تا نوبت کالای بعد شود.
                </p>
              ) : (
                <div className="space-y-0.5">
                  {draft.lines.map((line) => {
                    const product = byId.get(line.productId);
                    if (!product) return null;
                    const held = heldOf(product.id);
                    const { tone } = lineState(line.text, held);
                    const words = held > 0 || tone === 'wrong' ? lineWords(tone, held, product.unit) : '';
                    const bad = tone === 'wrong' || tone === 'over';
                    return (
                      <div key={line.productId} data-transfer-line className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 rounded-2xl px-1 py-1.5 sm:gap-x-3 sm:px-2">
                        <div className="min-w-0">
                          <div className="truncate text-[14px] font-semibold">{product.name}</div>
                          <div className={`text-[12px] leading-5 tabular-nums ${bad ? 'text-[var(--status-danger)]' : 'text-[var(--text-secondary)]'}`}>
                            {words || (held > 0 ? `${count(held)} ${product.unit} در مبدأ` : 'در مبدأ نیست')}
                          </div>
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          data-qty={product.id}
                          aria-label={`تعداد ${product.name}`}
                          aria-invalid={bad}
                          placeholder="تعداد"
                          value={line.text}
                          onChange={(e) => keep({ ...draft, lines: draft.lines.map((l) => (l.productId === line.productId ? { ...l, text: e.target.value.slice(0, 12) } : l)) })}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter') return;
                            // Enter never posts: it goes back for the next of the goods.
                            e.preventDefault();
                            finderRef.current?.focus();
                          }}
                          className={`min-h-11 w-20 rounded-2xl border bg-[var(--bg-surface)] px-3 text-center text-[15px] font-semibold tabular-nums outline-none focus:border-[var(--brand-primary)] ${bad ? 'border-[var(--status-danger)]' : 'border-[var(--border-control)]'}`}
                        />
                        <button
                          type="button"
                          aria-label={`برداشتن ${product.name}`}
                          onClick={() => keep({ ...draft, lines: draft.lines.filter((l) => l.productId !== line.productId) })}
                          className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]"
                        >
                          <X className="size-4" aria-hidden />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section role="region" aria-label="این انتقال" className={`space-y-3 rounded-3xl bg-[var(--bg-surface-muted)] p-3 ${wide ? 'sticky top-24' : ''}`}>
              <div className="space-y-3 rounded-2xl bg-[var(--bg-surface-solid)] px-4 py-4">
                <h3 className="text-[14px] font-bold">این انتقال</h3>
                {summary.goods > 0 && (
                  <div className="space-y-0.5 text-[13px] leading-6 tabular-nums">
                    <div className="text-[15px] font-bold">{`${count(summary.goods)} کالا، ${count(summary.units)} واحد`}</div>
                    {draft.from && draft.to && <div className="text-[var(--text-secondary)]">{`از ${nameOf(draft.from)} به ${nameOf(draft.to)}`}</div>}
                    {seesCost && summary.valueRial > 0 && <div className="text-[var(--text-secondary)]">{`ارزش ${money(summary.valueRial)} تومان به بهای خرید`}</div>}
                  </div>
                )}
                <label className="block space-y-1">
                  <span className="text-[13px] text-[var(--text-secondary)]">شرح (اختیاری)</span>
                  <input type="text" value={draft.notes} maxLength={200} onChange={(e) => keep({ ...draft, notes: e.target.value })} placeholder="مثلاً بار صبح" className={FIELD} />
                </label>
                {why && <p className="text-[13px] leading-6 text-[var(--text-secondary)]">{why}</p>}
                {problem && (
                  <p role="alert" className="text-[13px] leading-6 text-[var(--status-danger)]">
                    {problem}
                  </p>
                )}
                <button
                  type="button"
                  disabled={busy || !summary.ready}
                  onClick={send}
                  className="min-h-11 w-full cursor-pointer rounded-full bg-[var(--brand-primary)] text-[14px] font-bold text-[var(--text-on-brand)] disabled:cursor-default disabled:opacity-50"
                >
                  {busy ? 'در حال ثبت…' : 'ثبت انتقال'}
                </button>
                {draft.lines.length > 0 &&
                  (askEmpty ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
                      <span className="flex-1 basis-24">فهرست خالی شود؟</span>
                      <button
                        type="button"
                        onClick={() => {
                          keep({ ...draft, lines: [], notes: '' });
                          setAskEmpty(false);
                          setRestored(false);
                          setProblem(null);
                        }}
                        className="min-h-11 cursor-pointer rounded-full bg-[var(--status-danger)] px-4 text-[13px] font-bold text-white sm:min-h-9"
                      >
                        بله، خالی کن
                      </button>
                      <button type="button" onClick={() => setAskEmpty(false)} className={QUIET_BUTTON}>
                        نه
                      </button>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setAskEmpty(true)} className="min-h-11 w-full cursor-pointer rounded-full text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] sm:min-h-9">
                      خالی کردن فهرست
                    </button>
                  ))}
              </div>
              <p className="px-2 text-[12px] leading-5 text-[var(--text-secondary)]">همهٔ کالاهای این فهرست با هم می‌روند؛ اگر یکی نتواند برود هیچ‌کدام جابه‌جا نمی‌شود.</p>
            </section>
          </div>
        </>
      )}

      <WarehouseHoldings workspace={workspace} warehouseId={lookedAt} />
      <StockMoves workspace={workspace} warehouseId={lookedAt} />

      {adding && (
        <NewWarehouseSheet
          token={token}
          taken={[...sources, ...targets].map((w) => w.name.trim())}
          onClose={() => setAdding(false)}
          onMade={async (name) => {
            setAdding(false);
            await onSaved(`«${name}» ساخته شد ✓`);
          }}
        />
      )}
    </div>
  );
}

interface NewWarehouseProps {
  token: string;
  /** Names the business already uses. */
  taken: string[];
  onClose: () => void;
  onMade: (name: string) => Promise<void> | void;
}

/** A new warehouse is a name and, if the person wants, where it is. */
function NewWarehouseSheet({ token, taken, onClose, onMade }: NewWarehouseProps) {
  const panelRef = useRef<HTMLFormElement>(null);
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const keyRef = useRef(createIdempotencyKey());
  const { dialogProps, requestClose } = useFormDialog({ open: true, panelRef, onClose, busy, kept: name.trim() === '' && location.trim() === '' });

  const make = async () => {
    const wanted = name.trim();
    if (!wanted) return setProblem('نام انبار را بنویسید.');
    if (taken.includes(wanted)) return setProblem('انباری با این نام هست.');
    setBusy(true);
    setProblem(null);
    try {
      await mutateApiJson({ url: '/api/warehouses', method: 'POST', token, body: { name: wanted, location: location.trim() }, idempotencyKey: keyRef.current });
      await onMade(wanted);
    } catch (err) {
      setProblem(err instanceof TypeError || err instanceof ApiTimeoutError ? 'جوابی از سرور نیامد. دوباره تلاش کنید.' : err instanceof Error && err.message ? err.message : 'انبار ساخته نشد.');
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div onClick={requestClose} className="overlay-scrim scrim-blur fixed inset-0 bg-black/45 backdrop-blur-xs" />
      <form
        ref={panelRef}
        {...dialogProps}
        aria-labelledby="new-warehouse-title"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void make();
        }}
        style={{ boxShadow: 'var(--edge-highlight), var(--shadow-floating)' }}
        className="frosted-surface relative z-10 w-full max-w-md space-y-3 rounded-t-3xl border border-[var(--border-hairline)] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:rounded-3xl"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="new-warehouse-title" className="text-lg font-bold">انبار تازه</h2>
          <button type="button" onClick={requestClose} aria-label="بستن" className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]">
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <label className="block space-y-1">
          <span className="text-[13px] text-[var(--text-secondary)]">نام انبار</span>
          <input type="text" value={name} autoFocus maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="مثلاً انبار غرب" className={FIELD} />
        </label>
        <label className="block space-y-1">
          <span className="text-[13px] text-[var(--text-secondary)]">نشانی یا توضیح (اختیاری)</span>
          <input type="text" value={location} maxLength={120} onChange={(e) => setLocation(e.target.value)} placeholder="مثلاً شهرک صنعتی، سولهٔ ۴" className={FIELD} />
        </label>
        {problem && (
          <p role="alert" className="text-[13px] leading-6 text-[var(--status-danger)]">
            {problem}
          </p>
        )}
        <div className="flex items-center gap-2 pt-1">
          <button type="submit" disabled={busy} className="min-h-11 flex-1 cursor-pointer rounded-full bg-[var(--brand-primary)] text-[14px] font-bold text-[var(--text-on-brand)] disabled:opacity-60">
            {busy ? 'در حال ساخت…' : 'ساخت انبار'}
          </button>
          <button type="button" onClick={requestClose} disabled={busy} className="min-h-11 cursor-pointer rounded-full bg-[var(--bg-surface-muted)] px-5 text-[14px]">
            انصراف
          </button>
        </div>
      </form>
    </div>
  );
}
