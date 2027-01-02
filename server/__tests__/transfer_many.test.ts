import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '../../src/types/workspace.ts';
import { BIZ } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * A load that goes from one warehouse to another is several goods, not one. It used to be one request for each,
 * so a load of ten could stop half-way with five moved. Now the whole load moves or none of it does.
 * The fixture's «کالا» has 1000 in the default warehouse; «کالای دوم» is added here with 40.
 */
let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_keeper', role: 'warehouse', warehouses: ['wh_a'] },
    { id: 'u_sales', role: 'sales' },
  ]);
  srv.db
    .prepare(
      `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
       VALUES ('prd_y', ?, 'SKU-Y', 'کالای دوم', 'کارتن', 500000, 300000, 40, 0, 0)`
    )
    .run(BIZ);
}, 60_000);
afterAll(() => srv?.stop());

beforeEach(() => {
  srv.db.exec('DELETE FROM inventory_movements; DELETE FROM stock_valuation_layers; DELETE FROM idempotency_records;');
  // What each of the goods cost, lying in the first warehouse.
  const layer = srv.db.prepare(
    `INSERT INTO stock_valuation_layers (id, business_id, product_id, warehouse_id, source_type, source_id, unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at)
     VALUES (?, ?, ?, 'wh_a', 'opening', 'open', ?, ?, ?, '2026-12-01', '2026-12-01T00:00:00.000Z')`
  );
  layer.run('svl_x', BIZ, 'prd_x', 700_000, 1000, 1000);
  layer.run('svl_y', BIZ, 'prd_y', 300_000, 40, 40);
});

const load = (lines: Array<[productId: string, qty: unknown]>, from = 'wh_a', to = 'wh_b') => ({
  fromWarehouseId: from, toWarehouseId: to, lines: lines.map(([productId, qty]) => ({ productId, qty })),
});
const send = async (who: string, body: Record<string, unknown>) => srv.call(await srv.login(who), 'POST', '/api/inventory/transfers', body);
/** What each warehouse holds, as the owner's own page is told. */
const held = async () => {
  const ws = (await srv.call(await srv.login('u_owner'), 'GET', '/api/workspace')).body as unknown as WorkspaceSnapshot;
  return Object.fromEntries((ws.warehouseStock ?? []).filter((row) => row.qty !== 0).map((row) => [`${row.productId}@${row.warehouseId}`, row.qty]));
};
const moves = () =>
  srv.db.prepare('SELECT product_id AS p, warehouse_id AS w, movement_type AS type, qty_delta AS qty, reference_id AS ref FROM inventory_movements ORDER BY rowid').all() as Array<{ p: string; w: string; type: string; qty: number; ref: string }>;
/** The cost that lies in each warehouse, by the same name. */
const valued = () =>
  Object.fromEntries(
    (srv.db.prepare('SELECT product_id AS p, warehouse_id AS w, SUM(remaining_qty) AS qty FROM stock_valuation_layers GROUP BY p, w HAVING qty > 0').all() as Array<{ p: string; w: string; qty: number }>)
      .map((row) => [`${row.p}@${row.w}`, row.qty])
  );
const START = { 'prd_x@wh_a': 1000, 'prd_y@wh_a': 40 };

describe('a load of several goods between two warehouses', () => {
  it('starts from what the fixture says', async () => {
    expect(await held()).toEqual(START);
  });

  it('moves every line at once, as one transfer', async () => {
    const answer = await send('u_owner', { ...load([['prd_x', 5], ['prd_y', 3]]), notes: 'بار صبح' });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ ok: true, moved: 2 });
    expect(await held()).toEqual({ 'prd_x@wh_a': 995, 'prd_x@wh_b': 5, 'prd_y@wh_a': 37, 'prd_y@wh_b': 3 });
    const written = moves();
    expect(written.map((m) => [m.p, m.w, m.type, m.qty])).toEqual([
      ['prd_x', 'wh_a', 'transfer_out', -5], ['prd_x', 'wh_b', 'transfer_in', 5],
      ['prd_y', 'wh_a', 'transfer_out', -3], ['prd_y', 'wh_b', 'transfer_in', 3],
    ]);
    // One load is one transfer: every line carries its name.
    expect(new Set(written.map((m) => m.ref))).toEqual(new Set([answer.body.referenceId]));
    // What the goods cost goes with them.
    expect(valued()).toEqual({ 'prd_x@wh_a': 995, 'prd_x@wh_b': 5, 'prd_y@wh_a': 37, 'prd_y@wh_b': 3 });
  });

  it('moves nothing when one line cannot go, and names the goods and what is there', async () => {
    const answer = await send('u_owner', load([['prd_x', 5], ['prd_y', 41]]));
    expect(answer.status).toBe(400);
    expect(answer.body.error).toBe('از «کالای دوم» ۴۰ کارتن در انبار مبدأ هست؛ ۴۱ کارتن نمی‌تواند برود.');
    expect(await held()).toEqual(START);
    expect(valued()).toEqual(START);
    expect(moves()).toEqual([]);
  });

  it('refuses what is not a load', async () => {
    const refused = async (body: Record<string, unknown>) => (await send('u_owner', body)).status;
    expect(await refused(load([['prd_x', 5]], 'wh_a', 'wh_a'))).toBe(400);
    expect(await refused(load([]))).toBe(400);
    expect(await refused({ fromWarehouseId: 'wh_a', toWarehouseId: 'wh_b' })).toBe(400);
    for (const qty of [0, -1, 1.5, '3', null]) expect(await refused(load([['prd_x', qty]]))).toBe(400);
    expect(await refused(load([['prd_nobody', 1]]))).toBe(404);
    expect(await refused(load([['prd_x', 1]], 'wh_a', 'wh_nowhere'))).toBe(404);
    expect(await refused(load(Array.from({ length: 201 }, () => ['prd_x', 1] as [string, number])))).toBe(400);
    expect(await held()).toEqual(START);
  });

  it('refuses the same goods twice in one load, by name', async () => {
    const answer = await send('u_owner', load([['prd_x', 1], ['prd_y', 1], ['prd_x', 2]]));
    expect(answer.status).toBe(400);
    expect(answer.body.error).toBe('«کالا» دو بار در این انتقال آمده است.');
    expect(await held()).toEqual(START);
  });

  it('keeps to the warehouses of the person who sends it', async () => {
    expect((await send('u_keeper', load([['prd_x', 2]], 'wh_a', 'wh_b'))).status).toBe(200);
    // Goods leave only a warehouse the keeper works in.
    const back = await send('u_keeper', load([['prd_x', 1]], 'wh_b', 'wh_a'));
    expect(back.status).toBe(403);
    expect((await send('u_sales', load([['prd_x', 1]]))).status).toBe(403);
    expect(await held()).toEqual({ 'prd_x@wh_a': 998, 'prd_x@wh_b': 2, 'prd_y@wh_a': 40 });
  });

  it('moves the goods once when the same request is sent again', async () => {
    const body = { ...load([['prd_x', 4]]), idempotencyKey: 'load-1' };
    const first = await send('u_owner', body);
    const again = await send('u_owner', body);
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(again.body.referenceId).toBe(first.body.referenceId);
    expect(await held()).toEqual({ 'prd_x@wh_a': 996, 'prd_x@wh_b': 4, 'prd_y@wh_a': 40 });
  });
});
