import { afterAll, beforeAll, expect, it } from 'vitest';
import { computeBalanceSheet, computeCashFlowStatement, computePartyBalances } from '../../src/engine/accounting.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { FixedAssetRecord, JournalEntry, LoanObligation, Party } from '../../src/engine/types.ts';
import { BIZ } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner: string;
let supplierId: string;
const today = todayIsoDate();

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant', limitRial: 50_000_000 },
  ]);
  owner = await srv.login('u_owner');
  supplierId = (await srv.call(owner, 'POST', '/api/parties', { name: 'فروشگاه تجهیزات', type: 'supplier', phone: '02100000001' })).body.id;
}, 60_000);
afterAll(() => srv?.stop());

const post = (url: string, body: unknown) => srv.call(owner, 'POST', url, body);
const workspace = async () =>
  (await srv.call(owner, 'GET', '/api/workspace')).body as { journalEntries: JournalEntry[]; fixedAssets: FixedAssetRecord[]; loans: LoanObligation[]; parties: Party[] };
const entriesOf = async (id: string) => (await workspace()).journalEntries.filter((e) => e.referenceId === id);
const sides = (entry: JournalEntry) => entry.lines.map((l) => [l.accountCode, l.debitRial, l.creditRial, l.partyId ?? null]);
const count = (table: string) => (srv.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

const fridge = { name: 'یخچال ویترینی', category: 'تجهیزات', purchaseDateIso: today, purchaseCostRial: 450_000_000, usefulLifeMonths: 60, salvageValueRial: 0 };
const loan = { lenderName: 'بانک نمونه', principalRial: 1_000_000_000, monthlyInstallmentRial: 65_000_000, remainingInstallments: 18, nextDueDateIso: '2027-02-19' };

it('FIN-36: a bought asset is on the books the moment it is saved, whatever paid for it', async () => {
  for (const [paymentSource, credit] of [['cash', '1010'], ['bank', '1020'], ['supplier', '2100'], ['owned', '3100']] as const) {
    const saved = await post('/api/assets', { ...fridge, paymentSource, supplierPartyId: paymentSource === 'supplier' ? supplierId : undefined });
    expect(saved.status).toBe(200);
    const [entry] = await entriesOf(saved.body.asset.id);
    expect(sides(entry)).toEqual([
      ['1500', 450_000_000, 0, null],
      [credit, 0, 450_000_000, paymentSource === 'supplier' ? supplierId : null],
    ]);
    expect((await workspace()).fixedAssets.find((a) => a.id === saved.body.asset.id)?.inLedger).toBe(true);
  }
  const ws = await workspace();
  expect(computePartyBalances(ws.parties, [], [], ws.journalEntries, today).find((b) => b.partyId === supplierId)?.netReceivableRial).toBe(-450_000_000);
  const sheet = computeBalanceSheet(ws.journalEntries, [], today);
  expect(sheet.assets.fixedAssetsRial).toBe(4 * 450_000_000);
  expect(sheet.balanced).toBe(true);
});

it('FIN-36: an asset nobody said how it was paid is refused, and nothing of it is kept', async () => {
  const before = [count('fixed_assets'), count('journal_entries')];
  for (const body of [fridge, { ...fridge, paymentSource: 'other' }, { ...fridge, paymentSource: 'supplier' }, { ...fridge, paymentSource: 'supplier', supplierPartyId: 'nobody' }, { ...fridge, paymentSource: 'cash', purchaseDateIso: '2999-01-01' }, { ...fridge, paymentSource: 'cash', purchaseCostRial: 12.5 }]) {
    expect((await post('/api/assets', body)).status).toBe(400);
  }
  // Above this accountant's ceiling.
  expect((await srv.call(await srv.login('u_acc'), 'POST', '/api/assets', { ...fridge, paymentSource: 'cash' })).status).toBe(403);
  expect([count('fixed_assets'), count('journal_entries')]).toEqual(before);
});

it('FIN-36: a new loan is a debt on the books; an instalment pays off the loan and its interest is a cost', async () => {
  const saved = await post('/api/loans', { ...loan, source: 'bank' });
  const id = saved.body.loan.id as string;
  expect(sides((await entriesOf(id))[0])).toEqual([['1020', 1_000_000_000, 0, null], ['2300', 0, 1_000_000_000, null]]);

  const paid = await post(`/api/loans/${id}/payments`, { principalRial: 50_000_000, interestRial: 15_000_000, source: 'bank', dateIso: today });
  expect(paid.status).toBe(200);
  const entry = (await entriesOf(id)).find((e) => e.id === paid.body.journalEntryId)!;
  expect(sides(entry)).toEqual([['2300', 50_000_000, 0, null], ['6100', 15_000_000, 0, null], ['1020', 0, 65_000_000, null]]);
  const row = (await workspace()).loans.find((l) => l.id === id)!;
  expect([row.inLedger, row.balanceRial, row.remainingInstallments, row.nextDueDateIso]).toEqual([true, 950_000_000, 17, '2027-03-20']);

  const ws = await workspace();
  const sheet = computeBalanceSheet(ws.journalEntries, [], today);
  expect([sheet.liabilities.loansPayableRial, sheet.balanced]).toEqual([950_000_000, true]);
  // Borrowed money and what was bought with it are not what the business earns or spends by working.
  const flow = computeCashFlowStatement(ws.journalEntries.filter((e) => e.referenceId === id));
  expect([flow.loanFinancingRial, flow.operatingCashInRial, flow.operatingCashOutRial, flow.endingCashAndBankRial]).toEqual([950_000_000, 0, 15_000_000, 935_000_000]);
});

it('FIN-36: never more than the remaining debt, never twice from one screen', async () => {
  const id = (await post('/api/loans', { ...loan, principalRial: 100_000_000, source: 'cash' })).body.loan.id as string;
  const pay = (principalRial: number, more: object = {}) => post(`/api/loans/${id}/payments`, { principalRial, interestRial: 0, source: 'cash', dateIso: today, ...more });
  expect((await pay(100_000_001)).status).toBe(400);
  for (const bad of [-1, 12.5, 0, '12.5']) expect((await pay(bad as number)).status, String(bad)).toBe(400);

  const together = await Promise.all([1, 2, 3].map(() => pay(40_000_000, { expectedBalanceRial: 100_000_000 })));
  expect(together.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  expect((await pay(60_000_000)).status).toBe(200);
  expect((await pay(1)).status).toBe(400);
  const row = (await workspace()).loans.find((l) => l.id === id)!;
  expect([row.balanceRial, row.remainingInstallments]).toEqual([0, 0]);
});

it('FIN-36: a loan taken before is entered with what is still owed, against the opening balance', async () => {
  expect((await post('/api/loans', { ...loan, source: 'existing' })).status).toBe(400);
  expect((await post('/api/loans', { ...loan, source: 'existing', balanceRial: 1_000_000_001 })).status).toBe(400);
  const id = (await post('/api/loans', { ...loan, source: 'existing', balanceRial: 700_000_000 })).body.loan.id as string;
  expect(sides((await entriesOf(id))[0])).toEqual([['3100', 700_000_000, 0, null], ['2300', 0, 700_000_000, null]]);
  expect((await workspace()).loans.find((l) => l.id === id)?.balanceRial).toBe(700_000_000);
});

it('FIN-36: old rows are not posted by themselves; the person posts the opening entry once', async () => {
  const before = count('journal_entries');
  srv.db.prepare(`INSERT INTO fixed_assets (id, business_id, asset_code, name, category, purchase_date_iso, purchase_cost_rial, useful_life_months, salvage_value_rial, status, created_at)
    VALUES ('old_asset', ?, 'AST-1', 'میز', 'تجهیزات', '2024-01-01', 80000000, 60, 0, 'active', '2024-01-01')`).run(BIZ);
  srv.db.prepare(`INSERT INTO loans_obligations (id, business_id, lender_name, principal_rial, monthly_installment_rial, remaining_installments, next_due_date_iso, notes, created_at)
    VALUES ('old_loan', ?, 'صندوق', 300000000, 20000000, 10, '2027-02-01', '', '2024-01-01')`).run(BIZ);
  const ws = await workspace();
  expect([ws.fixedAssets.find((a) => a.id === 'old_asset')?.inLedger, ws.loans.find((l) => l.id === 'old_loan')?.inLedger]).toEqual([false, false]);
  expect(count('journal_entries')).toBe(before);
  // Not on the books yet, so there is no debt to pay off.
  expect((await post('/api/loans/old_loan/payments', { principalRial: 1_000_000, interestRial: 0, source: 'cash', dateIso: today })).status).toBe(409);

  const answers = await Promise.all([1, 2].map(() => post('/api/assets/old_asset/opening-entry', {})));
  expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
  expect(sides((await entriesOf('old_asset'))[0])).toEqual([['1500', 80_000_000, 0, null], ['3100', 0, 80_000_000, null]]);
  expect((await entriesOf('old_asset'))[0].dateIso).toBe(today);

  expect((await post('/api/loans/old_loan/opening-entry', {})).status).toBe(400);
  expect((await post('/api/loans/old_loan/opening-entry', { balanceRial: 180_000_000 })).status).toBe(200);
  expect((await post('/api/loans/old_loan/opening-entry', { balanceRial: 180_000_000 })).status).toBe(409);
  expect((await workspace()).loans.find((l) => l.id === 'old_loan')?.balanceRial).toBe(180_000_000);
});

it('FIN-36: nothing enters a locked period', async () => {
  const before = [count('fixed_assets'), count('loans_obligations'), count('journal_entries')];
  await post('/api/settings', { lockedUntilIso: today });
  expect((await post('/api/assets', { ...fridge, paymentSource: 'owned' })).status).toBe(400);
  expect((await post('/api/loans', { ...loan, source: 'bank' })).status).toBe(400);
  await post('/api/settings', { lockedUntilIso: null });
  expect([count('fixed_assets'), count('loans_obligations'), count('journal_entries')]).toEqual(before);
});

it('GAP-FIN-06: the same request sent again gives the first answer', async () => {
  const send = (url: string, body: unknown) =>
    fetch(srv.base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner}`, 'Idempotency-Key': `key-${url}` }, body: JSON.stringify(body) }).then((r) => r.json());
  const asset = { ...fridge, paymentSource: 'cash' };
  expect((await send('/api/assets', asset)).asset.id).toBe((await send('/api/assets', asset)).asset.id);
  const borrowed = { ...loan, source: 'bank' };
  expect((await send('/api/loans', borrowed)).loan.id).toBe((await send('/api/loans', borrowed)).loan.id);
});
