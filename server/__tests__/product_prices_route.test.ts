import { afterAll, beforeAll, expect, it } from 'vitest';
import { BIZ } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }, { id: 'u_acc', role: 'accountant' }, { id: 'u_buyer', role: 'buyer' }, { id: 'u_sales', role: 'sales' }]);
  srv.db
    .prepare(
      `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, wholesale_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
       VALUES ('prd_y', ?, 'SKU-Y', 'کالای دوم', 'عدد', 2000000, 1800000, 1500000, 10, 0, 0)`
    )
    .run(BIZ);
}, 60_000);
afterAll(() => srv?.stop());

const set = async (who: string, changes: unknown) => srv.call(await srv.login(who), 'POST', '/api/products/prices', { changes });
const stored = (id: string) =>
  srv.db.prepare('SELECT unit_price_rial AS sale, wholesale_price_rial AS wholesale, cost_price_rial AS cost, stock_qty AS stock, version FROM products WHERE id = ?').get(id) as Record<string, number>;

it('changes the prices of several goods at once, only the prices that were sent, and says so in the history', async () => {
  const before = { x: stored('prd_x'), y: stored('prd_y') };
  const res = await set('u_owner', [
    { productId: 'prd_x', unitPriceRial: 1_100_000 },
    { productId: 'prd_y', unitPriceRial: 2_200_000, wholesalePriceRial: 1_980_000 },
  ]);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ ok: true, changed: 2 });
  expect(stored('prd_x')).toMatchObject({ sale: 1_100_000, wholesale: before.x.wholesale, cost: before.x.cost, stock: before.x.stock, version: before.x.version + 1 });
  expect(stored('prd_y')).toMatchObject({ sale: 2_200_000, wholesale: 1_980_000, cost: 1_500_000, stock: 10, version: before.y.version + 1 });
  const said = srv.db.prepare("SELECT summary FROM audit_logs WHERE target_type = 'product' AND target_id = 'prd_y' ORDER BY rowid DESC LIMIT 1").get() as { summary: string };
  expect(said.summary).toContain('کالای دوم');
  expect(said.summary).toContain('۲۰۰٬۰۰۰');
  expect(said.summary).toContain('۲۲۰٬۰۰۰');
});

it('is for the accountant too, and for nobody who does not see the whole business', async () => {
  expect((await set('u_acc', [{ productId: 'prd_x', unitPriceRial: 1_150_000 }])).status).toBe(200);
  for (const who of ['u_buyer', 'u_sales']) {
    const res = await set(who, [{ productId: 'prd_x', unitPriceRial: 1 }]);
    expect(res.status).toBe(403);
  }
  expect(stored('prd_x').sale).toBe(1_150_000);
});

it('changes nothing when one of the changes is wrong', async () => {
  const bad: unknown[] = [
    [{ productId: 'prd_x', unitPriceRial: 1_200_000 }, { productId: 'prd_none', unitPriceRial: 5 }],
    [{ productId: 'prd_x', unitPriceRial: 1_200_000 }, { productId: 'prd_y', unitPriceRial: -1 }],
    [{ productId: 'prd_x', unitPriceRial: 1_200_000 }, { productId: 'prd_y', wholesalePriceRial: 1.5 }],
    [{ productId: 'prd_x', unitPriceRial: 0 }],
    [{ productId: 'prd_x' }],
    [{ productId: 'prd_x', unitPriceRial: 1_200_000 }, { productId: 'prd_x', unitPriceRial: 1_300_000 }],
    [],
    'x',
  ];
  for (const changes of bad) {
    const res = await set('u_owner', changes);
    expect([400, 404]).toContain(res.status);
    expect(typeof res.body.error).toBe('string');
  }
  expect(stored('prd_x').sale).toBe(1_150_000);
  expect(stored('prd_y').sale).toBe(2_200_000);
});

it('never touches what the goods cost, whatever is sent along', async () => {
  const res = await set('u_owner', [{ productId: 'prd_y', unitPriceRial: 2_300_000, costPriceRial: 1, stockQty: 999 }]);
  expect(res.status).toBe(200);
  expect(stored('prd_y')).toMatchObject({ sale: 2_300_000, cost: 1_500_000, stock: 10 });
});
