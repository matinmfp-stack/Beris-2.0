import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { HeldStockCount } from '../../src/engine/types.ts';
import type { WorkspaceSnapshot } from '../../src/types/workspace.ts';
import { BIZ, NOW } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * One person may correct stock only up to a value (ten million rial). A keeper's count above it used to be
 * refused and stayed on the keeper's own device, where the owner never saw it. Now it waits for the owner.
 * The fixture's product costs 700,000 rial: fourteen pieces are below the value, fifteen are above it.
 */
let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_keeper', role: 'warehouse', warehouses: ['wh_a'] },
    { id: 'u_other', role: 'warehouse', warehouses: ['wh_b'] },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_sales', role: 'sales' },
  ]);
  srv.db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
}, 60_000);
afterAll(() => srv?.stop());

beforeEach(() => {
  srv.db.exec("DELETE FROM stock_count_requests; DELETE FROM inventory_movements; DELETE FROM idempotency_records;");
  srv.db.prepare("UPDATE products SET stock_qty = 1000 WHERE id = 'prd_x'").run();
});

const stock = () => (srv.db.prepare("SELECT stock_qty AS q FROM products WHERE id = 'prd_x'").get() as { q: number }).q;
const moves = () => srv.db.prepare("SELECT movement_type AS type, qty_delta AS qty, created_by AS who, notes FROM inventory_movements ORDER BY rowid").all() as Array<{ type: string; qty: number; who: string; notes: string }>;
const send = async (who: string, countedQty: number, extra: Record<string, unknown> = {}) => {
  const now = new Date().toISOString();
  return srv.call(await srv.login(who), 'POST', '/api/inventory/stocktake', { warehouseId: 'wh_a', counts: [{ productId: 'prd_x', countedQty, countedAt: now }], sentAt: now, ...extra });
};
const act = async (who: string, id: string, what: 'post' | 'return' | 'withdraw', body: object = {}) =>
  srv.call(await srv.login(who), 'POST', `/api/inventory/stock-counts/${id}/${what}`, body);
const seenBy = async (who: string): Promise<HeldStockCount[]> =>
  ((await srv.call(await srv.login(who), 'GET', '/api/workspace')).body as unknown as WorkspaceSnapshot).stockCounts ?? [];
const pause = () => new Promise((done) => setTimeout(done, 15));

