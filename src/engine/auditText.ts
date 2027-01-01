/**
 * Words for the activity log. The log is read by the owner, so it names roles and documents the way the
 * rest of the app does, never by their internal codes (Nielsen: match between system and the real world).
 */
import type { RoleId } from './osContracts.ts';
import type { DocKind, UserRole } from './types.ts';
import { assistantToolLabels } from '../lib/assistantToolLabels.ts';

/**
 * Three sets of codes name a role: the sign-in role, the role chosen for a person in Settings
 * (`admin`, `sales`, `medical_plugin`) and the level of a position in the organisation chart
 * (`support`, `quality`, `logistics`). The log is written with all three.
 */
const ROLE_FA: Record<UserRole | RoleId | 'support' | 'quality' | 'logistics', string> = {
  owner: 'مالک',
  admin: 'مدیر',
  accountant: 'حسابدار',
  salesperson: 'فروشنده',
  sales: 'فروشنده',
  warehouse: 'انباردار',
  buyer: 'مسئول خرید',
  hr: 'منابع انسانی',
  medical_plugin: 'تخصصی تجهیزات پزشکی',
  support: 'پشتیبانی',
  quality: 'کنترل کیفیت',
  logistics: 'لجستیک',
  restricted: 'دسترسی محدود',
};

const DOC_KIND_FA: Record<DocKind, string> = {
  invoice: 'فاکتور',
  quote: 'استعلام قیمت',
  proforma: 'پیش‌فاکتور',
  order: 'سفارش',
};

/** Where a document, a cheque, a piece of work or a promise stands. One word per code, whatever it belongs to. */
const STATUS_FA: Record<string, string> = {
  draft: 'پیش‌نویس',
  ocr_pending: 'در انتظار خواندن',
  needs_review: 'نیازمند بررسی',
  pending: 'در انتظار',
  pending_approval: 'در انتظار تأیید',
  handed_off: 'تحویل همکار',
  approved: 'تأییدشده',
  confirmed: 'ثبت قطعی',
  posted: 'ثبت‌شده',
  disputed: 'مورد اختلاف',
  reversed: 'برگردان‌شده',
  rejected: 'ردشده',
  returned: 'برگشت داده‌شده',
  cancelled: 'لغوشده',
  in_flow: 'در جریان',
  deposited: 'خوابانده به بانک',
  cleared: 'وصول‌شده',
  bounced: 'برگشتی',
  endorsed: 'واگذارشده',
  open: 'باز',
  in_progress: 'در حال انجام',
  resolved: 'حل‌شده',
  closed: 'بسته‌شده',
  in_transit: 'در حال ارسال',
  delivered: 'تحویل‌شده',
  failed: 'ناموفق',
  active: 'فعال',
  recalled: 'فراخوان‌شده',
  quarantined: 'در قرنطینه',
  kept: 'عمل‌شده',
  broken: 'عمل‌نشده',
};

/** An unknown code is shown as it is: a strange word is better than a missing one. */
export function roleLabelFa(role: string): string {
  return ROLE_FA[role as keyof typeof ROLE_FA] ?? role;
}

export function docKindLabelFa(kind: string): string {
  return DOC_KIND_FA[kind as DocKind] ?? kind;
}

export function statusLabelFa(code: string): string {
  return Object.hasOwn(STATUS_FA, code) ? STATUS_FA[code] : code;
}

const ROLE_CODES = Object.keys(ROLE_FA).join('|');
const DOC_KIND_CODES = Object.keys(DOC_KIND_FA).join('|');
// Codes are replaced only right after the Persian words they were written with, so file names and
// document numbers that happen to contain the same letters stay untouched.
const ROLE_AFTER_WORD = new RegExp(`(نقش:?\\s+|سطح دسترسی\\s+)(${ROLE_CODES})(?![\\w.-])`, 'g');
const KIND_AFTER_WORD = new RegExp(`(پیش‌نویس\\s+)(${DOC_KIND_CODES})(?![\\w.-])`, 'g');
const STATUS_CODES = Object.keys(STATUS_FA).join('|');
// Both ends have to be codes, so «از open market به …» in somebody's own words is left alone.
const STATUS_CHANGE = new RegExp(`از (${STATUS_CODES}) به (${STATUS_CODES})(?![\\w.-]| [A-Za-z])`, 'g');
const STATUS_ARROW = new RegExp(` -> (${STATUS_CODES})(?=$| \\()`, 'g');
const STATUS_AFTER_CHANGE = new RegExp(`^(تغییر وضعیت (?:لات|قول پرداخت) .+ به )(${STATUS_CODES})(?=$| \\()`);

/** How the log says what the assistant looked at to answer: in words, each thing once. */
export function assistantRunSummary(tools: readonly string[]): string {
  return `بررسی‌شده: ${assistantToolLabels(tools, 'fa').join('، ')}`;
}

// Older rows named the assistant's tools themselves, after these words.
const TOOLS_AFTER_WORD = /^ابزارهای فراخوانی‌شده:\s*(.+)$/;

/** For rows already stored with internal codes; new rows are written in Persian in the first place. */
export function humanizeAuditText(text: string): string {
  const tools = TOOLS_AFTER_WORD.exec(text.trim());
  if (tools) return assistantRunSummary(tools[1].split(/[،,]\s*/).map((tool) => tool.trim()).filter(Boolean));
  return text
    .replace(ROLE_AFTER_WORD, (_, lead: string, code: string) => lead + roleLabelFa(code))
    .replace(KIND_AFTER_WORD, (_, lead: string, code: string) => lead + docKindLabelFa(code))
    .replace(STATUS_CHANGE, (_, from: string, to: string) => `از «${statusLabelFa(from)}» به «${statusLabelFa(to)}»`)
    .replace(STATUS_ARROW, (_, code: string) => `: ${statusLabelFa(code)}`)
    .replace(STATUS_AFTER_CHANGE, (_, lead: string, code: string) => `${lead}«${statusLabelFa(code)}»`);
}

const ZONE_CITY_FA: Record<string, string> = { 'Asia/Tehran': 'تهران' };
const ZONE_ID = /^[A-Za-z_]+\/[A-Za-z_/]+$/;

/**
 * The work centre's shift comes from the server as «08:00 – 20:00 (Asia/Tehran)», or as the bare zone
 * when the person has no shift. People read hours and a city, not a zone code.
 */
export function shiftText(label: string, lang: 'fa' | 'en' = 'fa'): string {
  const text = label.trim();
  if (!text || ZONE_ID.test(text)) return lang === 'en' ? 'No fixed shift' : 'شیفت آزاد';
  const parts = text.match(/^(\d{1,2}:\d{2})\s*[–-]\s*(\d{1,2}:\d{2})\s*\(([^)]+)\)$/);
  if (!parts) return lang === 'en' ? `Shift: ${text}` : `شیفت: ${text}`;
  const [, start, end, zone] = parts;
  const city = (zone.split('/').pop() ?? zone).replace(/_/g, ' ');
  return lang === 'en'
    ? `Shift: ${start} – ${end}, ${city} time`
    : `شیفت: ${start} تا ${end} به وقت ${ZONE_CITY_FA[zone] ?? city}`;
}
