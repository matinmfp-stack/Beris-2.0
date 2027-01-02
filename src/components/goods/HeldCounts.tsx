import { useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { HeldStockCount } from '../../engine/types.ts';
import { mutateApiJson } from '../../lib/apiClient.ts';
import { ageWords } from '../../lib/invoiceCopies.ts';
import { heldSummary } from '../../lib/stockCount.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { useFormDialog } from '../os/useFormDialog.tsx';
import { count, money } from './productFacts.tsx';

/** The words the program writes for a count nobody described; they say nothing to the one who decides. */
const NO_WORDS = 'انبارگردانی دوره‌ای';
const SHORT = 'text-[var(--status-danger)]';
const OVER = 'text-[var(--status-warning)]';
const QUIET_BUTTON =
  'min-h-11 cursor-pointer whitespace-nowrap rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 text-[13px] font-medium disabled:opacity-60 sm:min-h-9';

const saidBy = (err: unknown, otherwise: string) =>
  err instanceof TypeError ? 'جوابی از سرور نیامد. دوباره تلاش کنید.' : err instanceof Error && err.message ? err.message : otherwise;

/** «۳۰ کالا، ۳ مغایرت» */
const sizeOf = (held: HeldStockCount) => {
  const sum = heldSummary(held.rows);
  return `${count(sum.counted)} کالا، ${count(sum.short + sum.over)} مغایرت`;
};

interface HeldCountsProps {
  workspace: WorkspaceSnapshot;
  token: string;
  /** Something was decided: the page is told what to say and brings the new state. */
  onDone: (message: string) => Promise<void> | void;
  /** The rows of a count go back to the desk of its counter. */
  onTakeBack: (held: HeldStockCount) => void;
}

/**
 * Counts the server kept because their correction is worth more than their counter may post alone. The counter sees
 * that their count waits, or the words it came back with; the one who may approve reads each and posts it or sends
 * it back. Nobody else is sent any, so nobody else sees anything here.
 */
export function HeldCounts({ workspace, token, onDone, onTakeBack }: HeldCountsProps) {
  const counts = workspace.stockCounts ?? [];
  const seesCost = workspace.authContext?.scopes.costPriceAllowed === true;
  const toDecide = counts.filter((c) => c.status === 'waiting' && c.mayDecide);
  const mine = counts.filter((c) => c.mine && !(c.status === 'waiting' && c.mayDecide));
  const [openId, setOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  const opened = toDecide.find((c) => c.id === openId);

  const withdraw = async (held: HeldStockCount, toDesk: boolean) => {
    if (busyId) return;
    setBusyId(held.id);
    setProblem(null);
    try {
      await mutateApiJson({ url: `/api/inventory/stock-counts/${held.id}/withdraw`, method: 'POST', token, body: {} });
      setAsking(null);
      if (toDesk) onTakeBack(held);
      await onDone(toDesk ? 'شمارش پس گرفته شد و روی میز شماست ✓' : 'شمارش کنار گذاشته شد.');
    } catch (err) {
      setProblem({ id: held.id, text: saidBy(err, 'شمارش پس گرفته نشد. دوباره تلاش کنید.') });
    } finally {
      setBusyId(null);
    }
  };

  if (counts.length === 0) return null;
  return (
    <>
      {toDecide.length > 0 && (
        <section role="region" aria-label="شمارش‌های منتظر تأیید شما" className="soft-card space-y-1 p-2">
          <h2 className="px-3 pt-1.5 text-[13px] font-bold">منتظر تأیید شما</h2>
          {toDecide.map((held) => (
            <div key={held.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-2xl px-3 py-2">
              <div className="min-w-0 flex-1 basis-56">
                <div className="truncate text-[14px] font-semibold">{`شمارش ${held.warehouseName}، ${held.countedByName}`}</div>
                <div className="text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">{`${sizeOf(held)}، ${ageWords(held.createdAt)}`}</div>
              </div>
              <button
                type="button"
                aria-label={`بازبینی شمارش ${held.warehouseName}، ${held.countedByName}`}
                onClick={() => setOpenId(held.id)}
                className="min-h-11 cursor-pointer rounded-full bg-[var(--brand-primary)] px-5 text-[13px] font-bold text-[var(--text-on-brand)] sm:min-h-9"
              >
                بازبینی
              </button>
            </div>
          ))}
        </section>
      )}

      {mine.map((held) => {
        const back = held.status === 'sent_back';
        const busy = busyId === held.id;
        return (
          <div
            key={held.id}
            role="note"
            aria-label={back ? 'شمارش برگشته' : 'شمارش منتظر تأیید'}
            className={`space-y-2 rounded-2xl px-4 py-3 text-[13px] leading-6 ${back ? 'bg-[var(--status-warning)]/12' : 'bg-[var(--bg-surface-muted)]'}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <p className="min-w-0 flex-1 basis-64">
                {back ? (
                  <>
                    <span className="font-semibold">
                      {`${held.returnedByName || 'مالک'} شمارش ${held.warehouseName} را برگرداند${held.returnNote ? `: «${held.returnNote}»` : '.'}`}
                    </span>{' '}
                    <span className="text-[var(--text-secondary)]">{`${sizeOf(held)}.`}</span>
                  </>
                ) : (
                  <>
                    <span className="font-semibold">{`شمارش ${held.warehouseName} (${sizeOf(held)}) منتظر تأیید مالک است.`}</span>{' '}
                    <span className="text-[var(--text-secondary)]">
                      ارزش مغایرت‌ها بیشتر از سقفی بود که یک نفر ثبت می‌کند. تا تأیید، موجودی همان می‌ماند.
                    </span>
                  </>
                )}
              </p>
              {asking === held.id ? (
                <div className="flex items-center gap-1.5">
                  <span>این شمارش دور ریخته شود؟</span>
                  <button type="button" disabled={busy} onClick={() => withdraw(held, false)} className="min-h-11 cursor-pointer rounded-full bg-[var(--status-danger)] px-4 text-[13px] font-bold text-white disabled:opacity-60 sm:min-h-9">
                    بله، کنار بگذار
                  </button>
                  <button type="button" disabled={busy} onClick={() => setAsking(null)} className={QUIET_BUTTON}>
                    نه
                  </button>
                </div>
              ) : back ? (
                <div className="flex items-center gap-1.5">
                  <button type="button" disabled={busy} onClick={() => withdraw(held, true)} className="min-h-11 cursor-pointer whitespace-nowrap rounded-full bg-[var(--brand-primary)] px-4 text-[13px] font-bold text-[var(--text-on-brand)] disabled:opacity-60 sm:min-h-9">
                    ادامه از همین شمارش
                  </button>
                  <button type="button" disabled={busy} onClick={() => setAsking(held.id)} className={QUIET_BUTTON}>
                    کنار گذاشتن
                  </button>
                </div>
              ) : (
                <button type="button" disabled={busy} onClick={() => withdraw(held, true)} className={QUIET_BUTTON}>
                  پس گرفتن
                </button>
              )}
            </div>
            {problem?.id === held.id && (
              <p role="alert" className="text-[var(--status-danger)]">
                {problem.text}
              </p>
            )}
          </div>
        );
      })}

      {opened && (
        <HeldCountSheet
          held={opened}
          costOf={seesCost ? (id) => workspace.products.find((p) => p.id === id)?.costPriceRial : undefined}
          token={token}
          onClose={() => setOpenId(null)}
          onDone={async (message) => {
            setOpenId(null);
            await onDone(message);
          }}
        />
      )}
    </>
  );
}

interface SheetProps {
  held: HeldStockCount;
  /** Left out for one who does not see what goods cost. */
  costOf?: (productId: string) => number | undefined;
  token: string;
  onClose: () => void;
  onDone: (message: string) => Promise<void> | void;
}

/** One waiting count, read by the one who decides it: what agreed, what differs, and the two answers. */
function HeldCountSheet({ held, costOf, token, onClose, onDone }: SheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [why, setWhy] = useState('');
  const { dialogProps, requestClose } = useFormDialog({ open: true, panelRef, onClose, busy, kept: true });
  const sum = useMemo(() => heldSummary(held.rows, costOf), [held.rows, costOf]);
  const differs = sum.differences.length;

  const send = async (what: 'post' | 'return') => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await mutateApiJson({ url: `/api/inventory/stock-counts/${held.id}/${what}`, method: 'POST', token, body: what === 'return' ? { note: why.trim() } : {} });
      await onDone(
        what === 'return'
          ? `شمارش به ${held.countedByName} برگشت.`
          : differs > 0
            ? `شمارش ${held.countedByName} ثبت شد و موجودی ${count(differs)} کالا اصلاح شد ✓`
            : `شمارش ${held.countedByName} ثبت شد؛ مغایرتی نبود ✓`
      );
    } catch (err) {
      setProblem(saidBy(err, what === 'return' ? 'شمارش برنگشت. دوباره تلاش کنید.' : 'شمارش ثبت نشد. دوباره تلاش کنید.'));
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div onClick={requestClose} className="overlay-scrim scrim-blur fixed inset-0 bg-black/45 backdrop-blur-xs" />
      <div
        ref={panelRef}
        {...dialogProps}
        aria-labelledby="held-count-title"
        style={{ boxShadow: 'var(--edge-highlight), var(--shadow-floating)' }}
        className="frosted-surface relative z-10 flex max-h-[90vh] w-full max-w-lg flex-col rounded-t-3xl border border-[var(--border-hairline)] sm:rounded-3xl"
      >
        <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-5">
          <div>
            <h2 id="held-count-title" className="text-lg font-bold">{`شمارش ${held.warehouseName}`}</h2>
            <p className="mt-1 text-[13px] leading-6 text-[var(--text-secondary)]">
              {`${held.countedByName} ${count(sum.counted)} کالا را شمرده است. `}
              {differs > 0 ? `${count(sum.same)} کالا درست بود و ${count(differs)} کالا مغایرت دارد.` : 'مغایرتی پیدا نشد.'}
              {' '}
              <span className="whitespace-nowrap">{`(${ageWords(held.createdAt)})`}</span>
            </p>
          </div>
          <button type="button" onClick={requestClose} aria-label="بستن" className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]">
            <X className="size-5" aria-hidden />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-4">
          {differs > 0 && (
            <div className="space-y-0.5 rounded-2xl bg-[var(--bg-surface-muted)] p-2">
              {sum.differences.map((d) => (
                <div key={d.productId} className="flex flex-wrap items-baseline justify-between gap-x-3 rounded-xl px-2.5 py-1.5 text-[13px] leading-6">
                  <span className="min-w-0 flex-1 basis-40 font-semibold">{d.name}</span>
                  <span className="text-[var(--text-secondary)] tabular-nums">{`در برنامه ${count(d.bookQty)}، شمرده ${count(d.countedQty)}`}</span>
                  <span className={`w-24 text-end font-medium tabular-nums ${d.short ? SHORT : OVER}`}>{d.words}</span>
                </div>
              ))}
            </div>
          )}
          {(sum.shortRial > 0 || sum.overRial > 0) && (
            <p className="text-[13px] leading-6 tabular-nums">
              {[sum.shortRial > 0 ? `ارزش کسری ${money(sum.shortRial)} تومان` : '', sum.overRial > 0 ? `ارزش اضافه ${money(sum.overRial)} تومان` : ''].filter(Boolean).join('، ')}
              {' به بهای خرید.'}
            </p>
          )}
          {held.notes && held.notes !== NO_WORDS && <p className="text-[13px] leading-6">{`شرح شمارنده: ${held.notes}`}</p>}
          <p className="text-[13px] leading-6 text-[var(--text-secondary)]">
            {`با تأیید شما موجودی ${count(differs)} کالا اصلاح می‌شود. خرید و فروشِ پس از شمارش سر جای خود حساب می‌شود.`}
          </p>
        </div>

        <div className="shrink-0 space-y-2 border-t border-[var(--border-hairline)] px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {problem && (
            <p role="alert" className="text-[13px] leading-6 text-[var(--status-danger)]">
              {problem}
            </p>
          )}
          {returning ? (
            <>
              <label className="block space-y-1">
                <span className="text-[13px] text-[var(--text-secondary)]">چرا برمی‌گردد؟ (اختیاری)</span>
                <input
                  type="text"
                  value={why}
                  maxLength={300}
                  autoFocus
                  onChange={(e) => setWhy(e.target.value)}
                  placeholder="مثلاً قفسهٔ سه را دوباره بشمار"
                  className="min-h-11 w-full rounded-2xl border border-[var(--border-control)] bg-[var(--bg-surface)] px-3.5 text-[14px] outline-none focus:border-[var(--brand-primary)]"
                />
              </label>
              <div className="flex items-center gap-2">
                <button type="button" disabled={busy} onClick={() => send('return')} className="min-h-11 flex-1 cursor-pointer rounded-full bg-[var(--brand-primary)] text-[14px] font-bold text-[var(--text-on-brand)] disabled:opacity-60">
                  {busy ? 'در حال فرستادن…' : `برگردان به ${held.countedByName}`}
                </button>
                <button type="button" disabled={busy} onClick={() => setReturning(false)} className="min-h-11 cursor-pointer rounded-full bg-[var(--bg-surface-muted)] px-5 text-[14px]">
                  انصراف
                </button>
              </div>
            </>
          ) : (
            <div className="flex items-center gap-2">
              <button type="button" disabled={busy} onClick={() => send('post')} className="min-h-11 flex-1 cursor-pointer rounded-full bg-[var(--brand-primary)] text-[14px] font-bold text-[var(--text-on-brand)] disabled:opacity-60">
                {busy ? 'در حال ثبت…' : 'تأیید و ثبت شمارش'}
              </button>
              <button type="button" disabled={busy} onClick={() => setReturning(true)} className="min-h-11 cursor-pointer rounded-full bg-[var(--bg-surface-muted)] px-5 text-[14px]">
                برگرداندن
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
