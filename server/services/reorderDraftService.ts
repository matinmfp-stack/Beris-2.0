import type { DatabaseSync } from 'node:sqlite';
import { isLowStock } from '../../src/engine/inventory.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { InvoiceRecord, Product } from '../../src/engine/types.ts';
import { createInvoiceTx, type LifecycleActor } from './invoiceLifecycleService.ts';
import { goodsOnTheWay, lastPurchasePriceRial } from './procurementService.ts';
import { runInTransaction } from './transaction.ts';

interface NamedProduct {
  id: string;
  name: string;
}

export interface ReorderDraftsResult {
  /** One order draft for each supplier. */
  drafts: InvoiceRecord[];
  /** Low goods nobody is known to sell to us: a person has to choose a supplier first. */
  withoutSupplier: NamedProduct[];
  /** Low goods whose order is already on its way or waiting for a decision. */
  alreadyOrdered: NamedProduct[];
}

/**
 * Purchase order drafts for goods at or below their reorder point. Each goes to the product's own supplier (the main one,
 * else the one it was last bought from), at that supplier's price, and not below the least quantity they sell. What is on
 * the way counts as stock, so pressing twice does not order twice.
 */
export function createReorderDraftsTx(db: DatabaseSync, actor: LifecycleActor): ReorderDraftsResult {
  return runInTransaction(db, () => {
    const onTheWay = new Map<string, number>();
    for (const { productId, qty } of goodsOnTheWay(db, actor.businessId)) onTheWay.set(productId, (onTheWay.get(productId) ?? 0) + qty);
    const result: ReorderDraftsResult = { drafts: [], withoutSupplier: [], alreadyOrdered: [] };
    const linesBySupplier = new Map<string, Parameters<typeof createInvoiceTx>[1]['lines']>();

    for (const row of db.prepare('SELECT * FROM products WHERE business_id = ? ORDER BY name, id').all(actor.businessId) as Array<Record<string, unknown>>) {
      const product = {
        id: String(row.id),
        name: String(row.name),
        kind: row.kind as Product['kind'],
        stockQty: Number(row.stock_qty),
        reorderPoint: row.reorder_point == null ? undefined : Number(row.reorder_point),
        minStockThreshold: Number(row.min_stock_threshold),
      };
      if (!isLowStock(product)) continue;
      const named = { id: product.id, name: product.name };
      const coming = onTheWay.get(product.id) ?? 0;
      if (coming > 0 && !isLowStock({ ...product, stockQty: product.stockQty + coming })) {
        result.alreadyOrdered.push(named);
        continue;
      }
      const supplier = supplierOf(db, actor.businessId, product.id);
      if (!supplier) {
        result.withoutSupplier.push(named);
        continue;
      }
      const wanted = Math.max(1, (product.reorderPoint ?? product.minStockThreshold) * 2 - product.stockQty - coming);
      const lines = linesBySupplier.get(supplier.id) ?? [];
      lines.push({
        productId: product.id,
        description: product.name,
        qty: Math.max(wanted, supplier.minOrderQty),
        unit: String(row.unit),
        unitPriceRial: supplier.priceRial,
      });
      linesBySupplier.set(supplier.id, lines);
    }

    const today = todayIsoDate();
    for (const [partyId, lines] of linesBySupplier) {
      result.drafts.push(
        createInvoiceTx(db, {
          actor,
          type: 'purchase',
          docKind: 'order',
          partyId,
          issueDateIso: today,
          dueDateIso: today,
          lines,
          notes: 'پیش‌نویس سفارش برای کالاهای رو به اتمام',
          confirmNow: false,
        }).invoice
      );
    }
    return result;
  });
}

function supplierOf(db: DatabaseSync, businessId: string, productId: string): { id: string; minOrderQty: number; priceRial: number } | undefined {
  const link = db
    .prepare(
      `SELECT s.supplier_id, s.min_order_qty, s.last_quoted_price_rial FROM product_suppliers s
       JOIN parties p ON p.id = s.supplier_id AND p.business_id = s.business_id
       WHERE s.business_id = ? AND s.product_id = ?
       ORDER BY s.is_primary DESC, s.last_quoted_price_rial = 0, s.last_quoted_price_rial, s.id LIMIT 1`
    )
    .get(businessId, productId) as { supplier_id: string; min_order_qty: number; last_quoted_price_rial: number } | undefined;
  const supplierId =
    link?.supplier_id ??
    (
      db
        .prepare(
          `SELECT i.party_id FROM invoices i, json_each(i.data_json, '$.lines') line
           WHERE i.business_id = ? AND i.type = 'purchase' AND i.status = 'confirmed' AND json_valid(i.data_json)
             AND json_extract(line.value, '$.productId') = ?
           ORDER BY i.issue_date_iso DESC, i.created_at DESC LIMIT 1`
        )
        .get(businessId, productId) as { party_id: string } | undefined
    )?.party_id;
  if (!supplierId) return undefined;
  return {
    id: supplierId,
    minOrderQty: Number(link?.min_order_qty ?? 1),
    // Zero means that the price is not known; the person who approves the order fills it in.
    priceRial: Number(link?.last_quoted_price_rial ?? 0) || (lastPurchasePriceRial(db, businessId, supplierId, productId) ?? 0),
  };
}
