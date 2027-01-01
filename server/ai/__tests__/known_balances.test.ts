import { describe, expect, it } from 'vitest';
import { computePartyBalances } from '../../../src/engine/accounting.ts';
import type { JournalEntry, Party } from '../../../src/engine/types.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';
import { buildBusinessAdvisorContext } from '../advisorContext.ts';
import { runLocalDeterministicAgent } from '../agent.ts';

const supplier = { id: 's', businessId: 'b', name: 'کارخانه نمونه الف', type: 'supplier' } as Party;
const customer = { id: 'c', businessId: 'b', name: 'کلینیک نمونه ب', type: 'customer' } as Party;
const entry = (partyId: string, accountCode: '1100' | '2100', debitRial: number, creditRial: number) =>
  ({
    id: `j_${partyId}`, businessId: 'b', dateIso: '2026-01-01', description: '', referenceType: 'invoice', referenceId: 'inv',
    lines: [{ accountCode, accountName: '', debitRial, creditRial, partyId }],
  }) as unknown as JournalEntry;
const ledger = [entry('s', '2100', 0, 210_000_000), entry('c', '1100', 50_000_000, 0)];

/** What the server gives somebody without the journal: the balances of the parties they deal with. */
const seenBy = (permissions: string[], known: Party[]) =>
  ({
    business: { id: 'b', name: 'نمونه', tradeSegment: 'general', settings: {} },
    authContext: { permissions },
    parties: [supplier, customer],
    partyBalances: computePartyBalances(known, [], [], ledger, '2026-02-01'),
    products: [], invoices: [], checks: [], expenses: [], batches: [], warehouses: [], journalEntries: [], reviewQueue: [], aiMemories: [], workTasks: [],
  }) as unknown as WorkspaceSnapshot;

const ask = (question: string, snapshot: WorkspaceSnapshot) =>
  runLocalDeterministicAgent(question, snapshot, { userId: 'u', role: 'salesperson', name: 'کاربر' }, {}, 'fa').reply;

describe('WRK-57: the assistant and a balance', () => {
  it('tells a buyer what the company owes the supplier', () => {
    expect(ask('حساب کارخانه نمونه الف را بگو', seenBy(['procurement.supplier.read'], [supplier]))).toContain('شما ۲۱٬۰۰۰٬۰۰۰ تومان به او بدهکارید');
  });

  it('says a balance is not shown instead of calling it zero with a low risk', () => {
    const reply = ask('حساب کلینیک نمونه ب را بگو', seenBy(['procurement.supplier.read'], [supplier]));
    expect(reply).toContain('نمایش داده نمی‌شود');
    expect(reply).not.toMatch(/مانده ۰|ریسک/);
  });

  it('knows who owes a seller without the journal', () => {
    const context = buildBusinessAdvisorContext(seenBy(['sales.customer.read'], [customer]), '2026-02-01');
    expect(JSON.stringify(context)).toContain('۵٬۰۰۰٬۰۰۰ تومان');
  });
});
