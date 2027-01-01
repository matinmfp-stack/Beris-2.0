import { toAsciiDigits, toPersianDigits } from '../engine/persian.ts';

/** `value` is null when nothing is typed, and also when `problem` says why the text was not read. */
export interface TypedNumber {
  value: number | null;
  problem?: NumberProblem;
}

/** Each refusal says what to write instead, in Persian and in English. */
export type NumberProblem = readonly [fa: string, en: string];

const UNCLEAR_MONEY: NumberProblem = ['مبلغ روشن نیست. مثال: ۱٬۲۵۰٬۰۰۰', 'The amount is not clear. Example: 1,250,000'];
const UNCLEAR_COUNT: NumberProblem = ['عدد روشن نیست. مثال: ۱٬۲۵۰', 'The number is not clear. Example: 1,250'];
const NEGATIVE: NumberProblem = ['عدد منفی پذیرفته نیست.', 'A negative number is not accepted.'];
const FRACTION: NumberProblem = ['عدد صحیح بنویسید؛ مقدار اعشاری پذیرفته نیست.', 'Write a whole number; fractions are not accepted.'];
const TOO_LARGE: NumberProblem = ['این عدد از اندازهٔ مجاز بزرگ‌تر است.', 'This number is too large.'];
/** The separator this app writes, and the ones people type or paste. */
const SEPARATOR = '[,،٬\\s]';
const GROUPED = new RegExp(`^\\d{1,3}(?:${SEPARATOR}\\d{3})+$`);
const BIDI_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Reads a number the way a person wrote it, or refuses it. It never drops a decimal part, a minus or a letter to make
 * the text fit: «۱۲٫۵» is not 125 and «2.5» is not 2.
 */
export function readTypedNumber(text: string, options: { decimals?: 0 | 1 } = {}): TypedNumber {
  const money = options.decimals === 1;
  const unclear = money ? UNCLEAR_MONEY : UNCLEAR_COUNT;
  const typed = toAsciiDigits(text).replace(BIDI_MARKS, '').replace(/\s*تومان\s*$/, '').trim();
  if (!typed) return { value: null };
  if (/^[-−–]/.test(typed)) return { value: null, problem: NEGATIVE };
  const [whole, fraction, ...rest] = typed.split(/[.٫/]/);
  if (rest.length > 0 || (!/^\d+$/.test(whole) && !GROUPED.test(whole)) || !/^\d*$/.test(fraction ?? '')) {
    return { value: null, problem: unclear };
  }
  if (fraction !== undefined && !money) return { value: null, problem: FRACTION };
  if (fraction && fraction.length > 1) return { value: null, problem: unclear };
  const digits = Number(whole.replace(new RegExp(SEPARATOR, 'g'), '') + (fraction || '0'));
  // `digits` is ten times the number: for money that is the amount in rial, and it must stay exact.
  if (!Number.isSafeInteger(digits)) return { value: null, problem: TOO_LARGE };
  return { value: digits / 10 };
}

export function formatTypedNumber(value: number | null): string {
  if (value === null) return '';
  const [whole, fraction] = String(value).split('.');
  return toPersianDigits(whole.replace(/\B(?=(\d{3})+(?!\d))/g, '٬') + (fraction ? `٫${fraction}` : ''));
}
