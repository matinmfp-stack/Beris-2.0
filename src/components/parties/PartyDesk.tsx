import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { formatToman } from '../../engine/money.ts';
import { formatNumberFa, toPersianDigits } from '../../engine/persian.ts';
import type { PartySide } from '../../lib/partyDraft.ts';
import {
  ALL_PARTY_GROUPS,
  OWED_SOON_DAYS,
  PARTY_DESK_START,
  PARTY_STEP,
  SIDE_NAME_FA,
  balanceWords,
  isNameLike,
  type PartyDeskState,
  type PartyDeskView,
  type PartyFilter,
  type PartyRow,
} from '../../lib/partyList.ts';
import { useMediaQuery } from '../../lib/useMediaQuery.ts';

/** The words of each list: all of them, one of them, one of them before «دیگر», and nobody of them. */
export const SIDE_WORDS: Record<PartySide, { all: string; one: string; more: string; none: string; notFound: string }> = {
  customer: { all: SIDE_NAME_FA.customer, one: 'مشتری', more: 'مشتری', none: 'هنوز مشتری‌ای ثبت نشده است.', notFound: 'مشتری‌ای با این نشانه پیدا نشد.' },
  supplier: {
    all: SIDE_NAME_FA.supplier, one: 'تأمین‌کننده', more: 'تأمین‌کنندهٔ',
    none: 'هنوز تأمین‌کننده‌ای ثبت نشده است.', notFound: 'تأمین‌کننده‌ای با این نشانه پیدا نشد.',
  },
};

const count = (n: number) => formatNumberFa(n);
const money = (rial: number) => formatToman(rial, { withUnit: false });
const QUIET_BUTTON = 'min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-5 text-[13px] font-medium text-[var(--text-primary)]';

interface PartyDeskProps {
  side: PartySide;
  /** The lists this person has; the switch is drawn only for one who has both. */
  sides: readonly PartySide[];
  onSide: (side: PartySide) => void;
  state: PartyDeskState;
  onState: (next: PartyDeskState) => void;
  view: PartyDeskView;
  /** Today, so that a due day can be called «فردا» or by its date. */
  today: string;
  chosenId?: string;
  /** The party whose card stands beside the rows. */
  onChoose: (partyId: string) => void;
  /** The whole page of a party: what a row does where there is no room for a card beside it. */
  onOpen: (partyId: string) => void;
  mayAdd?: { customer: boolean; supplier: boolean };
  onAdd: (side: PartySide, name: string) => void;
  /** Said between the search and the rows. */
  note?: ReactNode;
  /** The card of the chosen party; drawn beside the rows, and only where the screen is wide enough for both. */
  aside: ReactNode;
}

/**
 * Customers or suppliers as a desk: found by a word, cut down to who owes or who is to be called today, forty at a
 * time; whoever is chosen is shown beside the rows. A row says who, how to reach them, and who owes whom.
 */
