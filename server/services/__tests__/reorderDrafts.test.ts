import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeTeamDb } from '../../__tests__/helpers/teamFixture.ts';
import { createReorderDraftsTx } from '../reorderDraftService.ts';

const owner = { userId: 'usr_owner', businessId: 'biz_team', name: 'مدیر', role: 'owner' as const };
let db: DatabaseSync;

const supplier = (id: string) =>
  db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at) VALUES (?, ?, ?, 'supplier', '', '', 0, '2026-01-01')`).run(id, owner.businessId, `فروشندهٔ ${id}`);
const goods = (id: string, stock: number, over: { min?: number; cost?: number; kind?: string } = {}) =>
  db.prepare(
    `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches, kind)
     VALUES (?, ?, ?, ?, 'عدد', 9000, ?, ?, ?, 0, ?)`
  ).run(id, owner.businessId, id, `کالای ${id}`, over.cost ?? 500, stock, over.min ?? 10, over.kind ?? 'goods');
const link = (productId: string, supplierId: string, price: number, minOrder = 1, primary = 0) =>
  db.prepare(
    `INSERT INTO product_suppliers (id, business_id, product_id, supplier_id, supplier_name, last_quoted_price_rial, min_order_qty, is_primary, last_quoted_date_iso, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-12-01', '2026-12-01')`
  ).run(`l_${productId}_${supplierId}`, owner.businessId, productId, supplierId, supplierId, price, minOrder, primary);
const draftsOf = (result: ReturnType<typeof createReorderDraftsTx>) =>
  result.drafts.map((d) => ({ supplier: d.partyId, lines: d.lines.map((l) => [l.productId, l.qty, l.unitPriceRial]) })).sort((a, b) => a.supplier.localeCompare(b.supplier));

beforeEach(() => {
  db = makeTeamDb();
  db.exec("UPDATE products SET stock_qty = 1000");
  supplier('s1');
  supplier('s2');
});

describe('STK-16: purchase drafts for goods that run low', () => {
  it('one draft for each supplier, at their price and not below their least quantity', () => {
    goods('a', 4);
    goods('b', 9);
    goods('enough', 50);
    link('a', 's1', 700, 1, 0);
    link('a', 's2', 650, 30, 1);
    link('b', 's1', 800);
    expect(draftsOf(createReorderDraftsTx(db, owner))).toEqual([
      { supplier: 's1', lines: [['b', 11, 800]] },
      { supplier: 's2', lines: [['a', 30, 650]] },
    ]);
  });

  it('goods without a supplier are named, never ordered from somebody else', () => {
    goods('a', 4);
    const result = createReorderDraftsTx(db, owner);
    expect(result.drafts).toEqual([]);
    expect(result.withoutSupplier.map((p) => p.id)).toEqual(['a']);
  });

  it('without a named supplier it goes to the last one who sold it, at the last price', () => {
    goods('a', 4);
    db.prepare(
      `INSERT INTO invoices (id, business_id, number, type, status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at, doc_kind)
       VALUES ('i', ?, 'P-1', 'purchase', 'confirmed', 's2', 's2', '2026-11-01', '2026-11-01', ?, 'u', '2026-11-01', 'invoice')`
    ).run(owner.businessId, JSON.stringify({ lines: [{ productId: 'a', qty: 5, unitPriceRial: 610 }] }));
    expect(draftsOf(createReorderDraftsTx(db, owner))).toEqual([{ supplier: 's2', lines: [['a', 16, 610]] }]);
  });

  it('a price nobody knows stays zero and does not become the cost of the goods', () => {
    goods('a', 4, { cost: 500 });
    link('a', 's1', 0);
    expect(draftsOf(createReorderDraftsTx(db, owner))).toEqual([{ supplier: 's1', lines: [['a', 16, 0]] }]);
  });

  it('what is already on order is not ordered again, so a second press makes nothing', () => {
    goods('a', 4);
    link('a', 's1', 700);
    expect(createReorderDraftsTx(db, owner).drafts).toHaveLength(1);
    const again = createReorderDraftsTx(db, owner);
    expect(again.drafts).toEqual([]);
    expect(again.alreadyOrdered.map((p) => p.id)).toEqual(['a']);
  });

  it('counts a purchase order less what has arrived of it', () => {
    goods('a', 4);
    link('a', 's1', 700);
    db.prepare(
      `INSERT INTO purchase_orders (id, business_id, number, supplier_id, supplier_name, warehouse_id, status, lines_json, created_by_user_id, created_at_iso, updated_at_iso)
       VALUES ('po', ?, 'PO-1', 's1', 's1', 'wh', 'partially_received', ?, 'u', '2026-12-01', '2026-12-01')`
    ).run(owner.businessId, JSON.stringify([{ productId: 'a', qty: 10, unitPriceRial: 700 }]));
    db.prepare(
      `INSERT INTO goods_receipt_notes (id, business_id, number, po_id, supplier_id, supplier_name, warehouse_id, received_date_iso, lines_json, received_by_user_id, created_at_iso, updated_at_iso)
       VALUES ('g', ?, 'GRN-1', 'po', 's1', 's1', 'wh', '2026-12-02', ?, 'u', '2026-12-02', '2026-12-02')`
    ).run(owner.businessId, JSON.stringify([{ productId: 'a', acceptedQty: 7, quarantinedQty: 0, damagedQty: 0, unitCostRial: 700 }]));
    // 20 wanted, 4 in stock, 3 still to come.
    expect(draftsOf(createReorderDraftsTx(db, owner))).toEqual([{ supplier: 's1', lines: [['a', 13, 700]] }]);
  });

  it('a service never runs low, and somebody who may not prepare an order is refused', () => {
    goods('svc', 0, { kind: 'service' });
    expect(createReorderDraftsTx(db, owner)).toMatchObject({ drafts: [], withoutSupplier: [] });
    goods('a', 4);
    link('a', 's1', 700);
    expect(() => createReorderDraftsTx(db, { ...owner, userId: 'usr_wh', role: 'warehouse' as never })).toThrow();
  });
});
