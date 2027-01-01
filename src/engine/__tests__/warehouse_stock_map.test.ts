import { describe, expect, it } from 'vitest';
import { computeWarehouseStockMap } from '../inventory.ts';
import type { Product, Warehouse } from '../types.ts';

const product = (id: string, stockQty: number) => ({ id, stockQty }) as Product;
const warehouses = [{ id: 'other' }, { id: 'main', isDefault: true }] as Warehouse[];

describe('stock per warehouse', () => {
  it('shows what the server worked out, and zero where it named nothing', () => {
    const map = computeWarehouseStockMap([product('p', 40), product('q', 5)], warehouses, [
      { productId: 'p', warehouseId: 'main', qty: 32 },
      { productId: 'p', warehouseId: 'other', qty: 8 },
    ]);
    expect(map).toEqual({ p: { main: 32, other: 8 }, q: { main: 0, other: 0 } });
  });

  it('puts the catalogue quantity in the only warehouse of the business', () => {
    expect(computeWarehouseStockMap([product('p', 40)], [warehouses[1]], undefined)).toEqual({ p: { main: 40 } });
  });

  it('shows a viewer of one of two warehouses that warehouse only', () => {
    const map = computeWarehouseStockMap([product('p', 40)], [warehouses[1]], [{ productId: 'p', warehouseId: 'main', qty: 10 }]);
    expect(map).toEqual({ p: { main: 10 } });
  });
});
