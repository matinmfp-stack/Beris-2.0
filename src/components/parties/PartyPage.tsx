import { useMemo, useState, type ReactNode } from 'react';
import { analyzeSupplierPriceHistory } from '../../engine/accounting.ts';
import { computeCustomerDossierMetrics, computeSupplierDossierMetrics } from '../../engine/catalog.ts';
import { formatToman } from '../../engine/money.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import type {
  CheckRecord, InteractionMessage, InvoiceRecord, Party, PartyActivity, PartyActivityType, PartyBalanceSummary, PaymentPromise, Product, ProductSupplierLink, SourceTrace,
} from '../../engine/types.ts';
import { shortDate } from '../../lib/invoiceList.ts';
import { docLine, type PartyMay } from '../../lib/partyCard.ts';
import {
  ACTIVITY_KINDS, agingParts, buyingLines, chequeLine, contactLog, partyDocs, priceChangeWords, supplyGoodWords, supplyLines, termLines, type ContactEntry,
} from '../../lib/partyPage.ts';
import { DebtReminder } from '../DebtReminder.tsx';
import { DateInput } from '../forms/DateInput.tsx';
import { MoneyInput } from '../forms/MoneyInput.tsx';
import { goToUnreadNumber } from '../forms/TypedNumberInput.tsx';
import { PagedItems } from '../os/ListPager.tsx';
import { PartyButtons, PartyFollowUp, PartyMoney, PartyWho } from './PartyCard.tsx';

const money = (rial: number) => formatToman(rial, { withUnit: false });
const QUIET = 'text-[var(--text-secondary)]';
const DANGER = 'text-[var(--status-danger)]';
/** Tall enough for a finger on a phone, quieter beside a mouse. */
const CHIP = 'min-h-11 cursor-pointer whitespace-nowrap rounded-full px-4 text-[13px] font-medium lg:min-h-9';
const CHIP_OFF = `${CHIP} border border-[var(--border-control)]`;
const CHIP_ON = `${CHIP} bg-[var(--text-primary)] text-[var(--bg-surface-solid)]`;
const FIELD = 'mt-1 min-h-11 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-[14px] text-[var(--text-primary)]';
const FIELD_NAME = 'block text-[13px] text-[var(--text-secondary)]';
const SAVE = 'min-h-11 cursor-pointer rounded-full bg-[var(--brand-primary)] px-5 text-[13px] font-semibold text-white hover:bg-[var(--brand-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50';
const LEAVE = 'min-h-11 cursor-pointer rounded-full px-4 text-[13px] font-medium text-[var(--text-secondary)]';
const FORM = 'space-y-3 rounded-2xl bg-[var(--bg-surface-muted)] p-4';
const ROWS = 'divide-y divide-[var(--border-hairline)]';
/** A row that a finger can press; it reaches a little past the text on both sides, so that its tint under a mouse is not cut at the letters. */
const ROW = '-mx-2 flex min-h-11 items-center gap-3 px-2 py-2';

export interface PartyPageProps {
  party: Party;
  /** Absent for somebody the server does not tell balances to: then nothing about what is owed is said. */
  balance: PartyBalanceSummary | undefined;
  may: PartyMay;
  /** Whether this person is told what goods cost. */
  seesCost: boolean;
  today: string;
  invoices: InvoiceRecord[];
  checks: CheckRecord[];
  messages: InteractionMessage[];
  promises: PaymentPromise[];
  activities: PartyActivity[];
  products: Product[];
  productSuppliers: ProductSupplierLink[];
  onInspectTrace: (trace: SourceTrace) => void;
  onSettle: () => void;
  onEdit?: () => void;
  onOpenInvoice?: (invoice: InvoiceRecord) => void;
  onOpenProductDetail?: (productId: string) => void;
  onSendMessage: (partyId: string, channel: 'sms' | 'bale' | 'eitaa', tone: 'ملایم' | 'رسمی' | 'قاطع', body: string) => Promise<void>;
  onCreatePromise?: (payload: { partyId: string; promisedDateIso: string; amountRial: number; notes?: string }) => Promise<void>;
  onUpdatePromiseStatus?: (promiseId: string, status: 'kept' | 'broken' | 'open') => Promise<void>;
  onLogActivity?: (
    partyId: string,
    payload: { activityType: PartyActivityType; title: string; notes?: string; dateIso: string; nextFollowUpIso?: string }
  ) => Promise<void>;
}

