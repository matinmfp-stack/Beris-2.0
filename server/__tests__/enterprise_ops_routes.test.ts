import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';
import { BIZ } from './helpers/teamFixture.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_keeper', role: 'warehouse', warehouses: ['wh_a'] },
  ]);
  srv.db.prepare(
    `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
     VALUES ('prd_lot', ?, 'SKU-L', 'شربت', 'عدد', 1000, 700, 0, 0, 1)`
  ).run(BIZ);
}, 60_000);
afterAll(() => srv?.stop());

const post = async (who: string, url: string, body: object) => srv.call(await srv.login(who), 'POST', url, body);

it('STK-09: returned goods kept by lot leave quarantine with the lot the person typed, once', async () => {
  const returned = await post('u_owner', '/api/enterprise/support/returns', {
    partyId: 'pty_mine', warehouseId: 'wh_a', reason: 'اشتباه در سفارش', lines: [{ productId: 'prd_lot', qty: 3 }],
  });
  expect(returned.status).toBe(201);
  const { id } = srv.db.prepare('SELECT id FROM quality_inspections WHERE source_id = ?').get(returned.body.id) as { id: string };
  const url = `/api/enterprise/procurement/inspections/${id}/resolve`;
  const body = { acceptedQty: 3, damagedQty: 0, idempotencyKey: 'qc-once' };

  const without = await post('u_owner', url, { ...body, idempotencyKey: 'qc-no-lot' });
  expect([without.status, without.body.error]).toEqual([400, expect.stringContaining('لات')]);

  const first = await post('u_owner', url, { ...body, lotNumber: 'L-7', expiryDateIso: '2029-05-01' });
  expect([first.status, first.body]).toEqual([200, expect.objectContaining({ acceptedQty: 3, status: 'passed' })]);
  // The answer was lost on the way and the page sends it again.
  expect(await post('u_owner', url, { ...body, lotNumber: 'L-7', expiryDateIso: '2029-05-01' })).toEqual(first);
  expect(srv.db.prepare("SELECT lot_number AS lot, expiry_date_iso AS expiry, qty_on_hand AS qty FROM product_batches WHERE product_id = 'prd_lot'").all().map((r) => ({ ...r })))
    .toEqual([{ lot: 'L-7', expiry: '2029-05-01', qty: 3 }]);
});

it('a decision on a purchase request that is sent twice is taken once', async () => {
  const pr = await post('u_buyer', '/api/enterprise/procurement/requisitions', { lines: [{ productId: 'prd_x', qty: 1, unitPriceRial: 700_000 }] });
  const url = `/api/enterprise/procurement/requisitions/${pr.body.id}/decision`;
  const first = await post('u_owner', url, { decision: 'approve', idempotencyKey: 'pr-once' });
  expect([first.status, first.body.status]).toEqual([200, 'approved']);
  expect(await post('u_owner', url, { decision: 'approve', idempotencyKey: 'pr-once' })).toEqual(first);
});

it('CR-2.18: the keeper takes in a delivery that came back, and a repeated request is the same one', async () => {
  const layer = srv.db.prepare(
    `INSERT INTO stock_valuation_layers (id, business_id, product_id, warehouse_id, source_type, source_id, unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at)
     VALUES ('svl_x', ?, 'prd_x', 'wh_a', 'opening', 'open', 700000, 1000, 1000, '2026-12-22', '2026-12-22T08:00:00.000Z')`
  );
  layer.run(BIZ);
  const so = await post('u_owner', '/api/enterprise/sales-orders', { partyId: 'pty_other', warehouseId: 'wh_a', lines: [{ productId: 'prd_x', qty: 2 }] });
  const sent = await post('u_keeper', '/api/enterprise/deliveries', { salesOrderId: so.body.id, lines: [{ productId: 'prd_x', qty: 2 }] });
  const url = `/api/enterprise/deliveries/${sent.body.id}/status`;
  expect((await post('u_keeper', url, { status: 'failed', failureReason: 'نبود مشتری' })).status).toBe(200);
  const back = { status: 'returned', failureReason: 'کارتن سالم برگشت', idempotencyKey: 'back-once' };
  const first = await post('u_keeper', url, back);
  expect([first.status, first.body.status]).toEqual([200, 'returned']);
  expect(await post('u_keeper', url, back)).toEqual(first);
  expect((await post('u_keeper', '/api/enterprise/support/returns', { partyId: 'pty_other', warehouseId: 'wh_a', reason: 'بدون حواله', lines: [{ productId: 'prd_x', qty: 1 }] })).status).toBe(403);
});
