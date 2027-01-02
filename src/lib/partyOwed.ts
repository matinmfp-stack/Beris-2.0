// What the business owes a supplier, by the day it falls due: how much of it is late, and when the rest is to be
// paid. The server ages what customers owe; nothing aged what the business itself owes. Nothing here draws.
import { invoiceOpenBalanceRial } from '../engine/accounting.ts';
import { addDaysIso, diffDaysIso } from '../engine/jalali.ts';
import type { AgingBuckets, InvoiceRecord, PartyBalanceSummary } from '../engine/types.ts';
import { shortDate } from './invoiceList.ts';

/** A day that is this near counts as soon: today and the seven days after it. */
export const SOON_DAYS = 7;

export interface OwedAge {
  /** All that the business owes them. */
  owedRial: number;
  /** The part of it whose due day has passed. */
  lateRial: number;
  /** How long ago the oldest of it fell due; 0 when nothing is late. */
  lateDays: number;
  /** The nearest due day that has not passed (today is one), and what falls due on it. */
  nextDueIso?: string;
  nextDueRial: number;
  /** What falls due from today to `SOON_DAYS` days on. */
  soonRial: number;
  /**
   * What no unpaid purchase among the invoices given explains: a balance that started without an invoice, or
   * invoices this person is not shown. Nobody here knows its day, so it is neither late nor «not yet due».
   */
  undatedRial: number;
  /** As the engine would age it: what has no day stands with what is not yet due. */
  aging: AgingBuckets;
}

type Balance = Pick<PartyBalanceSummary, 'partyId' | 'netReceivableRial'>;

/** A posted purchase that still has something to be paid. */
const isUnpaidPurchase = (inv: InvoiceRecord): boolean =>
  inv.status === 'confirmed' && inv.type === 'purchase' && (!inv.docKind || inv.docKind === 'invoice') && invoiceOpenBalanceRial(inv) > 0;

/**
 * Spreads what is owed over the unpaid purchases behind it, the newest first, as `ageOpenBalance` does for what a
 * customer owes: money paid without naming an invoice is taken to have paid the oldest. What no purchase explains
 * has no day and is never called late. `unpaid` must be the party's own unpaid purchases.
 */
function age(owedRial: number, unpaid: readonly InvoiceRecord[], todayIso: string): OwedAge {
  const aging: AgingBuckets = { currentRial: 0, days1To30Rial: 0, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0 };
  const dueOn = new Map<string, number>();
  const soonUntil = addDaysIso(todayIso, SOON_DAYS);
  let left = owedRial;
  let lateRial = 0;
  let lateDays = 0;
  let soonRial = 0;
  // A stable sort, so that two of one day keep the order the engine would give them.
  const newestFirst = [...unpaid].sort((a, b) => b.issueDateIso.localeCompare(a.issueDateIso));
  for (const inv of newestFirst) {
    if (left <= 0) break;
    const portion = Math.min(left, invoiceOpenBalanceRial(inv));
    left -= portion;
    const late = diffDaysIso(inv.dueDateIso, todayIso);
    if (late <= 0) {
      aging.currentRial += portion;
      dueOn.set(inv.dueDateIso, (dueOn.get(inv.dueDateIso) ?? 0) + portion);
      if (inv.dueDateIso <= soonUntil) soonRial += portion;
      continue;
    }
    if (late <= 30) aging.days1To30Rial += portion;
    else if (late <= 60) aging.days31To60Rial += portion;
    else if (late <= 90) aging.days61To90Rial += portion;
    else aging.over90DaysRial += portion;
    lateRial += portion;
    if (late > lateDays) lateDays = late;
  }
  const undatedRial = Math.max(0, left);
  aging.currentRial += undatedRial;
  const nextDueIso = [...dueOn.keys()].sort()[0];
  return { owedRial, lateRial, lateDays, nextDueIso, nextDueRial: nextDueIso ? dueOn.get(nextDueIso)! : 0, soonRial, undatedRial, aging };
}

/** What the business owes one party, by due day; `null` for somebody it owes nothing or whose balance is not shown. */
export function owedAge(balance: Balance | undefined, invoices: readonly InvoiceRecord[], todayIso: string): OwedAge | null {
  if (!balance || balance.netReceivableRial >= 0) return null;
  return age(-balance.netReceivableRial, invoices.filter((inv) => inv.partyId === balance.partyId && isUnpaidPurchase(inv)), todayIso);
}

/** The same for everybody at once, reading the invoices one time. Only those the business owes are in it. */
export function owedByParty(balances: Iterable<Balance>, invoices: readonly InvoiceRecord[], todayIso: string): Map<string, OwedAge> {
  const owing = [...balances].filter((balance) => balance.netReceivableRial < 0);
  const result = new Map<string, OwedAge>();
  if (owing.length === 0) return result;
  const unpaid = new Map<string, InvoiceRecord[]>();
  for (const inv of invoices) {
    if (!isUnpaidPurchase(inv)) continue;
    const list = unpaid.get(inv.partyId);
    if (list) list.push(inv);
    else unpaid.set(inv.partyId, [inv]);
  }
  for (const balance of owing) result.set(balance.partyId, age(-balance.netReceivableRial, unpaid.get(balance.partyId) ?? [], todayIso));
  return result;
}

/** A due day as a person says it: «امروز», «فردا», or its date. */
export function dueDayWords(iso: string, todayIso: string): string {
  const days = diffDaysIso(todayIso, iso);
  if (days === 0) return 'امروز';
  if (days === 1) return 'فردا';
  return shortDate(iso, todayIso);
}
