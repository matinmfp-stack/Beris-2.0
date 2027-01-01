import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import {
  cancelSalesOrderTx,
  createSalesOrderTx,
  dispatchDeliveryOrderTx,
  getSalesLogisticsOverview,
  reserveSalesOrderInventoryTx,
  updateDeliveryStatusTx,
} from '../salesLogisticsService.ts';
import { addDaysIso } from '../../../src/engine/jalali.ts';
import { computeInventoryLedgerPosition } from '../inventoryAdjustmentService.ts';
import { createQuarantineReturnTx } from '../supportDocsService.ts';
import { confirmDraftInvoiceTx, createInvoiceTx, createSalesOrderInvoiceDraftTx, discardDraftInvoiceTx, HttpServiceError } from '../invoiceLifecycleService.ts';

const owner = { userId: 'usr_owner', businessId: 'biz_test', name: 'مدیر', role: 'owner' as const };
const seller = { userId: 'usr_sales', businessId: 'biz_test', name: 'فروشنده', role: 'salesperson' as const };

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  const now = '2026-12-22T08:00:00.000Z';
  db.prepare(
    `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
     VALUES ('biz_test', 'x', 'medical_supplies', 'x', ?, 1, ?)`
  ).run(JSON.stringify({ inventoryValuationMethod: 'fifo', enabledModules: [] }), now);
  for (const [id, assigned] of [
    ['pty_mine', 'usr_sales'],
    ['pty_other', 'usr_someone'],
  ]) {
    db.prepare(
      `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at, assigned_salesperson_id)
       VALUES (?, 'biz_test', ?, 'customer', '', '', 0, ?, ?)`
    ).run(id, id, now, assigned);
  }
  db.prepare(
    `INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at)
     VALUES ('wh_main', 'biz_test', 'انبار', 'WH-01', '', 1, ?)`
  ).run(now);
  db.prepare(
    `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
     VALUES ('prd_a', 'biz_test', 'A', 'کالا', 'عدد', 1000, 500, 50, 1, 1)`
  ).run();
  db.prepare(
    `INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, recall_status, created_at)
     VALUES ('b1', 'biz_test', 'prd_a', 'wh_main', 'L1', '2026-01-01', '2999-01-01', 50, 500, 'active', ?)`
  ).run(now);
  return db;
}

function insertOrder(db: DatabaseSync, id: string, partyId: string, createdAt: string) {
  db.prepare(
    `INSERT INTO sales_orders (id, business_id, number, party_id, party_name, warehouse_id, status, lines_json, total_amount_rial, notes, created_by_user_id, created_at_iso, updated_at_iso)
     VALUES (?, 'biz_test', ?, ?, ?, 'wh_main', 'draft', '[]', 0, '', 'u', ?, ?)`
  ).run(id, id, partyId, partyId, createdAt, createdAt);
  db.prepare(
    `INSERT INTO inventory_reservations (id, business_id, sales_order_id, product_id, warehouse_id, reserved_qty, released_qty, status, created_at_iso, updated_at_iso)
     VALUES (?, 'biz_test', ?, 'prd_a', 'wh_main', 1, 0, 'active', ?, ?)`
  ).run(`res_${id}`, id, createdAt, createdAt);
  db.prepare(
    `INSERT INTO delivery_orders (id, business_id, number, sales_order_id, party_id, party_name, warehouse_id, status, lines_json, created_by_user_id, created_at_iso, updated_at_iso)
     VALUES (?, 'biz_test', ?, ?, ?, ?, 'wh_main', 'in_transit', '[]', 'u', ?, ?)`
  ).run(`dlv_${id}`, `dlv_${id}`, id, partyId, partyId, createdAt, createdAt);
}

