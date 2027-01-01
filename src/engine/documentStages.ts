import { wasSentBack } from './approvals.ts';
import { jalaliDateLabel, todayIsoDate } from './jalali.ts';
import { toPersianDigits } from './persian.ts';
import type { DocumentStage, InvoiceRecord, UserAccount } from './types.ts';

const TEHRAN_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit' });

/** Date and hour in Tehran; older documents kept the day only. */
export function stageTimeLabel(iso: string): string {
  if (iso.length <= 10) return jalaliDateLabel(iso);
  const at = new Date(iso);
  return `${jalaliDateLabel(todayIsoDate(at))} ساعت ${toPersianDigits(TEHRAN_TIME.format(at))}`;
}

/**
 * What has really happened to an invoice, from its own state: who made it, who approved it, whether it is in the
 * books. What was not recorded is said to be so, never filled in.
 */
export function invoiceStages(inv: InvoiceRecord, users: Array<Pick<UserAccount, 'id' | 'name'>> = []): DocumentStage[] {
  const person = (id: string | undefined, missing: string): Pick<DocumentStage, 'by' | 'note'> => {
    const name = id ? users.find((u) => u.id === id)?.name : undefined;
    return name ? { by: name } : { note: missing };
  };
  const prepared: DocumentStage = {
    id: 'prepared',
    titleFa: 'تهیه',
    done: true,
    ...person(inv.createdBy, 'نام تهیه‌کننده در فهرست کاربران نیست.'),
    atIso: inv.createdAt,
    ...(inv.draftNumber ? { refFa: `پیش‌نویس ${inv.draftNumber}` } : {}),
  };
  if (inv.docKind && inv.docKind !== 'invoice') {
    const note = 'این نوع سند در دفتر ثبت نمی‌شود؛ فاکتوری که از آن ساخته شود ثبت می‌شود.';
    return [prepared, { id: 'posted', titleFa: 'ثبت در دفتر', done: false, note }];
  }

  const posted = inv.status === 'confirmed' || inv.status === 'reversed';
  const sentBack = wasSentBack(inv) && inv.approval;
  const stages: DocumentStage[] = [
    prepared,
    posted
      ? { id: 'approved', titleFa: 'تأیید', done: true, ...person(inv.confirmedBy, 'نام تأییدکننده ثبت نشده است.'), atIso: inv.confirmedAt }
      : {
          id: 'approved',
          titleFa: 'تأیید',
          done: false,
          note: sentBack
            ? `${sentBack.decidedByName} آن را ${inv.status === 'rejected' ? 'رد کرد' : 'برای اصلاح برگرداند'}: «${sentBack.reason}»`
            : 'منتظر تأیید است.',
        },
    posted
      ? { id: 'posted', titleFa: 'ثبت در دفتر', done: true, atIso: inv.confirmedAt, refFa: inv.number }
      : { id: 'posted', titleFa: 'ثبت در دفتر', done: false, note: 'هنوز در دفتر ثبت نشده است.' },
  ];
  if (inv.status === 'reversed') {
    stages.push({
      id: 'taken_back',
      titleFa: 'برگرداندن',
      done: true,
      ...(inv.reversal
        ? { by: inv.reversal.byName, atIso: inv.reversal.atIso, note: `«${inv.reversal.reason}»` }
        : { note: 'نام و علت برگرداندن ثبت نشده است.' }),
    });
  }
  return stages;
}
