import { describe, expect, it } from 'vitest';
import { formatTypedNumber, readTypedNumber } from '../typedNumber.ts';

describe('DSN-11, FIN-03: a number typed by a person is read exactly or refused', () => {
  const money = (text: string) => readTypedNumber(text, { decimals: 1 });
  const count = (text: string) => readTypedNumber(text);

  it('accepts Persian, Arabic and Latin digits with any thousands separator', () => {
    for (const text of ['1250000', '۱۲۵۰۰۰۰', '١٢٥٠٠٠٠', '1,250,000', '۱٬۲۵۰٬۰۰۰', '۱،۲۵۰،۰۰۰', '1 250 000', ' ۱٬۲۵۰٬۰۰۰ تومان ']) {
      expect(money(text), text).toEqual({ value: 1_250_000 });
    }
    expect(count('')).toEqual({ value: null });
    expect(count('0')).toEqual({ value: 0 });
  });

  it('keeps the one decimal a toman amount may have, which is its rial', () => {
    for (const text of ['12.5', '۱۲٫۵', '12/5']) expect(money(text), text).toEqual({ value: 12.5 });
    expect(money('12.')).toEqual({ value: 12 });
  });

  it('refuses what it cannot read with certainty, and never returns another number', () => {
    for (const text of ['-125', '−۱۲۵', '2.55', '1.250', '1.250.000', '12,5', '1,25', '12,3456', 'abc', '5 عدد', '1e3', '99999999999999999', '1250 ریال']) {
      expect(money(text).value, text).toBeNull();
      expect(money(text).problem, text).toBeTruthy();
    }
    for (const text of ['2.5', '۲٫۵', '2.', '-3']) {
      expect(count(text).value, text).toBeNull();
      expect(count(text).problem, text).toBeTruthy();
    }
  });

  it('says what to do instead of only saying no', () => {
    expect(count('2.5').problem?.[0]).toContain('عدد صحیح');
    expect(count('-3').problem?.[0]).toContain('منفی');
    expect(money('12,5').problem?.[0]).toContain('۱٬۲۵۰٬۰۰۰');
  });

  it('shows a number with Persian digits and separators, without rounding it', () => {
    expect(formatTypedNumber(1_250_000)).toBe('۱٬۲۵۰٬۰۰۰');
    expect(formatTypedNumber(12_345.6)).toBe('۱۲٬۳۴۵٫۶');
    expect(formatTypedNumber(0)).toBe('۰');
    expect(formatTypedNumber(null)).toBe('');
  });
});
