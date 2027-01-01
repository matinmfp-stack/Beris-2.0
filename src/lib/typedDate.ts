import { addDaysIso, isIsoDate, JALALI_MONTH_NAMES, jalaliDateLabel, jalaliMonthLength, jalaliToIsoDate, toJalali } from '../engine/jalali.ts';
import { normalizePersianText, toAsciiDigits } from '../engine/persian.ts';

export interface TypedDate {
  /** The day as YYYY-MM-DD; null when nothing is typed or it cannot be read. */
  iso: string | null;
  /** Why it cannot be read, in Persian and English. */
  problem?: [string, string];
}

const NOT_A_DAY: [string, string] = ['این تاریخ در تقویم نیست.', 'This date is not in the calendar.'];
const plain = (text: string) => normalizePersianText(text).replace(/آ/g, 'ا');
const MONTHS = new Map(JALALI_MONTH_NAMES.map((name, index) => [plain(name), index + 1]));
const WEEKDAYS = new Set(['شنبه', 'یکشنبه', 'دوشنبه', 'سه شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'].map(plain));
const DAY_WORDS = new Map([['امروز', 0], ['دیروز', -1], ['فردا', 1]]);

/** A real day of the Persian calendar as ISO, or null. */
function jalaliDay(jy: number, jm: number, jd: number): string | null {
  return jm >= 1 && jm <= 12 && jd >= 1 && jd <= jalaliMonthLength(jy, jm) ? jalaliToIsoDate(jy, jm, jd) : null;
}

/**
 * Reads a date as people write it in the Persian calendar (DSN-04). What could be more than one day is refused,
 * never guessed: a two-digit year, or a month and day without a name.
 */
export function readTypedDate(text: string, today: string): TypedDate {
  const typed = plain(toAsciiDigits(text).replace(/[\u200c\u200e\u200f\u2066-\u2069]/g, ' ')).replace(/\s+/g, ' ').trim();
  if (!typed) return { iso: null };
  const found = (iso: string | null): TypedDate => (iso ? { iso } : { iso: null, problem: NOT_A_DAY });
  const word = DAY_WORDS.get(typed);
  if (word !== undefined) return found(addDaysIso(today, word));

  const now = toJalali(today);
  const digits = /^(\d{4})\s?[/.\-\s]\s?(\d{1,2})\s?[/.\-\s]\s?(\d{1,2})$/.exec(typed) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(typed);
  if (digits) {
    const [year, month, day] = digits.slice(1).map(Number);
    if (year >= 1300 && year < 1500) return found(jalaliDay(year, month, day));
    if (year >= 1900 && year < 2200) {
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return found(isIsoDate(iso) ? iso : null);
    }
  } else if (/^\d{1,2}$/.test(typed)) {
    return found(jalaliDay(now.jy, now.jm, Number(typed)));
  } else {
    const named = /^(?:(\D+?) )?(\d{1,2}) (\D+?)(?: (\d{4}))?$/.exec(typed.replace(/ ماه(?= |$)/, ''));
    const month = named && MONTHS.get(named[3]);
    const year = named?.[4] ? Number(named[4]) : now.jy;
    if (month && (!named[1] || WEEKDAYS.has(named[1])) && year >= 1300 && year < 1500) return found(jalaliDay(year, month, Number(named[2])));
  }
  const sample = jalaliDateLabel(today);
  return { iso: null, problem: [`تاریخ را کامل بنویسید، مثل ${sample}.`, `Write the full date, such as ${now.formattedAscii}.`] };
}
