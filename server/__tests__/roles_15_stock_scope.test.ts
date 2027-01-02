import { afterAll, beforeAll, expect, it } from 'vitest';
import { BIZ, DAY, NOW } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_keeper', role: 'warehouse', warehouses: ['wh_b'] },
    { id: 'u_both', role: 'warehouse', warehouses: ['wh_a', 'wh_b'] },
  ]);
  srv.db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  srv.db.prepare("INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh_foreign', 'biz_x', 'x', 'X', '', 1, ?)").run(NOW);
  srv.db.prepare(`INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, recall_status, created_at)
    VALUES ('bat_a', ?, 'prd_x', 'wh_a', 'LA', ?, '2030-01-01', 5, 700000, 'active', ?)`).run(BIZ, DAY, NOW);
}, 60_000);
afterAll(() => srv?.stop());

const post = async (who: string, url: string, body: object) => (await srv.call(await srv.login(who), 'POST', url, body)).status;
const batch = (warehouseId: string) => ({ productId: 'prd_x', warehouseId, lotNumber: 'N1', expiryDateIso: '2030-01-01', qty: 2 });
const lastMove = () => srv.db.prepare('SELECT warehouse_id AS w, qty_delta AS q FROM inventory_movements ORDER BY rowid DESC LIMIT 1').get();

it('finding 15: batches, recalls, transfers and counts stay inside the person’s warehouses', async () => {
  expect(await post('u_keeper', '/api/inventory/batches', batch('wh_a'))).toBe(403);
  expect(await post('u_owner', '/api/inventory/batches', batch('wh_foreign'))).toBe(404);
  expect(await post('u_keeper', '/api/inventory/batches', batch('wh_b'))).toBe(200);
  expect(await post('u_keeper', '/api/inventory/batches/bat_a/recall', {})).toBe(403);
  expect(await post('u_both', '/api/inventory/batches/bat_a/recall', {})).toBe(200);
  const move = (fromWarehouseId: string, toWarehouseId: string) => ({ productId: 'prd_x', fromWarehouseId, toWarehouseId, qty: 1 });
  expect(await post('u_keeper', '/api/inventory/transfer', move('wh_a', 'wh_b'))).toBe(403);
  expect(await post('u_keeper', '/api/inventory/transfer', move('wh_b', 'wh_a'))).toBe(200);
  const count = (warehouseId: string) => ({ warehouseId, counts: [{ productId: 'prd_x', countedQty: 3 }] });
  expect(await post('u_keeper', '/api/inventory/stocktake', count('wh_a'))).toBe(403);
  expect(await post('u_keeper', '/api/inventory/stocktake', count('wh_b'))).toBe(200);
});

it('finding 15: an adjustment lands in a warehouse the person works in', async () => {
  const url = '/api/products/prd_x/adjust';
  expect(await post('u_keeper', url, { mode: 'in', qty: 1, warehouseId: 'wh_a' })).toBe(403);
  // The catalogue buttons do not name a warehouse: the only one in scope is meant.
  expect(await post('u_keeper', url, { mode: 'in', qty: 1 })).toBe(200);
  expect(lastMove()).toEqual({ w: 'wh_b', q: 1 });
  expect(await post('u_both', url, { mode: 'in', qty: 1 })).toBe(400);
  // Taking out more than the warehouse holds removes what is there, not another warehouse's stock.
  expect(await post('u_keeper', url, { mode: 'out', qty: 10, warehouseId: 'wh_b' })).toBe(200);
  expect(lastMove()).toEqual({ w: 'wh_b', q: -4 });
  expect(await post('u_acc', url, { mode: 'in', qty: 1 })).toBe(403);
});

it('finding 15: corrections above ten million rial are left to the owner, whose exception is logged', async () => {
  const url = '/api/products/prd_x/adjust';
  expect(await post('u_both', url, { mode: 'in', qty: 20, warehouseId: 'wh_a' })).toBe(403);
  // A count above the value is not posted either: it is kept for the owner and no stock moves.
  const movesBefore = srv.db.prepare('SELECT COUNT(*) AS n FROM inventory_movements').get();
  expect(await post('u_both', '/api/inventory/stocktake', { warehouseId: 'wh_b', counts: [{ productId: 'prd_x', countedQty: 20 }] })).toBe(202);
  expect(srv.db.prepare('SELECT COUNT(*) AS n FROM inventory_movements').get()).toEqual(movesBefore);
  expect(srv.db.prepare("SELECT status, counted_by FROM stock_count_requests").all()).toEqual([{ status: 'waiting', counted_by: 'u_both' }]);
  expect(await post('u_owner', url, { mode: 'in', qty: 20 })).toBe(200);
  expect(lastMove()).toEqual({ w: 'wh_a', q: 20 });
  const log = srv.db.prepare('SELECT after_json FROM audit_logs ORDER BY rowid DESC LIMIT 1').get() as { after_json: string };
  expect(JSON.parse(log.after_json).segregationOfDuties.action).toBe('inventory.adjustment.approve');
});

it('STK-26: a keeper is told the names of the other warehouses to send goods to, and nothing else about them', async () => {
  const seen = async (who: string) => (await srv.call(await srv.login(who), 'GET', '/api/workspace')).body as {
    warehouses: Array<{ id: string }>; transferTargets?: Array<Record<string, unknown>>;
  };
  const keeper = await seen('u_keeper');
  expect(keeper.warehouses.map((w) => w.id)).toEqual(['wh_b']);
  expect(keeper.transferTargets).toEqual([{ id: 'wh_a', name: 'انبار الف' }, { id: 'wh_b', name: 'انبار ب' }]);
  expect((await seen('u_acc')).transferTargets).toBeUndefined();
  expect((await seen('u_owner')).transferTargets).toBeUndefined();
});
