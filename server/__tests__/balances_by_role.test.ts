import { afterAll, beforeAll, expect, it } from 'vitest';
import { computePartyBalances } from '../../src/engine/accounting.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { PartyBalanceSummary } from '../../src/engine/types.ts';
import { DAY } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_keeper', role: 'warehouse' },
  ]);
  const owner = await srv.login('u_owner');
  const invoice = async (type: string, partyId: string, qty: number, dueDateIso: string) => {
    const res = await srv.call(owner, 'POST', '/api/invoices', {
      type, partyId, issueDateIso: DAY, dueDateIso, confirmNow: true,
      lines: [{ productId: 'prd_x', description: 'کالا', qty, unit: 'عدد', unitPriceRial: 1_000_000 }],
    });
    expect(res.status).toBe(200);
  };
  await invoice('purchase', 'pty_sup', 7, DAY);
  await invoice('sale', 'pty_mine', 3, DAY);
  await invoice('sale', 'pty_mine', 2, '2099-01-01');
  await invoice('sale', 'pty_other', 4, DAY);
}, 60_000);
afterAll(() => srv?.stop());

const workspaceOf = async (id: string) => (await srv.call(await srv.login(id), 'GET', '/api/workspace')).body;
const figures = (list: PartyBalanceSummary[]) => Object.fromEntries(list.map((b) => [b.partyId, [b.netReceivableRial, b.maxOverdueDays > 0, b.aging.currentRial]]));

it('SAL-01: a salesperson gets the true balance of their own customers, and only theirs', async () => {
  const books = await workspaceOf('u_acc');
  const truth = computePartyBalances(books.parties, books.invoices, books.checks, books.journalEntries, todayIsoDate());
  expect(figures(truth).pty_mine).toEqual([5_000_000, true, 2_000_000]);

  const own = await workspaceOf('u_sales');
  expect(own.journalEntries).toEqual([]);
  expect(own.partyBalances).toEqual(truth.filter((b) => b.partyId === 'pty_mine'));
});

it('SAL-01: a buyer gets what is owed to suppliers; a warehouse keeper is not told a figure at all', async () => {
  expect(figures((await workspaceOf('u_buyer')).partyBalances)).toEqual({ pty_sup: [-7_000_000, false, 0] });
  const keeper = await workspaceOf('u_keeper');
  expect(keeper.parties.map((p: { id: string }) => p.id)).toEqual(['pty_sup']);
  expect(keeper.partyBalances).toEqual([]);
});
