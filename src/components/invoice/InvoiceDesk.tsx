import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { invoiceOpenBalanceRial } from '../../engine/accounting.ts';
import { wasSentBack } from '../../engine/approvals.ts';
import { invoiceStages } from '../../engine/documentStages.ts';
import { jalaliDateLabel, todayIsoDate } from '../../engine/jalali.ts';
import { formatToman } from '../../engine/money.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import type { InvoiceRecord, SourceTrace } from '../../engine/types.ts';
import { COPIES_CHANGED, copyStore } from '../../lib/invoiceCopies.ts';
import {
  filterCounts,
  goodsWords,
  groupByDay,
  inFilter,
  paymentWords,
  searchInvoices,
  shortDate,
  stateWords,
  type InvoiceFilter,
  type PaymentTone,
  type StateTone,
} from '../../lib/invoiceList.ts';
import { useMediaQuery } from '../../lib/useMediaQuery.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { SourceTraceButton } from '../SourceTraceButton.tsx';
import { RecordTalkButton } from '../spaces/RecordTalks.tsx';
import { Sheet, SHEET_WORDS } from './InvoiceSheet.tsx';
import { PriceChangeNote } from './PriceChangeNote.tsx';

/** How many invoices are drawn before a person asks for more. */
const STEP = 40;
const money = (rial: number) => formatToman(rial, { withUnit: false });
const count = (n: number) => toPersianDigits(n);

const PAYMENT_CLASS: Record<PaymentTone, string> = {
  settled: 'text-[var(--status-success)]',
  open: 'text-[var(--text-secondary)]',
  late: 'text-[var(--status-danger)] font-semibold',
  none: 'text-[var(--text-secondary)]',
};
const STATE_CLASS: Record<StateTone, string> = {
  waiting: 'bg-[var(--status-warning)]/12 text-[var(--status-warning)]',
  back: 'bg-[var(--status-danger)]/10 text-[var(--status-danger)]',
  gone: 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] line-through',
  quiet: 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]',
};

interface InvoiceDeskProps {
  mode: 'sales' | 'purchases';
  workspace: WorkspaceSnapshot;
  /** What was typed in the search of the whole app; the list has a field of its own as well. */
  searchQuery: string;
  onCreateInvoice?: () => void;
  onCreateReturn?: () => void;
  onConfirmDraft: (id: string) => void;
  onSendAgain?: (id: string) => void;
  onConvertToInvoice?: (id: string) => void;
  /** Opens everything about an invoice: its steps, who approved it, taking it back. */
  onSelectInvoice: (inv: InvoiceRecord) => void;
  onInspectTrace: (trace: SourceTrace) => void;
}

/**
 * The invoices of a business as a desk: the list on one side, found by a word and cut down to what is owed or late;
 * the sheet of the chosen invoice on the other, so reading one does not cover the rest. On a narrow screen there is
 * only the list, and a row opens the invoice.
 */
