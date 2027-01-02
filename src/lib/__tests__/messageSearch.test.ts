import { describe, expect, it } from 'vitest';
import { foundIn, searchKey } from '../messageSearch.ts';

describe('the piece of a text that a search found', () => {
  it('is given with what stands before and after it', () => {
    expect(foundIn('بار غرفه فردا می‌رسد', 'غرفه')).toEqual({ before: 'بار ', match: 'غرفه', after: ' فردا می‌رسد' });
  });

  it.each([
    ['کتاب‌های علی رسید', 'كتابهاي', 'کتاب‌های'],
    ['بار فردا می‌رسد', 'می رسد', 'می‌رسد'],
    ['بار فردا میرسد', 'می‌رسد', 'میرسد'],
    ['فاکتور ۱۲۳۴ آمد', '1234', '۱۲۳۴'],
    ['فاکتور 1234 آمد', '۱۲۳۴', '1234'],
    ['پروندهٔ Report.PDF رسید', 'report', 'Report'],
    ['با مُهر شرکت', 'مهر', 'مُهر'],
    ['این نقشهٔ غرفه است', 'نقشه غرفه', 'نقشهٔ غرفه'],
  ])('is the text as it was written, however the search was typed: %s / %s', (text, typed, piece) => {
    const found = foundIn(text, typed);
    expect(found?.match).toBe(piece);
    expect(`${found?.before}${found?.match}${found?.after}`).toBe(text);
  });

  it('is the first place the words stand', () => {
    expect(foundIn('غرفه اول و غرفه دوم', 'غرفه')).toEqual({ before: '', match: 'غرفه', after: ' اول و غرفه دوم' });
  });

  it('is nothing when the words are not there, or there is nothing to look for', () => {
    expect(foundIn('بار فردا می‌رسد', 'غرفه')).toBeNull();
    expect(foundIn('بار فردا می‌رسد', '')).toBeNull();
    expect(foundIn('بار فردا می‌رسد', '  \u200c ')).toBeNull();
    expect(foundIn('', 'غرفه')).toBeNull();
  });

  it('keeps only some of a long text around it, cut between words and marked as cut', () => {
    const long = `${'واژه '.repeat(40)}بار غرفه فردا ${'دنباله '.repeat(40)}`;
    const found = foundIn(long, 'غرفه', { before: 22, after: 30 })!;
    expect(found.match).toBe('غرفه');
    expect(found.before).toBe('…واژه واژه واژه بار ');
    expect(found.after).toBe(' فردا دنباله دنباله دنباله…');
    expect(found.before.length).toBeLessThanOrEqual(23);
    expect(found.after.length).toBeLessThanOrEqual(31);
  });

  it('puts what was on several lines on one', () => {
    expect(foundIn('سلام\nبار\n\nغرفه\nفردا', 'غرفه')).toEqual({ before: 'سلام بار ', match: 'غرفه', after: ' فردا' });
  });

  it('finds the right place after a sign that takes two places in the text', () => {
    expect(foundIn('😀 بار غرفه فردا', 'غرفه')).toEqual({ before: '😀 بار ', match: 'غرفه', after: ' فردا' });
    expect(foundIn('بار 😀 فردا', '😀')).toEqual({ before: 'بار ', match: '😀', after: ' فردا' });
  });

  it('gives nothing rather than a wrong piece, for letters that change with their neighbours', () => {
    // The last letter of this word is written another way when it is made small.
    expect(searchKey('ΟΔΟΣ')).not.toBe(Array.from('ΟΔΟΣ').map(searchKey).join(''));
    expect(foundIn('ΟΔΟΣ', 'οδο')).toBeNull();
  });
});
