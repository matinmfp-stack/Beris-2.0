// What the card of one customer or supplier says, and what the person looking at it may do. Nothing here draws.
import { invoiceOpenBalanceRial, overdueRial } from '../engine/accounting.ts';
import type { EffectivePermissionContext } from '../engine/authorization.ts';
import { diffDaysIso } from '../engine/jalali.ts';
import { formatToman } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type { InvoiceRecord, Party, PartyBalanceSummary } from '../engine/types.ts';
import { paymentWords, shortDate, stateWords } from './invoiceList.ts';
import { decidesPartyTerms } from './partyDraft.ts';
import { groupLabel, groupOfParty } from './partyList.ts';
import { dueDayWords, type OwedAge } from './partyOwed.ts';

const toman = (rial: number) => formatToman(rial, { withUnit: false });

const KIND_FA: Record<Party['type'], string> = { customer: 'مشتری', supplier: 'تأمین‌کننده', both: 'مشتری و تأمین‌کننده' };

/** «مشتری», «تأمین‌کننده» or both, and the group when somebody gave one. */
export function partyKind(party: Pick<Party, 'type' | 'customerGroup' | 'organizationType'>): string {
  const group = groupOfParty(party);
  return group ? `${KIND_FA[party.type]}، ${groupLabel(group)}` : KIND_FA[party.type];
}

type Who =
  | Pick<EffectivePermissionContext, 'userId' | 'active' | 'isOwnerOrAdmin' | 'effectiveRoleId' | 'activeRoles' | 'permissions'>
  | null
  | undefined;

export interface PartyMay {
  edit: boolean;
  /** Record money taken from or given to the party. */
  settle: boolean;
  /** Write down a day the party promised to pay. */
  promise: boolean;
  /** Keep the text of a reminder for the party. */
  remind: boolean;
  /** Note a call, a visit or a follow-up. */
  log: boolean;
}

const NOTHING: PartyMay = { edit: false, settle: false, promise: false, remind: false, log: false };

/**
 * What the server takes from this person for this party, and nothing else: the owner and the accountant everything,
 * a seller their own customers, a buyer the suppliers, a keeper nothing. Nobody, when it is not known who is asking.
 */
export function partyMay(who: Who, party: Pick<Party, 'type' | 'assignedSalespersonId'>): PartyMay {
  if (!who || who.active !== true) return NOTHING;
  const roles = [who.effectiveRoleId, ...(who.activeRoles ?? [])];
  const permissions: readonly string[] = who.permissions ?? [];
  const decides = decidesPartyTerms(who);
  const seller = roles.includes('sales');
  const buyer = roles.includes('buyer');
  const ownCustomer = party.type !== 'supplier' && permissions.includes('sales.customer.manage') && party.assignedSalespersonId === who.userId;
  return {
    edit: decides || ownCustomer || (party.type !== 'customer' && buyer),
    settle: who.isOwnerOrAdmin === true || permissions.includes('finance.settlement.create'),
    promise: decides || seller,
    remind: decides || seller,
    log: decides || seller || buyer,
  };
}

export interface CardLine {
  text: string;
  tone: 'plain' | 'danger';
  /** «undated»: how much of what the business owes has no day known here. Left out where a bar beside it says so. */
  kind?: 'undated';
}

/**
 * What is said under the balance, the most pressing first. A line with nothing to say is not there. With `owed`,
 * somebody the business owes gets the same two things a customer's debt gets: how much of it is late, and the day
 * the next of it falls due.
 */
export function moneyLines(
  party: Pick<Party, 'type' | 'creditLimitRial'>,
  balance: PartyBalanceSummary | undefined,
  owed?: OwedAge | null,
  todayIso?: string
): CardLine[] {
  if (!balance) return [];
  const lines: CardLine[] = [];
  const net = balance.netReceivableRial;
  const overdue = net > 0 ? overdueRial(balance) : 0;
  if (overdue > 0) {
    const since = balance.maxOverdueDays > 0 ? `، قدیمی‌ترین ${toPersianDigits(balance.maxOverdueDays)} روز` : '';
    // The amount stands right above; when all of it is late it is not said a second time.
    lines.push({ text: `${overdue >= net ? 'همهٔ آن' : `${toman(overdue)} تومان`} از سررسید گذشته${since}`, tone: 'danger' });
  }
  if (net < 0 && owed) {
    if (owed.lateRial > 0) {
      const since = owed.lateDays > 0 ? `، قدیمی‌ترین ${toPersianDigits(owed.lateDays)} روز` : '';
      lines.push({ text: `${owed.lateRial >= owed.owedRial ? 'همهٔ آن' : `${toman(owed.lateRial)} تومان`} از سررسید گذشته${since}`, tone: 'danger' });
    }
    if (owed.nextDueIso && todayIso) {
      const ahead = diffDaysIso(todayIso, owed.nextDueIso);
      const day = ahead > 1 ? `${dueDayWords(owed.nextDueIso, todayIso)} (${toPersianDigits(ahead)} روز دیگر)` : dueDayWords(owed.nextDueIso, todayIso);
      // When all of it falls due on one day, the amount above is the amount of that day. (Nothing is late then:
      // what is late and what falls due next are two parts of the whole.)
      const whole = owed.nextDueRial >= owed.owedRial;
      lines.push({ text: whole ? `سررسید ${day}` : `سررسید بعدی ${day}، ${toman(owed.nextDueRial)} تومان`, tone: 'plain' });
    }
    // The part in no invoice given is not passed over: unsaid, it would read as «not yet due».
    if (owed.undatedRial > 0 && lines.length > 0) lines.push({ text: `سررسید ${toman(owed.undatedRial)} تومان آن معلوم نیست`, tone: 'plain', kind: 'undated' });
  }
  if (balance.bouncedChecksCount > 0) lines.push({ text: `${toPersianDigits(balance.bouncedChecksCount)} چک برگشتی`, tone: 'danger' });
  if (balance.openChecksCount > 0) lines.push({ text: `${toPersianDigits(balance.openChecksCount)} چک در جریان`, tone: 'plain' });
  const limit = party.type === 'supplier' ? 0 : party.creditLimitRial;
  if (limit > 0) {
    if (net > limit) lines.push({ text: `${toman(net - limit)} تومان بالاتر از سقف نسیه (${toman(limit)} تومان)`, tone: 'danger' });
    else lines.push({ text: `سقف نسیه ${toman(limit)} تومان، ${toman(limit - Math.max(0, net))} تومان آن مانده`, tone: 'plain' });
  }
  return lines;
}