describe('a count worth more than one person may correct alone', () => {
  it('is posted at once when it is below the value, as before', async () => {
    const answer = await send('u_keeper', 986);
    expect(answer.status).toBe(200);
    expect(answer.body.held).toBeUndefined();
    expect(stock()).toBe(986);
    expect(await seenBy('u_owner')).toEqual([]);
  });

  it('is not refused: it waits for the owner, and the stock stays as it was', async () => {
    const answer = await send('u_keeper', 980, { notes: 'شمارش پایان ماه' });
    expect(answer.status).toBe(202);
    expect(answer.body).toMatchObject({ ok: true, held: true, request: { warehouseId: 'wh_a', status: 'waiting' } });
    expect(stock()).toBe(1000);
    expect(moves()).toEqual([]);

    const [waiting] = await seenBy('u_owner');
    expect(waiting).toMatchObject({
      id: answer.body.request.id, warehouseId: 'wh_a', warehouseName: 'انبار الف', countedBy: 'u_keeper', countedByName: 'کاربر u_keeper',
      notes: 'شمارش پایان ماه', status: 'waiting', mine: false, mayDecide: true,
      rows: [{ productId: 'prd_x', name: 'کالا', unit: 'عدد', bookQty: 1000, countedQty: 980 }],
    });
    // The keeper sees their own count waiting and cannot decide it; what goods cost is told to nobody here.
    expect(await seenBy('u_keeper')).toMatchObject([{ id: waiting.id, mine: true, mayDecide: false }]);
    expect(JSON.stringify(answer.body) + JSON.stringify(await seenBy('u_keeper'))).not.toMatch(/700000|cost|Rial/i);
  });

  it('is shown only to the one who counted and to those who may decide it', async () => {
    await send('u_keeper', 980);
    expect(await seenBy('u_other')).toEqual([]);
    expect(await seenBy('u_acc')).toEqual([]);
    expect(await seenBy('u_sales')).toEqual([]);
  });

  it('is kept once when the same count is sent again', async () => {
    const now = new Date().toISOString();
    const body = { warehouseId: 'wh_a', counts: [{ productId: 'prd_x', countedQty: 980, countedAt: now }], idempotencyKey: 'held-1' };
    const token = await srv.login('u_keeper');
    const first = await srv.call(token, 'POST', '/api/inventory/stocktake', { ...body, sentAt: now });
    const again = await srv.call(token, 'POST', '/api/inventory/stocktake', { ...body, sentAt: new Date(Date.now() + 4000).toISOString() });
    expect([first.status, again.status]).toEqual([202, 202]);
    expect(again.body.request.id).toBe(first.body.request.id);
    expect(await seenBy('u_owner')).toHaveLength(1);
  });

  it('corrects the stock when the owner posts it: by what the count found, with what left the shelf afterwards still gone', async () => {
    const { body } = await send('u_keeper', 980);
    await pause();
    // Five pieces leave the warehouse while the count waits.
    expect((await srv.call(await srv.login('u_owner'), 'POST', '/api/products/prd_x/adjust', { mode: 'out', qty: 5, warehouseId: 'wh_a' })).status).toBe(200);
    expect(stock()).toBe(995);

    const answer = await act('u_owner', body.request.id, 'post');
    expect(answer.status).toBe(200);
    expect(answer.body.updatedItems).toEqual([expect.objectContaining({ productId: 'prd_x', oldQty: 1000, countedQty: 980, delta: -20, newQty: 975 })]);
    expect(stock()).toBe(975);
    const last = moves().at(-1)!;
    expect(last).toMatchObject({ type: 'stocktake', qty: -20, who: 'u_owner' });
    expect(last.notes).toContain('کاربر u_keeper');
    expect(await seenBy('u_owner')).toEqual([]);
    expect(await seenBy('u_keeper')).toEqual([]);
    const log = srv.db.prepare("SELECT summary, user_id FROM audit_logs WHERE action = 'ثبت انبارگردانی (شمارش دوره‌ای)' ORDER BY rowid DESC LIMIT 1").get() as { summary: string; user_id: string };
    expect(log.user_id).toBe('u_owner');
    expect(log.summary).toContain('کاربر u_keeper');
  });

  it('is posted once, however often the owner presses', async () => {
    const { body } = await send('u_keeper', 980);
    expect((await act('u_owner', body.request.id, 'post')).status).toBe(200);
    const again = await act('u_owner', body.request.id, 'post');
    expect(again.status).toBe(409);
    expect(stock()).toBe(980);
  });

  it('is decided by nobody but those who may approve a correction', async () => {
    const { body } = await send('u_keeper', 980);
    for (const who of ['u_keeper', 'u_other', 'u_acc', 'u_sales']) {
      expect((await act(who, body.request.id, 'post')).status, who).toBe(403);
      expect((await act(who, body.request.id, 'return', { note: 'x' })).status, who).toBe(403);
    }
    expect(stock()).toBe(1000);
    expect(await seenBy('u_owner')).toHaveLength(1);
  });

  it('goes back to the keeper with the owner’s words, and the keeper takes it away', async () => {
    const { body } = await send('u_keeper', 980);
    const back = await act('u_owner', body.request.id, 'return', { note: '  قفسهٔ سه را دوباره بشمار  ' });
    expect(back.status).toBe(200);
    expect(stock()).toBe(1000);
    expect(await seenBy('u_owner')).toEqual([]);
    expect(await seenBy('u_keeper')).toMatchObject([
      { id: body.request.id, status: 'sent_back', returnNote: 'قفسهٔ سه را دوباره بشمار', returnedByName: 'کاربر u_owner', mine: true, mayDecide: false },
    ]);
    // A count that went back is not posted any more.
    expect((await act('u_owner', body.request.id, 'post')).status).toBe(409);

    expect((await act('u_other', body.request.id, 'withdraw')).status).toBe(403);
    expect((await act('u_keeper', body.request.id, 'withdraw')).status).toBe(200);
    expect(await seenBy('u_keeper')).toEqual([]);
    // Nothing is deleted: the row stays, closed.
    expect(srv.db.prepare('SELECT status FROM stock_count_requests WHERE id = ?').get(body.request.id)).toEqual({ status: 'withdrawn' });
  });

  it('can be taken back by the keeper while it still waits', async () => {
    const { body } = await send('u_keeper', 980);
    expect((await act('u_keeper', body.request.id, 'withdraw')).status).toBe(200);
    expect(await seenBy('u_owner')).toEqual([]);
    expect((await act('u_owner', body.request.id, 'post')).status).toBe(409);
    expect(stock()).toBe(1000);
  });

  it('of another business does not exist for this one', async () => {
    srv.db.prepare(
      `INSERT INTO stock_count_requests (id, business_id, warehouse_id, counted_by, counted_by_name, notes, rows_json, status, created_at)
       VALUES ('scr_foreign', 'biz_x', 'wh_a', 'u_x', 'x', '', '[]', 'waiting', ?)`
    ).run(NOW);
    for (const what of ['post', 'return', 'withdraw'] as const) expect((await act('u_owner', 'scr_foreign', what)).status, what).toBe(404);
    expect(await seenBy('u_owner')).toEqual([]);
  });

  it('refuses the owner’s posting when more left the shelf after the count than was counted, and says which goods', async () => {
    const { body } = await send('u_keeper', 3);
    await pause();
    srv.db.prepare(
      `INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, movement_type, qty_delta, unit_cost_rial, created_by, created_at)
       VALUES ('mv_late', ?, 'prd_x', 'wh_a', 'sale', -10, 700000, 'u_owner', ?)`
    ).run(BIZ, new Date().toISOString());
    srv.db.prepare("UPDATE products SET stock_qty = 990 WHERE id = 'prd_x'").run();
    const answer = await act('u_owner', body.request.id, 'post');
    expect(answer.status).toBe(409);
    expect(answer.body.error).toContain('کالا');
    expect(stock()).toBe(990);
    expect(await seenBy('u_owner')).toHaveLength(1);
  });
});

describe('two counts of the same goods', () => {
  it('correct the stock once: the correction of the later count is not goods that moved', async () => {
    // The keeper counts 980 and the count waits. The owner counts the same shelf later and posts 980.
    const { body } = await send('u_keeper', 980);
    await pause();
    expect((await send('u_owner', 980)).status).toBe(200);
    expect(stock()).toBe(980);
    const answer = await act('u_owner', body.request.id, 'post');
    expect(answer.status).toBe(200);
    expect(stock()).toBe(980);
    expect(answer.body.updatedItems).toEqual([expect.objectContaining({ productId: 'prd_x', countedQty: 980, delta: 0, newQty: 980 })]);
  });

  it('holds for two counts posted late from two devices as well', async () => {
    const early = new Date().toISOString();
    await pause();
    const token = await srv.login('u_owner');
    const first = await send('u_owner', 990);
    expect(first.status).toBe(200);
    // The other device counted 990 before that posting and sends it only now.
    const late = await srv.call(token, 'POST', '/api/inventory/stocktake', { warehouseId: 'wh_a', counts: [{ productId: 'prd_x', countedQty: 990, countedAt: early }], sentAt: new Date().toISOString() });
    expect(late.status).toBe(200);
    expect(stock()).toBe(990);
  });
});