describe('sales overview scope is applied before LIMIT', () => {
  it('shows an assigned customer order even when 100+ newer orders belong to others', () => {
    const db = makeDb();
    insertOrder(db, 'so_mine', 'pty_mine', '2026-01-01T00:00:00.000Z');
    for (let i = 0; i < 105; i++) {
      insertOrder(db, `so_x${i}`, 'pty_other', `2026-06-01T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(3, '0')}Z`);
    }
    const out = getSalesLogisticsOverview(db, seller);
    expect(out.orders.map((o) => o.id)).toEqual(['so_mine']);
    expect(out.reservations.map((r) => r.salesOrderId)).toEqual(['so_mine']);
    expect(out.deliveries.map((d) => d.salesOrderId)).toEqual(['so_mine']);
  });

  it('still caps privileged users at 100 newest rows', () => {
    const db = makeDb();
    for (let i = 0; i < 105; i++) insertOrder(db, `so_${i}`, 'pty_other', `2026-06-01T00:00:00.${String(i).padStart(3, '0')}Z`);
    expect(getSalesLogisticsOverview(db, owner).orders).toHaveLength(100);
  });
});

describe('cancelSalesOrderTx', () => {
  function reservedOrder(db: DatabaseSync) {
    const so = createSalesOrderTx(db, owner, {
      partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 5 }],
    });
    reserveSalesOrderInventoryTx(db, owner, so.id);
    return so;
  }
  const reservedQty = (db: DatabaseSync) =>
    Number((db.prepare("SELECT reserved_qty AS q FROM products WHERE id='prd_a'").get() as { q: number }).q);

  it('releases reservations, keeps reserved_qty consistent and sets status', () => {
    const db = makeDb();
    const so = reservedOrder(db);
    expect(reservedQty(db)).toBe(5);
    const res = cancelSalesOrderTx(db, owner, so.id);
    expect(res.status).toBe('cancelled');
    expect(reservedQty(db)).toBe(0);
    const r = db.prepare('SELECT status, released_qty, reserved_qty FROM inventory_reservations WHERE sales_order_id = ?').get(so.id) as Record<string, unknown>;
    expect(r.status).toBe('released');
    expect(r.released_qty).toBe(5);
    expect((db.prepare('SELECT status FROM sales_orders WHERE id = ?').get(so.id) as { status: string }).status).toBe('cancelled');
    expect((db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE target_id = ? AND target_type = 'sales_order'").get(so.id) as { c: number }).c).toBeGreaterThan(0);
  });

  it('cancels a draft order and rejects a second cancel', () => {
    const db = makeDb();
    const so = createSalesOrderTx(db, owner, { partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 1 }] });
    expect(cancelSalesOrderTx(db, owner, so.id).status).toBe('cancelled');
    expect(() => cancelSalesOrderTx(db, owner, so.id)).toThrow(HttpServiceError);
  });

  it('refuses to cancel once something was dispatched', () => {
    const db = makeDb();
    const so = reservedOrder(db);
    dispatchDeliveryOrderTx(db, owner, { salesOrderId: so.id, lines: [{ productId: 'prd_a', qty: 2 }] });
    expect(() => cancelSalesOrderTx(db, owner, so.id)).toThrow(/ارسال|لغو/);
    expect((db.prepare('SELECT status FROM sales_orders WHERE id = ?').get(so.id) as { status: string }).status).not.toBe('cancelled');
  });

  it('is tenant scoped', () => {
    const db = makeDb();
    const so = reservedOrder(db);
    expect(() => cancelSalesOrderTx(db, { ...owner, businessId: 'biz_other' }, so.id)).toThrow(HttpServiceError);
  });
});

describe('NaN / unsafe quantity guards', () => {
  it('createSalesOrderTx rejects NaN, fractional-to-zero and unsafe values', () => {
    const db = makeDb();
    for (const qty of [Number.NaN, 'abc' as unknown as number, 0, -1, 1e20]) {
      expect(() => createSalesOrderTx(db, owner, {
        partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty }],
      })).toThrow(HttpServiceError);
    }
    expect(() => createSalesOrderTx(db, owner, {
      partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 2, unitPriceRial: Number.MAX_SAFE_INTEGER }],
    })).toThrow(HttpServiceError);
    expect((db.prepare('SELECT COUNT(*) c FROM sales_orders').get() as { c: number }).c).toBe(0);
  });

  it('createQuarantineReturnTx rejects NaN qty', () => {
    const db = makeDb();
    expect(() => createQuarantineReturnTx(db, owner, {
      partyId: 'pty_mine', warehouseId: 'wh_main', reason: 'خراب', lines: [{ productId: 'prd_a', qty: Number.NaN }],
    })).toThrow(HttpServiceError);
    expect((db.prepare('SELECT COUNT(*) c FROM customer_returns').get() as { c: number }).c).toBe(0);
  });
});

