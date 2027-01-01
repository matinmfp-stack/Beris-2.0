import { expect, it } from 'vitest';
import { reorderDraftsMessage } from '../reorderDrafts.ts';

const empty = { drafts: [], withoutSupplier: [], alreadyOrdered: [] };

it('STK-16: says what was made, and for which goods nothing was made', () => {
  expect(reorderDraftsMessage({ ...empty, drafts: [{ number: 'ORD-1001', partyName: 'پخش نمونه' }] })).toBe('پیش‌نویس سفارش ORD-1001 برای «پخش نمونه» ساخته شد.');
  expect(reorderDraftsMessage({ ...empty, withoutSupplier: ['الف', 'ب', 'پ', 'ت'].map((name) => ({ name })) })).toContain('«الف»، «ب»، «پ» و ۱ کالای دیگر تأمین‌کننده ندارد');
  expect(reorderDraftsMessage({ ...empty, alreadyOrdered: [{ name: 'برنج' }] })).toBe('«برنج» از پیش سفارش داده شده است.');
  expect(reorderDraftsMessage(empty)).toBe('کالایی به نقطهٔ سفارش نرسیده است.');
});
