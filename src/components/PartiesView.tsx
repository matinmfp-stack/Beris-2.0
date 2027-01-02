import { useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  CalendarCheck,
  Edit3,
  History,
  MapPin,
  MessageSquare,
  Package,
  Phone,
  Plus,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { analyzeSupplierPriceHistory, BALANCE_NOT_SHOWN_FA, computeCustomerLtv, invoiceOpenBalanceRial, knownPartyBalances } from '../engine/accounting.ts';
import { computeCustomerDossierMetrics, computeSupplierDossierMetrics } from '../engine/catalog.ts';
import { jalaliDateLabel, todayIsoDate } from '../engine/jalali.ts';
import { formatToman } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type {
  CheckRecord,
  InteractionMessage,
  InvoiceRecord,
  JournalEntry,
  Party,
  PartyActivity,
  PartyActivityType,
  PartyBalanceSummary,
  PartyMergePreview,
  PaymentPromise,
  Product,
  ProductSupplierLink,
  SourceTrace,
} from '../engine/types.ts';
import { DebtReminder } from './DebtReminder.tsx';
import { DateInput } from './forms/DateInput.tsx';
import { MoneyInput } from './forms/MoneyInput.tsx';
import { goToUnreadNumber } from './forms/TypedNumberInput.tsx';
import { PartyMergeChoice } from './PartyMergeChoice.tsx';
import { SourceTraceButton } from './SourceTraceButton.tsx';
import type { PartySide } from '../lib/partyDraft.ts';
import { PARTY_DESK_START, groupLabel, groupOfParty, likelyTwice, onSide, partyDeskView, partyListName, sidesToShow, stepsToShow, type PartyDeskState } from '../lib/partyList.ts';
import { PagedItems } from './os/ListPager.tsx';
import { MoreDetails } from './os/MoreDetails.tsx';
import { PartyDesk } from './parties/PartyDesk.tsx';

const PROMISE_FIELD = 'w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)]';

interface PartiesViewProps {
  parties: Party[];
  invoices: InvoiceRecord[];
  checks: CheckRecord[];
  journalEntries: JournalEntry[];
  /** Worked out by the server for somebody who does not see the journal; see `knownPartyBalances`. */
  partyBalances?: PartyBalanceSummary[];
  messages: InteractionMessage[];
  paymentPromises?: PaymentPromise[];
  products?: Product[];
  productSuppliers?: ProductSupplierLink[];
  partyActivities?: PartyActivity[];
  initialSelectedPartyId?: string | null;
  onClearInitialParty?: () => void;
  searchQuery: string;
  onInspectTrace: (trace: SourceTrace) => void;
  /** Which of the two this person may add; the server decides the same. Nobody, when it is not said. */
  mayAdd?: { customer: boolean; supplier: boolean };
  /** `name` is what was searched for and not found, to start the sheet with. */
  onOpenNewParty: (kind: 'customer' | 'supplier', name?: string) => void;
  onEditParty?: (party: Party) => void;
  onOpenSettlement: (partyId: string) => void;
  onSendMessage: (partyId: string, channel: 'sms' | 'bale' | 'eitaa', tone: 'ملایم' | 'رسمی' | 'قاطع', body: string) => Promise<void>;
  onMergeDuplicate?: (primaryPartyId: string, duplicatePartyId: string) => Promise<void>;
  onPreviewMerge?: (firstPartyId: string, secondPartyId: string) => Promise<PartyMergePreview>;
  onCreatePromise?: (payload: {
    partyId: string;
    promisedDateIso: string;
    amountRial: number;
    notes?: string;
  }) => Promise<void>;
  onUpdatePromiseStatus?: (promiseId: string, status: 'kept' | 'broken' | 'open') => Promise<void>;
  onLogActivity?: (
    partyId: string,
    payload: {
      activityType: PartyActivityType;
      title: string;
      notes?: string;
      dateIso: string;
      nextFollowUpIso?: string;
    }
  ) => Promise<void>;
  onOpenProductDetail?: (productId: string) => void;
}


/** How many of the pairs that may be one party are shown before a person asks for more. */
const PAIRS_STEP = 5;


const TIER_LABELS: Record<string, string> = {
  standard: 'استاندارد',
  wholesale: 'عمده / همکار',
  institutional: 'بیمارستانی / سازمانی',
  vip: 'ویژه (VIP)',
};

const ACTIVITY_LABELS: Record<PartyActivityType, string> = {
  call: 'تماس تلفنی',
  visit: 'بازدید حضوری / ویزیت',
  complaint: 'شکایت / نارضایتی',
  return_note: 'یادداشت مرجوعی',
  buyer_note: 'یادداشت تدارکات / خرید',
  follow_up: 'پیگیری دوره‌ای',
};

export function PartiesView({
  parties,
  invoices,
  checks,
  journalEntries,
  partyBalances,
  messages,
  paymentPromises = [],
  products = [],
  productSuppliers = [],
  partyActivities = [],
  initialSelectedPartyId,
  onClearInitialParty,
  searchQuery,
  onInspectTrace,
  mayAdd,
  onOpenNewParty,
  onEditParty,
  onOpenSettlement,
  onSendMessage,
  onMergeDuplicate,
  onPreviewMerge,
  onCreatePromise,
  onUpdatePromiseStatus,
  onLogActivity,
  onOpenProductDetail,
}: PartiesViewProps) {
  const sides = useMemo(() => sidesToShow(parties, mayAdd), [parties, mayAdd]);
  const [wantedSide, setWantedSide] = useState<PartySide>('customer');
  // A buyer has no list of customers: the page opens on the one list they have.
  const side = sides.includes(wantedSide) ? wantedSide : sides[0];
  const [desk, setDesk] = useState<PartyDeskState>(PARTY_DESK_START);
  const [selectedPartyId, setSelectedPartyId] = useState<string>(initialSelectedPartyId || '');
  /** On a phone the chosen party takes the place of the list until the person goes back. */
  const [opened, setOpened] = useState(false);
  const [pairsShown, setPairsShown] = useState(0);
  const [profileTab, setProfileTab] = useState<
    'summary' | 'activities' | 'invoices' | 'checks' | 'promises' | 'messages'
  >('summary');
  const [promiseDate, setPromiseDate] = useState(todayIsoDate());
  const [promiseAmountRial, setPromiseAmountRial] = useState<number | null>(null);
  const [promiseError, setPromiseError] = useState<string | null>(null);
  const [promiseNotes, setPromiseNotes] = useState('');

  // Activity Log Form
  const [actType, setActType] = useState<PartyActivityType>('call');
  const [actTitle, setActTitle] = useState('');
  const [actNotes, setActNotes] = useState('');
  const [actNextDate, setActNextDate] = useState('');
  const [actBusy, setActBusy] = useState(false);

  useEffect(() => {
    if (!initialSelectedPartyId) return;
    const found = parties.find((p) => p.id === initialSelectedPartyId);
    if (found) {
      // A party opened from another page is shown in its list too, however far down it stands.
      const itsSide: PartySide = onSide(found, side) ? side : found.type === 'supplier' ? 'supplier' : 'customer';
      setWantedSide(itsSide);
      setDesk({ ...PARTY_DESK_START, shown: stepsToShow(parties, itsSide, found.id) });
      setSelectedPartyId(found.id);
      setOpened(true);
      onClearInitialParty?.();
    }
    // Only a new request moves the list; the list the person is on is not one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSelectedPartyId, parties, onClearInitialParty]);

  const today = todayIsoDate();
  const summaryByPartyId = useMemo(
    () => new Map(
        knownPartyBalances({ partyBalances, parties, invoices, checks, journalEntries }, today).map((s) => [s.partyId, s])
      ),
    [partyBalances, parties, invoices, checks, journalEntries, today]
  );
  const canMerge = !!onMergeDuplicate && !!onPreviewMerge;
  // Looked for only where two can be made one; it compares every name with every other.
  const duplicates = useMemo(() => (canMerge ? likelyTwice(parties) : []), [canMerge, parties]);
  const ltvByPartyId = useMemo(
    () => new Map(computeCustomerLtv(parties, invoices).map((l) => [l.partyId, l])),
    [parties, invoices]
  );
  const allPriceHistory = useMemo(() => analyzeSupplierPriceHistory(invoices, products), [invoices, products]);

  const view = useMemo(
    () => partyDeskView({ parties, balances: summaryByPartyId, todayIso: today, side, state: desk, searchQuery }),
    [parties, summaryByPartyId, today, side, desk, searchQuery]
  );

  // The card beside the rows is of somebody who is drawn in them: the one chosen, or the first.
  const activeParty = (view.rows.slice(0, desk.shown).find((row) => row.party.id === selectedPartyId) ?? view.rows[0])?.party;
  const activeGroup = activeParty ? groupOfParty(activeParty) : null;
  const activeSummary = activeParty ? summaryByPartyId.get(activeParty.id) : undefined;
  const activeLtv = activeParty ? ltvByPartyId.get(activeParty.id) : undefined;

  const isSupplierProfile = activeParty ? activeParty.type === 'supplier' || activeParty.type === 'both' : false;
  const isCustomerProfile = activeParty ? activeParty.type === 'customer' || activeParty.type === 'both' : false;

  const customerMetrics = activeParty && isCustomerProfile ? computeCustomerDossierMetrics(activeParty.id, invoices) : null;
  const supplierMetrics =
    activeParty && isSupplierProfile ? computeSupplierDossierMetrics(activeParty.id, invoices, productSuppliers) : null;

  const partyInvoices = activeParty ? invoices.filter((i) => i.partyId === activeParty.id) : [];
  const partyChecks = activeParty ? checks.filter((c) => c.partyId === activeParty.id) : [];
  const partyMessages = activeParty ? messages.filter((m) => m.partyId === activeParty.id) : [];
  const partyPromises = activeParty ? paymentPromises.filter((pr) => pr.partyId === activeParty.id) : [];
  const activePartyActivities = activeParty ? partyActivities.filter((a) => a.partyId === activeParty.id) : [];
  const supplierLinkedCatalog = activeParty ? productSuppliers.filter((ps) => ps.supplierId === activeParty.id) : [];
  const supplierPriceDeltas = activeParty
    ? allPriceHistory.filter((d) =>
        supplierLinkedCatalog.some((l) => l.productId === d.productId) || d.latestSupplierName === activeParty.name
      )
    : [];

  const remainingCreditRial =
    activeParty && activeSummary
      ? Math.max(0, activeParty.creditLimitRial - Math.max(0, activeSummary.netReceivableRial))
      : 0;

  // Said beside the closed dossier details, so a warning inside is never out of sight.
  const dossierWarnings: string[] = [];
  if (activeSummary && activeSummary.bouncedChecksCount > 0) {
    dossierWarnings.push(`${toPersianDigits(activeSummary.bouncedChecksCount)} چک برگشتی`);
  }
  if (activeSummary && activeSummary.maxOverdueDays > 0) {
    dossierWarnings.push(`${toPersianDigits(activeSummary.maxOverdueDays)} روز تأخیر سررسید`);
  }

  const addable = (['customer', 'supplier'] as const).filter((side) => mayAdd?.[side]);

  return (
    <div className="space-y-5 pb-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{partyListName(sides)}</h1>
        </div>
        {/* One button for each, so that nobody is asked which of the two they mean */}
        <div className="flex flex-wrap items-center gap-2">
          {addable.map((kind) => {
            const main = addable.length === 1 || kind === side;
            return (
              <button
                key={kind}
                type="button"
                onClick={() => onOpenNewParty(kind)}
                className={`inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-full text-sm font-semibold cursor-pointer transition-colors ${
                  main
                    ? 'bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white'
                    : 'border border-[var(--brand-primary)] text-[var(--brand-primary)]'
                }`}
              >
                <Plus className="w-4 h-4" />
                <span>{kind === 'customer' ? 'مشتری تازه' : 'تأمین‌کنندهٔ تازه'}</span>
              </button>
            );
          })}
        </div>
      </div>

      <PartyDesk
        side={side}
        sides={sides}
        onSide={(next) => {
          // The word stays, so that what was not found here is looked for there; a filter or group of this list does not.
          setWantedSide(next);
          setDesk({ ...PARTY_DESK_START, typed: desk.typed });
        }}
        state={desk}
        onState={setDesk}
        view={view}
        chosenId={activeParty?.id}
        onChoose={(partyId, open) => {
          setSelectedPartyId(partyId);
          if (open) setOpened(true);
        }}
        mayAdd={mayAdd}
        onAdd={onOpenNewParty}
        opened={opened && !!activeParty}
        onBack={() => setOpened(false)}
        note={
          duplicates.length > 0 && (
            <div role="note" aria-label="شاید دو بار ثبت شده" className="space-y-2 rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-2">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <p className="text-[13px] leading-6">{`شاید ${toPersianDigits(duplicates.length)} مورد دو بار ثبت شده باشد.`}</p>
                <button
                  type="button"
                  aria-expanded={pairsShown > 0}
                  onClick={() => setPairsShown(pairsShown > 0 ? 0 : PAIRS_STEP)}
                  className="min-h-11 cursor-pointer rounded-full px-3 text-[13px] font-bold text-[var(--brand-primary)] sm:min-h-9"
                >
                  {pairsShown > 0 ? 'بستن' : 'دیدن'}
                </button>
              </div>
              {pairsShown > 0 && (
                <div className="space-y-2 pb-1">
                  {duplicates.slice(0, pairsShown).map((d) => (
                    <div
                      key={`${d.primaryPartyId}_${d.duplicatePartyId}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg-surface)] p-2.5 text-[13px]"
                    >
                      <span>
                        <strong>{d.primaryPartyName}</strong> و <strong>{d.duplicatePartyName}</strong>
                        {`، ${d.why}`}
                      </span>
                      {onMergeDuplicate && onPreviewMerge && (
                        <PartyMergeChoice partyIds={[d.primaryPartyId, d.duplicatePartyId]} onPreview={onPreviewMerge} onMerge={onMergeDuplicate} />
                      )}
                    </div>
                  ))}
                  {duplicates.length > pairsShown && (
                    <button
                      type="button"
                      onClick={() => setPairsShown(pairsShown + PAIRS_STEP)}
                      className="min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-5 text-[13px] font-medium sm:min-h-9"
                    >
                      {`${toPersianDigits(Math.min(PAIRS_STEP, duplicates.length - pairsShown))} مورد دیگر`}
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        }
        aside={
          activeParty && (
            <>
            <div className="soft-card p-5 space-y-4">
              {/* Header */}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold">{activeParty.name}</h2>
                    <span className="text-xs text-[var(--text-secondary)]">
                      · {activeParty.type === 'supplier' ? 'تأمین‌کننده' : activeParty.type === 'both' ? 'مشتری و تأمین‌کننده' : 'مشتری'}
                      {activeGroup ? ` (${groupLabel(activeGroup)})` : ''}
                    </span>
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] flex flex-wrap items-center gap-2 tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Phone className="w-3.5 h-3.5" />
                      {toPersianDigits(activeParty.phone || 'ثبت نشده')}
                    </span>
                    {activeParty.secondaryPhone && (
                      <span>· {toPersianDigits(activeParty.secondaryPhone)}</span>
                    )}
                    {activeParty.contactPerson && <span>· رابط: {activeParty.contactPerson}</span>}
                    {activeParty.city && (
                      <span className="inline-flex items-center gap-1">
                        · <MapPin className="w-3 h-3" /> {activeParty.city}
                      </span>
                    )}
                  </div>
                  {activeParty.address && (
                    <div className="text-xs text-[var(--text-secondary)]">نشانی: {activeParty.address}</div>
                  )}
                </div>

                <div className="text-left space-y-2">
                  {activeSummary ? (
                  <>
                  <div className="flex items-center gap-2 justify-end">
                    <SourceTraceButton trace={activeSummary.trace} onInspect={onInspectTrace} />
                    <span className="text-lg font-bold tabular-nums text-[var(--brand-primary)]">
                      {formatToman(Math.abs(activeSummary.netReceivableRial))}
                    </span>
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)]">
                    {activeSummary.netReceivableRial > 0
                      ? 'بدهکار به شما'
                      : activeSummary.netReceivableRial < 0
                        ? 'طلبکار از شما'
                        : 'تسویه'}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] flex items-center gap-1 justify-end">
                    <ShieldAlert className="w-3.5 h-3.5" />
                    <span>
                      امتیاز ریسک: {activeSummary.riskLevel} ({toPersianDigits(activeSummary.riskScore)} از ۱۰۰)
                    </span>
                  </div>
                  </>
                  ) : (
                    <div className="text-xs text-[var(--text-secondary)]">{BALANCE_NOT_SHOWN_FA}</div>
                  )}
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {onEditParty && (
                      <button
                        type="button"
                        onClick={() => onEditParty(activeParty)}
                        className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>ویرایش پرونده</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenSettlement(activeParty.id)}
                      className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-full bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] hover:bg-[var(--brand-primary)] hover:text-white text-xs font-medium transition-colors cursor-pointer"
                    >
                      <Banknote className="w-3.5 h-3.5" />
                      <span>ثبت دریافت / پرداخت وجه</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Terms, behaviour, supply record, advice and aging: one click away */}
              <MoreDetails
                pageId="party-dossier"
                hint={
                  dossierWarnings.length > 0 ? (
                    <span className="font-semibold text-[var(--status-danger)]">{dossierWarnings.join(' · ')}</span>
                  ) : (
                    'اعتبار، الگوی خرید و راهنمای دستیار'
                  )
                }
                sections={[
                  {
                    id: 'terms',
                    label: 'اعتبار و سررسید',
                    content: () => (
                      <>
                {/* Commercial Terms Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-3 rounded-2xl bg-[var(--bg-canvas)] text-xs tabular-nums">
                  <div>
                    <div className="text-[var(--text-secondary)]">سقف و مانده اعتبار</div>
                    <div className="font-semibold mt-0.5">{formatToman(activeParty.creditLimitRial)}</div>
                    {activeSummary && (
                      <div className="text-[12px] text-[var(--status-success)]">
                        باقی‌مانده: {formatToman(remainingCreditRial)}
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-[var(--text-secondary)]">تعرفه و تسویه</div>
                    <div className="font-semibold mt-0.5">
                      {TIER_LABELS[activeParty.pricingTier || 'standard']} ·{' '}
                      {toPersianDigits(activeParty.paymentTermsDays ?? 30)} روز
                    </div>
                    {(activeParty.contractDiscountBps ?? 0) > 0 && (
                      <div className="text-[12px] text-[var(--brand-primary)]">
                        تخفیف قراردادی: {toPersianDigits((activeParty.contractDiscountBps ?? 0) / 100)}٪
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-[var(--text-secondary)]">مسئول فروش / بازاریاب</div>
                    <div className="font-semibold mt-0.5">{activeParty.assignedSalespersonName || 'تعیین نشده'}</div>
                    {activeParty.nationalOrEconomicId && (
                      <div className="text-[12px] text-[var(--text-secondary)]">
                        شناسه: {toPersianDigits(activeParty.nationalOrEconomicId)}
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-[var(--text-secondary)]">آخرین تماس / پیگیری بعدی</div>
                    <div className="font-semibold mt-0.5">
                      {activeParty.lastContactIso ? jalaliDateLabel(activeParty.lastContactIso) : 'ثبت نشده'}
                    </div>
                    {activeParty.nextFollowUpIso && (
                      <div className="text-[12px] text-[var(--brand-gold)]">
                        پیگیری: {jalaliDateLabel(activeParty.nextFollowUpIso)}
                      </div>
                    )}
                  </div>
                </div>
                {/* Aging Bars (30/60/90) */}
                {activeSummary && activeSummary.netReceivableRial > 0 && (
                  <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] space-y-2">
                    <div className="text-xs font-semibold text-[var(--text-secondary)]">مرور سررسید بدهی (Aging)</div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs tabular-nums">
                      <div>
                        <div className="text-[var(--text-secondary)]">جاری (سررسید نشده)</div>
                        <div className="font-semibold mt-0.5">{formatToman(activeSummary.aging.currentRial)}</div>
                      </div>
                      <div>
                        <div className="text-[var(--text-secondary)]">۱ تا ۳۰ روز</div>
                        <div className="font-semibold mt-0.5 text-[var(--status-warning)]">
                          {formatToman(activeSummary.aging.days1To30Rial)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-secondary)]">۳۱ تا ۶۰ روز</div>
                        <div className="font-semibold mt-0.5 text-[var(--status-danger)]">
                          {formatToman(activeSummary.aging.days31To60Rial)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-secondary)]">۶۱ تا ۹۰+ روز</div>
                        <div className="font-semibold mt-0.5 text-[var(--status-danger)]">
                          {formatToman(activeSummary.aging.days61To90Rial + activeSummary.aging.over90DaysRial)}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
                      </>
                    ),
                  },
                  customerMetrics && {
                    id: 'buying',
                    label: 'الگوی خرید',
                    content: () => (
                      <>
                {/* Customer Behavioral Analytics + Top Consumed Products */}
                {customerMetrics && (
                  <div className="space-y-3 p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs tabular-nums">
                    <div className="font-bold">شاخص‌های رفتاری و الگوی خرید مشتری</div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div>
                        <div className="text-[var(--text-secondary)]">خالص خرید (LTV)</div>
                        <div className="font-bold mt-0.5">
                          {formatToman(activeLtv?.totalNetSalesRial ?? customerMetrics.totalNetSalesRial)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-secondary)]">تعداد و میانگین سفارش</div>
                        <div className="font-bold mt-0.5">
                          {toPersianDigits(customerMetrics.orderCount)} سفارش ·{' '}
                          {formatToman(customerMetrics.averageOrderValueRial)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-secondary)]">فاصله میانگین خرید</div>
                        <div className="font-bold mt-0.5">
                          {customerMetrics.averageIntervalDays !== null
                            ? `هر ${toPersianDigits(customerMetrics.averageIntervalDays)} روز`
                            : 'تک‌خرید'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-secondary)]">آخرین خرید / مرجوعی</div>
                        <div className="font-bold mt-0.5">
                          {customerMetrics.lastPurchaseDateIso
                            ? jalaliDateLabel(customerMetrics.lastPurchaseDateIso)
                            : '—'}{' '}
                          · {toPersianDigits(customerMetrics.returnsCount)} مرجوعی
                        </div>
                      </div>
                    </div>

                    {customerMetrics.topProducts.length > 0 && (
                      <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1.5">
                        <div className="text-[var(--text-secondary)] font-semibold">کالاهای پرمصرف این مشتری:</div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                          {customerMetrics.topProducts.map((tp, idx) => (
                            <button
                              key={idx}
                              type="button"
                              disabled={!tp.productId || !onOpenProductDetail}
                              onClick={() => tp.productId && onOpenProductDetail?.(tp.productId)}
                              className="p-2 rounded-xl bg-[var(--bg-surface)] flex items-center justify-between gap-2 text-start hover:border-[var(--brand-primary)] border border-transparent cursor-pointer disabled:cursor-default"
                            >
                              <span className="truncate font-medium">{tp.description}</span>
                              <span className="text-[var(--brand-primary)] font-semibold shrink-0">
                                {toPersianDigits(tp.totalQty)} {tp.unit}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                      </>
                    ),
                  },
                  supplierMetrics && {
                    id: 'supply',
                    label: 'پروندهٔ تأمین',
                    content: () => (
                      <>
                {/* Supplier Dossier: Categories, Catalog Links, Price Deltas, Reliability */}
                {supplierMetrics && (
                  <div className="space-y-3 p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs tabular-nums">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold">پرونده تأمین‌کننده و عملکرد تأمین</span>
                      {(activeParty.suppliedCategories?.length || activeParty.suppliedBrands?.length) && (
                        <span className="text-[var(--text-secondary)]">
                          {activeParty.suppliedCategories?.join('، ')}
                          {activeParty.suppliedBrands?.length ? ` · برندها: ${activeParty.suppliedBrands.join('، ')}` : ''}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div>
                        <div className="text-[var(--text-secondary)]">جمع خرید خالص</div>
                        <div className="font-bold mt-0.5">{formatToman(supplierMetrics.totalNetPurchasesRial)}</div>
                      </div>
                      <div>
                        <div className="text-[var(--text-secondary)]">سفارش خرید / مرجوعی</div>
                        <div className="font-bold mt-0.5">
                          {toPersianDigits(supplierMetrics.purchaseCount)} فاکتور · {toPersianDigits(supplierMetrics.returnsCount)} مرجوعی
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-secondary)]">نرخ تحقق / میانگین تحویل</div>
                        <div className="font-bold mt-0.5 text-[var(--status-success)]">
                          {toPersianDigits(supplierMetrics.fulfillmentScorePct)}٪ ·{' '}
                          {supplierMetrics.averageLeadTimeDays !== null
                            ? `${toPersianDigits(supplierMetrics.averageLeadTimeDays)} روز`
                            : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-secondary)]">آخرین خرید</div>
                        <div className="font-bold mt-0.5">
                          {supplierMetrics.lastPurchaseDateIso ? jalaliDateLabel(supplierMetrics.lastPurchaseDateIso) : 'ثبت نشده'}
                        </div>
                      </div>
                    </div>

                    {supplierLinkedCatalog.length > 0 && (
                      <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1.5">
                        <div className="font-semibold text-[var(--text-secondary)]">
                          کالاهای قابل تأمین و آخرین قیمت استعلام ({toPersianDigits(supplierLinkedCatalog.length)}):
                        </div>
                        <div className="divide-y divide-[var(--border-hairline)]">
                          <PagedItems items={supplierLinkedCatalog} pageSize={6} resetKey={activeParty.id}>{(link) => {
                            const prod = products.find((p) => p.id === link.productId);
                            return (
                              <div key={link.id} className="py-1.5 flex items-center justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => onOpenProductDetail?.(link.productId)}
                                  className="inline-flex items-center gap-1.5 font-semibold text-[var(--brand-primary)] hover:underline text-start cursor-pointer"
                                >
                                  <Package className="w-3.5 h-3.5 shrink-0" />
                                  <span>{prod?.name ?? link.productId}</span>
                                </button>
                                <span className="text-[var(--text-secondary)] shrink-0">
                                  {link.lastQuotedPriceRial ? formatToman(link.lastQuotedPriceRial) : '—'} · حداقل سفارش {toPersianDigits(link.minOrderQty)} ·{' '}
                                  {toPersianDigits(link.leadTimeDays)} روز
                                </span>
                              </div>
                            );
                          }}</PagedItems>
                        </div>
                      </div>
                    )}

                    {supplierPriceDeltas.length > 0 && (
                      <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1">
                        <div className="font-semibold text-[var(--text-secondary)]">تاریخچه تغییر قیمت اقلام:</div>
                        <PagedItems items={supplierPriceDeltas} pageSize={4} resetKey={activeParty.id}>{(d) => (
                          <div key={d.productId} className="flex items-center justify-between">
                            <span>{d.productName}</span>
                            <span
                              className={
                                d.deltaPct > 0
                                  ? 'text-[var(--status-danger)] font-semibold'
                                  : d.deltaPct < 0
                                    ? 'text-[var(--status-success)] font-semibold'
                                    : ''
                              }
                            >
                              {formatToman(d.latestUnitCostRial)} ({d.deltaPct > 0 ? `+${toPersianDigits(d.deltaPct)}%` : `${toPersianDigits(d.deltaPct)}%`})
                            </span>
                          </div>
                        )}</PagedItems>
                      </div>
                    )}
                  </div>
                )}
                      </>
                    ),
                  },
                  activeSummary && {
                    id: 'guide',
                    label: 'راهنمای دستیار',
                    content: () => (
                      <>
                {/* AI Follow-up Guidance */}
                <div className="p-3 rounded-xl bg-[var(--brand-gold-soft)]/50 border border-[var(--border-hairline)] flex items-start gap-2 text-xs">
                  <Sparkles className="w-4 h-4 text-[var(--brand-gold)] shrink-0 mt-0.5" />
                  <span>
                    <strong>راهنمای دستیار:</strong>{' '}
                    {activeSummary.bouncedChecksCount > 0
                      ? `به دلیل ${toPersianDigits(activeSummary.bouncedChecksCount)} چک برگشتی، فروش نسیه جدید بدون تسویه قبلی توصیه نمی‌شود؛ یادآوری بفرستید.`
                      : activeSummary.maxOverdueDays > 7
                        ? `فاکتور معوق با ${toPersianDigits(activeSummary.maxOverdueDays)} روز تأخیر وجود دارد؛ یادآوری بدهی توصیه می‌شود.`
                        : activeSummary.netReceivableRial > 0
                          ? 'وضعیت خوش‌حسابی مناسب است؛ برای تسویه حساب می‌توانید دریافت وجه را ثبت کنید.'
                          : activeSummary.netReceivableRial < 0
                            ? 'مانده بستانکاری به این تأمین‌کننده ثبت شده است؛ در سررسید، پرداخت وجه را ثبت کنید.'
                            : 'این حساب تسویه است.'}
                  </span>
                </div>
                      </>
                    ),
                  },
                ]}
              />

              {/* Profile Sub-tabs */}
              <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--bg-surface-muted)]">
                {[
                  { id: 'summary' as const, label: 'یادآوری' },
                  { id: 'activities' as const, label: `تعاملات (${toPersianDigits(activePartyActivities.length)})` },
                  { id: 'invoices' as const, label: `فاکتورها (${toPersianDigits(partyInvoices.length)})` },
                  { id: 'checks' as const, label: `چک‌ها (${toPersianDigits(partyChecks.length)})` },
                  { id: 'promises' as const, label: `قول پرداخت (${toPersianDigits(partyPromises.length)})` },
                  { id: 'messages' as const, label: `پیام‌ها (${toPersianDigits(partyMessages.length)})` },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setProfileTab(t.id)}
                    className={`flex-1 px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      profileTab === t.id
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {profileTab === 'summary' && !activeSummary && (
                <div className="text-xs text-[var(--text-secondary)] pt-1">
                  {BALANCE_NOT_SHOWN_FA}؛ یادآوری بدهی را کسی می‌فرستد که مانده را می‌بیند.
                </div>
              )}

              {profileTab === 'summary' && activeSummary && (
                <DebtReminder
                  party={activeParty}
                  balance={activeSummary}
                  onSave={async (channel, tone, body) => {
                    await onSendMessage(activeParty.id, channel, tone, body);
                    setProfileTab('messages');
                  }}
                />
              )}

              {profileTab === 'activities' && (
                <div className="space-y-3 text-xs">
                  {onLogActivity && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (actTitle.trim().length < 2) return;
                        setActBusy(true);
                        try {
                          await onLogActivity(activeParty.id, {
                            activityType: actType,
                            title: actTitle.trim(),
                            notes: actNotes.trim() || undefined,
                            dateIso: today,
                            nextFollowUpIso: actNextDate.trim() || undefined,
                          });
                          setActTitle('');
                          setActNotes('');
                          setActNextDate('');
                        } finally {
                          setActBusy(false);
                        }
                      }}
                      className="p-3 rounded-2xl bg-[var(--bg-canvas)] grid grid-cols-1 sm:grid-cols-4 gap-2"
                    >
                      <select
                        value={actType}
                        onChange={(e) => setActType(e.target.value as PartyActivityType)}
                        className="px-2.5 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)]"
                      >
                        {Object.entries(ACTIVITY_LABELS).map(([k, lbl]) => (
                          <option key={k} value={k}>
                            {lbl}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        required
                        value={actTitle}
                        onChange={(e) => setActTitle(e.target.value)}
                        placeholder="خلاصه تماس، ویزیت یا یادداشت..."
                        className="sm:col-span-2 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)]"
                      />
                      <DateInput
                        ariaLabel="تاریخ پیگیری بعدی"
                        placeholder="پیگیری بعدی"
                        value={actNextDate}
                        onChange={setActNextDate}
                        className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)]"
                      />
                      <input
                        type="text"
                        value={actNotes}
                        onChange={(e) => setActNotes(e.target.value)}
                        placeholder="جزئیات تکمیلی (اختیاری)"
                        className="sm:col-span-3 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)]"
                      />
                      <button
                        type="submit"
                        disabled={actBusy || actTitle.trim().length < 2}
                        className="px-3 py-2 rounded-xl bg-[var(--brand-primary)] text-white font-semibold cursor-pointer"
                      >
                        {actBusy ? '...' : 'ثبت تعامل'}
                      </button>
                    </form>
                  )}

                  {activePartyActivities.length === 0 ? (
                    <p className="text-sm text-[var(--text-secondary)] py-3">هنوز تماس یا پیگیری ثبت نشده است.</p>
                  ) : (
                    <div className="divide-y divide-[var(--border-hairline)]">
                      <PagedItems items={activePartyActivities} pageSize={6} resetKey={activeParty.id}>{(act) => (
                        <div key={act.id} className="py-2.5 flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2">
                            <History className="w-4 h-4 text-[var(--brand-primary)] mt-0.5 shrink-0" />
                            <div>
                              <div className="font-semibold">
                                {ACTIVITY_LABELS[act.activityType]} — {act.title}
                              </div>
                              {act.notes && <div className="text-[var(--text-secondary)] mt-0.5">{act.notes}</div>}
                              {act.nextFollowUpIso && (
                                <div className="text-[var(--brand-gold)] mt-0.5 tabular-nums">
                                  پیگیری بعدی: {jalaliDateLabel(act.nextFollowUpIso)}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="text-left text-[12px] text-[var(--text-secondary)] shrink-0 tabular-nums">
                            <div>{jalaliDateLabel(act.dateIso)}</div>
                            <div>{act.createdBy}</div>
                          </div>
                        </div>
                      )}</PagedItems>
                    </div>
                  )}
                </div>
              )}

              {profileTab === 'invoices' && (
                <div className="divide-y divide-[var(--border-hairline)]">
                  {partyInvoices.length === 0 ? (
                    <p className="text-sm text-[var(--text-secondary)] py-3">فاکتوری ثبت نشده است.</p>
                  ) : (
                    <PagedItems items={partyInvoices} resetKey={activeParty.id}>{(inv) => (
                      <div key={inv.id} className="py-2.5 flex items-center justify-between text-sm">
                        <div>
                          <div className="font-medium">{inv.number}</div>
                          <div className="text-xs text-[var(--text-secondary)]">{jalaliDateLabel(inv.issueDateIso)}</div>
                        </div>
                        <div className="text-left tabular-nums">
                          <div className="font-semibold">{formatToman(inv.grandTotalRial)}</div>
                          <div className="text-xs text-[var(--text-secondary)]">
                            مانده: {formatToman(invoiceOpenBalanceRial(inv))}
                          </div>
                        </div>
                      </div>
                    )}</PagedItems>
                  )}
                </div>
              )}

              {profileTab === 'checks' && (
                <div className="divide-y divide-[var(--border-hairline)]">
                  {partyChecks.length === 0 ? (
                    <p className="text-sm text-[var(--text-secondary)] py-3">چکی ثبت نشده است.</p>
                  ) : (
                    <PagedItems items={partyChecks} resetKey={activeParty.id}>{(c) => (
                      <div key={c.id} className="py-2.5 flex items-center justify-between text-sm">
                        <div>
                          <div className="font-medium tabular-nums">چک {toPersianDigits(c.serialNumber)} ({c.bankName})</div>
                          <div className="text-xs text-[var(--text-secondary)]">سررسید: {jalaliDateLabel(c.dueDateIso)}</div>
                        </div>
                        <div className="font-semibold tabular-nums">{formatToman(c.amountRial)}</div>
                      </div>
                    )}</PagedItems>
                  )}
                </div>
              )}

              {profileTab === 'promises' && (
                <div className="space-y-3">
                  {onCreatePromise && (
                    <form
                      noValidate
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setPromiseError(null);
                        if (goToUnreadNumber(e.currentTarget)) return;
                        if (!promiseDate || promiseDate < today) {
                          setPromiseError('تاریخ قول پرداخت باید امروز یا پس از آن باشد.');
                          return;
                        }
                        if (!promiseAmountRial) {
                          setPromiseError('مبلغ قول پرداخت را بنویسید.');
                          return;
                        }
                        try {
                          await onCreatePromise({
                            partyId: activeParty.id,
                            promisedDateIso: promiseDate,
                            amountRial: promiseAmountRial,
                            notes: promiseNotes,
                          });
                          setPromiseAmountRial(null);
                          setPromiseNotes('');
                        } catch (err) {
                          setPromiseError(err instanceof Error && err.message ? err.message : 'قول پرداخت ثبت نشد.');
                        }
                      }}
                      className="p-3 rounded-2xl bg-[var(--bg-canvas)] grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs items-end"
                    >
                      <DateInput
                        label="تاریخ قول پرداخت"
                        min={today}
                        value={promiseDate}
                        onChange={setPromiseDate}
                        className={`${PROMISE_FIELD} text-[var(--text-primary)]`}
                      />
                      <MoneyInput label="مبلغ قول پرداخت" valueRial={promiseAmountRial} onChange={setPromiseAmountRial} className={`${PROMISE_FIELD} text-[var(--text-primary)]`} />
                      <input
                        type="text"
                        value={promiseNotes}
                        onChange={(e) => setPromiseNotes(e.target.value)}
                        placeholder="توضیح (اختیاری)"
                        className="px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)]"
                      />
                      <button
                        type="submit"
                        className="px-3 py-2 rounded-xl bg-[var(--brand-primary)] text-white font-semibold cursor-pointer"
                      >
                        ثبت قول پرداخت
                      </button>
                      {promiseError && (
                        <p role="alert" className="sm:col-span-4 text-[var(--status-danger)]">
                          {promiseError}
                        </p>
                      )}
                    </form>
                  )}

                  {partyPromises.length === 0 ? (
                    <p className="text-sm text-[var(--text-secondary)] py-3">قول پرداختی ثبت نشده است.</p>
                  ) : (
                    <div className="divide-y divide-[var(--border-hairline)]">
                      <PagedItems items={partyPromises} resetKey={activeParty.id}>{(pr) => (
                        <div key={pr.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2">
                            <CalendarCheck className="w-4 h-4 text-[var(--brand-primary)]" />
                            <div>
                              <div className="font-semibold tabular-nums">
                                {formatToman(pr.amountRial)} — تا {jalaliDateLabel(pr.promisedDateIso)}
                              </div>
                              {pr.notes && <div className="text-[var(--text-secondary)]">{pr.notes}</div>}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`font-semibold ${
                                pr.status === 'kept'
                                  ? 'text-[var(--status-success)]'
                                  : pr.status === 'broken'
                                    ? 'text-[var(--status-danger)]'
                                    : 'text-[var(--status-warning)]'
                              }`}
                            >
                              {pr.status === 'kept' ? 'ایفا شد ✓' : pr.status === 'broken' ? 'بدقولی' : 'در انتظار'}
                            </span>
                            {onUpdatePromiseStatus && pr.status === 'open' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onUpdatePromiseStatus(pr.id, 'kept')}
                                  className="px-2 py-1 rounded-lg bg-emerald-500/10 text-[var(--status-success)] cursor-pointer"
                                >
                                  انجام شد
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onUpdatePromiseStatus(pr.id, 'broken')}
                                  className="px-2 py-1 rounded-lg bg-red-500/10 text-[var(--status-danger)] cursor-pointer"
                                >
                                  خلف وعده
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      )}</PagedItems>
                    </div>
                  )}
                </div>
              )}

              {profileTab === 'messages' && (
                <div className="space-y-2.5">
                  {partyMessages.length === 0 ? (
                    <p className="text-sm text-[var(--text-secondary)] py-3">هنوز پیامی ثبت نشده است.</p>
                  ) : (
                    <PagedItems items={partyMessages} pageSize={5} resetKey={activeParty.id}>{(m) => (
                      <div key={m.id} className="p-3 rounded-xl bg-[var(--bg-canvas)] text-sm space-y-1">
                        <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                          <span className="inline-flex items-center gap-1">
                            <MessageSquare className="w-3.5 h-3.5" />
                            {m.channel === 'sms' ? 'پیامک' : m.channel === 'bale' ? 'بله' : 'ایتا'} · لحن {m.tone}
                          </span>
                          <span>{jalaliDateLabel(m.createdAt)}</span>
                        </div>
                        <p className="text-[var(--text-primary)] leading-relaxed">{m.body}</p>
                      </div>
                    )}</PagedItems>
                  )}
                </div>
              )}
            </div>
            </>
          )
        }
      />
    </div>
  );
}
