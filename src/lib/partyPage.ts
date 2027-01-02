// What the whole page of one customer or supplier says under its head. Nothing here draws.
import type { CustomerDossierMetrics, SupplierDossierMetrics } from '../engine/catalog.ts';
import { diffDaysIso, todayIsoDate } from '../engine/jalali.ts';
import { formatToman } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type { CheckRecord, CheckStatus, InteractionMessage, InvoiceRecord, Party, PartyActivity, PartyActivityType, PartyBalanceSummary, PaymentPromise, ProductSupplierLink, SupplierPriceDelta } from '../engine/types.ts';
import { shortDate } from './invoiceList.ts';
import { isUnpaid, newestFirst } from './partyCard.ts';

const toman = (rial: number) => formatToman(rial, { withUnit: false });
const count = (n: number) => toPersianDigits(n);

export interface AgingPart {
  label: string;
  rial: number;
  tone: 'plain' | 'late' | 'danger';
}

/** What a party owes, split by how long past its day. Empty unless some of it is late: the head says the rest. */
export function agingParts(balance: PartyBalanceSummary | undefined): AgingPart[] {
  if (!balance || balance.netReceivableRial <= 0) return [];
  const a = balance.aging;
  const parts: AgingPart[] = [
    { label: 'هنوز سررسید نشده', rial: a.currentRial, tone: 'plain' },
    { label: 'تا ۳۰ روز گذشته', rial: a.days1To30Rial, tone: 'late' },
    { label: '۳۱ تا ۶۰ روز گذشته', rial: a.days31To60Rial, tone: 'danger' },
    { label: 'بیش از ۶۰ روز گذشته', rial: a.days61To90Rial + a.over90DaysRial, tone: 'danger' },
  ];
  if (!parts.slice(1).some((part) => part.rial > 0)) return [];
  return parts.filter((part) => part.rial > 0);
}

const TIER_FA: Record<string, string> = { wholesale: 'قیمت عمده / همکار', institutional: 'قیمت سازمانی', vip: 'قیمت مشتری ویژه' };

/** What was agreed with a party, in the words of the sheet where it is set; only what somebody set. */
export function termLines(party: Party): Array<{ label: string; value: string }> {
  const lines: Array<{ label: string; value: string }> = [];
  const sells = party.type !== 'supplier';
  if (typeof party.paymentTermsDays === 'number') lines.push({ label: 'مهلت تسویه', value: party.paymentTermsDays > 0 ? `${count(party.paymentTermsDays)} روز` : 'نقد' });
  const tier = sells && party.pricingTier ? TIER_FA[party.pricingTier] : undefined;
  if (tier) lines.push({ label: 'قیمتی که برایش می‌آید', value: tier });
  const discount = sells ? (party.contractDiscountBps ?? 0) : 0;
  if (discount > 0) lines.push({ label: 'تخفیف قراردادی', value: `${count(discount / 100).replace('.', '٫')}٪` });
  if (sells && party.assignedSalespersonName) lines.push({ label: 'فروشنده', value: party.assignedSalespersonName });
  if (party.nationalOrEconomicId) lines.push({ label: 'کد ملی یا شناسهٔ اقتصادی', value: toPersianDigits(party.nationalOrEconomicId) });
  return lines;
}

/** The buying of a customer in sentences. No average is made out of one invoice. */
export function buyingLines(metrics: CustomerDossierMetrics | null): string[] {
  if (!metrics || metrics.orderCount === 0) return [];
  const lines = [`تا امروز ${toman(metrics.totalNetSalesRial)} تومان خرید کرده، در ${count(metrics.orderCount)} فاکتور`];
  // Rounded to a thousand toman: nobody reads an average to the last toman.
  const average = metrics.averageOrderValueRial >= 100_000 ? Math.round(metrics.averageOrderValueRial / 10_000) * 10_000 : metrics.averageOrderValueRial;
  if (metrics.orderCount > 1) lines.push(`هر فاکتور به‌طور میانگین حدود ${toman(average)} تومان`);
  if (metrics.averageIntervalDays !== null) lines.push(`تقریباً هر ${count(metrics.averageIntervalDays)} روز یک بار خرید می‌کند`);
  if (metrics.returnsCount > 0) lines.push(`${count(metrics.returnsCount)} بار کالا برگردانده`);
  return lines;
}