export function PartyDesk({ side, sides, onSide, state, onState, view, today, chosenId, onChoose, onOpen, mayAdd, onAdd, note, aside }: PartyDeskProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const wide = useMediaQuery('(min-width: 1180px)');
  const pick = (partyId: string) => (wide ? onChoose(partyId) : onOpen(partyId));
  const words = SIDE_WORDS[side];
  const other: PartySide = side === 'customer' ? 'supplier' : 'customer';
  const visible = view.rows.slice(0, state.shown);
  const rest = view.rows.length - visible.length;

  // A new word, filter or group starts again from the top of the list.
  const narrow = (change: Partial<PartyDeskState>) => onState({ ...state, ...change, shown: PARTY_STEP });
  const walk = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-open]') ?? [])];
    const next = buttons[buttons.indexOf(event.currentTarget) + (event.key === 'ArrowDown' ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    next.focus();
    // Walking the rows never leaves the list; on a wide screen the card beside follows.
    if (next.dataset.open) onChoose(next.dataset.open);
  };

  // The business is owed by customers and owes suppliers, so each list leads with its own: whom to collect from
  // there, whom to pay here, and in both the ones already late before the rest.
  const order: PartyFilter[] =
    side === 'supplier' ? ['owed', 'owedLate', 'owedSoon', 'owes', 'late', 'due'] : ['owes', 'late', 'due', 'owed', 'owedLate', 'owedSoon'];
  const soon = `تا ${count(OWED_SOON_DAYS)} روز دیگر`;
  const LABELS: Record<PartyFilter, string> = {
    all: 'همه', owes: 'بدهکار', late: 'سررسید گذشته', due: 'پیگیری امروز', owed: 'طلبکار', owedLate: 'پرداخت دیرشده', owedSoon: `سررسید ${soon}`,
  };
  const chips = order.filter((id) => id !== 'all' && (view.counts[id as Exclude<PartyFilter, 'all'>] > 0 || state.filter === id));

  const status = (): string => {
    const who = `${count(view.rows.length)} ${words.one}`;
    if (view.totalRial === null) return who;
    if (state.filter === 'owes') return `${who}، جمع بدهی ${money(view.totalRial)} تومان`;
    if (state.filter === 'late') return `${who}، ${money(view.totalRial)} تومان از سررسید گذشته`;
    // Where a part of what is owed has no day known here, the sum is only what is known of it.
    const sum = `${view.totalAtLeast ? 'دست‌کم ' : ''}${money(view.totalRial)} تومان`;
    if (state.filter === 'owedLate') return `${who}، ${sum} از سررسید پرداخت گذشته`;
    if (state.filter === 'owedSoon') return `${who}، ${sum} ${soon} سررسید می‌شود`;
    return `${who}، جمع طلبشان از شما ${money(view.totalRial)} تومان`;
  };

  const row = ({ party, balance, followUp, owed }: PartyRow) => {
    // Somebody is chosen only where their card stands beside the rows.
    const isChosen = wide && chosenId === party.id;
    const said = balanceWords(balance, owed, today);
    const about = [party.phone ? toPersianDigits(party.phone) : '', party.city ?? ''].filter(Boolean).join('، ');
    return (
      <div
        key={party.id}
        data-party-row
        aria-current={isChosen ? 'true' : undefined}
        onClick={() => pick(party.id)}
        className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors ${
          isChosen ? 'bg-[var(--brand-primary-soft)]' : 'hover:bg-[var(--bg-surface-muted)]'
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-open={party.id}
              onClick={(event) => {
                event.stopPropagation();
                pick(party.id);
              }}
              onKeyDown={walk}
              className="block min-w-0 cursor-pointer truncate text-start text-[14px] font-semibold"
            >
              {party.name}
            </button>
            {followUp && (
              <span className="shrink-0 rounded-full bg-[var(--brand-primary-soft)] px-2 py-0.5 text-[12px] font-medium text-[var(--brand-primary)]">پیگیری</span>
            )}
          </div>
          {about && <div className="truncate text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">{about}</div>}
        </div>
        {/* A balance that is not this person's to see is not drawn as nothing owed: the card says so once. */}
        {said && (
          <div className="shrink-0 text-end tabular-nums">
            {said.tone !== 'even' && <div className="text-[14px] font-bold">{`${money(said.rial)} تومان`}</div>}
            <div className={`text-[12px] leading-5 ${said.tone === 'late' ? 'font-medium text-[var(--status-danger)]' : 'text-[var(--text-secondary)]'}`}>{said.words}</div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <div className="space-y-3">
        {sides.length > 1 && (
          <div role="group" aria-label="فهرست" className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-surface-muted)] p-1">
            {sides.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={side === s}
                onClick={() => onSide(s)}
                className={`min-h-11 cursor-pointer rounded-full px-5 text-[13px] font-semibold transition-colors sm:min-h-9 ${
                  side === s ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
                }`}
              >
                {SIDE_WORDS[s].all}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-0 flex-1 basis-64">
            <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-tertiary)]" aria-hidden />
            <input
              type="search"
              aria-label={`جست‌وجو در ${words.all}`}
              placeholder="نام، شماره، شهر یا نام رابط"
              value={state.typed}
              onChange={(e) => narrow({ typed: e.target.value })}
              className="min-h-11 w-full rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] ps-10 pe-4 text-[14px] outline-none focus:border-[var(--brand-primary)]"
            />
          </label>
          {/* One row that slides sideways on a phone: the group first, then what to cut the list down to. */}
          {(view.groups.length > 0 || chips.length > 0) && (
            <div className="flex max-w-full items-center gap-1.5 overflow-x-auto py-0.5">
              {view.groups.length > 0 && (
                <select
                  aria-label="گروه"
                  value={state.group}
                  onChange={(e) => narrow({ group: e.target.value })}
                  className="min-h-11 max-w-[14rem] shrink-0 cursor-pointer rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium sm:min-h-9"
                >
                  <option value={ALL_PARTY_GROUPS}>همهٔ گروه‌ها</option>
                  {view.groups.map((g) => (
                    <option key={g.id} value={g.id}>{`${g.label} (${count(g.count)})`}</option>
                  ))}
                </select>
              )}
              {chips.length > 0 && (
                <div role="group" aria-label="صافی فهرست" className="flex items-center gap-1.5">
                  {(['all', ...chips] as PartyFilter[]).map((id) => {
                    const n = id === 'all' ? 0 : view.counts[id];
                    const pressed = state.filter === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={pressed}
                        onClick={() => narrow({ filter: id })}
                        className={`min-h-11 cursor-pointer whitespace-nowrap rounded-full border px-3.5 text-[13px] font-medium sm:min-h-9 ${
                          pressed
                            ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white'
                            : id === 'late' || id === 'owedLate'
                              ? 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--status-danger)]'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {n > 0 ? `${LABELS[id]} (${count(n)})` : LABELS[id]}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {note}

        {view.narrowed && view.rows.length > 0 && (
          <p role="status" className="px-1 text-[13px] text-[var(--text-secondary)] tabular-nums">{status()}</p>
        )}
      </div>

      <div className={wide && aside ? 'grid grid-cols-[minmax(0,1fr)_380px] items-start gap-4' : ''}>
        <div ref={listRef} role="region" aria-label={`فهرست ${words.all}`} className="soft-card space-y-0.5 p-2">
          {view.rows.length === 0 ? (
            <div className="space-y-3 p-8 text-center text-[14px] text-[var(--text-secondary)]">
              <p>{view.sideCount === 0 ? words.none : words.notFound}</p>
              {view.sideCount > 0 && (
                <div className="flex flex-wrap justify-center gap-2">
                  {view.elsewhere > 0 && sides.includes(other) && (
                    <button type="button" onClick={() => onSide(other)} className={QUIET_BUTTON}>
                      {`${count(view.elsewhere)} ${SIDE_WORDS[other].one} با این نشانه هست`}
                    </button>
                  )}
                  {mayAdd?.[side] && isNameLike(view.word) && (
                    <button type="button" onClick={() => onAdd(side, view.word)} className={QUIET_BUTTON}>
                      {`افزودن «${view.word}» به ${words.all}`}
                    </button>
                  )}
                  {(state.typed !== '' || state.filter !== 'all' || state.group !== ALL_PARTY_GROUPS) && (
                    <button type="button" onClick={() => onState(PARTY_DESK_START)} className={QUIET_BUTTON}>
                      {`نشان دادن همهٔ ${words.all}`}
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            visible.map(row)
          )}
          {rest > 0 && (
            <div className="flex justify-center py-2">
              <button type="button" onClick={() => onState({ ...state, shown: state.shown + PARTY_STEP })} className={QUIET_BUTTON}>
                {`${count(Math.min(PARTY_STEP, rest))} ${words.more} دیگر`}
              </button>
            </div>
          )}
        </div>

        {wide && aside}
      </div>
    </div>
  );
}
