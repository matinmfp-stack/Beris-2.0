import type { DatabaseSync } from 'node:sqlite';
import type { StockClaimRow } from '../../src/engine/types.ts';
import { goodsOnTheWay } from './procurementService.ts';

/**
 * Who has a claim on the goods, by product and warehouse: what orders hold (the same rows a sale is checked against),
 * what waits for inspection, and what suppliers still have to bring. Products nobody claims are left out.
 */
export function listStockClaims(db: DatabaseSync, businessId: string): StockClaimRow[] {
  const rows = new Map<string, StockClaimRow>();
  const claim = (productId: string, warehouseId: string | null): StockClaimRow => {
    const key = `${productId}:${warehouseId ?? ''}`;
    const row = rows.get(key) ?? { productId, warehouseId, reservedQty: 0, quarantinedQty: 0, onTheWayQty: 0 };
    rows.set(key, row);
    return row;
  };
  type Sum = { product_id: string; warehouse_id: string; qty: number };
  for (const r of db
    .prepare(
      `SELECT product_id, warehouse_id, SUM(reserved_qty - released_qty) AS qty FROM inventory_reservations
       WHERE business_id = ? AND status = 'active' AND reserved_qty > released_qty GROUP BY product_id, warehouse_id`
    )
    .all(businessId) as unknown as Sum[]) {
    claim(r.product_id, r.warehouse_id).reservedQty += Number(r.qty);
  }
  for (const r of db
    .prepare(
      `SELECT product_id, warehouse_id, SUM(quarantined_qty) AS qty FROM quality_inspections
       WHERE business_id = ? AND status = 'pending' AND quarantined_qty > 0 GROUP BY product_id, warehouse_id`
    )
    .all(businessId) as unknown as Sum[]) {
    claim(r.product_id, r.warehouse_id).quarantinedQty += Number(r.qty);
  }
  for (const r of goodsOnTheWay(db, businessId)) claim(r.productId, r.warehouseId).onTheWayQty += r.qty;
  return [...rows.values()].sort((a, b) => a.productId.localeCompare(b.productId) || (a.warehouseId ?? '').localeCompare(b.warehouseId ?? ''));
}