/** The buying from a supplier in sentences. A score nobody measured is not given. */
export function supplyLines(metrics: SupplierDossierMetrics | null): string[] {
  if (!metrics || metrics.purchaseCount === 0) return [];
  const lines = [`تا امروز ${toman(metrics.totalNetPurchasesRial)} تومان از او خرید شده، در ${count(metrics.purchaseCount)} فاکتور`];
  if (metrics.returnsCount > 0) lines.push(`${count(metrics.returnsCount)} بار کالا به او برگردانده شده`);
  return lines;
}

/** What is known of one good a supplier brings. The price is 0 for somebody who does not see what goods cost. */
export function supplyGoodWords(link: Pick<ProductSupplierLink, 'lastQuotedPriceRial' | 'minOrderQty' | 'leadTimeDays'>): string {
  const parts: string[] = [];
  if (link.lastQuotedPriceRial > 0) parts.push(`آخرین قیمت ${toman(link.lastQuotedPriceRial)} تومان`);
  if (link.minOrderQty > 1) parts.push(`کمترین سفارش ${count(link.minOrderQty)}`);
  if (link.leadTimeDays > 0) parts.push(`تحویل ${count(link.leadTimeDays)} روزه`);
  return parts.join('، ');
}

/** A change of what a good cost against the buying before it; `null` when it cost the same. */
export function priceChangeWords(delta: Pick<SupplierPriceDelta, 'deltaPct'>): { words: string; tone: 'danger' | 'good' } | null {
  if (delta.deltaPct === 0) return null;
  const dearer = delta.deltaPct > 0;
  return { words: `${count(Math.abs(delta.deltaPct))}٪ ${dearer ? 'گران‌تر' : 'ارزان‌تر'} از خرید قبل`, tone: dearer ? 'danger' : 'good' };
}

/** The documents of one party, the newest first, and those of them with something still to be paid. */
export function partyDocs(partyId: string, invoices: readonly InvoiceRecord[]): { all: InvoiceRecord[]; unpaid: InvoiceRecord[] } {
  const all = newestFirst(invoices.filter((inv) => inv.partyId === partyId));
  return { all, unpaid: all.filter(isUnpaid) };
}

const ACTIVITY_FA: Record<PartyActivityType, string> = {
  call: 'تماس تلفنی',
  visit: 'دیدار حضوری',
  complaint: 'شکایت',
  return_note: 'برگشت کالا',
  buyer_note: 'یادداشت خرید',
  follow_up: 'پیگیری',
};
/** What a note of a call can be about, for the one who writes it. */
export const ACTIVITY_KINDS = Object.entries(ACTIVITY_FA).map(([value, label]) => ({ value: value as PartyActivityType, label }));

const CHANNEL_FA: Record<InteractionMessage['channel'], string> = { sms: 'پیامک', bale: 'بله', eitaa: 'ایتا' };

export interface ContactEntry {
  id: string;
  kind: 'activity' | 'promise' | 'message';
  dayIso: string;
  title: string;
  detail?: string;
  /** Who noted it. */
  by?: string;
  /** «پیگیری بعدی: ۲۲ خرداد» */
  next?: string;
  /** Where a promise stands. */
  state?: string;
  tone: 'plain' | 'waiting' | 'good' | 'danger';
  /** Set for a promise nobody has yet said was kept or not. */
  openPromiseId?: string;
  /** Set for a promise somebody said was kept or not, so that a slip of the finger can be taken back. */
  closedPromiseId?: string;
}

