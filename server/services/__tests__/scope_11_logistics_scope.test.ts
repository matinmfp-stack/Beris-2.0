import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { addMember, BIZ, DAY, makeTeamDb, NOW, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { createPurchaseOrderTx } from '../procurementService.ts';
import {
  createSalesOrderTx,
  dispatchDeliveryOrderTx,
  getSalesLogisticsOverview,
  reserveSalesOrderInventoryTx,
  updateDeliveryStatusTx,
} from '../salesLogisticsService.ts';
import { createQuarantineReturnTx } from '../supportDocsService.ts';

function team() {
  const db = makeTeamDb();
  for (const wh of ['wh_a', 'wh_b']) {
    db.prepare(`INSERT INTO stock_valuation_layers (id, business_id, product_id, warehouse_id, source_type, source_id, unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at)
      VALUES (?, ?, 'prd_x', ?, 'opening', 'open', 700000, 500, 500, ?, ?)`).run(`svl_${wh}`, BIZ, wh, DAY, NOW);
  }
  return {
    db,
    owner: addMember(db, { id: 'u_owner', role: 'admin' }),
    sales: addMember(db, { id: 'u_sales', role: 'sales', warehouses: ['wh_a'] }),
    keeperB: addMember(db, { id: 'u_keeper_b', role: 'warehouse', warehouses: ['wh_b'] }),
    buyerA: addMember(db, { id: 'u_buyer_a', role: 'buyer', warehouses: ['wh_a'] }),
  };
}
const order = (partyId: string, warehouseId: string) => ({ partyId, warehouseId, lines: [{ productId: 'prd_x', qty: 2 }] });
const ship = (salesOrderId: string) => ({ salesOrderId, lines: [{ productId: 'prd_x', qty: 2 }] });
const stockOut = (db: DatabaseSync) =>
  (db.prepare("SELECT COUNT(*) AS c FROM inventory_movements WHERE movement_type = 'delivery_dispatch'").get() as { c: number }).c;

describe('finding 2.11: sales orders and deliveries stay inside the person’s customers and warehouses', () => {
  it('a salesperson does not open an order in a warehouse outside their policy', () => {
    const { db, sales } = team();
    expect(statusOf(() => createSalesOrderTx(db, sales, order('pty_mine', 'wh_b')))).toBe(403);
    expect(statusOf(() => createSalesOrderTx(db, sales, order('pty_mine', 'wh_a')))).toBe('ok');
  });

  it('a salesperson does not reserve, ship or close the order of somebody else’s customer', () => {
    const { db, owner, sales } = team();
    const theirs = createSalesOrderTx(db, owner, order('pty_other', 'wh_a'));
    expect(statusOf(() => reserveSalesOrderInventoryTx(db, sales, theirs.id))).toBe(403);
    expect(statusOf(() => dispatchDeliveryOrderTx(db, sales, ship(theirs.id)))).toBe(403);
    expect(stockOut(db)).toBe(0);
    const delivery = dispatchDeliveryOrderTx(db, owner, ship(theirs.id));
    expect(statusOf(() => updateDeliveryStatusTx(db, sales, { deliveryId: delivery.id, status: 'delivered' }))).toBe(403);
    expect(statusOf(() => updateDeliveryStatusTx(db, sales, { deliveryId: delivery.id, status: 'failed', failureReason: 'نبود' }))).toBe(403);
  });

  it('nobody moves stock of a warehouse they do not work in, even for their own customer', () => {
    const { db, owner, sales, keeperB } = team();
    const far = createSalesOrderTx(db, owner, order('pty_mine', 'wh_b'));
    expect(statusOf(() => reserveSalesOrderInventoryTx(db, sales, far.id))).toBe(403);
    expect(statusOf(() => dispatchDeliveryOrderTx(db, sales, ship(far.id)))).toBe(403);
    const near = createSalesOrderTx(db, owner, order('pty_other', 'wh_a'));
    expect(statusOf(() => reserveSalesOrderInventoryTx(db, keeperB, near.id))).toBe(403);
    expect(statusOf(() => dispatchDeliveryOrderTx(db, keeperB, ship(near.id)))).toBe(403);
    expect(stockOut(db)).toBe(0);
  });

  it('the usual work still goes through: own customer and own warehouse, and the keeper for any customer', () => {
    const { db, owner, sales, keeperB } = team();
    const mine = createSalesOrderTx(db, sales, order('pty_mine', 'wh_a'));
    expect(statusOf(() => reserveSalesOrderInventoryTx(db, sales, mine.id))).toBe('ok');
    const sent = dispatchDeliveryOrderTx(db, sales, ship(mine.id));
    expect(statusOf(() => updateDeliveryStatusTx(db, sales, { deliveryId: sent.id, status: 'delivered' }))).toBe('ok');

    const inB = createSalesOrderTx(db, owner, order('pty_other', 'wh_b'));
    expect(statusOf(() => reserveSalesOrderInventoryTx(db, keeperB, inB.id))).toBe('ok');
    const sentB = dispatchDeliveryOrderTx(db, keeperB, ship(inB.id));
    expect(statusOf(() => updateDeliveryStatusTx(db, keeperB, { deliveryId: sentB.id, status: 'delivered' }))).toBe('ok');
  });
});

describe('CR-2.18: a delivery that comes back is taken in by the keeper of its warehouse', () => {
  const failed = (db: DatabaseSync, owner: TeamActor, warehouseId: string) => {
    const so = createSalesOrderTx(db, owner, order('pty_other', warehouseId));
    const { id } = dispatchDeliveryOrderTx(db, owner, ship(so.id));
    updateDeliveryStatusTx(db, owner, { deliveryId: id, status: 'failed', failureReason: 'نبود مشتری' });
    return id;
  };
  const back = (deliveryId: string) => ({ deliveryId, status: 'returned' as const, failureReason: 'کارتن سالم برگشت' });
  const inQuarantine = (db: DatabaseSync) =>
    (db.prepare('SELECT warehouse_id, quarantined_qty FROM quality_inspections').all() as Array<Record<string, unknown>>).map((r) => ({ ...r }));

  it('for any customer, into the quarantine of that warehouse', () => {
    const { db, owner, keeperB } = team();
    const id = failed(db, owner, 'wh_b');
    expect(getSalesLogisticsOverview(db, keeperB).permissions.canReturnDelivery).toBe(true);
    expect(statusOf(() => updateDeliveryStatusTx(db, keeperB, back(id)))).toBe('ok');
    expect(inQuarantine(db)).toEqual([{ warehouse_id: 'wh_b', quarantined_qty: 2 }]);
  });

  it('not in another warehouse, not by a buyer, and not as a free customer return', () => {
    const { db, owner, keeperB, buyerA } = team();
    const id = failed(db, owner, 'wh_a');
    expect(statusOf(() => updateDeliveryStatusTx(db, keeperB, back(id)))).toBe(403);
    expect(statusOf(() => updateDeliveryStatusTx(db, buyerA, back(id)))).toBe(403);
    const free = { partyId: 'pty_other', warehouseId: 'wh_b', reason: 'بدون حواله', lines: [{ productId: 'prd_x', qty: 2 }] };
    expect(statusOf(() => createQuarantineReturnTx(db, keeperB, free))).toBe(403);
    expect(statusOf(() => createQuarantineReturnTx(db, keeperB, { ...free, ofDelivery: true } as typeof free))).toBe(403);
    expect(inQuarantine(db)).toEqual([]);
  });

  it('a salesperson still takes back only what went to their own customers', () => {
    const { db, owner, sales } = team();
    expect(statusOf(() => updateDeliveryStatusTx(db, sales, back(failed(db, owner, 'wh_a'))))).toBe(403);
    expect(inQuarantine(db)).toEqual([]);
  });
});

describe('finding 2.11: a purchase order names a warehouse the buyer works with', () => {
  const po = (warehouseId: string) => ({ supplierId: 'pty_sup', warehouseId, lines: [{ productId: 'prd_x', qty: 1, unitPriceRial: 700_000 }] });

  it('refuses a destination outside the buyer’s warehouses', () => {
    const { db, owner, buyerA } = team();
    expect(statusOf(() => createPurchaseOrderTx(db, buyerA, po('wh_b')))).toBe(403);
    expect(statusOf(() => createPurchaseOrderTx(db, buyerA, po('wh_a')))).toBe('ok');
    expect(statusOf(() => createPurchaseOrderTx(db, owner, po('wh_b')))).toBe('ok');
  });
});
