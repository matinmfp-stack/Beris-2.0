import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { computeFourBucketStock } from '../../../src/engine/inventory.ts';
import type { ProductBatch } from '../../../src/engine/types.ts';
import { makeTeamDb } from '../../__tests__/helpers/teamFixture.ts';
import { createInvoiceTx } from '../invoiceLifecycleService.ts';
import { postGoodsReceiptTx, createPurchaseOrderTx } from '../procurementService.ts';
import { createSalesOrderTx, reserveSalesOrderInventoryTx } from '../salesLogisticsService.ts';
import { listStockClaims } from '../stockClaimsService.ts';

const owner = { userId: 'usr_owner', businessId: 'biz_team', name: 'مدیر', role: 'owner' as const };
let db: DatabaseSync;
const stock = () => Number((db.prepare("SELECT stock_qty FROM products WHERE id = 'prd_x'").get() as { stock_qty: number }).stock_qty);
const supplierId = () => String((db.prepare("SELECT id FROM parties WHERE type = 'supplier'").get() as { id: string }).id);

beforeEach(() => {
  db = makeTeamDb();
  db.prepare(
    `INSERT INTO stock_valuation_layers (id, business_id, product_id, warehouse_id, source_type, source_id, unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at)
     VALUES ('open', ?, 'prd_x', 'wh_a', 'opening', 'prd_x', 700000, 1000, 1000, '2026-01-01', '2026-01-01')`
  ).run(owner.businessId);
});

describe('STK-10: one source for what of the stock is spoken for', () => {
  it('goods held for an order are reserved; a draft invoice holds nothing', () => {
    const line = { productId: 'prd_x', qty: 2 };
    createInvoiceTx(db, { actor: owner, type: 'sale', partyId: 'pty_mine', confirmNow: false, lines: [{ ...line, description: 'کالا', unit: 'عدد', unitPriceRial: 1000 }] });
    expect(listStockClaims(db, owner.businessId)).toEqual([]);
    const order = createSalesOrderTx(db, owner, { partyId: 'pty_mine', warehouseId: 'wh_a', lines: [line] });
    reserveSalesOrderInventoryTx(db, owner, order.id);
    expect(listStockClaims(db, owner.businessId)).toEqual([{ productId: 'prd_x', warehouseId: 'wh_a', reservedQty: 2, quarantinedQty: 0, onTheWayQty: 0 }]);
  });

  it('an open purchase order is on the way until its goods are here, and goods under inspection are in quarantine', () => {
    const po = createPurchaseOrderTx(db, owner, { supplierId: supplierId(), warehouseId: 'wh_a', lines: [{ productId: 'prd_x', qty: 10, unitPriceRial: 500 }] });
    expect(listStockClaims(db, owner.businessId)).toMatchObject([{ onTheWayQty: 10, quarantinedQty: 0 }]);
    const before = stock();
    postGoodsReceiptTx(db, owner, {
      poId: po.id, supplierId: supplierId(), warehouseId: 'wh_a', lines: [{ productId: 'prd_x', acceptedQty: 4, quarantinedQty: 3, damagedQty: 0 }],
    });
    expect(stock()).toBe(before + 4);
    expect(listStockClaims(db, owner.businessId)).toMatchObject([{ onTheWayQty: 3, quarantinedQty: 3 }]);
  });
});

describe('STK-10: what can be sold', () => {
  const product = { id: 'p', name: 'کالا', unit: 'عدد', stockQty: 30, minStockThreshold: 5 } as never;
  const batch = (over: Partial<ProductBatch>) => ({ id: 'b', productId: 'p', warehouseId: 'w', qtyOnHand: 7, recallStatus: 'active', expiryDateIso: '2030-01-01', ...over }) as ProductBatch;
  const row = (batches: ProductBatch[], claims = [] as Parameters<typeof computeFourBucketStock>[2]) => computeFourBucketStock([product], batches, claims, '2027-01-01').rows[0];

  it('leaves out recalled and expired lots, and what an order holds', () => {
    expect(row([batch({})]).availableToSellQty).toBe(30);
    expect(row([batch({ expiryDateIso: '2026-12-31' })])).toMatchObject({ unsellableQty: 7, availableToSellQty: 23 });
    expect(row([batch({ recallStatus: 'recalled' })])).toMatchObject({ unsellableQty: 7, availableToSellQty: 23 });
    expect(row([], [{ productId: 'p', warehouseId: 'w', reservedQty: 6, quarantinedQty: 0, onTheWayQty: 0 }])).toMatchObject({ reservedQty: 6, availableToSellQty: 24 });
  });

  it('goods waiting for inspection never were in stock, so they are shown and not taken off twice', () => {
    expect(row([], [{ productId: 'p', warehouseId: 'w', reservedQty: 0, quarantinedQty: 4, onTheWayQty: 9 }])).toMatchObject({
      onHandQty: 30, quarantinedQty: 4, inTransitQty: 9, availableToSellQty: 30,
    });
  });
});
