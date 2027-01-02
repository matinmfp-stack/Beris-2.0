// What the list of customers and suppliers says about each of them, and how it is searched, cut down and put in
// order. Nothing here draws: the screen asks, this answers, and the answers are tested without a browser.
import { findDuplicateParties, overdueRial } from '../engine/accounting.ts';
import { createPersianMatcher, normalizePersianText, normalizePersianTight, toAsciiDigits, toPersianDigits } from '../engine/persian.ts';
import type { DuplicatePartyMatch, Party, PartyBalanceSummary } from '../engine/types.ts';
import { partyGroups, type PartySide } from './partyDraft.ts';
import { SOON_DAYS, dueDayWords, type OwedAge } from './partyOwed.ts';

/**
 * «owes»: owes the business. «late»: owes and a due day has passed. «due»: to be followed up by today.
 * «owed»: the business owes them. «owedLate»: the business owes them and is past a due day.
 * «owedSoon»: the business is to pay them something within a week.
 */
export type PartyFilter = 'all' | 'owes' | 'late' | 'due' | 'owed' | 'owedLate' | 'owedSoon';
const FILTERS = ['owes', 'late', 'due', 'owed', 'owedLate', 'owedSoon'] as const;
/** The days the filter «owedSoon» looks ahead. */
export const OWED_SOON_DAYS = SOON_DAYS;

/** One who is both stands in both lists. */
export const onSide = (party: Pick<Party, 'type'>, side: PartySide): boolean => party.type === 'both' || party.type === side;

/**
 * The lists a person gets: those they may add to, and those they have somebody of that kind alone in. One who is
 * both opens no list by itself, so a buyer is not given a list of customers for the suppliers who also buy.
 */
export function sidesToShow(parties: readonly Party[], mayAdd?: { customer: boolean; supplier: boolean }): PartySide[] {
  const sides = (['customer', 'supplier'] as const).filter((side) => mayAdd?.[side] || parties.some((party) => party.type === side));
  // One with nobody in either, who may add to neither, is not told that the page is for one of the two.
  return sides.length > 0 ? sides : ['customer', 'supplier'];
}

export const SIDE_NAME_FA: Record<PartySide, string> = { customer: 'مشتریان', supplier: 'تأمین‌کنندگان' };
/** What the page is called, in its heading and wherever a menu leads to it. */
export const partyListName = (sides: readonly PartySide[]): string => sides.map((side) => SIDE_NAME_FA[side]).join(' و ');

const GROUP_LABELS = new Map<string, string>(partyGroups(true).map((group) => [group.value, group.label]));
export const groupLabel = (group: string): string => GROUP_LABELS.get(group) ?? group;

/**
 * The group somebody chose for a party. The server starts every party as a small shop; that is nobody's choice,
 * so it is not called a group.
 */
export function groupOfParty(party: Pick<Party, 'customerGroup' | 'organizationType'>): string | null {
  if (party.customerGroup) return party.customerGroup;
  return party.organizationType && party.organizationType !== 'retail' ? party.organizationType : null;
}

