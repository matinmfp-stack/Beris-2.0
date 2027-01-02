import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Plus } from 'lucide-react';
import { knownPartyBalances } from '../engine/accounting.ts';
import { todayIsoDate } from '../engine/jalali.ts';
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
import { PartyMergeChoice } from './PartyMergeChoice.tsx';
import type { EffectivePermissionContext } from '../engine/authorization.ts';
import { partyMay } from '../lib/partyCard.ts';
import type { PartySide } from '../lib/partyDraft.ts';
import { PARTY_DESK_START, likelyTwice, onSide, partyDeskView, partyListName, sidesToShow, stepsToShow, type PartyDeskState } from '../lib/partyList.ts';
import { owedByParty } from '../lib/partyOwed.ts';
import { PartyCard } from './parties/PartyCard.tsx';
import { PartyDesk } from './parties/PartyDesk.tsx';
import { PartyPage } from './parties/PartyPage.tsx';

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
  /** Who is looking. Only what the server takes from them is offered; nothing that writes, when it is not known. */
  authContext?: EffectivePermissionContext | null;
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
  /** Opens one document of a party from its page, where the page this stands in can show one. */
  onOpenInvoice?: (invoice: InvoiceRecord) => void;
}


/** How many of the pairs that may be one party are shown before a person asks for more. */
const PAIRS_STEP = 5;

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
  authContext,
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
  onOpenInvoice,
}: PartiesViewProps) {
  const sides = useMemo(() => sidesToShow(parties, mayAdd), [parties, mayAdd]);
  const [wantedSide, setWantedSide] = useState<PartySide>('customer');
  // A buyer has no list of customers: the page opens on the one list they have.
  const side = sides.includes(wantedSide) ? wantedSide : sides[0];
  const [desk, setDesk] = useState<PartyDeskState>(PARTY_DESK_START);
  const [selectedPartyId, setSelectedPartyId] = useState<string>(initialSelectedPartyId || '');
  /** The party whose whole page takes the place of the list until the person goes back. */
  const [pageOf, setPageOf] = useState<string | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const [pairsShown, setPairsShown] = useState(0);

  useEffect(() => {
    if (!initialSelectedPartyId) return;
    const found = parties.find((p) => p.id === initialSelectedPartyId);
    if (found) {
      // A party opened from another page is shown in its list too, however far down it stands.
      const itsSide: PartySide = onSide(found, side) ? side : found.type === 'supplier' ? 'supplier' : 'customer';
      setWantedSide(itsSide);
      setDesk({ ...PARTY_DESK_START, shown: stepsToShow(parties, itsSide, found.id) });
      setSelectedPartyId(found.id);
      setPageOf(found.id);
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

  // What the business owes each supplier, by due day. Worked out of the balances, so somebody the server tells no
  // balance to is told none of it.
  const owedBy = useMemo(() => owedByParty(summaryByPartyId.values(), invoices, today), [summaryByPartyId, invoices, today]);

  const view = useMemo(
    () => partyDeskView({ parties, balances: summaryByPartyId, todayIso: today, side, state: desk, searchQuery, owed: owedBy }),
    [parties, summaryByPartyId, today, side, desk, searchQuery, owedBy]
  );

  // The card beside the rows is of somebody who is drawn in them: the one chosen, or the first.
  const chosenParty = (view.rows.slice(0, desk.shown).find((row) => row.party.id === selectedPartyId) ?? view.rows[0])?.party;
  // The whole page is of whoever was asked for, drawn in the rows or not; gone with the party, if it is joined to another.
  const pageParty = pageOf ? parties.find((p) => p.id === pageOf) : undefined;
  const activeParty = pageParty ?? chosenParty;
  const may = partyMay(authContext, activeParty ?? { type: 'customer' });

  const openPage = (partyId: string) => {
    setSelectedPartyId(partyId);
    setPageOf(partyId);
  };
  // A page opened from far down the list starts at its top; back in the list, the one looked at is in sight and in hand.
  const cameFrom = useRef<string | null>(null);
  useEffect(() => {
    if (pageOf) topRef.current?.scrollIntoView?.({ block: 'start' });
    else if (cameFrom.current) {
      const row = [...document.querySelectorAll<HTMLButtonElement>('button[data-open]')].find((b) => b.dataset.open === cameFrom.current);
      row?.scrollIntoView?.({ block: 'nearest' });
      row?.focus({ preventScroll: true });
    }
    cameFrom.current = pageOf;
  }, [pageOf]);
  const seesCost = authContext?.scopes?.costPriceAllowed === true;
  const addable = (['customer', 'supplier'] as const).filter((side) => mayAdd?.[side]);


  if (pageParty) {
    return (
      <div ref={topRef} className="scroll-mt-24 space-y-3 pb-8">
        <button
          type="button"
          onClick={() => setPageOf(null)}
          className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-[var(--brand-primary)]"
        >
          <ArrowRight className="size-4" aria-hidden />
          <span>بازگشت به فهرست</span>
        </button>
        <PartyPage
          key={pageParty.id}
          party={pageParty}
          balance={summaryByPartyId.get(pageParty.id)}
          owed={owedBy.get(pageParty.id)}
          may={may}
          seesCost={seesCost}
          today={today}
          invoices={invoices}
          checks={checks}
          messages={messages}
          promises={paymentPromises}
          activities={partyActivities}
          products={products}
          productSuppliers={productSuppliers}
          onInspectTrace={onInspectTrace}
          onSettle={() => onOpenSettlement(pageParty.id)}
          onEdit={onEditParty ? () => onEditParty(pageParty) : undefined}
          onOpenInvoice={onOpenInvoice}
          onOpenProductDetail={onOpenProductDetail}
          onSendMessage={onSendMessage}
          onCreatePromise={onCreatePromise}
          onUpdatePromiseStatus={onUpdatePromiseStatus}
          onLogActivity={onLogActivity}
        />
      </div>
    );
  }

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
        today={today}
        chosenId={chosenParty?.id}
        onChoose={setSelectedPartyId}
        onOpen={openPage}
        mayAdd={mayAdd}
        onAdd={onOpenNewParty}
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
          chosenParty && (
            <PartyCard
              party={chosenParty}
              balance={summaryByPartyId.get(chosenParty.id)}
              owed={owedBy.get(chosenParty.id)}
              invoices={invoices}
              today={today}
              may={may}
              onSettle={() => onOpenSettlement(chosenParty.id)}
              onEdit={onEditParty ? () => onEditParty(chosenParty) : undefined}
              onOpen={() => openPage(chosenParty.id)}
            />
          )
        }
      />
    </div>
  );
}