/** The day in Tehran of a stamp written in universal time. */
const dayOf = (stamp: string) => {
  const at = new Date(stamp);
  return Number.isNaN(at.getTime()) ? stamp.slice(0, 10) : todayIsoDate(at);
};
const day = (iso: string, todayIso: string) => (iso === todayIso ? 'امروز' : shortDate(iso, todayIso));

/** Calls, promises and the texts of reminders of one party as one list, the newest first. */
export function contactLog(
  partyId: string,
  source: { activities: readonly PartyActivity[]; promises: readonly PaymentPromise[]; messages: readonly InteractionMessage[] },
  todayIso: string
): ContactEntry[] {
  const entries: Array<ContactEntry & { at: string }> = [];
  for (const act of source.activities) {
    if (act.partyId !== partyId) continue;
    entries.push({
      id: act.id, kind: 'activity', dayIso: act.dateIso.slice(0, 10), at: act.createdAt ?? '',
      title: `${ACTIVITY_FA[act.activityType] ?? ACTIVITY_FA.call}: ${act.title}`,
      detail: act.notes || undefined,
      by: act.createdBy || undefined,
      next: act.nextFollowUpIso ? `پیگیری بعدی: ${day(act.nextFollowUpIso.slice(0, 10), todayIso)}` : undefined,
      tone: 'plain',
    });
  }
  for (const pr of source.promises) {
    if (pr.partyId !== partyId) continue;
    const lateDays = diffDaysIso(pr.promisedDateIso, todayIso);
    const open = pr.status === 'open';
    entries.push({
      id: pr.id, kind: 'promise', dayIso: dayOf(pr.createdAt), at: pr.createdAt ?? '',
      title: `قول پرداخت ${toman(pr.amountRial)} تومان تا ${day(pr.promisedDateIso, todayIso)}`,
      detail: pr.notes || undefined,
      state: pr.status === 'kept' ? 'پرداخت شد' : pr.status === 'broken' ? 'پرداخت نشد' : lateDays > 0 ? `${count(lateDays)} روز از روزش گذشته` : 'منتظر',
      tone: pr.status === 'kept' ? 'good' : pr.status === 'broken' || lateDays > 0 ? 'danger' : 'waiting',
      openPromiseId: open ? pr.id : undefined,
      closedPromiseId: open ? undefined : pr.id,
    });
  }
  for (const m of source.messages) {
    if (m.partyId !== partyId) continue;
    entries.push({ id: m.id, kind: 'message', dayIso: dayOf(m.createdAt), at: m.createdAt ?? '', title: `متن یادآوری بدهی، برای ${CHANNEL_FA[m.channel] ?? 'پیامک'}`, detail: m.body, tone: 'plain' });
  }
  return entries
    .sort((a, b) => b.dayIso.localeCompare(a.dayIso) || b.at.localeCompare(a.at))
    .map(({ at: _at, ...entry }) => entry);
}

const CHEQUE_FA: Record<CheckStatus, string> = {
  in_flow: 'در جریان',
  deposited: 'به بانک داده شده',
  cleared: 'وصول شده',
  bounced: 'برگشتی',
  endorsed: 'واگذار شده',
  returned: 'پس داده شده',
  cancelled: 'باطل شده',
};

/** One cheque in a line: whose it is and the bank, then its day and where it stands. */
export function chequeLine(check: CheckRecord, todayIso: string): { title: string; words: string; tone: 'plain' | 'danger' } {
  const bank = check.bankName.replace(/^بانک\s+/, '').trim();
  const title = `چک ${check.direction === 'receivable' ? 'دریافتی' : 'پرداختی'}${bank ? `، بانک ${bank}` : ''}`;
  const lateDays = check.status === 'in_flow' ? diffDaysIso(check.dueDateIso, todayIso) : 0;
  const state = lateDays > 0 ? `${count(lateDays)} روز از سررسید گذشته` : (CHEQUE_FA[check.status] ?? '');
  return { title, words: `سررسید ${shortDate(check.dueDateIso, todayIso)}${state ? `، ${state}` : ''}`, tone: check.status === 'bounced' || lateDays > 0 ? 'danger' : 'plain' };
}
