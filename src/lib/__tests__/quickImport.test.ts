import { describe, expect, it } from 'vitest';
import { parseQuickImport } from '../quickImport.ts';

const products = (text: string) => parseQuickImport('products', text);

describe('quick import of pasted rows', () => {
  it('reads Persian digits and thousands separators as the number they are', () => {
    const wanted = [{ name: 'چای ایرانی', unitPriceRial: 4_500_000, stockQty: 1_200, unit: 'بسته' }];
    for (const text of [
      'چای ایرانی, 450000, 1200, بسته',
      'چای ایرانی, ۴۵۰۰۰۰, ۱۲۰۰, بسته',
      'چای ایرانی، ۴۵۰٬۰۰۰، ۱٬۲۰۰، بسته',
      'چای ایرانی\t450,000\t1,200\tبسته',
      'چای ایرانی;450,000;1,200;بسته',
      'چای ایرانی,"450,000","1,200",بسته',
    ]) {
      expect(products(text), text).toEqual({ rows: wanted, errors: [] });
    }
  });

  it('leaves price and stock at zero only when they were left out', () => {
    expect(products('قند').rows).toEqual([{ name: 'قند', unitPriceRial: 0, stockQty: 0, unit: 'عدد' }]);
  });

  it('refuses what it cannot read instead of guessing', () => {
    for (const text of ['قند, 450,000, 20, کارتن', 'قند,450,000', 'قند, نامعلوم, 20', 'قند, 180000, 2.5', 'قند, -5, 1', ', 100, 2']) {
      const result = products(text);
      expect(result.rows, text).toEqual([]);
      expect(result.errors, text).toHaveLength(1);
      expect(result.errors[0], text).toContain('ردیف ۱');
    }
  });

  it('skips a heading row', () => {
    expect(products('نام, قیمت, موجودی, واحد\nقند, 180000, 35, کارتن').rows).toHaveLength(1);
  });

  it('reads the phone of a party in Persian digits and its type', () => {
    expect(parseQuickImport('parties', 'آقای حسینی, ۰۹۱۲۰۰۰۰۰۰۰\nپخش بهار, , تأمین').rows).toEqual([
      { name: 'آقای حسینی', phone: '09120000000', type: 'customer' },
      { name: 'پخش بهار', phone: '', type: 'supplier' },
    ]);
  });
});
