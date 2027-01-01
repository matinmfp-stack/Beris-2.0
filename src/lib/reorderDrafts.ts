import { toPersianDigits } from '../engine/persian.ts';

export interface ReorderDraftsAnswer {
  drafts: Array<{ number: string; partyName: string }>;
  withoutSupplier: Array<{ name: string }>;
  alreadyOrdered: Array<{ name: string }>;
}

const names = (items: Array<{ name: string }>) =>
  items.slice(0, 3).map((p) => `«${p.name}»`).join('، ') + (items.length > 3 ? ` و ${toPersianDigits(items.length - 3)} کالای دیگر` : '');

/** What the press did, and for which goods it did nothing and why. */
export function reorderDraftsMessage({ drafts, withoutSupplier, alreadyOrdered }: ReorderDraftsAnswer): string {
  const parts: string[] = [];
  if (drafts.length === 1) parts.push(`پیش‌نویس سفارش ${drafts[0].number} برای «${drafts[0].partyName}» ساخته شد.`);
  if (drafts.length > 1) parts.push(`${toPersianDigits(drafts.length)} پیش‌نویس سفارش ساخته شد، برای هر تأمین‌کننده یکی.`);
  if (withoutSupplier.length > 0) parts.push(`${names(withoutSupplier)} تأمین‌کننده ندارد؛ در صفحهٔ کالا تأمین‌کننده را وصل کنید.`);
  if (alreadyOrdered.length > 0) parts.push(`${names(alreadyOrdered)} از پیش سفارش داده شده است.`);
  return parts.join(' ') || 'کالایی به نقطهٔ سفارش نرسیده است.';
}
