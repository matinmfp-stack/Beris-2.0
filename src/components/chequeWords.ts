import { formatToman } from '../engine/money.ts';
import type { CheckRecord, CheckStatus } from '../engine/types.ts';

export const CHEQUE_STATUS_FA: Record<CheckStatus, string> = {
  in_flow: 'در جریان',
  deposited: 'خوابانده',
  cleared: 'وصول شده',
  bounced: 'برگشتی',
  endorsed: 'واگذار شده',
  returned: 'پس‌داده‌شده',
  cancelled: 'باطل‌شده',
};

/** A cheque of ours is not given back but taken back. */
export function chequeStatusLabel(check: Pick<CheckRecord, 'direction' | 'status'>): string {
  return check.status === 'returned' && check.direction === 'payable' ? 'پس‌گرفته‌شده' : CHEQUE_STATUS_FA[check.status];
}

/** Which way the money moves is the thing to check before a cheque is marked as cleared. */
export function chequeClearedQuestion(check: Pick<CheckRecord, 'direction' | 'amountRial'>): string {
  return check.direction === 'receivable'
    ? `${formatToman(check.amountRial)} به حساب بانک شما اضافه می‌شود. وصول شده است؟`
    : `${formatToman(check.amountRial)} از حساب بانک شما کم می‌شود. وصول شده است؟`;
}

/** Whose debt comes back when a cheque bounces. */
export function chequeBouncedQuestion(check: Pick<CheckRecord, 'direction' | 'amountRial' | 'partyName' | 'status' | 'endorsedToPartyName'>): string {
  if (check.status === 'endorsed') {
    return `${formatToman(check.amountRial)} دوباره به بدهی «${check.partyName}» و به بدهی شما به «${check.endorsedToPartyName ?? 'گیرنده چک'}» اضافه می‌شود. چک برگشت خورده است؟`;
  }
  return check.direction === 'receivable'
    ? `${formatToman(check.amountRial)} دوباره به بدهی «${check.partyName}» اضافه می‌شود. چک برگشت خورده است؟`
    : `${formatToman(check.amountRial)} دوباره به بدهی شما به «${check.partyName}» اضافه می‌شود. چک برگشت خورده است؟`;
}

/** What giving a cheque back does to the debt. */
export function chequeReturnedQuestion(check: Pick<CheckRecord, 'direction' | 'amountRial' | 'partyName' | 'status'>): string {
  const receivable = check.direction === 'receivable';
  const asked = receivable ? 'چک را پس داده‌اید؟' : 'چک را پس گرفته‌اید؟';
  if (check.status === 'bounced') return `بدهی این چک با برگشت آن دوباره باز شده است و تغییری نمی‌کند. ${asked}`;
  return receivable
    ? `${formatToman(check.amountRial)} دوباره به بدهی «${check.partyName}» اضافه می‌شود. ${asked}`
    : `${formatToman(check.amountRial)} دوباره به بدهی شما به «${check.partyName}» اضافه می‌شود. ${asked}`;
}

/** What changes when the last step of a cheque, or its registration, is taken back. Null: there is nothing to take back. */
export function chequeStepBackNote(
  check: Pick<CheckRecord, 'direction' | 'amountRial' | 'partyName' | 'status' | 'endorsedToPartyName'>
): string | null {
  const amount = formatToman(check.amountRial);
  const receivable = check.direction === 'receivable';
  const debt = receivable ? `بدهی «${check.partyName}»` : `بدهی شما به «${check.partyName}»`;
  const mirror = 'سند این گام پاک نمی‌شود؛ سندی برعکس آن به تاریخ امروز ثبت می‌شود.';
  switch (check.status) {
    case 'in_flow':
      return `ثبت این چک باطل می‌شود و ${amount} دوباره به ${debt} اضافه می‌شود. ${mirror}`;
    case 'deposited':
      return 'چک به وضعیت پیش از خواباندن برمی‌گردد.';
    case 'cleared':
      return `${amount} ${receivable ? 'از حساب بانک شما کم می‌شود' : 'به حساب بانک شما برمی‌گردد'} و چک به وضعیت پیش از وصول برمی‌گردد. ${mirror}`;
    case 'bounced':
      return `${amount} از ${debt}${check.endorsedToPartyName ? ` و از بدهی شما به «${check.endorsedToPartyName}»` : ''} کم می‌شود و چک به وضعیت پیش از برگشت برمی‌گردد. ${mirror}`;
    case 'endorsed':
      return `${amount} دوباره به بدهی شما به «${check.endorsedToPartyName ?? 'گیرنده چک'}» اضافه می‌شود و چک نزد خودتان برمی‌گردد. ${mirror}`;
    case 'returned':
      return `چک به وضعیت پیش از ${receivable ? 'پس‌دادن' : 'پس‌گرفتن'} برمی‌گردد و اگر آن گام سندی داشته، سندی برعکس آن ثبت می‌شود.`;
    default:
      return null;
  }
}
