import { normalizePersianText } from './persian.ts';
import type { InvoiceRecord, InvoiceType, Party, PricingTier, Product, StockClaimRow, WarehouseStockRow } from './types.ts';

/** Where the price in a row came from. The person sees it, so a price nobody typed is never a mystery. */
export type PriceSource = 'card' | 'wholesale' | 'institutional' | 'vip' | 'last_cost' | 'none';

const TIER_PRICE: Record<Exclude<PricingTier, 'standard'>, 'wholesalePriceRial' | 'institutionalPriceRial' | 'vipPriceRial'> = {
  wholesale: 'wholesalePriceRial',
  institutional: 'institutionalPriceRial',
  vip: 'vipPriceRial',
};

/**
 * The price a row starts with. A sale takes the price the product has for the tier of this customer, and the card price
 * when it has none; a purchase takes the last cost. Nothing known is an empty field: a zero is only ever typed.
 */
export function priceFor(
  product: Pick<Product, 'unitPriceRial' | 'costPriceRial' | 'wholesalePriceRial' | 'institutionalPriceRial' | 'vipPriceRial'>,
  party: Pick<Party, 'pricingTier'> | undefined,
  type: InvoiceType
): { rial: number | null; source: PriceSource } {
  if (type === 'purchase_return') return { rial: null, source: 'none' };
  if (type === 'purchase') return product.costPriceRial > 0 ? { rial: product.costPriceRial, source: 'last_cost' } : { rial: null, source: 'none' };
  const tier = party?.pricingTier;
  if (tier && tier !== 'standard') {
    const rial = product[TIER_PRICE[tier]];
    if (rial && rial > 0) return { rial, source: tier };
  }
  return product.unitPriceRial > 0 ? { rial: product.unitPriceRial, source: 'card' } : { rial: null, source: 'none' };
}

export interface GoodsIndexEntry {
  product: Product;
  name: string;
  text: string;
  codes: string[];
}

/** Built once for a list of goods; searching it is then quick enough to run on every key. */
export function goodsIndex(products: readonly Product[]): GoodsIndexEntry[] {
  return products.map((product) => {
    const name = normalizePersianText(product.name);
    const codes = [product.sku, product.barcode].filter(Boolean).map((code) => normalizePersianText(String(code)));
    return { product, name, codes, text: `${name} ${codes.join(' ')} ${normalizePersianText(`${product.brand ?? ''} ${product.category ?? ''}`)}` };
  });
}

/** Every word typed has to be somewhere in the goods. A code or barcode typed whole comes first, then names that begin with the text. */
export function searchGoods(index: readonly GoodsIndexEntry[], typed: string, limit = 8): Product[] {
  const query = normalizePersianText(typed);
  const words = query.split(' ').filter(Boolean);
  if (!words.length) return [];
  const rank = (entry: GoodsIndexEntry) => (entry.codes.includes(query) ? 0 : entry.name.startsWith(query) ? 1 : entry.name.includes(` ${query}`) ? 2 : 3);
  return index
    .filter((entry) => words.every((word) => entry.text.includes(word)))
    .map((entry) => ({ entry, order: rank(entry) }))
    .sort((a, b) => a.order - b.order)
    .slice(0, limit)
    .map(({ entry }) => entry.product);
}

/** What narrows a long answer: the categories it is spread over, or the brands when it is all in one category. */
export interface GoodsGroups {
  by: 'category' | 'brand';
  list: Array<{ name: string; count: number }>;
}

/** As many answers as a person reads without narrowing; past this the count is said and the groups are offered. */
const FEW_GOODS = 8;

/**
 * The answers to a few letters, for a list a person picks from: the first `limit`, how many there are in all, and what
 * would narrow them. The groups are counted before one is chosen, so the others stay on offer; `total` is what is
 * left after the choice and `ofAll` what there was before it.
 */
