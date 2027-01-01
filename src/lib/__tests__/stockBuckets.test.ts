import { expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { stockBuckets } from '../stockBuckets.ts';

it('STK-10: a keeper of one warehouse is told what is in that warehouse, not in the whole business', () => {
  const workspace = {
    products: [{ id: 'p', name: 'کالا', unit: 'عدد', stockQty: 30, minStockThreshold: 0 }],
    batches: [],
    warehouseStock: [{ productId: 'p', warehouseId: 'a', qty: 10 }, { productId: 'p', warehouseId: 'b', qty: 20 }],
    stockClaims: [{ productId: 'p', warehouseId: 'a', reservedQty: 4, quarantinedQty: 0, onTheWayQty: 5 }, { productId: 'p', warehouseId: null, reservedQty: 0, quarantinedQty: 0, onTheWayQty: 7 }],
  } as unknown as WorkspaceSnapshot;
  expect(stockBuckets(workspace, '2027-01-01').rows[0]).toMatchObject({ onHandQty: 30, reservedQty: 4, inTransitQty: 12, availableToSellQty: 26 });
  expect(stockBuckets(workspace, '2027-01-01', 'a').rows[0]).toMatchObject({ onHandQty: 10, reservedQty: 4, inTransitQty: 5, availableToSellQty: 6 });
  expect(stockBuckets(workspace, '2027-01-01', 'b').rows[0]).toMatchObject({ onHandQty: 20, reservedQty: 0, availableToSellQty: 20 });
});
