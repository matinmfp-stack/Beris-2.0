import { afterAll, beforeAll, expect, it } from 'vitest';
import { computeWarehouseStockMap } from '../../src/engine/inventory.ts';
import type { WorkspaceSnapshot } from '../../src/types/workspace.ts';
import { BIZ } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_keeper', role: 'warehouse', warehouses: ['wh_b'] },
  ]);
  // 12 pieces in the second warehouse, then more movements than a screen is sent.
  const move = srv.db.prepare(
    `INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, movement_type, qty_delta, unit_cost_rial, created_by, created_at)
     VALUES (?, ?, 'prd_x', ?, ?, ?, 700000, 'u_owner', ?)`
  );
  move.run('mv_out', BIZ, 'wh_a', 'transfer_out', -12, '2026-01-01T00:00:00.000Z');
  move.run('mv_in', BIZ, 'wh_b', 'transfer_in', 12, '2026-01-01T00:00:00.000Z');
  for (let i = 0; i < 130; i++) {
    const at = new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString();
    move.run(`mv_s${i}`, BIZ, 'wh_a', 'sale', -1, at);
    move.run(`mv_r${i}`, BIZ, 'wh_a', 'sale_return', 1, at);
  }
}, 60_000);
afterAll(() => srv?.stop());

const workspaceOf = async (who: string) => (await srv.call(await srv.login(who), 'GET', '/api/workspace')).body as unknown as WorkspaceSnapshot;
const mapOf = (ws: WorkspaceSnapshot) => computeWarehouseStockMap(ws.products, ws.warehouses, ws.warehouseStock);
const stock = () => (srv.db.prepare("SELECT stock_qty AS q FROM products WHERE id = 'prd_x'").get() as { q: number }).q;

it('STK-01: the stock of each warehouse comes from every movement, and only for the warehouses a person may see', async () => {
  const total = stock();
  const owner = await workspaceOf('u_owner');
  expect(mapOf(owner).prd_x).toEqual({ wh_a: total - 12, wh_b: 12 });
  const keeper = await workspaceOf('u_keeper');
  expect(keeper.warehouses.map((w) => w.id)).toEqual(['wh_b']);
  expect(mapOf(keeper).prd_x).toEqual({ wh_b: 12 });
});

it('STK-02: a count sent twice is posted once', async () => {
  const before = stock();
  const token = await srv.login('u_keeper');
  const now = new Date().toISOString();
  const body = { warehouseId: 'wh_b', counts: [{ productId: 'prd_x', countedQty: 11, countedAt: now }], idempotencyKey: 'count-1' };
  const first = await srv.call(token, 'POST', '/api/inventory/stocktake', { ...body, sentAt: now });
  // A retry is sent later, so only its sending time differs.
  const again = await srv.call(token, 'POST', '/api/inventory/stocktake', { ...body, sentAt: new Date(Date.now() + 5000).toISOString() });
  expect([first.status, again.status]).toEqual([200, 200]);
  expect(stock()).toBe(before - 1);
});
