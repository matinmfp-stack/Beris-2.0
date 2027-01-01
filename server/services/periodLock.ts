import type { DatabaseSync } from 'node:sqlite';
import { assertPeriodNotLocked } from '../../src/engine/accounting.ts';
import { isIsoDate, todayIsoDate } from '../../src/engine/jalali.ts';
import { HttpServiceError } from './invoiceLifecycleService.ts';

/** Throws unless the business may post an entry on this date. */
export function assertPostingDateOpen(db: DatabaseSync, businessId: string, dateIso: string): void {
  const row = db.prepare('SELECT settings_json FROM businesses WHERE id = ?').get(businessId) as
    | { settings_json: string }
    | undefined;
  const settings = row ? (JSON.parse(row.settings_json) as { lockedUntilIso?: string | null }) : {};
  assertPeriodNotLocked(dateIso, settings.lockedUntilIso ?? null);
}

/** The day something happened: today, or the given earlier day when history is entered later. */
export function resolveActionDateIso(dateIso?: string): string {
  const today = todayIsoDate();
  if (dateIso === undefined) return today;
  if (!isIsoDate(dateIso)) throw new HttpServiceError(400, 'تاریخ باید به‌شکل YYYY-MM-DD باشد.');
  if (dateIso > today) throw new HttpServiceError(400, 'تاریخ این سند در آینده است.');
  return dateIso;
}

/** An invoice is a record of what happened: not dated in the future, and not due before it was issued. */
export function assertInvoiceDates(issueDateIso: string, dueDateIso: string = issueDateIso): void {
  if (!isIsoDate(issueDateIso) || !isIsoDate(dueDateIso)) throw new HttpServiceError(400, 'تاریخ صدور یا سررسید درست نیست.');
  if (issueDateIso > todayIsoDate()) throw new HttpServiceError(400, 'فاکتور با تاریخ آینده ثبت نمی‌شود.');
  if (dueDateIso < issueDateIso) throw new HttpServiceError(400, 'سررسید نمی‌تواند پیش از تاریخ صدور باشد.');
}

/** A day somebody promised: today or later. Empty means no day was given. */
export function optionalComingDay(dateIso: unknown, labelFa: string): string | null {
  if (dateIso === undefined || dateIso === null || dateIso === '') return null;
  if (!isIsoDate(dateIso)) throw new HttpServiceError(400, `${labelFa} درست نیست.`);
  if (dateIso < todayIsoDate()) throw new HttpServiceError(400, `${labelFa} نمی‌تواند گذشته باشد.`);
  return dateIso;
}
