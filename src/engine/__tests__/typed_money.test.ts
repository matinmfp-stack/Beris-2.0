import { describe, expect, it } from 'vitest';
import { parseTomanToRial } from '../money.ts';

describe('an amount typed in toman', () => {
  it('reads whole numbers in any digits, with or without thousands separators', () => {
    for (const text of ['1250000', '۱۲۵۰۰۰۰', '١٢٥٠٠٠٠', '1,250,000', '۱٬۲۵۰٬۰۰۰', '۱،۲۵۰،۰۰۰', ' 1 250 000 ']) expect(parseTomanToRial(text), text).toBe(12_500_000);
    expect(parseTomanToRial('0')).toBe(0);
  });

  it('FIN-03: gives nothing for what it cannot read exactly, and never another number', () => {
    for (const text of ['', ' ', '12.5', '۱۲٫۵', '-125', '−125', '12,5', '1,25,000', '125,', 'abc', '12abc', '1e5', '9999999999999999']) expect(parseTomanToRial(text), text).toBeNull();
  });
});