/** One part of the page, named for a screen reader and for the eye alike. */
function Part({ name, beside, children }: { name: string; beside?: ReactNode; children: ReactNode }) {
  return (
    <section role="region" aria-label={name} className="soft-card space-y-3 p-5 text-[13px] leading-6">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 className="text-[15px] font-bold">{name}</h3>
        {beside}
      </div>
      {children}
    </section>
  );
}

const AGE_TONE = { plain: 'bg-[var(--text-tertiary)]', late: 'bg-[var(--status-warning)]', danger: 'bg-[var(--status-danger)]' } as const;

/** How old a debt is: one thin bar, and under it the same in words. */
function DebtAge({ balance }: { balance: PartyBalanceSummary | undefined }) {
  const parts = agingParts(balance);
  if (parts.length === 0) return null;
  const whole = parts.reduce((sum, part) => sum + part.rial, 0);
  return (
    <div className="space-y-2">
      <div aria-hidden className="flex h-1.5 gap-0.5 overflow-hidden rounded-full">
        {parts.map((part) => (
          <span key={part.label} className={`h-full rounded-full ${AGE_TONE[part.tone]}`} style={{ width: `${Math.max(2, (part.rial / whole) * 100)}%` }} />
        ))}
      </div>
      <ul aria-label="سررسید بدهی" className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] leading-6">
        {parts.map((part) => (
          <li key={part.label} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${AGE_TONE[part.tone]}`} />
            <span className={`pe-1 ${QUIET}`}>{part.label}</span>
            <span className="font-semibold tabular-nums">{`${money(part.rial)} تومان`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What was said in a call or a visit: what it was, what was said, and the day to call again if there is one. */
function NoteForm({ today, onSave, onLeave }: { today: string; onSave: (payload: { activityType: PartyActivityType; title: string; nextFollowUpIso?: string }) => Promise<void>; onLeave: () => void }) {
  const [kind, setKind] = useState<PartyActivityType>('call');
  const [said, setSaid] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      noValidate
      aria-label="یادداشت تماس"
      className={FORM}
      onSubmit={async (e) => {
        e.preventDefault();
        if (goToUnreadNumber(e.currentTarget)) return;
        setBusy(true);
        setProblem(null);
        try {
          await onSave({ activityType: kind, title: said.trim(), nextFollowUpIso: next || undefined });
        } catch (err) {
          setProblem(err instanceof Error && err.message ? err.message : 'یادداشت ثبت نشد. دوباره بزنید.');
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[170px_minmax(0,1fr)_190px]">
        <label className={FIELD_NAME}>
          چه بود
          <select value={kind} onChange={(e) => setKind(e.target.value as PartyActivityType)} className={FIELD}>
            {ACTIVITY_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
        </label>
        <label className={FIELD_NAME}>
          چه گفته شد
          <input type="text" value={said} maxLength={200} onChange={(e) => setSaid(e.target.value)} className={FIELD} />
        </label>
        <DateInput label="پیگیری بعدی (اختیاری)" min={today} value={next} onChange={setNext} className={FIELD} labelClassName={FIELD_NAME} />
      </div>
      {problem && <p role="alert" className={DANGER}>{problem}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy || said.trim().length < 2} className={SAVE}>ثبت یادداشت</button>
        <button type="button" onClick={onLeave} className={LEAVE}>انصراف</button>
      </div>
    </form>
  );
}

/** A promise to pay: the day and how much. */
function PromiseForm({ today, onSave, onLeave }: { today: string; onSave: (payload: { promisedDateIso: string; amountRial: number }) => Promise<void>; onLeave: () => void }) {
  const [day, setDay] = useState(today);
  const [amountRial, setAmountRial] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      noValidate
      aria-label="قول پرداخت"
      className={FORM}
      onSubmit={async (e) => {
        e.preventDefault();
        setProblem(null);
        if (goToUnreadNumber(e.currentTarget)) return;
        if (!day || day < today) return setProblem('تاریخ قول پرداخت باید امروز یا پس از آن باشد.');
        if (!amountRial) return setProblem('مبلغ قول پرداخت را بنویسید.');
        setBusy(true);
        try {
          await onSave({ promisedDateIso: day, amountRial });
        } catch (err) {
          setProblem(err instanceof Error && err.message ? err.message : 'قول پرداخت ثبت نشد. دوباره بزنید.');
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <DateInput label="تاریخ قول پرداخت" min={today} value={day} onChange={setDay} className={FIELD} labelClassName={FIELD_NAME} />
        <MoneyInput label="مبلغ قول پرداخت" valueRial={amountRial} onChange={setAmountRial} className={FIELD} labelClassName={FIELD_NAME} />
      </div>
      {problem && <p role="alert" className={DANGER}>{problem}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy} className={SAVE}>ثبت قول پرداخت</button>
        <button type="button" onClick={onLeave} className={LEAVE}>انصراف</button>
      </div>
    </form>
  );
}

const STATE_TONE: Record<ContactEntry['tone'], string> = {
  plain: QUIET,
  waiting: 'text-[var(--brand-gold)]',
  good: 'text-[var(--status-success)]',
  danger: DANGER,
};

/** The whole page of one customer or supplier: who and how much, then what was said, the documents, and what is known of the trade. */
export function PartyPage({
  party, balance, may, seesCost, today, invoices, checks, messages, promises, activities, products, productSuppliers,
  onInspectTrace, onSettle, onEdit, onOpenInvoice, onOpenProductDetail, onSendMessage, onCreatePromise, onUpdatePromiseStatus, onLogActivity,
}: PartyPageProps) {
  const [form, setForm] = useState<'note' | 'promise' | 'remind' | null>(null);
  const [onlyUnpaid, setOnlyUnpaid] = useState(false);

  const owedShown = !!balance;
  const owes = !!balance && balance.netReceivableRial > 0;
  const sells = party.type !== 'supplier';
  const buys = party.type !== 'customer';

  const docs = useMemo(() => partyDocs(party.id, invoices), [party.id, invoices]);
  const log = useMemo(() => contactLog(party.id, { activities, promises, messages }, today), [party.id, activities, promises, messages, today]);
  const cheques = useMemo(
    () => checks.filter((c) => c.partyId === party.id).sort((a, b) => b.dueDateIso.localeCompare(a.dueDateIso)),
    [checks, party.id]
  );
  const terms = termLines(party);
  const buying = useMemo(() => (sells ? computeCustomerDossierMetrics(party.id, invoices) : null), [sells, party.id, invoices]);
  const supply = useMemo(() => (buys ? computeSupplierDossierMetrics(party.id, invoices, productSuppliers) : null), [buys, party.id, invoices, productSuppliers]);
  const brought = useMemo(() => (buys ? productSuppliers.filter((link) => link.supplierId === party.id) : []), [buys, productSuppliers, party.id]);
  const priceChanges = useMemo(
    () =>
      buys && seesCost
        ? analyzeSupplierPriceHistory(invoices, products).filter(
            (d) => d.deltaPct !== 0 && (brought.some((link) => link.productId === d.productId) || d.latestSupplierName === party.name)
          )
        : [],
    [buys, seesCost, invoices, products, brought, party.name]
  );
  const productName = useMemo(() => new Map(products.map((p) => [p.id, p.name])), [products]);

  const mayNote = may.log && !!onLogActivity;
  const mayPromise = may.promise && !!onCreatePromise && owes;
  const mayRemind = may.remind && owes;
  const writes = mayNote || mayPromise || mayRemind;
  const toggle = (which: NonNullable<typeof form>) => setForm(form === which ? null : which);

  const buyingSaid = buyingLines(buying);
  const supplySaid = supplyLines(supply);
  const unpaidOffered = owedShown && docs.unpaid.length > 0 && docs.unpaid.length < docs.all.length;
  const docsShown = onlyUnpaid && unpaidOffered ? docs.unpaid : docs.all;

  const contact = (writes || log.length > 0 || party.nextFollowUpIso) && (
    <Part
      name="تماس و پیگیری"
      beside={
        writes && (
          <div className="flex flex-wrap items-center gap-2">
            {mayNote && <button type="button" aria-expanded={form === 'note'} onClick={() => toggle('note')} className={form === 'note' ? CHIP_ON : CHIP_OFF}>یادداشت تماس</button>}
            {mayPromise && <button type="button" aria-expanded={form === 'promise'} onClick={() => toggle('promise')} className={form === 'promise' ? CHIP_ON : CHIP_OFF}>قول پرداخت</button>}
            {mayRemind && <button type="button" aria-expanded={form === 'remind'} onClick={() => toggle('remind')} className={form === 'remind' ? CHIP_ON : CHIP_OFF}>یادآوری بدهی</button>}
          </div>
        )
      }
    >
      <PartyFollowUp party={party} />
      {form === 'note' && mayNote && (
        <NoteForm
          today={today}
          onLeave={() => setForm(null)}
          onSave={async (payload) => {
            await onLogActivity!(party.id, { ...payload, notes: undefined, dateIso: today });
            setForm(null);
          }}
        />
      )}
      {form === 'promise' && mayPromise && (
        <PromiseForm
          today={today}
          onLeave={() => setForm(null)}
          onSave={async (payload) => {
            await onCreatePromise!({ partyId: party.id, ...payload, notes: '' });
            setForm(null);
          }}
        />
      )}
      {form === 'remind' && mayRemind && balance && (
        <div className={FORM}>
          <DebtReminder
            party={party}
            balance={balance}
            onCancel={() => setForm(null)}
            onSave={async (channel, tone, body) => {
              await onSendMessage(party.id, channel, tone, body);
              setForm(null);
            }}
          />
        </div>
      )}
      {log.length === 0 ? (
        writes && <p className={QUIET}>هنوز چیزی یادداشت نشده است.</p>
      ) : (
        <ul className={ROWS}>
          <PagedItems items={log} pageSize={6} resetKey={party.id}>
            {(entry) => (
              <li key={`${entry.kind}_${entry.id}`} className="flex gap-3 py-2.5">
                <div className={`w-[4.5rem] shrink-0 text-[12px] leading-6 tabular-nums ${QUIET}`}>{entry.dayIso === today ? 'امروز' : shortDate(entry.dayIso, today)}</div>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <div data-title className="font-medium">{entry.title}</div>
                    {entry.state && <div className={`shrink-0 text-[12px] font-semibold ${STATE_TONE[entry.tone]}`}>{entry.state}</div>}
                  </div>
                  {entry.detail && <p className={`whitespace-pre-line ${QUIET}`}>{entry.detail}</p>}
                  {(entry.by || entry.next) && <p className={`text-[12px] ${QUIET}`}>{[entry.by, entry.next].filter(Boolean).join('، ')}</p>}
                  {may.promise && onUpdatePromiseStatus && entry.openPromiseId && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button type="button" onClick={() => onUpdatePromiseStatus(entry.openPromiseId!, 'kept')} className={CHIP_OFF}>پرداخت شد</button>
                      <button type="button" onClick={() => onUpdatePromiseStatus(entry.openPromiseId!, 'broken')} className={CHIP_OFF}>پرداخت نشد</button>
                    </div>
                  )}
                  {may.promise && onUpdatePromiseStatus && entry.closedPromiseId && (
                    <button type="button" onClick={() => onUpdatePromiseStatus(entry.closedPromiseId!, 'open')} className="min-h-11 cursor-pointer text-[12px] font-medium text-[var(--brand-primary)] lg:min-h-0">
                      برگرداندن
                    </button>
                  )}
                </div>
              </li>
            )}
          </PagedItems>
        </ul>
      )}
    </Part>
  );

  const documents = docs.all.length > 0 && (
    <Part
      name="فاکتورها"
      beside={
        unpaidOffered && (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-pressed={!onlyUnpaid} onClick={() => setOnlyUnpaid(false)} className={onlyUnpaid ? CHIP_OFF : CHIP_ON}>{`همه (${toPersianDigits(docs.all.length)})`}</button>
            <button type="button" aria-pressed={onlyUnpaid} onClick={() => setOnlyUnpaid(true)} className={onlyUnpaid ? CHIP_ON : CHIP_OFF}>{`تسویه‌نشده (${toPersianDigits(docs.unpaid.length)})`}</button>
          </div>
        )
      }
    >
      <div className={ROWS}>
        <PagedItems items={docsShown} pageSize={8} resetKey={`${party.id}_${onlyUnpaid}`}>
          {(inv) => {
            const doc = docLine(inv, today, owedShown);
            const inside = (
              <>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{doc.title}</span>
                    <span className={`text-[12px] tabular-nums ${QUIET}`} dir="ltr">{toPersianDigits(inv.number)}</span>
                  </span>
                  {/* What is owed and how late is never cut short, however narrow the screen. */}
                  {doc.words && <span className={`block text-[12px] leading-5 ${doc.late ? DANGER : QUIET}`}>{doc.words}</span>}
                </span>
                <span className="shrink-0 text-end font-semibold tabular-nums">{money(inv.grandTotalRial)}</span>
              </>
            );
            return onOpenInvoice ? (
              <button key={inv.id} type="button" data-doc={inv.number} onClick={() => onOpenInvoice(inv)} className={`${ROW} w-full cursor-pointer text-start hover:bg-[var(--bg-surface-muted)]`}>
                {inside}
              </button>
            ) : (
              <div key={inv.id} data-doc={inv.number} className={ROW}>{inside}</div>
            );
          }}
        </PagedItems>
      </div>
    </Part>
  );

  const agreed = terms.length > 0 && (
    <Part name="شرایط همکاری">
      <dl className="space-y-1.5">
        {terms.map((line) => (
          <div key={line.label} className="flex items-baseline justify-between gap-4">
            <dt className={QUIET}>{line.label}</dt>
            <dd className="text-end font-medium tabular-nums">{line.value}</dd>
          </div>
        ))}
      </dl>
    </Part>
  );

  const theirBuying = buyingSaid.length > 0 && buying && (
    <Part name="خرید او">
      <div className="space-y-0.5">{buyingSaid.map((said) => <p key={said} className="tabular-nums">{said}</p>)}</div>
      {buying.topProducts.length > 0 && (
        <div className="space-y-1.5">
          <p className={QUIET}>بیشتر این‌ها را می‌خرد:</p>
          <div className={ROWS}>
            {buying.topProducts.map((tp) => {
              const inside = (
                <>
                  <span className="min-w-0 flex-1 truncate">{tp.description}</span>
                  <span className={`shrink-0 tabular-nums ${QUIET}`}>{`${toPersianDigits(tp.totalQty)} ${tp.unit}`}</span>
                </>
              );
              return tp.productId && onOpenProductDetail ? (
                <button key={tp.productId} type="button" onClick={() => onOpenProductDetail(tp.productId!)} className={`${ROW} w-full cursor-pointer text-start font-medium text-[var(--brand-primary)] hover:bg-[var(--bg-surface-muted)]`}>{inside}</button>
              ) : (
                <div key={tp.productId ?? tp.description} className={ROW}>{inside}</div>
              );
            })}
          </div>
        </div>
      )}
    </Part>
  );

  const brings = [party.suppliedCategories?.length ? `می‌آورد: ${party.suppliedCategories.join('، ')}` : '', party.suppliedBrands?.length ? `برندها: ${party.suppliedBrands.join('، ')}` : ''].filter(Boolean);
  const buyingFromThem = buys && (supplySaid.length > 0 || brings.length > 0 || brought.length > 0 || priceChanges.length > 0) && (
    <Part name="خرید از او">
      {(supplySaid.length > 0 || brings.length > 0) && (
        <div className="space-y-0.5">
          {supplySaid.map((said) => <p key={said} className="tabular-nums">{said}</p>)}
          {brings.map((said) => <p key={said} className={QUIET}>{said}</p>)}
        </div>
      )}
      {brought.length > 0 && (
        <div className="space-y-1">
          <p className={QUIET}>{`کالاهایی که از او می‌خرید (${toPersianDigits(brought.length)})`}</p>
          <div className={ROWS}>
            <PagedItems items={brought} pageSize={6} resetKey={party.id}>
              {(link) => {
                const name = productName.get(link.productId);
                const words = supplyGoodWords(link);
                if (!name) return null;
                return (
                  <div key={link.id} className="py-2">
                    {onOpenProductDetail ? (
                      <button type="button" onClick={() => onOpenProductDetail(link.productId)} className="min-h-11 cursor-pointer text-start font-medium text-[var(--brand-primary)] lg:min-h-0">{name}</button>
                    ) : (
                      <div className="font-medium">{name}</div>
                    )}
                    {words && <div className={`text-[12px] leading-5 tabular-nums ${QUIET}`}>{words}</div>}
                  </div>
                );
              }}
            </PagedItems>
          </div>
        </div>
      )}
      {priceChanges.length > 0 && (
        <div className="space-y-1">
          <p className={QUIET}>قیمت این‌ها در آخرین خرید عوض شد</p>
          <div className={ROWS}>
            <PagedItems items={priceChanges} pageSize={4} resetKey={party.id}>
              {(change) => {
                const said = priceChangeWords(change);
                return (
                  <div key={change.productId} className="flex items-baseline justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{change.productName}</div>
                      {said && <div className={`text-[12px] leading-5 ${said.tone === 'danger' ? DANGER : 'text-[var(--status-success)]'}`}>{said.words}</div>}
                    </div>
                    <div className="shrink-0 font-semibold tabular-nums">{money(change.latestUnitCostRial)}</div>
                  </div>
                );
              }}
            </PagedItems>
          </div>
        </div>
      )}
    </Part>
  );

  const theirCheques = cheques.length > 0 && (
    <Part name="چک‌ها">
      <div className={ROWS}>
        <PagedItems items={cheques} pageSize={6} resetKey={party.id}>
          {(check) => {
            const line = chequeLine(check, today);
            return (
              <div key={check.id} className="flex items-baseline justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="truncate font-medium">{line.title}</div>
                  <div className={`truncate text-[12px] leading-5 ${line.tone === 'danger' ? DANGER : QUIET}`}>{line.words}</div>
                </div>
                <div className="shrink-0 font-semibold tabular-nums">{money(check.amountRial)}</div>
              </div>
            );
          }}
        </PagedItems>
      </div>
    </Part>
  );

  const beside = agreed || theirBuying || buyingFromThem || theirCheques;

  return (
    <div className="space-y-4">
      {/* Who, how to reach them, who owes whom, and what this person may do: the words of the card */}
      <section role="region" aria-label={party.name} className="soft-card space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
          <div className="min-w-0 space-y-1">
            <PartyWho party={party} />
            {party.address && <p className={`text-[13px] leading-6 ${QUIET}`}>{`نشانی: ${party.address}`}</p>}
          </div>
          <div className="text-[13px] leading-6">
            <PartyMoney party={party} balance={balance} />
          </div>
        </div>
        <DebtAge balance={balance} />
        <div className="flex flex-wrap items-center gap-2">
          <PartyButtons balance={balance} may={may} onSettle={onSettle} onEdit={onEdit}>
            {balance && (
              <button type="button" onClick={() => onInspectTrace(balance.trace)} className="min-h-11 cursor-pointer rounded-full px-3 text-[13px] font-medium text-[var(--brand-primary)] lg:min-h-10">
                این مبلغ از کجاست؟
              </button>
            )}
          </PartyButtons>
        </div>
      </section>

      {/* What is done here every day on one side; what is only looked up, beside it */}
      <div className={beside ? 'grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]' : ''}>
        <div className="min-w-0 space-y-4">
          {contact}
          {documents}
        </div>
        {beside && (
          <div className="min-w-0 space-y-4">
            {agreed}
            {theirBuying}
            {buyingFromThem}
            {theirCheques}
          </div>
        )}
      </div>
    </div>
  );
}