export function InvoiceDesk({
  mode, workspace, searchQuery, onCreateInvoice, onCreateReturn, onConfirmDraft, onSendAgain, onConvertToInvoice, onSelectInvoice, onInspectTrace,
}: InvoiceDeskProps) {
  const wide = useMediaQuery('(min-width: 1180px)');
  const today = todayIsoDate();
  const [filter, setFilter] = useState<InvoiceFilter>('all');
  const [typed, setTyped] = useState('');
  const [shown, setShown] = useState(STEP);
  const [chosenId, setChosenId] = useState<string>();
  const listRef = useRef<HTMLDivElement>(null);
  const held = workspace.heldDrafts;

  const ofMode = useMemo(
    () => workspace.invoices.filter((inv) => (inv.type === 'sale' || inv.type === 'sale_return') === (mode === 'sales')),
    [workspace.invoices, mode]
  );
  const counts = useMemo(() => filterCounts(ofMode, today), [ofMode, today]);
  const found = useMemo(
    () => searchInvoices(searchInvoices(ofMode, searchQuery), typed).filter((inv) => inFilter(inv, filter, today)),
    [ofMode, searchQuery, typed, filter, today]
  );
  // A new word or filter starts again from the top of the list.
  useEffect(() => setShown(STEP), [mode, filter, typed, searchQuery]);
  const days = useMemo(() => groupByDay(found, today), [found, today]);
  const ordered = useMemo(() => days.flatMap((d) => d.invoices), [days]);
  const visible = useMemo(() => new Set(ordered.slice(0, shown).map((inv) => inv.id)), [ordered, shown]);
  const rest = ordered.length - Math.min(shown, ordered.length);
  const chosen = wide ? (ordered.find((inv) => inv.id === chosenId && visible.has(inv.id)) ?? ordered[0]) : undefined;

  const narrowed = filter !== 'all' || typed.trim() !== '' || searchQuery.trim() !== '';
  const sums = useMemo(() => {
    let total = 0;
    let owed = 0;
    for (const inv of found) {
      total += inv.grandTotalRial;
      if (inFilter(inv, 'open', today)) owed += invoiceOpenBalanceRial(inv);
    }
    return { total, owed };
  }, [found, today]);

  // ── half-written invoices that this device keeps for this person ──
  const businessId = workspace.authContext?.businessId;
  const userId = workspace.authContext?.userId;
  const store = useMemo(() => copyStore({ businessId, userId }), [businessId, userId]);
  const [copies, setCopies] = useState(() => store?.list() ?? []);
  useEffect(() => {
    const read = () => setCopies(store?.list() ?? []);
    read();
    window.addEventListener(COPIES_CHANGED, read);
    window.addEventListener('focus', read);
    return () => {
      window.removeEventListener(COPIES_CHANGED, read);
      window.removeEventListener('focus', read);
    };
  }, [store]);
  const mainType = mode === 'sales' ? 'sale' : 'purchase';
  const keptInvoices = copies.filter((c) => c.type === mainType).length;
  const keptReturns = copies.filter((c) => c.type === `${mainType}_return`).length;

  const choose = (inv: InvoiceRecord) => (wide ? setChosenId(inv.id) : onSelectInvoice(inv));
  const walk = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-open]') ?? [])];
    const next = buttons[buttons.indexOf(event.currentTarget) + (event.key === 'ArrowDown' ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    next.focus();
    if (wide) setChosenId(next.dataset.open);
  };
  const isQuote = (inv: InvoiceRecord) => Boolean(inv.docKind && inv.docKind !== 'invoice');
  /** A draft this very person may post now. */
  const mine = (inv: InvoiceRecord) => inv.status === 'draft' && !wasSentBack(inv) && !held?.[inv.id] && (!isQuote(inv) || Boolean(onConvertToInvoice));
  const post = (inv: InvoiceRecord) => (isQuote(inv) && onConvertToInvoice ? onConvertToInvoice(inv.id) : onConfirmDraft(inv.id));
  const postLabel = (inv: InvoiceRecord) => (isQuote(inv) ? 'تبدیل به فاکتور قطعی' : 'تأیید و ثبت');

  const chips: Array<{ id: InvoiceFilter; label: string }> = [
    { id: 'all', label: 'همه' },
    { id: 'open', label: 'مانده‌دار' },
    { id: 'late', label: 'سررسید گذشته' },
    { id: 'waiting', label: 'منتظر تأیید' },
    ...(counts.back > 0 || filter === 'back' ? [{ id: 'back' as const, label: 'برگشت‌خورده' }] : []),
    { id: 'returns', label: 'برگشتی' },
    { id: 'gone', label: 'برگردان‌شده' },
  ];

  const row = (inv: InvoiceRecord) => {
    const state = stateWords(inv, held);
    const payment = paymentWords(inv, today);
    const returned = inv.type === 'sale_return' || inv.type === 'purchase_return';
    const isChosen = chosen?.id === inv.id;
    return (
      <div
        key={inv.id}
        data-invoice-row
        aria-current={isChosen ? 'true' : undefined}
        onClick={() => choose(inv)}
        className={`flex cursor-pointer flex-wrap items-start gap-x-3 gap-y-2 rounded-2xl px-3 py-2.5 transition-colors ${
          isChosen ? 'bg-[var(--brand-primary-soft)]' : 'hover:bg-[var(--bg-surface-muted)]'
        }`}
      >
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {/* The press itself is answered by the row. */}
            <button
              type="button"
              data-open={inv.id}
              onKeyDown={walk}
              aria-label={`${inv.partyName}، فاکتور ${inv.number}`}
              className="min-w-0 cursor-pointer truncate text-start text-[14px] font-semibold"
            >
              {inv.partyName}
            </button>
            {state && <span className={`rounded-full px-2 py-0.5 text-[12px] font-medium ${STATE_CLASS[state.tone]}`}>{state.words}</span>}
            {returned && <span className="rounded-full bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[12px] text-[var(--text-secondary)]">برگشتی</span>}
            {/* While it waits to be approved; once posted it is history and the sheet says it. */}
            {inv.status === 'draft' && inv.priceChange && (
              <span className="rounded-full bg-[var(--status-warning)]/12 px-2 py-0.5 text-[12px] font-medium text-[var(--status-warning)]">زیر قیمت فهرست</span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[12px] leading-5 text-[var(--text-secondary)]">
            <bdi>{inv.number}</bdi>
            {`، ${goodsWords(inv)}`}
            {workspace.business.settings.enableMoadianPrep && inv.moadianStatus && (
              <span className={inv.moadianStatus.ready ? 'text-[var(--status-success)]' : 'text-[var(--status-warning)]'}>
                {inv.moadianStatus.ready ? '، آماده مودیان' : '، نیاز به کد اقتصادی'}
              </span>
            )}
          </div>
          {wasSentBack(inv) && inv.approval && (
            <p className="mt-0.5 text-[12px] leading-5 text-[var(--status-danger)]">
              {inv.approval.decidedByName}: {inv.approval.reason}
            </p>
          )}
        </div>
        {/* On a phone the money has a line of its own: the total at one end, what is left of it at the other. */}
        <div className="flex shrink-0 basis-full items-baseline justify-between gap-3 tabular-nums sm:block sm:basis-auto sm:text-end">
          <div className="text-[14px] font-bold">
            {money(inv.grandTotalRial)} <span className="text-[12px] font-normal text-[var(--text-secondary)]">تومان</span>
          </div>
          {payment.words && <div className={`text-[12px] leading-5 ${PAYMENT_CLASS[payment.tone]}`}>{payment.words}</div>}
        </div>
        {!wide && (mine(inv) || (wasSentBack(inv) && onSendAgain)) && (
          <div className="flex basis-full justify-end">
            {wasSentBack(inv) && onSendAgain ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSendAgain(inv.id);
                }}
                className="min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-4 text-[13px] font-medium"
              >
                فرستادن دوباره برای تأیید
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  post(inv);
                }}
                className="min-h-11 cursor-pointer rounded-full bg-[var(--brand-primary)] px-5 text-[13px] font-semibold text-white"
              >
                {postLabel(inv)}
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const kept = (n: number, what: string, onContinue?: () => void) =>
    n > 0 &&
    onContinue && (
      <div className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--brand-primary-soft)] px-4 py-2.5 text-[13px]">
        <span>{`${count(n)} ${what} نیمه‌کاره روی این دستگاه دارید.`}</span>
        <button type="button" onClick={onContinue} className="min-h-11 shrink-0 cursor-pointer rounded-full px-4 text-[13px] font-semibold text-[var(--brand-primary)] sm:min-h-9">
          ادامه
        </button>
      </div>
    );

  return (
    <div className="space-y-3">
      {kept(keptInvoices, 'فاکتور', onCreateInvoice)}
      {kept(keptReturns, 'برگشت', onCreateReturn)}

      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1 basis-64">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-tertiary)]" aria-hidden />
          <input
            type="search"
            aria-label="جست‌وجو در فاکتورها"
            placeholder={mode === 'sales' ? 'نام مشتری، شماره فاکتور یا نام کالا' : 'نام تأمین‌کننده، شماره فاکتور یا نام کالا'}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="min-h-11 w-full rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] ps-10 pe-4 text-[14px] outline-none focus:border-[var(--brand-primary)]"
          />
        </label>
        <div role="group" aria-label="صافی فاکتورها" className="flex max-w-full items-center gap-1.5 overflow-x-auto py-0.5">
          {chips.map((c) => {
            const n = c.id === 'all' ? 0 : counts[c.id];
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={filter === c.id}
                onClick={() => setFilter(c.id)}
                className={`min-h-11 cursor-pointer whitespace-nowrap rounded-full border px-3.5 text-[13px] font-medium sm:min-h-9 ${
                  filter === c.id
                    ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white'
                    : c.id === 'late' && n > 0
                      ? 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--status-danger)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                }`}
              >
                {n > 0 ? `${c.label} (${count(n)})` : c.label}
              </button>
            );
          })}
        </div>
      </div>

      {narrowed && found.length > 0 && (
        <p role="status" className="px-1 text-[13px] text-[var(--text-secondary)] tabular-nums">
          {`${count(found.length)} فاکتور، جمع ${money(sums.total)} تومان${sums.owed > 0 ? `، مانده ${money(sums.owed)} تومان` : ''}`}
        </p>
      )}

      <div className={wide ? 'grid grid-cols-[minmax(0,1fr)_360px] items-start gap-4' : ''}>
        <div ref={listRef} className="soft-card space-y-3 p-2">
          {found.length === 0 ? (
            <div className="space-y-3 p-8 text-center text-[14px] text-[var(--text-secondary)]">
              <p>{ofMode.length === 0 ? 'هنوز فاکتوری ثبت نشده است.' : 'فاکتوری با این نشانه پیدا نشد.'}</p>
              {ofMode.length > 0 && (filter !== 'all' || typed !== '') && (
                <button
                  type="button"
                  onClick={() => {
                    setFilter('all');
                    setTyped('');
                  }}
                  className="min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-5 text-[13px] font-medium text-[var(--text-primary)]"
                >
                  نشان دادن همهٔ فاکتورها
                </button>
              )}
            </div>
          ) : (
            days.map((day) => {
              const dayRows = day.invoices.filter((inv) => visible.has(inv.id));
              if (dayRows.length === 0) return null;
              return (
                <section key={day.dayIso}>
                  <h2 className="flex items-baseline justify-between gap-3 px-3 pb-1 pt-2 text-[12px] text-[var(--text-secondary)]">
                    <span className="text-[13px] font-bold text-[var(--text-primary)]">{day.label}</span>
                    {day.postedCount > 0 && <span className="tabular-nums">{`${count(day.postedCount)} فاکتور، ${money(day.postedTotalRial)} تومان`}</span>}
                  </h2>
                  <div className="space-y-0.5">{dayRows.map(row)}</div>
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
                {`${count(Math.min(STEP, rest))} فاکتور دیگر`}
              </button>
            </div>
          )}
        </div>

        {wide && chosen && (
          <section role="region" aria-label="برگهٔ فاکتور" className="sticky top-24 max-h-[calc(100vh-13rem)] space-y-3 overflow-y-auto rounded-3xl bg-[var(--bg-surface-muted)] p-3">
            <ChosenInvoice
              inv={chosen}
              today={today}
              businessName={workspace.business.name}
              state={stateWords(chosen, held)}
              heldReason={held?.[chosen.id]?.reasonFa}
              onPost={mine(chosen) ? () => post(chosen) : undefined}
              postLabel={postLabel(chosen)}
              onSendAgain={wasSentBack(chosen) && onSendAgain ? () => onSendAgain(chosen.id) : undefined}
              onOpen={() => onSelectInvoice(chosen)}
              trace={<SourceTraceButton trace={{ ...chosen.trace, stages: invoiceStages(chosen, workspace.users) }} onInspect={onInspectTrace} />}
            />
          </section>
        )}
      </div>
    </div>
  );
}

function ChosenInvoice({
  inv, today, businessName, state, heldReason, onPost, postLabel, onSendAgain, onOpen, trace,
}: {
  inv: InvoiceRecord;
  today: string;
  businessName: string;
  state: ReturnType<typeof stateWords>;
  heldReason?: string;
  onPost?: () => void;
  postLabel: string;
  onSendAgain?: () => void;
  onOpen: () => void;
  trace: ReactNode;
}) {
  const words = SHEET_WORDS[inv.type];
  const payment = paymentWords(inv, today);
  const posted = inv.status === 'confirmed';
  const owed = posted ? Math.max(0, invoiceOpenBalanceRial(inv)) : 0;
  const isReturn = inv.type === 'sale_return' || inv.type === 'purchase_return';
  return (
    <>
      {/* Read before the button under it is pressed. */}
      {inv.priceChange && <PriceChangeNote change={inv.priceChange} className="rounded-2xl bg-[var(--bg-surface-solid)] px-4 py-3" />}
      <div className="flex flex-wrap items-center gap-2 px-1">
        {onPost && (
          <button type="button" onClick={onPost} className="min-h-10 flex-1 cursor-pointer rounded-full bg-[var(--brand-primary)] px-5 text-[13px] font-semibold text-white">
            {postLabel}
          </button>
        )}
        {onSendAgain && (
          <button type="button" onClick={onSendAgain} className="min-h-10 flex-1 cursor-pointer rounded-full bg-[var(--brand-primary)] px-5 text-[13px] font-semibold text-white">
            فرستادن دوباره برای تأیید
          </button>
        )}
        <button type="button" onClick={onOpen} className="min-h-10 flex-1 cursor-pointer rounded-full border border-[var(--border-control)] bg-[var(--bg-surface-solid)] px-5 text-[13px] font-medium">
          همهٔ جزئیات
        </button>
        <RecordTalkButton
          type="invoice"
          id={inv.id}
          label={`${words.title} ${inv.number}`}
          className="min-h-10 flex-1 cursor-pointer rounded-full border border-[var(--border-control)] bg-[var(--bg-surface-solid)] px-5 text-[13px] font-medium"
        />
        {trace}
      </div>

      <Sheet
        title={`${words.title} ${inv.number}`}
        who={words.who}
        total={words.total}
        businessName={businessName}
        partyName={inv.partyName}
        lines={inv.lines.map((l, i) => ({ key: String(i), name: l.description, qty: `${toPersianDigits(String(l.qty))} ${l.unit}`, amount: money(l.netRial) }))}
        subtotalRial={inv.lines.reduce((sum, l) => sum + l.netRial, 0)}
        discountRial={inv.invoiceDiscountRial ?? 0}
        taxRial={inv.taxTotalRial ?? 0}
        payableRial={inv.grandTotalRial}
        dateLabel={jalaliDateLabel(inv.issueDateIso)}
      />

      {state && (
        <div className="space-y-1 rounded-2xl bg-[var(--bg-surface-solid)] px-4 py-3 text-[13px] leading-6">
          <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-medium ${STATE_CLASS[state.tone]}`}>{state.words}</span>
          {wasSentBack(inv) && inv.approval && (
            <p className="text-[var(--status-danger)]">
              {inv.approval.decidedByName}: {inv.approval.reason}
            </p>
          )}
          {heldReason && <p className="text-[var(--text-secondary)]">{heldReason}</p>}
        </div>
      )}

      {posted && !isReturn && (
        <div className="space-y-1 rounded-2xl bg-[var(--bg-surface-solid)] px-4 py-3 text-[13px] leading-6 tabular-nums">
          <div className="flex justify-between text-[var(--text-secondary)]">
            <span>پرداخت‌شده</span>
            <span>{money(inv.grandTotalRial - owed)}</span>
          </div>
          <div className="flex justify-between font-semibold">
            <span>مانده</span>
            <span>{money(owed)}</span>
          </div>
          {owed > 0 && (
            <div className={`flex justify-between ${PAYMENT_CLASS[payment.tone]}`}>
              <span>سررسید</span>
              <span>{payment.tone === 'late' ? payment.words.replace(/^.*?، /, '') : shortDate(inv.dueDateIso, today)}</span>
            </div>
          )}
        </div>
      )}

    </>
  );
}
