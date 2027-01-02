// What the list of goods says about each product, and how it is searched, cut down and laid out.
// Nothing here draws: the screen asks, this answers, and the answers are tested without a browser.
import { isLowStock, isService } from '../engine/inventory.ts';
import { goodsIndex, searchGoods, type GoodsIndexEntry } from '../engine/invoiceDraft.ts';
import { addDaysIso } from '../engine/jalali.ts';
import { formatNumberFa } from '../engine/persian.ts';
import type { InventoryMovement, InvoiceRecord, Product, StockClaimRow, WarehouseStockRow } from '../engine/types.ts';

export type GoodsFilter = 'all' | 'low' | 'out' | 'noprice' | 'nocost';
export type StockTone = 'ok' | 'low' | 'out' | 'none';

/** Shown in place of a group for goods that were given none. */
export const NO_GROUP = 'بدون دسته';
export const groupOf = (product: Pick<Product, 'category'>): string => product.category?.trim() || NO_GROUP;

/** The stock of a product in a few words. A service keeps none. */
export function stockWords(product: Pick<Product, 'kind' | 'stockQty' | 'unit' | 'reorderPoint' | 'minStockThreshold'>): { words: string; tone: StockTone } {
  if (isService(product)) return { words: 'خدمت', tone: 'none' };
  if (product.stockQty <= 0) return { words: 'تمام شده', tone: 'out' };
  return { words: `${formatNumberFa(product.stockQty)} ${product.unit}`, tone: isLowStock(product) ? 'low' : 'ok' };
}

type Filtered = Pick<Product, 'kind' | 'stockQty' | 'reorderPoint' | 'minStockThreshold' | 'unitPriceRial' | 'costPriceRial'>;

/** «low» is everything at its reorder point, goods that are gone included: it is the list of what to order. */
export function inGoodsFilter(product: Filtered, filter: GoodsFilter): boolean {
  switch (filter) {
    case 'low':
      return isLowStock(product);
    case 'out':
      return !isService(product) && product.stockQty <= 0;
    case 'noprice':
      return product.unitPriceRial <= 0;
    case 'nocost':
      return !isService(product) && product.costPriceRial <= 0;
    default:
      return true;
  }
}

export function goodsCounts(products: readonly Filtered[]): Record<Exclude<GoodsFilter, 'all'>, number> {
  const counts = { low: 0, out: 0, noprice: 0, nocost: 0 };
  for (const product of products) {
    for (const filter of ['low', 'out', 'noprice', 'nocost'] as const) if (inGoodsFilter(product, filter)) counts[filter] += 1;
  }
  return counts;
}

const byAlphabet = (a: string, b: string) => a.localeCompare(b, 'fa');
const groupsFirst = (a: string, b: string) => (a === NO_GROUP ? 1 : 0) - (b === NO_GROUP ? 1 : 0) || byAlphabet(a, b);

export function groupsOf(products: ReadonlyArray<Pick<Product, 'category'>>): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const product of products) counts.set(groupOf(product), (counts.get(groupOf(product)) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => groupsFirst(a.name, b.name));
}

/** Goods under their group, for a list nobody has searched: groups and names in the order of the alphabet. */
export function layOutByGroup<T extends Pick<Product, 'category' | 'name'>>(products: readonly T[]): Array<{ name: string; products: T[] }> {
  const groups = new Map<string, T[]>();
  for (const product of products) {
    const list = groups.get(groupOf(product));
    if (list) list.push(product);
    else groups.set(groupOf(product), [product]);
  }
  return [...groups]
    .map(([name, list]) => ({ name, products: [...list].sort((a, b) => byAlphabet(a.name, b.name)) }))
    .sort((a, b) => groupsFirst(a.name, b.name));
}

export const goodsIndexOf = goodsIndex;

/** Everything when nothing is typed; otherwise every product that holds all the words, the best answer first. */
export function findGoods(index: readonly GoodsIndexEntry[], typed: string): Product[] {
  return typed.trim() ? searchGoods(index, typed, index.length) : index.map((entry) => entry.product);
}

export interface StockPlace {
  id: string;
  name: string;
  qty: number;
  /** Kept for a sales order, or waiting to be inspected. */
  held: number;
  free: number;
}

export interface StockWhere {
  places: StockPlace[];
  total: number;
  /** In warehouses this person does not see. */
  elsewhere: number;
  held: number;
  free: number;
  /** Ordered from a supplier and not here yet. */
  onTheWay: number;
}

/**
 * What each warehouse the viewer sees holds of a product. A business with one warehouse keeps all of it there; what a
 * person's own warehouses do not hold of the total is in the others.
 */
