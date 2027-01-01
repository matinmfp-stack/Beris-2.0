import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { type LiveServer, startLiveServer } from '../../__tests__/helpers/liveServer.ts';
import { addMember, BIZ, makeTeamDb, statusOf } from '../../__tests__/helpers/teamFixture.ts';
import { createInvoiceTx } from '../invoiceLifecycleService.ts';
import { createProductTx } from '../productCatalogService.ts';

const team = () => {
  const db = makeTeamDb();
  return { db, owner: addMember(db, { id: 'u_owner', role: 'admin', warehouses: ['wh_a', 'wh_b'] }) };
};
const row = (db: DatabaseSync, id: string) =>
  db.prepare('SELECT unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, lead_time_days, technical_specs_json, track_batches FROM products WHERE id = ?').get(id);
const openings = (db: DatabaseSync, id: string) =>
  db.prepare("SELECT lines_json FROM journal_entries WHERE business_id = ? AND reference_type = 'opening' AND reference_id = ?").all(BIZ, id);

describe('STK-03: a new product holds only what was typed', () => {
  it('with a name alone has no stock, no cost, no threshold, no supply time and no ledger entry', () => {
    const { db, owner } = team();
    const { id } = createProductTx(db, owner, { name: 'شکر' });
    expect(row(db, id)).toEqual({
      unit_price_rial: 0, cost_price_rial: 0, stock_qty: 0, min_stock_threshold: 0, lead_time_days: null, technical_specs_json: null, track_batches: 0,
    });
    expect(openings(db, id)).toEqual([]);
  });

  it('with an opening stock needs its cost, or a person saying it is not known', () => {
    const { db, owner } = team();
    for (const body of [{}, { costPriceRial: 0 }, { costPriceRial: null }]) {
      expect(statusOf(() => createProductTx(db, owner, { name: 'شکر', stockQty: 20, ...body }))).toBe(400);
    }
    expect(db.prepare('SELECT COUNT(*) AS c FROM products WHERE name = ?').get('شکر')).toEqual({ c: 0 });

    const unknown = createProductTx(db, owner, { name: 'شکر', stockQty: 20, costUnknown: true });
    expect(openings(db, unknown.id)).toEqual([]);
    const audit = db.prepare('SELECT summary FROM audit_logs WHERE target_id = ?').get(unknown.id) as { summary: string };
    expect(audit.summary).toContain('بهای آن نامعلوم');

    const known = createProductTx(db, owner, { name: 'برنج', stockQty: 20, costPriceRial: 1_500_000 });
    expect(openings(db, known.id)).toHaveLength(1);
  });
});

describe('STK-04: the opening stock can be found and sold at once', () => {
  const sell = (db: DatabaseSync, owner: ReturnType<typeof team>['owner'], productId: string, qty: number) =>
    createInvoiceTx(db, {
      actor: owner, type: 'sale', partyId: 'pty_mine', confirmNow: true,
      lines: [{ productId, description: 'کالا', qty, unit: 'عدد', unitPriceRial: 2_000_000 }],
    });
  const movements = (db: DatabaseSync, id: string) =>
    db.prepare("SELECT warehouse_id, qty_delta, unit_cost_rial FROM inventory_movements WHERE product_id = ? AND reference_type = 'opening'").all(id);

  it('is in the default warehouse, with a movement', () => {
    const { db, owner } = team();
    const { id } = createProductTx(db, owner, { name: 'برنج', stockQty: 20, costPriceRial: 1_500_000 });
    expect(movements(db, id)).toEqual([{ warehouse_id: 'wh_a', qty_delta: 20, unit_cost_rial: 1_500_000 }]);
    expect(db.prepare('SELECT warehouse_id FROM stock_valuation_layers WHERE product_id = ?').all(id)).toEqual([{ warehouse_id: 'wh_a' }]);
    expect(sell(db, owner, id, 20).invoice.cogsTotalRial).toBe(30_000_000);
  });

  it('of a product kept by batch needs its lot and expiry, and then sells', () => {
    const { db, owner } = team();
    const body = { name: 'سرم', stockQty: 20, costPriceRial: 1_500_000, trackBatches: true };
    expect(statusOf(() => createProductTx(db, owner, body))).toBe(400);
    const { id } = createProductTx(db, owner, { ...body, lotNumber: 'L-1', expiryDateIso: '2099-01-01' });
    expect(db.prepare('SELECT lot_number, warehouse_id, qty_on_hand FROM product_batches WHERE product_id = ?').all(id)).toEqual([
      { lot_number: 'L-1', warehouse_id: 'wh_a', qty_on_hand: 20 },
    ]);
    expect(movements(db, id)).toHaveLength(1);
    expect(sell(db, owner, id, 5).invoice.batchAllocations).toMatchObject([{ lotNumber: 'L-1', qty: 5 }]);
  });
});

describe('the same new-product request twice', () => {
  let srv: LiveServer;
  let token: string;
  beforeAll(async () => {
    srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
    token = await srv.login('u_owner');
  }, 60_000);
  afterAll(() => srv?.stop());

  it('adds one product and one opening entry', async () => {
    const send = () =>
      fetch(`${srv.base}/api/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': 'new-product-1' },
        body: JSON.stringify({ name: 'عدس', stockQty: 3, costPriceRial: 900_000 }),
      });
    const first = await send();
    const second = await send();
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(((await second.json()) as { id: string }).id).toBe(((await first.json()) as { id: string }).id);
    expect(srv.db.prepare("SELECT COUNT(*) AS c FROM products WHERE name = 'عدس'").get()).toEqual({ c: 1 });
  });
});