describe('partial and repeated deliveries', () => {
  const order = (db: DatabaseSync) =>
    createSalesOrderTx(db, owner, { partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 10 }] });
  const ship = (db: DatabaseSync, salesOrderId: string, qty: number) =>
    dispatchDeliveryOrderTx(db, owner, { salesOrderId, lines: [{ productId: 'prd_a', qty }] }).id;
  const statusOf = (db: DatabaseSync, id: string) =>
    (db.prepare('SELECT status FROM sales_orders WHERE id = ?').get(id) as { status: string }).status;

  it('an order stays open after a partial delivery, takes the rest and can then be invoiced', () => {
    const db = makeDb();
    const so = order(db);
    updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, so.id, 4), status: 'delivered' });
    expect(statusOf(db, so.id)).toBe('partially_delivered');
    updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, so.id, 6), status: 'delivered' });
    expect(statusOf(db, so.id)).toBe('delivered');
    const draft = createSalesOrderInvoiceDraftTx(db, owner, so.id).invoice;
    expect(confirmDraftInvoiceTx(db, { actor: owner, invoiceId: draft.id }).invoice.cogsTotalRial).toBe(5000);
  });

  it('a returned delivery does not block the order once the goods are delivered again', () => {
    const db = makeDb();
    const so = order(db);
    const first = ship(db, so.id, 10);
    updateDeliveryStatusTx(db, owner, { deliveryId: first, status: 'failed', failureReason: 'نبود مشتری' });
    updateDeliveryStatusTx(db, owner, { deliveryId: first, status: 'returned', failureReason: 'بازگشت به انبار' });
    updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, so.id, 10), status: 'delivered' });
    expect(statusOf(db, so.id)).toBe('delivered');
    const draft = createSalesOrderInvoiceDraftTx(db, owner, so.id).invoice;
    expect(confirmDraftInvoiceTx(db, { actor: owner, invoiceId: draft.id }).invoice.cogsTotalRial).toBe(5000);
  });

  it('SAL-30: the invoice of an order is due after the days in the file of the customer', () => {
    const db = makeDb();
    for (const [days, due] of [[45, 45], [0, 0], [null, 30]] as const) {
      db.prepare("UPDATE parties SET payment_terms_days = ? WHERE id = 'pty_mine'").run(days);
      const so = order(db);
      updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, so.id, 10), status: 'delivered' });
      const draft = createSalesOrderInvoiceDraftTx(db, owner, so.id).invoice;
      expect([days, draft.dueDateIso]).toEqual([days, addDaysIso(draft.issueDateIso, due)]);
    }
  });

  it('repairs the status of orders an older version locked', () => {
    const db = makeDb();
    const partial = order(db);
    updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, partial.id, 4), status: 'delivered' });
    db.prepare("UPDATE sales_orders SET status = 'delivered' WHERE id = ?").run(partial.id);
    const again = order(db);
    const first = ship(db, again.id, 10);
    updateDeliveryStatusTx(db, owner, { deliveryId: first, status: 'failed', failureReason: 'نبود مشتری' });
    updateDeliveryStatusTx(db, owner, { deliveryId: first, status: 'returned', failureReason: 'بازگشت به انبار' });
    updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, again.id, 10), status: 'delivered' });
    db.prepare("UPDATE sales_orders SET status = 'in_transit' WHERE id = ?").run(again.id);
    const open = order(db);
    ship(db, open.id, 2);

    db.prepare("DELETE FROM schema_migrations WHERE name = '029_unlock_sales_orders'").run();
    runMigrations(db);
    expect([partial, again, open].map((o) => statusOf(db, o.id))).toEqual(['partially_delivered', 'delivered', 'partially_delivered']);
    expect((db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE id LIKE 'aud_mig029_%'").get() as { c: number }).c).toBe(2);
  });
});

