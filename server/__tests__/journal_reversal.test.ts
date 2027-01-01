import { afterAll, beforeAll, expect, it } from 'vitest';
import { computeProfitAndLoss, computeTrialBalance } from '../../src/engine/accounting.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { ExpenseRecord, JournalEntry } from '../../src/engine/types.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner: string;
let accountant: string;
const today = todayIsoDate();
const day = (back: number) => new Date(Date.parse(today) - back * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant', limitRial: 50_000_000 },
    { id: 'u_sales', role: 'sales' },
  ]);
  owner = await srv.login('u_owner');
  accountant = await srv.login('u_acc');
}, 60_000);
afterAll(() => srv?.stop());

const workspace = async () => (await srv.call(owner, 'GET', '/api/workspace')).body as { journalEntries: JournalEntry[]; expenses: ExpenseRecord[] };
const manual = async (amountRial = 10_000_000, dateIso = today) =>
  (await srv.call(owner, 'POST', '/api/journal/manual', { dateIso, description: 'انتقال به بانک', lines: [{ accountCode: '1020', debitRial: amountRial, creditRial: 0 }, { accountCode: '1010', debitRial: 0, creditRial: amountRial }] })).body.entry as JournalEntry;
const expense = async (amountRial = 8_000_000, dateIso = today) =>
  (await srv.call(owner, 'POST', '/api/expenses', { title: 'اجاره', category: 'اجاره', amountRial, paymentSource: 'bank', dateIso })).body.expense as ExpenseRecord;
const back = (url: string, body: unknown = { reason: 'اشتباه ثبت شده بود' }, token = owner) => srv.call(token, 'POST', url, body);
const count = () => (srv.db.prepare('SELECT COUNT(*) AS n FROM journal_entries').get() as { n: number }).n;
const net = (entries: JournalEntry[], ids: string[]) => computeTrialBalance(entries.filter((e) => ids.includes(e.id))).map((r) => r.netBalanceRial);

it('FIN-16: a manual entry is taken back by its mirror, and each names the other', async () => {
  const entry = await manual();
  const res = await back(`/api/journal/${entry.id}/reverse`);
  expect(res.status).toBe(200);
  const { journalEntries } = await workspace();
  const original = journalEntries.find((e) => e.id === entry.id)!;
  const mirror = journalEntries.find((e) => e.id === res.body.reversalEntryId)!;
  expect(original.reversedByEntryId).toBe(mirror.id);
  expect(mirror).toMatchObject({ reversesEntryId: entry.id, isReversal: true, dateIso: today });
  expect(mirror.description).toContain('اشتباه ثبت شده بود');
  // The original keeps every figure it was posted with.
  expect(original.lines).toEqual(entry.lines);
  expect(net(journalEntries, [original.id, mirror.id])).toEqual([0, 0]);
});

it('FIN-16: an expense is taken back and leaves the cost of the business', async () => {
  const cost = async () => computeProfitAndLoss((await workspace()).journalEntries).expensesRial;
  const before = await cost();
  const exp = await expense();
  expect(await cost()).toBe(before + 8_000_000);
  const res = await back(`/api/expenses/${exp.id}/reverse`);
  expect(res.status).toBe(200);
  expect(await cost()).toBe(before);
  const { expenses, journalEntries } = await workspace();
  expect(expenses.find((e) => e.id === exp.id)?.status).toBe('reversed');
  expect(journalEntries.find((e) => e.id === `jrn_exp_${exp.id}`)?.reversedByEntryId).toBe(res.body.reversalEntryId);
  // From the ledger it is the same step, so it cannot be done a second time there.
  expect((await back(`/api/journal/jrn_exp_${exp.id}/reverse`)).status).toBe(409);
});

it('FIN-16: taking an expense back from the ledger marks the expense too', async () => {
  const exp = await expense();
  expect((await back(`/api/journal/jrn_exp_${exp.id}/reverse`)).status).toBe(200);
  expect((await workspace()).expenses.find((e) => e.id === exp.id)?.status).toBe('reversed');
});

it('FIN-16: once only, with a reason, and never a reversal or the entry of another document', async () => {
  const entry = await manual();
  for (const body of [{}, { reason: ' ' }, { reason: 'x' }]) expect((await back(`/api/journal/${entry.id}/reverse`, body)).status).toBe(400);
  const together = await Promise.all([1, 2, 3].map(() => back(`/api/journal/${entry.id}/reverse`)));
  expect(together.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  const before = count();
  expect((await back(`/api/journal/${together.find((r) => r.status === 200)!.body.reversalEntryId}/reverse`)).status).toBe(400);
  expect((await back('/api/journal/nothing/reverse')).status).toBe(404);
  const asset = await srv.call(owner, 'POST', '/api/assets', { name: 'میز کار', purchaseCostRial: 1_000_000, usefulLifeMonths: 12, paymentSource: 'cash' });
  expect((await back(`/api/journal/jrn_ast_${asset.body.asset.id}/reverse`)).status).toBe(400);
  expect(count()).toBe(before + 1);
});

it('FIN-16: a closed period stays closed, and limits and permissions hold', async () => {
  const old = await manual(1_000_000, day(40));
  const oldExpense = await expense(1_000_000, day(40));
  const large = await manual(60_000_000);
  await srv.call(owner, 'POST', '/api/settings', { lockedUntilIso: day(30) });
  const before = count();
  expect((await back(`/api/journal/${old.id}/reverse`)).status).toBe(400);
  expect((await back(`/api/expenses/${oldExpense.id}/reverse`)).status).toBe(400);
  await srv.call(owner, 'POST', '/api/settings', { lockedUntilIso: null });
  expect((await back(`/api/journal/${large.id}/reverse`, undefined, accountant)).status).toBe(403);
  expect((await back(`/api/journal/${old.id}/reverse`, undefined, await srv.login('u_sales'))).status).toBe(403);
  expect(count()).toBe(before);
  expect((await back(`/api/journal/${old.id}/reverse`, undefined, accountant)).status).toBe(200);
});
