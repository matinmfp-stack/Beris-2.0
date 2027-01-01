import { formatToman } from '../engine/money.ts';
import type { CheckRecord, CheckStatus } from '../engine/types.ts';

export const CHEQUE_STATUS_FA: Record<CheckStatus, string> = {
  in_flow: 'در جریان',
  deposited: 'خوابانده',
  cleared: 'وصول شده',
  bounced: 'برگشتی',
  endorsed: 'واگذار شده',
  cancelled: 'باطل‌شده',
};

/** Which way the money moves is the thing to check before a cheque is marked as cleared. */
export function chequeClearedQuestion(check: Pick<CheckRecord, 'direction' | 'amountRial'>): string {
  return check.direction === 'receivable'
    ? `${formatToman(check.amountRial)} به حساب بانک شما اضافه می‌شود. وصول شده است؟`
    : `${formatToman(check.amountRial)} از حساب بانک شما کم می‌شود. وصول شده است؟`;
}

/** Whose debt comes back when a cheque bounces. */
export function chequeBouncedQuestion(check: Pick<CheckRecord, 'direction' | 'amountRial' | 'partyName'>): string {
  return check.direction === 'receivable'
    ? `${formatToman(check.amountRial)} دوباره به بدهی «${check.partyName}» اضافه می‌شود. چک برگشت خورده است؟`
    : `${formatToman(check.amountRial)} دوباره به بدهی شما به «${check.partyName}» اضافه می‌شود. چک برگشت خورده است؟`;
}
