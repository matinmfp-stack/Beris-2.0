import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { addMember, BIZ, DAY, makeTeamDb, NOW, saleParams, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { createInvoiceTx } from '../invoiceLifecycleService.ts';
import { upsertUserPolicyTx } from '../osOperationsService.ts';
import { createPurchaseOrderTx, getProcurementOverview } from '../procurementService.ts';
import { createSalesOrderTx, dispatchDeliveryOrderTx, getSalesLogisticsOverview } from '../salesLogisticsService.ts';
import { getSettlementOverview } from '../settlementService.ts';
import { resetUserPasswordTx } from '../userManagementService.ts';

let db: DatabaseSync;
let owner: TeamActor;
let accountant: TeamActor;
let seller: TeamActor;
beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  accountant = addMember(db, { id: 'u_acc', role: 'accountant' });
  seller = addMember(db, { id: 'u_sales', role: 'sales' });
});

describe('each person works with their own part of the business', () => {
  it('lists receipts and open invoices of the person’s own customers, before the limit is applied', () => {
    for (const partyId of ['pty_mine', 'pty_other']) createInvoiceTx(db, saleParams(owner, 1, true, partyId));
    const pay = db.prepare(
      `INSERT INTO settlement_payments (id, business_id, direction, party_id, party_name, date_iso, method, total_amount_rial, allocated_amount_rial,
        unallocated_amount_rial, created_by_user_id, created_at_iso, updated_at_iso)
       VALUES (?, ?, ?, ?, 'x', ?, 'cash', 1000, 0, 1000, 'u_owner', ?, '')`
    );
    pay.run('pay_mine', BIZ, 'receive', 'pty_mine', DAY, '2026-01-01T00:00:00.000Z');
    for (let i = 0; i < 110; i++) pay.run(`pay_other_${i}`, BIZ, i % 2 ? 'receive' : 'pay', i % 2 ? 'pty_other' : 'pty_sup', DAY, NOW);

    const own = getSettlementOverview(db, seller);
    expect(own.payments.map((p) => p.id)).toEqual(['pay_mine']);
    expect(own.openInvoices.map((i) => i.partyId)).toEqual(['pty_mine']);
    expect(getSettlementOverview(db, accountant).payments).toHaveLength(100);
    expect(getSettlementOverview(db, accountant).openInvoices.map((i) => i.partyId).sort()).toEqual(['pty_mine', 'pty_other']);
  });

  it('prepares sale documents only for the person’s own customers, as orders already do', () => {
    expect(statusOf(() => createInvoiceTx(db, saleParams(seller, 1, false, 'pty_mine')))).toBe('ok');
    expect(statusOf(() => createInvoiceTx(db, saleParams(seller, 1, false, 'pty_other')))).toBe(403);
    expect(statusOf(() => createInvoiceTx(db, saleParams(seller, 1, false, 'pty_sup')))).toBe(403);
    expect(statusOf(() => createInvoiceTx(db, saleParams(accountant, 1, false, 'pty_other')))).toBe('ok');
  });

  it('shows purchase orders and receipts of the person’s own warehouses', () => {
    const keeper = addMember(db, { id: 'u_keeper', role: 'warehouse', warehouses: ['wh_b'] });
    const order = db.prepare(
      `INSERT INTO purchase_orders (id, business_id, number, supplier_id, supplier_name, warehouse_id, status, lines_json, total_amount_rial, created_by_user_id, created_at_iso, updated_at_iso)
       VALUES (?, ?, ?, 'pty_sup', 'x', ?, 'approved', '[]', 10, 'u_owner', ?, ?)`
    );
    order.run('po_a', BIZ, 'PO-1', 'wh_a', NOW, NOW);
    order.run('po_b', BIZ, 'PO-2', 'wh_b', NOW, NOW);
    expect(getProcurementOverview(db, keeper).orders.map((o) => o.id)).toEqual(['po_b']);
    expect(getProcurementOverview(db, accountant).orders).toHaveLength(2);
  });

  it('counts an order together with what the person ordered from the same supplier that day', () => {
    const buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES ('pty_sup2', ?, 'تأمین‌کننده دو', 'supplier', '', '', 0, ?)`).run(BIZ, NOW);
    const order = (actor: TeamActor, supplierId: string) =>
      statusOf(() => createPurchaseOrderTx(db, actor, { supplierId, warehouseId: 'wh_a', lines: [{ productId: 'prd_x', qty: 40, unitPriceRial: 1_000_000 }] }));
    expect([order(buyer, 'pty_sup'), order(buyer, 'pty_sup'), order(buyer, 'pty_sup2')]).toEqual(['ok', 403, 'ok']);
    expect([order(owner, 'pty_sup'), order(owner, 'pty_sup')]).toEqual(['ok', 'ok']);
  });

  it('leaves the cost of goods out of what a salesperson receives', () => {
    db.prepare(`INSERT INTO stock_valuation_layers (id, business_id, product_id, warehouse_id, source_type, source_id, unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at)
      VALUES ('svl_1', ?, 'prd_x', 'wh_a', 'opening', 'open', 712345, 500, 500, ?, ?)`).run(BIZ, DAY, NOW);
    createInvoiceTx(db, saleParams(owner, 2, true, 'pty_mine'));
    const so = createSalesOrderTx(db, seller, { partyId: 'pty_mine', warehouseId: 'wh_a', lines: [{ productId: 'prd_x', qty: 1 }] });
    const sent = dispatchDeliveryOrderTx(db, seller, { salesOrderId: so.id, lines: [{ productId: 'prd_x', qty: 1 }] });
    const secret = /712345|cogsTotalRial|costAllocations|unitCostRial|stockCostRial/;
    expect(JSON.stringify(sent)).not.toMatch(secret);
    expect(JSON.stringify(getSalesLogisticsOverview(db, seller).deliveries)).not.toMatch(secret);
    expect(JSON.stringify(getSalesLogisticsOverview(db, accountant).deliveries)).toMatch(/712345/);
  });

  it('lets the founding owner be changed only by themselves', () => {
    const second = addMember(db, { id: 'u_second', role: 'admin' });
    expect(statusOf(() => upsertUserPolicyTx(db, second, 'u_owner', { active: false }))).toBe(403);
    expect(statusOf(() => upsertUserPolicyTx(db, second, 'u_owner', { role: 'sales' }))).toBe(403);
    expect(statusOf(() => resetUserPasswordTx(db, second, 'u_owner', 'temporary-1'))).toBe(403);
    expect(statusOf(() => upsertUserPolicyTx(db, owner, 'u_second', { active: false }))).toBe('ok');
    expect(statusOf(() => upsertUserPolicyTx(db, owner, 'u_second', { active: true }))).toBe('ok');
    // Stepping down is the founder's own act; after it the next owner is the first one.
    expect(statusOf(() => upsertUserPolicyTx(db, owner, 'u_owner', { role: 'accountant' }))).toBe('ok');
    expect(statusOf(() => upsertUserPolicyTx(db, second, 'u_owner', { active: false }))).toBe('ok');
  });
});
