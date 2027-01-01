import { computeFourBucketStock, type FourBucketStockSummary } from '../engine/inventory.ts';
import type { WorkspaceSnapshot } from '../types/workspace.ts';

/** Where the goods of a workspace stand, in every warehouse the viewer sees or in one of them. */
export function stockBuckets(
  workspace: Pick<WorkspaceSnapshot, 'products' | 'batches' | 'stockClaims' | 'warehouseStock'>,
  asOfIso: string,
  warehouseId = 'all'
): FourBucketStockSummary {
  const here = (row: { warehouseId?: string | null }) => warehouseId === 'all' || row.warehouseId === warehouseId;
  return computeFourBucketStock(
    workspace.products,
    workspace.batches.filter(here),
    (workspace.stockClaims ?? []).filter(here),
    asOfIso,
    workspace.warehouseStock?.filter(here)
  );
}
