import { normalizePersianText, toPersianDigits } from './persian.ts';
import type { AutomationRule } from './types.ts';

/**
 * What a sentence asks a rule to check. The program can make four checks and nothing else, so a sentence that
 * asks for another thing is refused with the reason; it never becomes a different check.
 */
export type AutomationReading =
  | { ok: true; triggerType: AutomationRule['triggerType']; actionSummary: string; /** The number of days written in the sentence. */ days?: number }
  | { ok: false; reason: string };

/** No timer runs the rules yet; every screen that shows one says so. */
export const RUNS_ON_BUTTON_FA = 'فقط با زدن دکمه اجرا می‌شود.';
export const RUNS_ON_BUTTON_EN = 'Runs only when you press the button.';

const POSSIBLE = 'مشتریان معوق، کالاهای کم‌موجود، بچ‌های نزدیک انقضا یا خلاصهٔ روز';
const WORK = 'پرداخت|واریز|تسویه|ثبت|صادر|حذف|پاک|ارسال|منتقل|خریداری|خرید|سفارش';
/** «هشدار خرید بده» asks for a warning, «خرید بده» for a purchase. */
const CARRIES_OUT = new RegExp(
  `(?<!هشدار |پیشنهاد |خبر )(?:${WORK}) ?(?:کن|بده|بزن)|پیامک|پیام|ایمیل|واتس ?اپ|تلگرام|\\b(?:pay|post|delete|send|order|buy|transfer)\\b`
);
/** «هر ماه حقوق پرداخت شود» asks for it; «وقتی فاکتور ثبت شود» only names a moment. */
const TO_BE_DONE = new RegExp(`(?:${WORK}) ?(?:شود|بشه)`);
const A_MOMENT = /وقتی|هرگاه|هر ?وقت|اگر|اگه|زمانی که/;
const A_LIMIT = /(?:بالای|بالاتر از|بیش از|بیشتر از|کمتر از|پایین ?تر از|زیر|above|over|below|under|more than|less than) ?(?:\d|یک|صد|ده|بیست|سی|چهل|پنجاه|هزار|میلیون)/;
const KINDS: Array<{ type: AutomationRule['triggerType']; words: RegExp }> = [
  { type: 'overdue_check', words: /معوق|سررسید ?گذشته|عقب ?افتاده|دیرکرد|بدهکار|overdue/ },
  { type: 'expiry_watch', words: /انقضا|منقضی|(?:^| )بچ(?:$| )|expir/ },
  { type: 'low_stock', words: /کمبود|کم ?موجود|نقطه ?سفارش|رو به اتمام|موجودی(?! (?:نقد|بانک|صندوق|حساب))|low stock|stock/ },
];
const WHOLE_DAY = /خلاصه|گزارش (?:روزانه|روز|کلی|مدیریتی)|اولویت ?ها|ناهنجاری|briefing|summary/;

export function readAutomationRule(text: string): AutomationReading {
  const clean = normalizePersianText(text);
  if (CARRIES_OUT.test(clean) || (TO_BE_DONE.test(clean) && !A_MOMENT.test(clean))) {
    return {
      ok: false,
      reason: `قانون فقط بررسی می‌کند و نتیجه را نشان می‌دهد؛ پرداخت، ثبت، سفارش، حذف یا فرستادن پیام را انجام نمی‌دهد. می‌توانید بخواهید: ${POSSIBLE}.`,
    };
  }
  const found = KINDS.filter((k) => k.words.test(clean));
  if (found.length > 1) {
    return { ok: false, reason: 'در هر قانون یک بررسی بنویسید؛ برای هر کدام یک قانون جدا بسازید.' };
  }
  const days = Number(/(\d{1,3}) ?(?:روز|day)/.exec(clean)?.[1] ?? 0) || undefined;
  const byDays = days !== undefined && found[0] && found[0].type !== 'low_stock';
  if (!byDays && A_LIMIT.test(clean)) {
    return { ok: false, reason: `شرط مبلغ یا تعداد در قانون ممکن نیست. می‌توانید بخواهید: ${POSSIBLE}.` };
  }
  const type = found[0]?.type ?? (WHOLE_DAY.test(clean) ? 'daily_briefing' : undefined);
  if (!type) return { ok: false, reason: `این جمله فهمیده نشد. می‌توانید بخواهید: ${POSSIBLE}.` };
  return { ok: true, triggerType: type, actionSummary: whatItDoes(type, byDays ? days : undefined), ...(byDays ? { days } : {}) };
}

export const DEFAULT_EXPIRY_DAYS = 60;

function whatItDoes(type: AutomationRule['triggerType'], days?: number): string {
  if (type === 'overdue_check') {
    return days ? `مشتریانی که ${toPersianDigits(days)} روز یا بیشتر از سررسیدشان گذشته است` : 'مشتریانی که سررسید بدهی‌شان گذشته است';
  }
  if (type === 'expiry_watch') return `بچ‌هایی که تا ${toPersianDigits(days ?? DEFAULT_EXPIRY_DAYS)} روز دیگر منقضی می‌شوند`;
  if (type === 'low_stock') return 'کالاهایی که به نقطهٔ سفارش رسیده‌اند';
  return 'خلاصهٔ موارد نیازمند توجه: چک، بدهی، کمبود کالا و انقضا';
}

/** The sentence as a name: whole if it is short, otherwise cut between two words. */
export function ruleTitle(text: string, limit = 60): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit + 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1))}…`;
}
