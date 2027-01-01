import { describe, expect, it } from 'vitest';
import { readAutomationRule, ruleTitle } from '../automationRules.ts';

const read = (text: string) => readAutomationRule(text);
const kind = (text: string) => { const r = read(text); return r.ok ? r.triggerType : 'refused'; };

describe('WRK-47: a rule is only what the sentence says', () => {
  it.each([
    ['مشتریان معوق را هر صبح به من خبر بده', 'overdue_check'],
    ['هر روز صبح مشتریان دارای فاکتور سررسیدگذشته را پیدا کن و فهرست پیگیری بساز', 'overdue_check'],
    ['وقتی موجودی کالا به نقطه سفارش رسید هشدار خرید بده', 'low_stock'],
    ['کالاهای کم‌موجود را نشان بده', 'low_stock'],
    ['هر روز صبح بچ‌های زیر ۳۰ روز مانده به انقضا را برای خروج سریع یا قرنطینه لیست کن', 'expiry_watch'],
    ['هر صبح خلاصهٔ روز را بده', 'daily_briefing'],
    ['check overdue customers', 'overdue_check'],
  ])('%s', (text, expected) => expect(kind(text)).toBe(expected));

  it.each([
    'وقتی فاکتور بالای صد میلیون ثبت شد به من خبر بده',
    'مشتریانی که بیش از ۱۰۰ میلیون تومان بدهی معوق دارند',
    'وقتی موجودی نقد کم شد خبر بده',
    'قالی سبز دیوار',
    'به بچه‌ها خبر بده',
  ])('is refused, never turned into another report: %s', (text) => {
    const r = read(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('مشتریان معوق');
  });

  it.each(['هر ماه حقوق کارکنان را پرداخت کن', 'به مشتریان معوق پیامک بفرست', 'کالاهای کم‌موجود را سفارش بده', 'فاکتورهای معوق را حذف کن'])(
    'says a rule never carries this out: %s',
    (text) => {
      const r = read(text);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain('انجام نمی‌دهد');
    }
  );

  it('asks for one check in one rule', () => {
    const r = read('مشتریان معوق یا بچ‌های نزدیک انقضا را بررسی کن');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('جدا');
  });

  it('keeps the number of days that was written', () => {
    const r = read('بچ‌های زیر ۳۰ روز مانده به انقضا را لیست کن');
    expect(r.ok && r.days).toBe(30);
    expect(r.ok && r.actionSummary).toContain('۳۰ روز');
  });

  it('does not cut the title in the middle of a word', () => {
    const text = 'هر روز صبح مشتریان دارای فاکتور سررسیدگذشته را پیدا کن و فهرست پیگیری بساز برای تیم فروش';
    const title = ruleTitle(text);
    expect(title.length).toBeLessThanOrEqual(61);
    expect(text.startsWith(title.replace('…', ''))).toBe(true);
    expect(text[title.replace('…', '').length]).toBe(' ');
    expect(ruleTitle('موجودی کم')).toBe('موجودی کم');
  });
});