export function findGoods(
  index: readonly GoodsIndexEntry[],
  typed: string,
  chosen?: { by: GoodsGroups['by']; name: string } | null,
  limit = 30
): { goods: Product[]; total: number; ofAll: number; groups: GoodsGroups | null; chosen: string | null } {
  const all = searchGoods(index, typed, index.length);
  const countBy = (by: GoodsGroups['by']) => {
    const counts = new Map<string, number>();
    for (const product of all) {
      const name = product[by]?.trim();
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  };
  let groups: GoodsGroups | null = null;
  if (all.length > FEW_GOODS) {
    const categories = countBy('category');
    if (categories.length > 1) groups = { by: 'category', list: categories };
    else {
      const brands = countBy('brand');
      if (brands.length > 1) groups = { by: 'brand', list: brands };
    }
  }
  // A group the answers no longer have hides nothing: the text was typed on since it was chosen.
  const keeps = chosen && groups?.by === chosen.by && groups.list.some((group) => group.name === chosen.name) ? chosen : null;
  const kept = keeps ? all.filter((product) => product[keeps.by]?.trim() === keeps.name) : all;
  return { goods: kept.slice(0, limit), total: kept.length, ofAll: all.length, groups, chosen: keeps?.name ?? null };
}

export interface StockPlaces {
  /** In the warehouse the document takes from, and not held for an order or waiting for inspection. */
  free: number;
  /** The other warehouses that have some. */
  elsewhere: Array<{ id: string; name: string; free: number }>;
  /** Ordered from a supplier and not here yet, in any warehouse. */
  onTheWay: number;
  level: 'ok' | 'low' | 'out';
}

/** What can be taken of a product, here and elsewhere. Null for a service, which keeps no stock. */
export function stockPlaces(
  product: Product,
  fromWarehouseId: string,
  warehouses: ReadonlyArray<{ id: string; name: string }>,
  warehouseStock: readonly WarehouseStockRow[] | undefined,
  claims: readonly StockClaimRow[] | undefined
): StockPlaces | null {
  if (product.kind === 'service') return null;
  const mine = (claims ?? []).filter((claim) => claim.productId === product.id);
  const held = (warehouseId: string | null) =>
    mine.filter((claim) => warehouseId === null || claim.warehouseId === warehouseId).reduce((sum, claim) => sum + claim.reservedQty + claim.quarantinedQty, 0);
  const onTheWay = mine.reduce((sum, claim) => sum + claim.onTheWayQty, 0);
  const level = (free: number): StockPlaces['level'] => (free <= 0 ? 'out' : free <= product.minStockThreshold ? 'low' : 'ok');
  if (!fromWarehouseId || !warehouseStock) {
    const free = Math.max(0, product.stockQty - held(null));
    return { free, elsewhere: [], onTheWay, level: level(free) };
  }
  const freeIn = (warehouseId: string) =>
    Math.max(0, (warehouseStock.find((row) => row.productId === product.id && row.warehouseId === warehouseId)?.qty ?? 0) - held(warehouseId));
  const free = freeIn(fromWarehouseId);
  const elsewhere = warehouses
    .filter((warehouse) => warehouse.id !== fromWarehouseId)
    .map((warehouse) => ({ id: warehouse.id, name: warehouse.name, free: freeIn(warehouse.id) }))
    .filter((place) => place.free > 0);
  return { free, elsewhere, onTheWay, level: level(free) };
}

/**
 * What this party took more than once in their latest documents of this kind: most often first, in the quantity of the
 * last time. It only fills rows for a person to look at; nothing is posted from it.
 */
export function usualBasket(invoices: readonly InvoiceRecord[], partyId: string, type: InvoiceType, lookBack = 8): Array<{ productId: string; qty: number }> {
  const theirs = invoices
    .filter((inv) => inv.partyId === partyId && inv.type === type && (inv.docKind ?? 'invoice') === 'invoice' && inv.status === 'confirmed')
    .sort((a, b) => b.issueDateIso.localeCompare(a.issueDateIso))
    .slice(0, lookBack);
  const seen = new Map<string, { times: number; qty: number; first: number }>();
  theirs.forEach((inv, order) => {
    for (const line of inv.lines ?? []) {
      if (!line.productId) continue;
      const was = seen.get(line.productId);
      if (was) was.times += 1;
      else seen.set(line.productId, { times: 1, qty: line.qty, first: order * 1000 + seen.size });
    }
  });
  return [...seen.entries()]
    .filter(([, item]) => item.times > 1)
    .sort((a, b) => b[1].times - a[1].times || a[1].first - b[1].first)
    .map(([productId, item]) => ({ productId, qty: item.qty }));
}

/**
 * The warehouse a document takes from when nobody chose one: the one marked as default, otherwise the oldest. The server
 * decides the same way, so what the form shows as stock is what the document will really take from.
 */
export function defaultWarehouse<T extends { isDefault: boolean; createdAt: string }>(warehouses: readonly T[]): T | undefined {
  return [...warehouses].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))[0];
}

export interface RowProfit {
  /** What one of the goods cost: the average of what is in stock, as the books will charge it. */
  costRial: number;
  /** `null` until the row has both a quantity and a price. */
  profitRial: number | null;
  /** Share of the price that is earned, in whole percent. `null` when there is no price to take a share of. */
  marginPct: number | null;
  belowCost: boolean;
}

/**
 * What a row earns over what its goods cost. `null` when the cost is not known: nobody recorded one, this person is
 * not sent it (the server sends zero), or it is a service. The caller decides who is shown any of it.
 */
export function rowProfit(product: Pick<Product, 'kind' | 'costPriceRial'>, qty: number | null, unitPriceRial: number | null): RowProfit | null {
  if (product.kind === 'service' || !(product.costPriceRial > 0)) return null;
  const costRial = product.costPriceRial;
  if (qty === null || unitPriceRial === null) return { costRial, profitRial: null, marginPct: null, belowCost: false };
  const each = unitPriceRial - costRial;
  return { costRial, profitRial: each * qty, marginPct: unitPriceRial > 0 ? Math.round((each * 100) / unitPriceRial) : null, belowCost: each < 0 };
}

/** What the whole invoice earns after its discount. `null` while a row is unfinished or the cost of one of the goods is not known. */
export function invoiceProfit(
  rows: Array<{ product: Pick<Product, 'kind' | 'costPriceRial'>; qty: number | null; unitPriceRial: number | null }>,
  discountRial: number
): { profitRial: number; marginPct: number | null; belowCost: number } | null {
  if (rows.length === 0) return null;
  let soldRial = 0;
  let profitRial = 0;
  let belowCost = 0;
  for (const row of rows) {
    if (row.qty === null || row.unitPriceRial === null) return null;
    soldRial += row.qty * row.unitPriceRial;
    if (row.product.kind === 'service') {
      profitRial += row.qty * row.unitPriceRial;
      continue;
    }
    const earned = rowProfit(row.product, row.qty, row.unitPriceRial);
    if (!earned || earned.profitRial === null) return null;
    profitRial += earned.profitRial;
    if (earned.belowCost) belowCost += 1;
  }
  const discount = Math.min(soldRial, Math.max(0, discountRial));
  const netRial = soldRial - discount;
  return { profitRial: profitRial - discount, marginPct: netRial > 0 ? Math.round(((profitRial - discount) * 100) / netRial) : null, belowCost };
}
