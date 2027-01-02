import type { ReactNode } from 'react';
import { MapPin, Phone, UserRound } from 'lucide-react';
import { BALANCE_NOT_SHOWN_FA } from '../../engine/accounting.ts';
import { jalaliDateLabel } from '../../engine/jalali.ts';
import { formatToman } from '../../engine/money.ts';
import { toAsciiDigits, toPersianDigits } from '../../engine/persian.ts';
import type { InvoiceRecord, Party, PartyBalanceSummary } from '../../engine/types.ts';
import { docLine, moneyLines, partyKind, settleWord, tradeFacts, type PartyMay } from '../../lib/partyCard.ts';
import type { OwedAge } from '../../lib/partyOwed.ts';
import { RecordTalkButton } from '../spaces/RecordTalks.tsx';

const money = (rial: number) => formatToman(rial, { withUnit: false });
const BOX = 'rounded-2xl bg-[var(--bg-surface-solid)] px-4 py-3 text-[13px] leading-6';
const QUIET = 'text-[var(--text-secondary)]';

/** A number that a phone can call, shown in Persian digits. */
function Call({ number }: { number: string }) {
  return (
    // Tall enough for a finger where the page is a phone's.
    <a
      href={`tel:${toAsciiDigits(number).replace(/[^\d+]/g, '')}`}
      className="inline-flex min-h-11 items-center font-medium text-[var(--brand-primary)] tabular-nums lg:min-h-0"
      dir="ltr"
    >
      {toPersianDigits(number)}
    </a>
  );
}