describe('SAL-04: what was delivered can be invoiced, whatever happened to the other deliveries', () => {
  const order = (db: DatabaseSync) =>
    createSalesOrderTx(db, owner, { partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 10, unitPriceRial: 900 }] });
  const ship = (db: DatabaseSync, salesOrderId: string, qty: number) =>
    dispatchDeliveryOrderTx(db, owner, { salesOrderId, lines: [{ productId: 'prd_a', qty }] }).id;
  const deliver = (db: DatabaseSync, deliveryId: string) => updateDeliveryStatusTx(db, owner, { deliveryId, status: 'delivered' });
  const comeBack = (db: DatabaseSync, deliveryId: string) => {
    updateDeliveryStatusTx(db, owner, { deliveryId, status: 'failed', failureReason: 'نبود مشتری' });
    updateDeliveryStatusTx(db, owner, { deliveryId, status: 'returned', failureReason: 'بازگشت به انبار' });
  };
  const seen = (db: DatabaseSync, id: string) => getSalesLogisticsOverview(db, owner).orders.find((o) => o.id === id)!;
  const invoice = (db: DatabaseSync, id: string) =>
    confirmDraftInvoiceTx(db, { actor: owner, invoiceId: createSalesOrderInvoiceDraftTx(db, owner, id).invoice.id }).invoice;

  it('the button comes for an order that was delivered at the second try', () => {
    const db = makeDb();
    const so = order(db);
    comeBack(db, ship(db, so.id, 10));
    expect(seen(db, so.id)).toMatchObject({ invoiceReady: false, toInvoiceQty: 0 });
    deliver(db, ship(db, so.id, 10));
    expect(seen(db, so.id)).toMatchObject({ invoiceReady: true, toInvoiceQty: 10 });
    expect(invoice(db, so.id).grandTotalRial).toBe(9000);
    expect(seen(db, so.id)).toMatchObject({ invoiceReady: false, toInvoiceQty: 0 });
  });

  it('a partly delivered order is invoiced for what arrived, and the rest when it arrives, each unit once', () => {
    const db = makeDb();
    const so = order(db);
    deliver(db, ship(db, so.id, 4));
    comeBack(db, ship(db, so.id, 6));
    expect(seen(db, so.id)).toMatchObject({ status: 'partially_delivered', invoiceReady: true, toInvoiceQty: 4 });
    const first = invoice(db, so.id);
    expect(first).toMatchObject({ grandTotalRial: 3600, cogsTotalRial: 2000, lines: [{ qty: 4 }] });
    expect(() => createSalesOrderInvoiceDraftTx(db, owner, so.id)).toThrow(/قبلاً فاکتور/);

    const onTheRoad = ship(db, so.id, 6);
    expect(seen(db, so.id).invoiceReady).toBe(false);
    deliver(db, onTheRoad);
    const second = invoice(db, so.id);
    expect(second).toMatchObject({ grandTotalRial: 5400, cogsTotalRial: 3000, lines: [{ qty: 6 }] });
    expect(seen(db, so.id)).toMatchObject({ status: 'delivered', invoiceReady: false, invoiceNumber: `${first.number}، ${second.number}` });
  });

  it('a draft holds its deliveries; a later delivery does not change it, and deleting it frees them', () => {
    const db = makeDb();
    const so = order(db);
    deliver(db, ship(db, so.id, 4));
    const draft = createSalesOrderInvoiceDraftTx(db, owner, so.id).invoice;
    deliver(db, ship(db, so.id, 6));
    expect(seen(db, so.id)).toMatchObject({ invoiceReady: true, toInvoiceQty: 6 });
    expect(confirmDraftInvoiceTx(db, { actor: owner, invoiceId: draft.id }).invoice).toMatchObject({ cogsTotalRial: 2000, grandTotalRial: 3600 });
    const rest = createSalesOrderInvoiceDraftTx(db, owner, so.id).invoice;
    discardDraftInvoiceTx(db, owner, rest.id);
    expect(seen(db, so.id).toInvoiceQty).toBe(6);
  });

  it('nothing delivered, nothing to invoice', () => {
    const db = makeDb();
    const so = order(db);
    ship(db, so.id, 4);
    expect(() => createSalesOrderInvoiceDraftTx(db, owner, so.id)).toThrow(/تحویل/);
  });

  it('the stock account says what is delivered and not invoiced, delivery by delivery', () => {
    const db = makeDb();
    const so = order(db);
    deliver(db, ship(db, so.id, 4));
    invoice(db, so.id);
    deliver(db, ship(db, so.id, 6));
    const waiting = (db.prepare("SELECT lines_json FROM journal_entries WHERE business_id = 'biz_test'").all() as Array<{ lines_json: string }>)
      .flatMap((r) => JSON.parse(r.lines_json) as Array<{ accountCode: string; debitRial: number; creditRial: number }>)
      .filter((l) => l.accountCode === '1210')
      .reduce((sum, l) => sum + l.debitRial - l.creditRial, 0);
    // The first four went to the cost of the sale with their invoice; six wait for theirs.
    expect(waiting).toBe(3000);
    expect(computeInventoryLedgerPosition(db, 'biz_test').pendingDeliveriesRial).toBe(0);
  });

  it('orders invoiced before deliveries were linked are not offered again', () => {
    const db = makeDb();
    const so = order(db);
    deliver(db, ship(db, so.id, 10));
    invoice(db, so.id);
    db.exec("UPDATE delivery_orders SET invoice_id = NULL; DELETE FROM schema_migrations WHERE name = '057_delivery_invoice_link'");
    runMigrations(db);
    expect(seen(db, so.id)).toMatchObject({ invoiceReady: false, toInvoiceQty: 0 });
  });
});

