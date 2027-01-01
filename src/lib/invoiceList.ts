// What the list of invoices says about each invoice, and how it is filtered, searched and laid out by day.
// Nothing here draws: the screen asks, this answers, and the answers are tested without a browser.
import { invoiceOpenBalanceRial } from '../engine/accounting.ts';
import { wasSentBack, type HeldDrafts } from '../engine/approvals.ts';
import { addDaysIso, diffDaysIso, toJalali } from '../engine/jalali.ts';
import { formatToman } from '../engine/money.ts';
import { normalizePersianText, toPersianDigits } from '../engine/persian.ts';
import type { InvoiceRecord } from '../engine/types.ts';

export type InvoiceFilter = 'all' | 'open' | 'late' | 'waiting' | 'back' | 'returns' | 'gone';

const isReturn = (inv: Pick<InvoiceRecord, 'type'>) => inv.type === 'sale_return' || inv.type === 'purchase_return';

/** Money still owed on a posted sale or purchase. A draft owes nothing yet, and a return is settled against its invoice. */
function owedRial(inv: InvoiceRecord): number {
  return inv.status === 'confirmed' && !isReturn(inv) ? Math.max(0, invoiceOpenBalanceRial(inv)) : 0;
}

/** «۱۱ بهمن», with the year only when it is not this one. */
export function shortDate(iso: string, todayIso: string): string {
  const day = toJalali(iso);
  const year = day.jy === toJalali(todayIso).jy ? '' : ` ${toPersianDigits(day.jy)}`;
  return `${toPersianDigits(day.jd)} ${day.monthName}${year}`;
}

export function dayLabel(iso: string, todayIso: string): string {
  if (iso === todayIso) return 'امروز';
  if (iso === addDaysIso(todayIso, -1)) return 'دیروز';
  return `${toJalali(iso).weekdayName} ${shortDate(iso, todayIso)}`;
}

export type PaymentTone = 'settled' | 'open' | 'late' | 'none';

/** One short phrase about the money of an invoice. It never repeats the total, which the row already shows. */
export function paymentWords(inv: InvoiceRecord, todayIso: string): { words: string; tone: PaymentTone } {
  if (inv.status !== 'confirmed') return { words: '', tone: 'none' };
  const owed = isReturn(inv) ? Math.max(0, invoiceOpenBalanceRial(inv)) : owedRial(inv);
  if (owed === 0) return isReturn(inv) ? { words: '', tone: 'none' } : { words: 'تسویه شد', tone: 'settled' };
  const left = owed >= inv.grandTotalRial ? 'پرداخت‌نشده' : `مانده ${formatToman(owed, { withUnit: false })}`;
  if (isReturn(inv)) return { words: left, tone: 'open' };
  const lateDays = diffDaysIso(inv.dueDateIso, todayIso);
  if (lateDays > 0) return { words: `${left}، ${toPersianDigits(lateDays)} روز از سررسید گذشته`, tone: 'late' };
  return { words: `${left}، سررسید ${lateDays === 0 ? 'امروز' : shortDate(inv.dueDateIso, todayIso)}`, tone: 'open' };
}

export type StateTone = 'waiting' | 'back' | 'gone' | 'quiet';

/** What has to be said about the state of a document. `null` for a posted invoice: the usual case needs no label. */
export function stateWords(inv: InvoiceRecord, held: HeldDrafts | undefined): { words: string; tone: StateTone } | null {
  if (inv.status === 'confirmed') return null;
  if (inv.status === 'reversed') return { words: 'برگردان‌شده', tone: 'gone' };
  if (inv.status === 'converted') return { words: 'تبدیل‌شده به فاکتور', tone: 'quiet' };
  if (inv.status === 'rejected') return { words: 'ردشده', tone: 'back' };
  if (wasSentBack(inv)) return { words: 'برگشت برای اصلاح', tone: 'back' };
  if (inv.docKind && inv.docKind !== 'invoice') {
    return { words: { quote: 'استعلام قیمت', proforma: 'پیش‌فاکتور', order: 'سفارش' }[inv.docKind], tone: 'waiting' };
  }
  return { words: held?.[inv.id] ? 'منتظر تأیید همکار' : 'منتظر تأیید شما', tone: 'waiting' };
}

export function inFilter(inv: InvoiceRecord, filter: InvoiceFilter, todayIso: string): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'open':
      return owedRial(inv) > 0;
    case 'late':
      return owedRial(inv) > 0 && inv.dueDateIso < todayIso;
    case 'waiting':
      return inv.status === 'draft' && !wasSentBack(inv);
    case 'back':
      return wasSentBack(inv);
    case 'returns':
      return isReturn(inv);
    case 'gone':
      return inv.status === 'reversed';
  }
}

const FILTERS: InvoiceFilter[] = ['all', 'open', 'late', 'waiting', 'back', 'returns', 'gone'];

export function filterCounts(invoices: readonly InvoiceRecord[], todayIso: string): Record<InvoiceFilter, number> {
  const counts = { all: 0, open: 0, late: 0, waiting: 0, back: 0, returns: 0, gone: 0 };
  for (const inv of invoices) for (const filter of FILTERS) if (inFilter(inv, filter, todayIso)) counts[filter] += 1;
  return counts;
}

/** The party, the number or goods of the invoice: every word that was typed has to be found in one of them. */
export function searchInvoices(invoices: readonly InvoiceRecord[], query: string): InvoiceRecord[] {
  const words = normalizePersianText(query).split(' ').filter(Boolean);
  if (!words.length) return [...invoices];
  return invoices.filter((inv) => {
    const text = normalizePersianText([inv.partyName, inv.number, ...inv.lines.map((l) => l.description)].join(' '));
    return words.every((word) => text.includes(word));
  });
}

export interface InvoiceDay {
  dayIso: string;
  label: string;
  invoices: InvoiceRecord[];
  /** Posted sales (or purchases) of the day: a draft is not one yet and a return is not one at all. */
  postedCount: number;
  postedTotalRial: number;
}

/** Newest day first, and within a day the invoice written last comes first. */
export function groupByDay(invoices: readonly InvoiceRecord[], todayIso: string): InvoiceDay[] {
  const sorted = invoices
    .map((inv, at) => ({ inv, at }))
    .sort(
      (a, b) =>
        b.inv.issueDateIso.localeCompare(a.inv.issueDateIso) || (b.inv.createdAt ?? '').localeCompare(a.inv.createdAt ?? '') || a.at - b.at
    );
  const days: InvoiceDay[] = [];
  for (const { inv } of sorted) {
    let day = days[days.length - 1];
    if (!day || day.dayIso !== inv.issueDateIso) {
      day = { dayIso: inv.issueDateIso, label: dayLabel(inv.issueDateIso, todayIso), invoices: [], postedCount: 0, postedTotalRial: 0 };
      days.push(day);
    }
    day.invoices.push(inv);
    if (inv.status === 'confirmed' && !isReturn(inv)) {
      day.postedCount += 1;
      day.postedTotalRial += inv.grandTotalRial;
    }
  }
  return days;
}

/**
 * «۸ قلم: برنج، روغن و …»: enough to know the invoice when two of one customer lie under each other. The count comes
 * first, because a long name is cut off at the end of the line and the count must not go with it.
 */
export function goodsWords(inv: Pick<InvoiceRecord, 'lines'>): string {
  const names = inv.lines.map((l) => l.description);
  if (names.length === 0) return 'بدون کالا';
  if (names.length <= 2) return names.join(' و ');
  return `${toPersianDigits(names.length)} قلم: ${names[0]}، ${names[1]} و …`;
}