/** Who the party is and how to reach them. */
export function PartyWho({ party, level = 2 }: { party: Party; level?: 2 | 3 }) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <div className="space-y-1">
      <Heading className="text-[18px] font-bold leading-7">{party.name}</Heading>
      <p className={`text-[12px] ${QUIET}`}>{partyKind(party)}</p>
      {(party.phone || party.secondaryPhone || party.contactPerson || party.city) && (
        <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-[13px] ${QUIET}`}>
          {party.phone && (
            <span className="inline-flex items-center gap-1.5">
              <Phone className="size-3.5" aria-hidden />
              <Call number={party.phone} />
            </span>
          )}
          {party.secondaryPhone && <Call number={party.secondaryPhone} />}
          {party.contactPerson && (
            <span className="inline-flex items-center gap-1.5">
              <UserRound className="size-3.5" aria-hidden />
              {party.contactPerson}
            </span>
          )}
          {party.city && (
            <span className="inline-flex items-center gap-1.5">
              <MapPin className="size-3.5" aria-hidden />
              {party.city}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Who owes whom and how much, and under it only what has something to say. `owed` is what the business owes them
 * by due day, for somebody it owes.
 */
export function PartyMoney({
  party, balance, owed, today, aged = false,
}: {
  party: Party;
  balance: PartyBalanceSummary | undefined;
  owed?: OwedAge;
  today: string;
  /** The debt is drawn split by its age right beside this: what that split says is not said twice. */
  aged?: boolean;
}) {
  if (!balance) return <p className={QUIET}>{BALANCE_NOT_SHOWN_FA}</p>;
  const net = balance.netReceivableRial;
  const lines = moneyLines(party, balance, owed, today).filter((line) => !(aged && line.kind === 'undated'));
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-2">
        {net !== 0 && <span className="text-[20px] font-bold tabular-nums">{`${money(Math.abs(net))} تومان`}</span>}
        <span className={net === 0 ? 'text-[14px] font-semibold' : QUIET}>{net > 0 ? 'بدهکار به شما' : net < 0 ? 'طلبکار از شما' : 'تسویه'}</span>
      </div>
      {lines.map((line) => (
        <p key={line.text} className={`tabular-nums ${line.tone === 'danger' ? 'font-medium text-[var(--status-danger)]' : QUIET}`}>{line.text}</p>
      ))}
    </div>
  );
}

/** The day somebody is to be called again, and what was said the last time. */
export function PartyFollowUp({ party }: { party: Party }) {
  if (!party.nextFollowUpIso) return null;
  return (
    <p>
      <span className="font-semibold">{`پیگیری: ${jalaliDateLabel(party.nextFollowUpIso.slice(0, 10))}`}</span>
      {party.followUpNote && <span className={QUIET}>{`، ${party.followUpNote}`}</span>}
    </p>
  );
}

const ROUND = 'min-h-11 cursor-pointer whitespace-nowrap rounded-full px-5 text-[13px] font-semibold lg:min-h-10';
/** The way into what colleagues wrote about this party: as tall as the buttons beside it. */
export const TALK_BUTTON = `${ROUND} border border-[var(--border-control)] font-medium`;

/** The buttons of one party: only those the server takes from this person. */
export function PartyButtons({
  balance, may, onSettle, onEdit, children,
}: {
  balance: PartyBalanceSummary | undefined;
  may: PartyMay;
  onSettle: () => void;
  onEdit?: () => void;
  children?: ReactNode;
}) {
  return (
    <>
      {may.settle && (
        <button type="button" onClick={onSettle} className={`${ROUND} bg-[var(--brand-primary)] text-white hover:bg-[var(--brand-primary-hover)]`}>
          {settleWord(balance)}
        </button>
      )}
      {may.edit && onEdit && (
        <button type="button" onClick={onEdit} className={`${ROUND} border border-[var(--border-control)] font-medium`}>
          ویرایش
        </button>
      )}
      {children}
    </>
  );
}

interface PartyCardProps {
  party: Party;
  balance: PartyBalanceSummary | undefined;
  /** What the business owes them, by due day. */
  owed?: OwedAge;
  invoices: readonly InvoiceRecord[];
  today: string;
  may: PartyMay;
  onSettle: () => void;
  onEdit?: () => void;
  onOpen: () => void;
}

/**
 * The one chosen, beside the rows: who, how to reach them, who owes whom, the last of the trade, and what this
 * person may do. Everything else is a tap away on the whole page.
 */
export function PartyCard({ party, balance, owed, invoices, today, may, onSettle, onEdit, onOpen }: PartyCardProps) {
  // Somebody the balance is not shown to is told what was traded and when, not what is still owed for it.
  const owedShown = !!balance;
  const trade = tradeFacts(party, invoices, today, owedShown);
  return (
    <section
      role="region"
      aria-label={party.type === 'supplier' ? 'برگهٔ تأمین‌کننده' : 'برگهٔ مشتری'}
      className="sticky top-24 max-h-[calc(100vh-13rem)] space-y-3 overflow-y-auto rounded-3xl bg-[var(--bg-surface-muted)] p-3"
    >
      <div className={BOX}>
        <PartyWho party={party} />
      </div>

      <div className={BOX}>
        <PartyMoney party={party} balance={balance} owed={owed} today={today} />
      </div>

      {(trade.lines.length > 0 || trade.recent.length > 0) && (
        <div className={`${BOX} space-y-2`}>
          {trade.lines.length > 0 && (
            <div>
              {trade.lines.map((line) => (
                <p key={line} className="tabular-nums">{line}</p>
              ))}
            </div>
          )}
          {trade.recent.length > 0 && (
            <div className="divide-y divide-[var(--border-hairline)]">
              {trade.recent.map((inv) => {
                const doc = docLine(inv, today, owedShown);
                return (
                  <div key={inv.id} data-doc={inv.number} className="flex items-baseline justify-between gap-3 py-1.5">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{doc.title}</div>
                      {doc.words && <div className={`truncate text-[12px] leading-5 ${doc.late ? 'text-[var(--status-danger)]' : QUIET}`}>{doc.words}</div>}
                    </div>
                    <div className="shrink-0 font-semibold tabular-nums">{money(inv.grandTotalRial)}</div>
                  </div>
                );
              })}
            </div>
          )}
          {trade.count > trade.recent.length && (
            <p className={`text-[12px] ${QUIET}`}>{`${toPersianDigits(trade.count)} سند دارد؛ بقیه در «همهٔ جزئیات».`}</p>
          )}
        </div>
      )}

      {party.nextFollowUpIso && (
        <div className={BOX}>
          <PartyFollowUp party={party} />
        </div>
      )}

      <div className="flex flex-wrap gap-2 [&>button]:flex-1">
        <PartyButtons balance={balance} may={may} onSettle={onSettle} onEdit={onEdit}>
          <button type="button" onClick={onOpen} className={`${ROUND} border border-[var(--border-control)] font-medium`}>
            همهٔ جزئیات
          </button>
          <RecordTalkButton type="party" id={party.id} label={party.name} className={TALK_BUTTON} />
        </PartyButtons>
      </div>
    </section>
  );
}
