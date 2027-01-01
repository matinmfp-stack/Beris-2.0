import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BIZ } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant', limitRial: 5_000_000 },
    { id: 'u_acc2', role: 'accountant', limitRial: 50_000_000, secondApproverRial: 2_000_000 },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_wh', role: 'warehouse' },
    { id: 'u_target', role: 'sales' },
    { id: 'u_guess', role: 'sales' },
  ]);
}, 60_000);
afterAll(() => srv?.stop());

const tryLogin = (id: string, password: string) =>
  srv.call(null, 'POST', '/api/auth/login', { businessId: BIZ, phoneOrEmail: `${id}@t`, password });
const count = (sql: string, ...args: string[]) => (srv.db.prepare(sql).get(...args) as { c: number }).c;

describe('changing your own password', () => {
  it('asks for the current one, and signs out every other device but not this one', async () => {
    const [here, elsewhere] = [await srv.login('u_sales'), await srv.login('u_sales')];
    const change = (body: object) => srv.call(here, 'POST', '/api/auth/change-password', body);
    expect((await change({ newPassword: 'fresh-pass-1' })).status).toBe(403);
    expect((await change({ currentPassword: 'wrong', newPassword: 'fresh-pass-1' })).status).toBe(403);
    expect((await change({ currentPassword: 'team-pass-1', newPassword: 'abc' })).status).toBe(400);
    expect((await change({ currentPassword: 'team-pass-1', newPassword: 'team-pass-1' })).status).toBe(400);
    expect((await srv.call(elsewhere, 'GET', '/api/workspace')).status).toBe(200);

    expect((await change({ currentPassword: 'team-pass-1', newPassword: 'fresh-pass-1' })).body).toEqual({ ok: true, revokedSessions: 1 });
    expect((await srv.call(here, 'GET', '/api/workspace')).status).toBe(200);
    expect((await srv.call(elsewhere, 'GET', '/api/workspace')).status).toBe(401);
    expect((await tryLogin('u_sales', 'team-pass-1')).status).toBe(401);
    expect((await tryLogin('u_sales', 'fresh-pass-1')).status).toBe(200);
    srv.db.prepare("UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE id = 'u_acc') WHERE id = 'u_sales'").run();
  });

  it('does not let the owner of a protected business skip the current password', async () => {
    const owner = await srv.login('u_owner');
    expect((await srv.call(owner, 'POST', '/api/auth/set-owner-password', { newPassword: 'taken-over-1' })).status).toBe(403);
    expect((await tryLogin('u_owner', 'team-pass-1')).status).toBe(200);
  });

  it('stops guessing the current password from an open session', async () => {
    const token = await srv.login('u_guess');
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await srv.call(token, 'POST', '/api/auth/change-password', { currentPassword: `no-${i}`, newPassword: 'fresh-pass-1' })).status);
    }
    expect(statuses).toEqual([...Array(10).fill(403), 429]);
    expect((await srv.call(token, 'POST', '/api/auth/change-password', { currentPassword: 'team-pass-1', newPassword: 'fresh-pass-1' })).status).toBe(429);
  });
});

describe('sign-in attempts', () => {
  it('locks the account being guessed, and nobody else behind the same address', async () => {
    for (let i = 0; i < 10; i++) expect((await tryLogin('u_target', `no-${i}`)).status).toBe(401);
    expect((await tryLogin('u_target', 'team-pass-1')).status).toBe(429);
    expect((await tryLogin('U_TARGET', 'no')).status).toBe(429);
    expect((await tryLogin('u_wh', 'team-pass-1')).status).toBe(200);
  });

  it('does not count successful sign-ins', async () => {
    for (let i = 0; i < 45; i++) await srv.login('u_wh');
  }, 30_000);
});

