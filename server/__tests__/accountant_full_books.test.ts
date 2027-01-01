import { afterAll, beforeAll, expect, it } from 'vitest';
import { computeTrialBalance } from '../../src/engine/accounting.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }, { id: 'u_acc', role: 'accountant' }, { id: 'u_sales', role: 'sales' }]);
  const owner = await srv.login('u_owner');
  for (const title of ['کرایه بار', 'حقوق آذر علی نمونه', 'مشاوره حقوقی']) {
    const res = await srv.call(owner, 'POST', '/api/expenses', { title, category: 'سایر', amountRial: 10_000_000, paymentSource: 'bank' });
    expect(res.status).toBe(200);
  }
}, 60_000);
afterAll(() => srv?.stop());

it('FIN-02: the accountant has the same trial balance as the owner, without who was paid', async () => {
  const workspaceOf = async (id: string) => (await srv.call(await srv.login(id), 'GET', '/api/workspace')).body;
  const books = await workspaceOf('u_acc');
  expect(computeTrialBalance(books.journalEntries)).toEqual(computeTrialBalance((await workspaceOf('u_owner')).journalEntries));
  const descriptions = books.journalEntries.map((e: { description: string }) => e.description).join('|');
  expect(descriptions).toContain('مشاوره حقوقی');
  expect(descriptions).toContain('سند با جزئیات محدود');
  expect(descriptions).not.toContain('علی نمونه');
  expect((await workspaceOf('u_sales')).journalEntries).toEqual([]);
});
