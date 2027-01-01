import { describe, expect, it } from 'vitest';
import { readTypedDate } from '../typedDate.ts';

const today = '2026-12-25'; // ۱۴۰۵/۱۰/۰۴
const iso = (text: string) => readTypedDate(text, today).iso;
const problem = (text: string) => readTypedDate(text, today).problem?.[0];

describe('DSN-04: a date typed by a person', () => {
  it.each(['۱۴۰۵/۱۰/۱۱', '1405-10-11', '1405.10.11', '١٤٠٥/١٠/١١', '14051011', '۱۱ دی ۱۴۰۵', 'جمعه ۱۱ دی ۱۴۰۵', '۱۱ دی', '۱۱ دي ماه', '۱۱', ' 1405/10/11 '])(
    'reads «%s» as the 11th of Dey 1405', (text) => expect(iso(text)).toBe('2027-01-01')
  );

  it('reads the day words, and a Gregorian date that says its year', () => {
    expect([iso('امروز'), iso('دیروز'), iso('فردا')]).toEqual(['2026-12-25', '2026-12-24', '2026-12-26']);
    expect(iso('2026-12-20')).toBe('2026-12-20');
  });

  it('knows the length of each month', () => {
    expect(iso('1403/12/30')).toBe('2025-03-20');
    for (const text of ['1405/12/30', '1405/07/31', '1405/13/01', '1405/00/10', '2026-02-30', '31 مهر']) {
      expect(iso(text)).toBeNull();
      expect(problem(text)).toBe('این تاریخ در تقویم نیست.');
    }
  });

  it('refuses what has more than one meaning instead of guessing', () => {
    for (const text of ['05/10/11', '10/11', 'چهارشنبه', '1405', '1020/12/05', '11 دی 05']) {
      expect(iso(text)).toBeNull();
      expect(problem(text)).toContain('۱۴۰۵/۱۰/۰۴');
    }
  });

  it('an empty field is no date and no problem', () => expect(readTypedDate('  ', today)).toEqual({ iso: null }));
});