/** The button that takes or gives money says which of the two it will most likely be. */
export function settleWord(balance: PartyBalanceSummary | undefined): string {
  const net = balance?.netReceivableRial ?? 0;
  return net > 0 ? 'دریافت وجه' : net < 0 ? 'پرداخت وجه' : 'دریافت یا پرداخت';
}

const isReturn = (inv: Pick<InvoiceRecord, 'type'>) => inv.type === 'sale_return' || inv.type === 'purchase_return';
const isInvoice = (inv: Pick<InvoiceRecord, 'docKind'>) => !inv.docKind || inv.docKind === 'invoice';

function since(iso: string, todayIso: string): string {
  const days = diffDaysIso(iso, todayIso);
  if (days <= 0) return 'امروز';
  if (days === 1) return 'دیروز';
  return `${shortDate(iso, todayIso)}، ${toPersianDigits(days)} روز پیش`;
}

/** Documents by their day, the newest first; two of one day by when they were written. */
export function newestFirst(invoices: readonly InvoiceRecord[]): InvoiceRecord[] {
  return invoices
    .map((inv, index) => ({ inv, index }))
    .sort((a, b) => b.inv.issueDateIso.localeCompare(a.inv.issueDateIso) || (b.inv.createdAt ?? '').localeCompare(a.inv.createdAt ?? '') || a.index - b.index)
    .map((entry) => entry.inv);
}

/** A posted sale or purchase that still has something to be paid. */
export function isUnpaid(inv: InvoiceRecord): boolean {
  return inv.status === 'confirmed' && isInvoice(inv) && !isReturn(inv) && invoiceOpenBalanceRial(inv) > 0;
}

export interface TradeFacts {
  /** «آخرین فروش به او: دیروز», «۲ فاکتور تسویه‌نشده»; empty for somebody nobody has traded with. */
  lines: string[];
  /** The three newest documents of the party, whatever they are. */
  recent: InvoiceRecord[];
  /** How many documents the party has in all. */
  count: number;
}

/**
 * The trade with one party, from the invoices this person is shown. What is still unpaid is the balance by another
 * name: with `money` false, for somebody the balance is not shown to, it is not said.
 */
export function tradeFacts(party: Pick<Party, 'id' | 'type'>, invoices: readonly InvoiceRecord[], todayIso: string, money = true): TradeFacts {
  const own = invoices.filter((inv) => inv.partyId === party.id);
  const posted = own.filter((inv) => inv.status === 'confirmed' && isInvoice(inv) && !isReturn(inv));
  const last = (type: InvoiceRecord['type']) =>
    posted.filter((inv) => inv.type === type).reduce<string | null>((latest, inv) => (latest && latest >= inv.issueDateIso ? latest : inv.issueDateIso), null);
  const lines: string[] = [];
  const sold = party.type === 'supplier' ? null : last('sale');
  const bought = party.type === 'customer' ? null : last('purchase');
  if (sold) lines.push(`آخرین فروش به او: ${since(sold, todayIso)}`);
  if (bought) lines.push(`آخرین خرید از او: ${since(bought, todayIso)}`);
  const sides = party.type === 'both' ? ['sale', 'purchase'] : [party.type === 'supplier' ? 'purchase' : 'sale'];
  const unpaid = money ? posted.filter((inv) => sides.includes(inv.type) && invoiceOpenBalanceRial(inv) > 0).length : 0;
  if (unpaid > 0) lines.push(`${toPersianDigits(unpaid)} فاکتور تسویه‌نشده`);
  return { lines, recent: newestFirst(own).slice(0, 3), count: own.length };
}

const DOC_KIND_FA: Record<InvoiceRecord['type'], string> = { sale: 'فروش', purchase: 'خرید', sale_return: 'برگشت از فروش', purchase_return: 'برگشت از خرید' };

/**
 * One document in a line of a card: what it is and when, then what is left of it or why it does not count yet.
 * With `money` false what is left of it is not said.
 */
export function docLine(inv: InvoiceRecord, todayIso: string, money = true): { title: string; words: string; late: boolean } {
  const when = shortDate(inv.issueDateIso, todayIso);
  const state = stateWords(inv, undefined);
  // A quote, a proforma and an order are called by their own names; whether one was sold or bought is beside the point.
  if (state && inv.status === 'draft' && inv.docKind && inv.docKind !== 'invoice') return { title: `${state.words}، ${when}`, words: '', late: false };
  const title = `${DOC_KIND_FA[inv.type]}، ${when}`;
  // Whose turn it is to confirm is the business of the list of invoices; here it is enough that it does not count yet.
  if (state) return { title, words: state.tone === 'waiting' ? 'هنوز ثبت نشده' : state.words, late: false };
  if (!money) return { title, words: '', late: false };
  const paid = paymentWords(inv, todayIso);
  return { title, words: paid.words, late: paid.tone === 'late' };
}
