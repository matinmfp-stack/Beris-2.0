import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyWorkspaceDelta, isWorkspaceDelta } from '../../src/lib/workspaceDelta.ts';
import { BIZ, DAY } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/** What a screen holds after any number of partial loads must equal a full load, for every role. */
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
  for (let n = 0; n < 30; n++) await invoice(owner, 'sale', n % 2 ? 'pty_mine' : 'pty_other', 1 + (n % 3));
}, 90_000);
afterAll(() => srv?.stop());

async function invoice(token: string, type: string, partyId: string, qty: number, confirmNow = true) {
  const res = await srv.call(token, 'POST', '/api/invoices', {
    type, partyId, issueDateIso: DAY, dueDateIso: DAY, confirmNow,
    lines: [{ productId: 'prd_x', description: 'کالا', qty, unit: 'عدد', unitPriceRial: 1_000_000 }],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.invoice.id as string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Held = any;
const load = async (token: string, held?: Held) => {
  const { body } = await srv.call(token, 'GET', `/api/workspace${held ? `?since=${held.syncId}` : ''}`);
  return { body, bytes: JSON.stringify(body).length, held: isWorkspaceDelta(body) ? applyWorkspaceDelta(held, body) : body };
};
/** Everything but the name of the load and the moment the permissions were read. */
const data = ({ syncId: _syncId, authContext, ...rest }: Held) => ({ ...rest, authContext: { ...authContext, resolvedAtIso: '' } });

describe('loading only what changed', () => {
  it('gives every role exactly what a full load gives, after each kind of change', async () => {
    const roles = ['u_owner', 'u_acc', 'u_sales', 'u_buyer', 'u_keeper'];
    const tokens = Object.fromEntries(await Promise.all(roles.map(async (r) => [r, await srv.login(r)] as const)));
    const held: Record<string, Held> = {};
    for (const r of roles) held[r] = (await load(tokens[r])).held;
    const owner = tokens.u_owner;
    let draft = '';
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['nothing', async () => undefined],
      ['a sale', () => invoice(owner, 'sale', 'pty_mine', 2)],
      ['a purchase', () => invoice(owner, 'purchase', 'pty_sup', 9)],
      ['a draft', async () => { draft = await invoice(owner, 'sale', 'pty_mine', 1, false); }],
      ['the draft confirmed', () => srv.call(owner, 'POST', `/api/invoices/${draft}/confirm`, {})],
      ['it reversed', () => srv.call(owner, 'POST', `/api/invoices/${draft}/reverse`, { reason: 'اشتباه' })],
      ['a payment', () => srv.call(owner, 'POST', '/api/settlements', { partyId: 'pty_mine', amountRial: 3_000_000, direction: 'receipt', method: 'cash' })],
      ['a customer renamed', async () => srv.db.prepare("UPDATE parties SET name = 'نام تازه' WHERE id = 'pty_mine'").run()],
      ['a customer given to a colleague', async () => srv.db.prepare("UPDATE parties SET assigned_salesperson_id = 'u_other_sales' WHERE id = 'pty_mine'").run()],
      ['a setting', async () => srv.db.prepare("UPDATE businesses SET name = 'تازه' WHERE id = ?").run(BIZ)],
      ['a row deleted', async () => srv.db.prepare("DELETE FROM warehouses WHERE id = 'wh_b'").run()],
    ];
    for (const [name, step] of steps) {
      await step();
      for (const r of roles) {
        const partial = await load(tokens[r], held[r]);
        expect(isWorkspaceDelta(partial.body), `${name}/${r} should be partial`).toBe(true);
        const full = (await load(tokens[r])).held;
        expect(data(partial.held), `${name}/${r}`).toEqual(data(full));
        held[r] = partial.held;
      }
    }
  }, 60_000);

  it('sends a small part after one sale, and keeps the rows the screen already has', async () => {
    const owner = await srv.login('u_owner');
    const first = await load(owner);
    await invoice(owner, 'sale', 'pty_other', 1);
    const next = await load(owner, first.held);
    expect(next.bytes).toBeLessThan(first.bytes / 4);
    expect(next.held.invoices.at(-1)).toBe(first.held.invoices.at(-1));
    expect(next.held.warehouses).toBe(first.held.warehouses);
  });

  it('answers in full when it does not know what the screen holds, or it belongs to somebody else', async () => {
    const [owner, seller] = [await srv.login('u_owner'), await srv.login('u_sales')];
    const mine = (await load(owner)).held;
    for (const [token, since] of [[owner, 'x'], [owner, ''], [seller, mine.syncId]]) {
      const { body } = await srv.call(token, 'GET', `/api/workspace?since=${since}`);
      expect(isWorkspaceDelta(body)).toBe(false);
      expect(body.business.id).toBe(BIZ);
    }
  });

  it('two tabs of one person each get their own changes', async () => {
    const owner = await srv.login('u_owner');
    const [a, b] = [(await load(owner)).held, (await load(owner)).held];
    await invoice(owner, 'sale', 'pty_other', 1);
    const [a2, b2] = [await load(owner, a), await load(owner, b)];
    expect([isWorkspaceDelta(a2.body), isWorkspaceDelta(b2.body)]).toEqual([true, true]);
    expect(data(a2.held)).toEqual(data(b2.held));
  });
});