export function whereItIs(
  product: Pick<Product, 'id' | 'stockQty'>,
  warehouses: ReadonlyArray<{ id: string; name: string }>,
  warehouseStock: readonly WarehouseStockRow[] | undefined,
  claims: readonly StockClaimRow[] | undefined
): StockWhere {
  const mine = (claims ?? []).filter((claim) => claim.productId === product.id);
  const heldIn = (warehouseId: string) =>
    mine.filter((claim) => claim.warehouseId === warehouseId).reduce((sum, claim) => sum + claim.reservedQty + claim.quarantinedQty, 0);
  const onlyOne = !warehouseStock && warehouses.length === 1;
  const places = warehouses.map((warehouse) => {
    const qty = onlyOne ? product.stockQty : (warehouseStock?.find((row) => row.productId === product.id && row.warehouseId === warehouse.id)?.qty ?? 0);
    const held = heldIn(warehouse.id);
    return { id: warehouse.id, name: warehouse.name, qty, held, free: Math.max(0, qty - held) };
  });
  const total = Math.max(0, product.stockQty);
  const seen = places.reduce((sum, place) => sum + place.qty, 0);
  const held = mine.reduce((sum, claim) => sum + claim.reservedQty + claim.quarantinedQty, 0);
  return {
    places,
    total,
    elsewhere: warehouseStock ? Math.max(0, total - seen) : 0,
    held,
    free: Math.max(0, total - held),
    onTheWay: mine.reduce((sum, claim) => sum + claim.onTheWayQty, 0),
  };
}

export interface LastPurchase {
  dateIso: string;
  partyName: string;
  unitPriceRial: number;
  qty: number;
  unit: string;
  number: string;
}

/** The latest posted purchase that brought this product in. */
export function lastPurchaseOf(productId: string, invoices: readonly InvoiceRecord[]): LastPurchase | null {
  let best: InvoiceRecord | null = null;
  for (const inv of invoices) {
    if (inv.type !== 'purchase' || inv.status !== 'confirmed' || !inv.lines.some((line) => line.productId === productId)) continue;
    if (!best || inv.issueDateIso > best.issueDateIso) best = inv;
  }
  const line = best?.lines.find((l) => l.productId === productId);
  if (!best || !line) return null;
  return { dateIso: best.issueDateIso, partyName: best.partyName, unitPriceRial: line.unitPriceRial, qty: line.qty, unit: line.unit, number: best.number };
}

/** Units sold in posted invoices of the last days, less what came back in that time. */
export function soldLately(productId: string, invoices: readonly InvoiceRecord[], todayIso: string, days = 30): number {
  const since = addDaysIso(todayIso, -days);
  let sold = 0;
  for (const inv of invoices) {
    if (inv.status !== 'confirmed' || inv.issueDateIso <= since || inv.issueDateIso > todayIso) continue;
    const sign = inv.type === 'sale' ? 1 : inv.type === 'sale_return' ? -1 : 0;
    if (!sign) continue;
    for (const line of inv.lines) if (line.productId === productId) sold += sign * line.qty;
  }
  return Math.max(0, sold);
}

/** How many days the stock lasts if it keeps selling as it did. Nothing to say without stock or without sales. */
export function daysOfStockLeft(stockQty: number, soldInDays: number, days = 30): number | null {
  if (stockQty <= 0 || soldInDays <= 0) return null;
  return Math.floor((stockQty * days) / soldInDays);
}

/** The sentence for `daysOfStockLeft`: the days when that is a useful number, never years counted out in days. */
export function stockLastsWords(days: number | null): string | null {
  if (days === null) return null;
  if (days > 365) return 'با همین فروش، موجودی بیش از یک سال می‌ماند.';
  if (days < 1) return 'با همین فروش، موجودی کمتر از یک روز می‌ماند.';
  return `با همین فروش، موجودی حدود ${formatNumberFa(days)} روز دیگر می‌ماند.`;
}

const MOVEMENT_WORDS: Record<InventoryMovement['movementType'], string> = {
  purchase_receipt: 'خرید',
  sale_deduction: 'فروش',
  transfer_in: 'رسیده از انبار دیگر',
  transfer_out: 'فرستاده به انبار دیگر',
  reservation: 'کنار گذاشته برای سفارش',
  release: 'آزاد شده از سفارش',
  return: 'برگشتی',
  damage: 'ضایعات',
  adjustment: 'اصلاح دستی',
  stocktake: 'انبارگردانی',
};

/** What a stock movement is called on the screen: never its code. */
export function movementWords(movement: Pick<InventoryMovement, 'movementType' | 'referenceType'>): string {
  if (movement.referenceType === 'opening') return 'موجودی اولیه';
  return MOVEMENT_WORDS[movement.movementType] ?? 'گردش انبار';
}