it('a salesperson keeps payment promises only for their own customers', async () => {
  const [sales, acc] = [await srv.login('u_sales'), await srv.login('u_acc')];
  const add = (token: string, partyId: string, extra = {}) =>
    srv.call(token, 'POST', '/api/checks/promises', { partyId, amountRial: 1000, ...extra });
  expect((await add(sales, 'pty_other')).status).toBe(403);
  expect((await add(sales, 'pty_mine')).status).toBe(200);
  const theirs = await add(acc, 'pty_other');
  expect(theirs.status).toBe(200);
  const mark = (token: string) => srv.call(token, 'POST', `/api/checks/promises/${theirs.body.promise.id}/status`, { status: 'broken' });
  expect((await mark(sales)).status).toBe(403);
  expect(srv.db.prepare('SELECT status FROM payment_promises WHERE id = ?').get(theirs.body.promise.id)).toEqual({ status: 'open' });
  expect((await mark(acc)).status).toBe(200);
  expect((await add(acc, 'pty_other', { checkId: 'chk_elsewhere' })).status).toBe(400);
});

describe('manual journal entries', () => {
  const entry = (amount: number, extra = {}) => ({
    description: 'سند آزمایشی',
    lines: [
      { accountCode: '1010', debitRial: amount, creditRial: 0 },
      { accountCode: '1020', debitRial: 0, creditRial: amount },
    ],
    ...extra,
  });
  const entries = () => count("SELECT COUNT(*) AS c FROM journal_entries WHERE reference_type = 'manual' AND business_id = ?", BIZ);

  it('are held to the ceiling and the second-approver amount of whoever posts them', async () => {
    const [owner, acc, acc2] = [await srv.login('u_owner'), await srv.login('u_acc'), await srv.login('u_acc2')];
    const post = (token: string, amount: number) => srv.call(token, 'POST', '/api/journal/manual', entry(amount)).then((r) => r.status);
    const before = entries();
    expect(await post(acc, 5_000_001)).toBe(403);
    expect(await post(acc2, 2_000_001)).toBe(403);
    expect(entries()).toBe(before);
    expect([await post(acc, 5_000_000), await post(acc2, 2_000_000), await post(owner, 900_000_000)]).toEqual([200, 200, 200]);
  });

  it('are posted once however often the same request arrives', async () => {
    const acc = await srv.login('u_acc');
    const before = entries();
    const body = entry(1000, { idempotencyKey: 'same-entry' });
    const first = await srv.call(acc, 'POST', '/api/journal/manual', body);
    const again = await srv.call(acc, 'POST', '/api/journal/manual', body);
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(again.body.entry.id).toBe(first.body.entry.id);
    expect(entries()).toBe(before + 1);
  });
});

it('selling prices are changed by the owner or accountant only', async () => {
  srv.db.exec("UPDATE products SET unit_price_rial = 1005, vip_price_rial = NULL WHERE id = 'prd_x'");
  const [wh, acc] = [await srv.login('u_wh'), await srv.login('u_acc')];
  const put = (token: string, body: object) => srv.call(token, 'PUT', '/api/products/prd_x', body).then((r) => r.status);
  for (const change of [
    { unitPriceRial: 1 }, { wholesalePriceRial: 1 }, { institutionalPriceRial: 1 }, { vipPriceRial: 1 },
    { variants: [{ id: 'v1', label: 'بزرگ', priceRial: 1 }] },
  ]) expect([change, await put(wh, change)]).toEqual([change, 403]);
  // The form sends the prices back rounded to whole tomans; that is not a change.
  expect(await put(wh, { brand: 'الف', unitPriceRial: 1000, vipPriceRial: null, variants: [{ id: 'v1', label: 'بزرگ' }] })).toBe(200);
  expect(srv.db.prepare("SELECT brand, unit_price_rial FROM products WHERE id = 'prd_x'").get()).toEqual({ brand: 'الف', unit_price_rial: 1005 });
  expect(await put(acc, { unitPriceRial: 2000 })).toBe(200);
});