/** The groups that are in a list, in the order they are offered everywhere, each with how many it has. */
export function groupsOfParties(parties: readonly Party[]): Array<{ id: string; label: string; count: number }> {
  const counts = new Map<string, number>();
  for (const party of parties) {
    const group = groupOfParty(party);
    if (group) counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  const known = [...GROUP_LABELS.keys()].filter((id) => counts.has(id));
  const other = [...counts.keys()].filter((id) => !GROUP_LABELS.has(id));
  return [...known, ...other].map((id) => ({ id, label: groupLabel(id), count: counts.get(id)! }));
}

const digitsOf = (text: string | undefined) => toAsciiDigits(text ?? '').replace(/\D/g, '');

/**
 * The parties that fit what was typed: a part of the name, the city or the one they talk to, or a part of a number
 * however it is written. A name that starts with it comes first, then a name with a word that does.
 */
export function findParties(parties: readonly Party[], typed: string): Party[] {
  const needle = normalizePersianText(typed);
  if (!needle) return [...parties];
  const matches = createPersianMatcher(typed);
  const number = /^[\d\s()+-]+$/.test(toAsciiDigits(typed)) ? digitsOf(typed) : '';
  const rank = (party: Party): number => {
    const name = normalizePersianText(party.name);
    if (name.startsWith(needle)) return 0;
    if (name.includes(` ${needle}`)) return 1;
    // Each on its own, so that the end of a name and the start of a number are never read as one word.
    if ([party.name, party.city, party.contactPerson, party.phone, party.secondaryPhone].some((text) => !!text && matches(text))) return 2;
    if (number.length >= 3 && (digitsOf(party.phone).includes(number) || digitsOf(party.secondaryPhone).includes(number))) return 2;
    return -1;
  };
  return parties
    .map((party, index) => ({ party, index, rank: rank(party) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.party);
}

export interface PartyRow {
  party: Party;
  /** Missing when the balance is not this person's to see; that is not the same as owing nothing. */
  balance?: PartyBalanceSummary;
  /** A day was set to follow them up, and it has come. */
  followUp: boolean;
  /** What the business owes them, by due day; missing for one it owes nothing, and where nobody worked it out. */
  owed?: OwedAge;
}

export function partyRows(
  parties: readonly Party[],
  balances: ReadonlyMap<string, PartyBalanceSummary>,
  todayIso: string,
  owed?: ReadonlyMap<string, OwedAge>
): PartyRow[] {
  return parties.map((party) => ({
    party,
    balance: balances.get(party.id),
    followUp: !!party.nextFollowUpIso && party.nextFollowUpIso.slice(0, 10) <= todayIso,
    owed: owed?.get(party.id),
  }));
}

export function inPartyFilter(row: PartyRow, filter: PartyFilter): boolean {
  const net = row.balance?.netReceivableRial ?? 0;
  switch (filter) {
    case 'owes':
      return net > 0;
    case 'late':
      return net > 0 && (row.balance?.maxOverdueDays ?? 0) > 0;
    case 'owed':
      return net < 0;
    case 'owedLate':
      return net < 0 && (row.owed?.lateRial ?? 0) > 0;
    case 'owedSoon':
      return net < 0 && (row.owed?.soonRial ?? 0) > 0;
    case 'due':
      return row.followUp;
    default:
      return true;
  }
}

export function partyCounts(rows: readonly PartyRow[]): Record<Exclude<PartyFilter, 'all'>, number> {
  const counts = { owes: 0, late: 0, due: 0, owed: 0, owedLate: 0, owedSoon: 0 };
  for (const row of rows) {
    for (const filter of FILTERS) if (inPartyFilter(row, filter)) counts[filter] += 1;
  }
  return counts;
}

/**
 * The sum a filter is about: what is owed, the part of it past its due day, what the business owes, the part of
 * that it is late with, or the part it is to pay within a week. Nothing for the whole list or for follow-ups, and
 * nothing when one of the balances is not known.
 */
export function filterTotalRial(rows: readonly PartyRow[], filter: PartyFilter): number | null {
  if (filter === 'all' || filter === 'due' || rows.length === 0) return null;
  let total = 0;
  for (const row of rows) {
    if (!row.balance) return null;
    if (filter === 'late') total += overdueRial(row.balance);
    else if (filter === 'owedLate') total += row.owed?.lateRial ?? 0;
    else if (filter === 'owedSoon') total += row.owed?.soonRial ?? 0;
    else total += Math.abs(row.balance.netReceivableRial);
  }
  return total;
}

/** «مغازهٔ ۲» before «مغازهٔ ۱۰», as a person counts. */
const byName = (a: PartyRow, b: PartyRow) => a.party.name.localeCompare(b.party.name, 'fa', { numeric: true });

/**
 * The order of the rows: by the alphabet when nothing was asked, as found when a word was typed, and by what a
 * filter is about otherwise, the most pressing first.
 */
export function orderParties(rows: readonly PartyRow[], filter: PartyFilter, searched = false): PartyRow[] {
  const net = (row: PartyRow) => row.balance?.netReceivableRial ?? 0;
  switch (filter) {
    case 'owes':
      return [...rows].sort((a, b) => net(b) - net(a) || byName(a, b));
    case 'owed':
      return [...rows].sort((a, b) => net(a) - net(b) || byName(a, b));
    case 'late':
      return [...rows].sort((a, b) => (b.balance?.maxOverdueDays ?? 0) - (a.balance?.maxOverdueDays ?? 0) || net(b) - net(a));
    case 'owedLate':
      return [...rows].sort((a, b) => (b.owed?.lateDays ?? 0) - (a.owed?.lateDays ?? 0) || (b.owed?.lateRial ?? 0) - (a.owed?.lateRial ?? 0) || byName(a, b));
    case 'owedSoon':
      return [...rows].sort((a, b) => (a.owed?.nextDueIso ?? '').localeCompare(b.owed?.nextDueIso ?? '') || (b.owed?.soonRial ?? 0) - (a.owed?.soonRial ?? 0) || byName(a, b));
    case 'due':
      return [...rows].sort((a, b) => (a.party.nextFollowUpIso ?? '').localeCompare(b.party.nextFollowUpIso ?? '') || byName(a, b));
    default:
      return searched ? [...rows] : [...rows].sort(byName);
  }
}

export type BalanceTone = 'owes' | 'late' | 'owed' | 'even';

/**
 * A balance as a person says it: how much, and who owes whom. Nothing for a balance that is not shown. With
 * `owed`, somebody the business owes is also said to be waiting past a due day, or the day they are to be paid.
 */
export function balanceWords(
  balance: PartyBalanceSummary | undefined,
  owed?: OwedAge,
  todayIso?: string
): { rial: number; words: string; tone: BalanceTone } | null {
  if (!balance) return null;
  const net = balance.netReceivableRial;
  if (net > 0 && balance.maxOverdueDays > 0) {
    return { rial: net, words: `${toPersianDigits(balance.maxOverdueDays)} روز از سررسید گذشته`, tone: 'late' };
  }
  if (net > 0) return { rial: net, words: 'بدهکار به شما', tone: 'owes' };
  if (net < 0) {
    // The business being late is said as loudly as a customer being late: it is the row to act on.
    if (owed && owed.lateDays > 0) return { rial: -net, words: `طلبکار از شما، ${toPersianDigits(owed.lateDays)} روز از سررسید گذشته`, tone: 'late' };
    if (owed?.nextDueIso && todayIso) return { rial: -net, words: `طلبکار از شما، سررسید ${dueDayWords(owed.nextDueIso, todayIso)}`, tone: 'owed' };
    return { rial: -net, words: 'طلبکار از شما', tone: 'owed' };
  }
  return { rial: 0, words: 'تسویه', tone: 'even' };
}

/** How many rows are drawn before a person asks for more. */
export const PARTY_STEP = 40;
export const ALL_PARTY_GROUPS = 'all';

/** What a person did to the list: the word typed, the filter, the group, and how far they went down. */
export interface PartyDeskState {
  typed: string;
  filter: PartyFilter;
  group: string;
  shown: number;
}
export const PARTY_DESK_START: PartyDeskState = { typed: '', filter: 'all', group: ALL_PARTY_GROUPS, shown: PARTY_STEP };

export interface PartyDeskView {
  /** Everybody in this list before a word, a filter or a group cut it down. */
  sideCount: number;
  /** Who is left, in the order they are drawn. */
  rows: PartyRow[];
  counts: Record<Exclude<PartyFilter, 'all'>, number>;
  groups: Array<{ id: string; label: string; count: number }>;
  totalRial: number | null;
  /**
   * The sum is a floor, not the whole: a part of what is owed to somebody in this list has no day known here, and
   * may be late or fall due as well.
   */
  totalAtLeast: boolean;
  /** The word the list was searched by: the one typed in the page, or the one of the whole app. */
  word: string;
  narrowed: boolean;
  /** How many in the other list fit the word, told when nobody here does. */
  elsewhere: number;
}

/** Everything the page draws of one list, worked out of what the person did to it. */
export function partyDeskView(input: {
  parties: readonly Party[];
  balances: ReadonlyMap<string, PartyBalanceSummary>;
  todayIso: string;
  side: PartySide;
  state: PartyDeskState;
  /** What was typed in the search of the whole app; the list has a field of its own as well. */
  searchQuery: string;
  /** What the business owes each of them, by due day; see `owedByParty`. */
  owed?: ReadonlyMap<string, OwedAge>;
}): PartyDeskView {
  const { parties, balances, todayIso, side, state, owed } = input;
  const own = state.typed.trim();
  const app = input.searchQuery.trim();
  const word = own || app;
  const fits = (list: readonly Party[]): Party[] => {
    const found = findParties(list, word);
    if (!own || !app) return found;
    const also = new Set(findParties(list, app).map((party) => party.id));
    return found.filter((party) => also.has(party.id));
  };
  const here = parties.filter((party) => onSide(party, side));
  const cut = partyRows(fits(here), balances, todayIso, owed).filter(
    (row) => inPartyFilter(row, state.filter) && (state.group === ALL_PARTY_GROUPS || groupOfParty(row.party) === state.group)
  );
  const rows = orderParties(cut, state.filter, word !== '');
  const byDay = state.filter === 'owedLate' || state.filter === 'owedSoon';
  return {
    sideCount: here.length,
    rows,
    counts: partyCounts(partyRows(here, balances, todayIso, owed)),
    groups: groupsOfParties(here),
    totalRial: filterTotalRial(rows, state.filter),
    totalAtLeast: byDay && here.some((party) => (owed?.get(party.id)?.undatedRial ?? 0) > 0),
    word,
    narrowed: word !== '' || state.filter !== 'all' || state.group !== ALL_PARTY_GROUPS,
    elsewhere: rows.length === 0 && word !== '' ? fits(parties.filter((party) => !onSide(party, side))).length : 0,
  };
}

/** Whether what was typed can be the name of somebody new: a number alone is not a name. */
export const isNameLike = (typed: string): boolean => typed.trim().length >= 2 && !/^[\d\s()+-]*$/.test(toAsciiDigits(typed));

/** How far down the list a party stands when nothing cuts it, so that it can be drawn when asked for from elsewhere. */
export function stepsToShow(parties: readonly Party[], side: PartySide, partyId: string): number {
  const index = orderParties(partyRows(parties.filter((party) => onSide(party, side)), new Map(), ''), 'all').findIndex((row) => row.party.id === partyId);
  return Math.max(PARTY_STEP, Math.ceil((index + 1) / PARTY_STEP) * PARTY_STEP);
}

export interface PairOfParties extends DuplicatePartyMatch {
  /** Why the two may be one, in a few words. */
  why: 'شماره یکی است' | 'نام یکی است' | 'نام شبیه است';
}

/**
 * Pairs that may be one party written twice, the surest first: the same number, then the same name, then a name
 * inside another. The last is left out when both have a number and the numbers differ; that is two branches far
 * more often than one party, and a note that is wrong most of the time is not read.
 */
export function likelyTwice(parties: Party[]): PairOfParties[] {
  const byId = new Map(parties.map((party) => [party.id, party]));
  const digits = (id: string) => toAsciiDigits(byId.get(id)?.phone ?? '').replace(/\D/g, '');
  const name = (id: string) => normalizePersianTight((byId.get(id)?.name ?? '').replace(/\([^)]*\)/g, ''));
  const sure: PairOfParties[] = [];
  const same: PairOfParties[] = [];
  const alike: PairOfParties[] = [];
  for (const match of findDuplicateParties(parties)) {
    const [a, b] = [digits(match.primaryPartyId), digits(match.duplicatePartyId)];
    if (a.length >= 8 && a === b) sure.push({ ...match, why: 'شماره یکی است' });
    else if (name(match.primaryPartyId) === name(match.duplicatePartyId)) same.push({ ...match, why: 'نام یکی است' });
    else if (a.length < 8 || b.length < 8) alike.push({ ...match, why: 'نام شبیه است' });
  }
  return [...sure, ...same, ...alike];
}
