import { describe, expect, it } from 'vitest';
import type { JournalEntry } from '../../../src/engine/types.ts';
import { withoutPayrollDetail } from '../recordVisibility.ts';

const entry = (over: Partial<JournalEntry>): JournalEntry => ({
  id: 'jrn_1', businessId: 'b', dateIso: '2026-12-22', referenceType: 'expense', referenceId: 'exp_1', description: 'کرایه بار',
  lines: [
    { accountCode: '6100', accountName: 'هزینه‌های عملیاتی (علی نمونه)', debitRial: 90, creditRial: 0 },
    { accountCode: '1020', accountName: 'بانک', debitRial: 0, creditRial: 90 },
  ],
  createdBy: 'u_owner', createdAt: '2026-12-22T08:00:00.000Z', ...over,
});
const HIDDEN = 'سند با جزئیات محدود';
const amounts = (e: JournalEntry) => e.lines.map((l) => [l.accountCode, l.debitRial, l.creditRial]);

describe('FIN-02: what an accountant without access to payroll sees of an entry', () => {
  it.each([
    ['a payroll list', { referenceId: 'pr_1', description: 'سند آذر' }],
    ['a staff advance', { referenceId: 'emp_1', description: 'مانده افتتاحیه علی نمونه', lines: [
      { accountCode: '1150' as const, accountName: 'مساعده علی نمونه', debitRial: 5, creditRial: 0 },
      { accountCode: '3100' as const, accountName: 'سرمایه', debitRial: 0, creditRial: 5 },
    ] }],
    ['salary written down by the owner', { referenceType: 'manual' as const, description: 'حقوق علی نمونه' }],
    ['what they took back themselves', { isReversal: true, createdBy: 'u_acc', description: 'برگردان حقوق علی نمونه' }],
  ])('%s: the amounts, no name and no description', (_, over) => {
    const real = entry(over);
    const seen = withoutPayrollDetail(real, 'u_acc');
    expect(seen.description).toBe(HIDDEN);
    expect(amounts(seen)).toEqual(amounts(real));
    expect(JSON.stringify(seen)).not.toContain('علی نمونه');
  });

  it('everything else as it is, also what only sounds like payroll or what they wrote themselves', () => {
    for (const e of [entry({}), entry({ description: 'مشاوره حقوقی' }), entry({ description: 'هزینه دفتر حقوقی' }), entry({ description: 'حقوق انبار', createdBy: 'u_acc' })]) {
      expect(withoutPayrollDetail(e, 'u_acc')).toBe(e);
    }
  });
});
