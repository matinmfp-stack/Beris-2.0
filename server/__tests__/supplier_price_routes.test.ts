import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_buyer', role: 'buyer' }]);
}, 60_000);
afterAll(() => srv?.stop());

const link = async (body: object) =>
  srv.call(await srv.login('u_buyer'), 'POST', '/api/products/prd_x/suppliers', { supplierId: 'pty_sup', ...body });
const stored = () =>
  srv.db.prepare("SELECT last_quoted_price_rial AS price, last_quoted_date_iso AS day, is_primary AS main FROM product_suppliers WHERE product_id = 'prd_x' AND supplier_id = 'pty_sup'").get();

it('STK-19: a supplier can be linked without a price, and no price is made up', async () => {
  expect((await link({ lastQuotedPriceRial: null, lastQuotedDateIso: '2026-12-01' })).status).toBe(200);
  expect(stored()).toMatchObject({ price: 0, main: 0 });
});

it('STK-19: a later save without a price keeps the last quote with its own date', async () => {
  expect((await link({ lastQuotedPriceRial: 820_000, lastQuotedDateIso: '2026-12-10' })).status).toBe(200);
  for (const empty of [null, undefined, '']) {
    expect((await link({ lastQuotedPriceRial: empty, lastQuotedDateIso: '2026-12-30', isPrimary: true })).status).toBe(200);
    expect(stored()).toEqual({ price: 820_000, day: '2026-12-10', main: 1 });
  }
});

it('STK-19: a price that is not a whole positive amount is refused', async () => {
  for (const bad of [-1, 1.5, 'abc', 0]) expect((await link({ lastQuotedPriceRial: bad })).status).toBe(400);
  expect(stored()).toMatchObject({ price: 820_000 });
});