describe('SAL-41: goods held for an order are not sold to somebody else', () => {
  const sell = (db: DatabaseSync, qty: number, confirmNow = true) =>
    createInvoiceTx(db, {
      actor: owner, type: 'sale', partyId: 'pty_other', confirmNow,
      lines: [{ productId: 'prd_a', description: 'کالا', qty, unit: 'عدد', unitPriceRial: 1000 }],
    }).invoice;
  const refusal = (run: () => unknown) => {
    try { run(); } catch (e) { if (e instanceof HttpServiceError) return e; throw e; }
    throw new Error('was accepted');
  };

  it('a direct sale takes only what no order holds, and says which order holds the rest', () => {
    const db = makeDb();
    const so = createSalesOrderTx(db, owner, { partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 45 }] });
    reserveSalesOrderInventoryTx(db, owner, so.id);

    const error = refusal(() => sell(db, 6));
    expect([error.statusCode, error.details?.availableQty]).toEqual([409, 5]);
    expect(error.message).toContain(so.number);
    const draft = sell(db, 6, false);
    expect(refusal(() => confirmDraftInvoiceTx(db, { actor: owner, invoiceId: draft.id })).statusCode).toBe(409);

    expect(sell(db, 5).status).toBe('confirmed');
    dispatchDeliveryOrderTx(db, owner, { salesOrderId: so.id, lines: [{ productId: 'prd_a', qty: 45 }] });
  });

  it('what was sent or let go is not held any more', () => {
    const db = makeDb();
    const so = createSalesOrderTx(db, owner, { partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 40 }] });
    reserveSalesOrderInventoryTx(db, owner, so.id);
    dispatchDeliveryOrderTx(db, owner, { salesOrderId: so.id, lines: [{ productId: 'prd_a', qty: 30 }] });
    expect(refusal(() => sell(db, 11)).details?.availableQty).toBe(10);
    expect(sell(db, 10).status).toBe('confirmed');

    const other = makeDb();
    const cancelled = createSalesOrderTx(other, owner, { partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 50 }] });
    reserveSalesOrderInventoryTx(other, owner, cancelled.id);
    cancelSalesOrderTx(other, owner, cancelled.id);
    expect(sell(other, 50).status).toBe('confirmed');
  });
});
