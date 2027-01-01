import { afterAll, beforeAll, expect, it } from 'vitest';
import { BIZ, NOW } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
  srv.db.prepare("INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, payment_terms_days, created_at) VALUES ('pty_c', ?, 'بیمارستان', 'customer', '', '', 30, ?)").run(BIZ, NOW);
}, 60_000);
afterAll(() => srv?.stop());

const party = () => srv.db.prepare("SELECT contract_discount_bps AS bps, payment_terms_days AS days FROM parties WHERE id = 'pty_c'").get();
const contract = async (over: object) => srv.call(await srv.login('u_owner'), 'POST', '/api/contracts', { partyId: 'pty_c', title: 'سالانه', ...over });

it('a contract is kept as it was written: a wrong number is refused, and no days stay no days', async () => {
  for (const wrong of [{ discountBps: 'ده' }, { discountBps: 5001 }, { discountBps: -1 }, { paymentTermsDays: 2.5 }, { paymentTermsDays: -3 }, { paymentTermsDays: 'x' }]) {
    expect([wrong, (await contract(wrong)).status]).toEqual([wrong, 400]);
  }
  expect(party()).toEqual({ bps: 0, days: 30 });
  const res = await contract({ discountBps: 750, paymentTermsDays: 0 });
  expect([res.status, res.body.contract.discountBps, res.body.contract.paymentTermsDays]).toEqual([200, 750, 0]);
  // The sale form reads both from the file of the customer.
  expect(party()).toEqual({ bps: 750, days: 0 });
  await contract({ discountBps: 500 });
  expect(party()).toEqual({ bps: 500, days: 0 });
});
