import { describe, expect, it } from 'vitest';
import { ModelAiProvider, rankCandidatesByText } from '../provider.ts';

const ctx = { parties: [], products: [] };

function providerWith(answer: object) {
  return new ModelAiProvider({ label: 'test', modelId: 'test', generateJson: async () => JSON.stringify(answer) } as never);
}

describe('OCR never invents missing values', () => {
  it('check: missing serial/bank/due date stay empty and are flagged for review', async () => {
    const answer = { partyName: 'علی', sayadId: '1234567890123456', amount: 1000, currency: 'rial' };
    const res = await providerWith(answer).extractCheckFromImage('AAAA', 'image/png', ctx);
    expect(res.serialNumber).toBe('');
    expect(res.bankName).toBe('');
    expect(res.dueDateIso).toBe('');
    expect(res.needsReview).toBe(true);
    expect(res.missingFields).toEqual(expect.arrayContaining(['serialNumber', 'bankName', 'dueDateIso']));
  });

  it('check: converts the amount itself, and only from a unit written on the paper', async () => {
    const read = async (currency: unknown, amount: unknown = 5000) => {
      const res = await providerWith({ partyName: 'علی', sayadId: '1', serialNumber: '1', bankName: 'ملت', dueDateIso: '2026-12-01', amount, currency }).extractCheckFromImage('AAAA', 'image/png', ctx);
      return [res.amountRial, res.amountConfidence > 0, res.missingFields, res.needsReview];
    };
    expect(await read('toman')).toEqual([50_000, true, [], false]);
    expect(await read('rial')).toEqual([5000, true, [], false]);
    // A cheque is written in rial; with no unit on it nothing is multiplied and the person has to look.
    expect(await read(undefined)).toEqual([5000, false, [], true]);
    expect(await read('rial', 'ناخوانا')).toEqual([0, false, ['amountRial'], true]);
  });

  it('invoice: a quantity that was not read is never passed off as one', async () => {
    const line = (qty: unknown) => ({ description: 'کالا', qty, unitPrice: 10, confidence: 0.99 });
    const answer = { partyName: 'علی', partyConfidence: 0.9, currency: 'rial', lines: [line(3), line(0), line(2.5), line(undefined)] };
    const res = await providerWith(answer).extractInvoiceFromImage('AAAA', 'image/png', ctx);
    expect(res.lines.map((l) => [l.qty, l.confidence])).toEqual([[3, 0.99], [1, 0], [1, 0], [1, 0]]);
    const rows = res.fields.filter((f) => f.key.startsWith('line_'));
    expect(rows.map((f) => f.needsReview)).toEqual([false, true, true, true]);
    expect(rows[1].value).toContain('تعداد خوانده نشد');
  });

  it('invoice: missing date stays empty with zero confidence and needsReview', async () => {
    const answer = {
        partyName: 'علی',
        partyConfidence: 0.9,
        currency: 'rial',
        lines: [{ description: 'کالا', qty: 1, unitPrice: 10, confidence: 0.9 }],
      };
    const res = await providerWith(answer).extractInvoiceFromImage('AAAA', 'image/png', ctx);
    expect(res.issueDateIso).toBe('');
    expect(res.dateConfidence).toBe(0);
    const dateField = res.fields.find((f) => f.key === 'issueDateIso')!;
    expect(dateField.needsReview).toBe(true);
    expect(dateField.value).toBe('');
  });
});

describe('candidate ranking before cap', () => {
  it('keeps names that appear in the text even when beyond the cap', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ name: `کالای شماره ${i}` }));
    items.push({ name: 'شیر پاستوریزه' });
    const ranked = rankCandidatesByText(items, (x) => x.name, 'دو کارتن شیر پاستوریزه بفروش', 40);
    expect(ranked).toHaveLength(40);
    expect(ranked[0].name).toBe('شیر پاستوریزه');
  });
});
