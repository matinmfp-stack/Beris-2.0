// A stock count as it is written: what each row found, what it adds up to, and how it is kept on this device until
// it is posted. Nothing here draws or posts; the screen asks and the answers are tested without a browser.
import { isService } from '../engine/inventory.ts';
import { formatNumberFa, parsePersianInteger } from '../engine/persian.ts';
import type { HeldStockCountRow, Product } from '../engine/types.ts';
import { keyOfRequest } from './invoiceCopies.ts';

/** One counted item: what was typed, when, and the stock on the screen at that moment. */
export interface CountedRow {
  text: string;
  /** Null while the text is not a whole number. */
  qty: number | null;
  countedAt: string;
  systemQty: number;
}

/** The counted rows of one warehouse, by product. A product that is not here was not counted. */
export type CountSheet = Record<string, CountedRow>;

/** A whole, non-negative quantity in Persian or Latin digits; null for anything else, never a guess. */
export function readCount(text: string): number | null {
  const qty = parsePersianInteger(text);
  return qty !== null && qty >= 0 ? qty : null;
}

export type CountTone = 'none' | 'same' | 'short' | 'over' | 'wrong';

/** What a row found, in the words of the person counting. */
export function rowWords(row: CountedRow | undefined, unit: string): { words: string; tone: CountTone } {
  if (!row) return { words: '', tone: 'none' };
  if (row.qty === null) return { words: 'عدد درست نیست', tone: 'wrong' };
  const delta = row.qty - row.systemQty;
  if (delta === 0) return { words: 'درست است', tone: 'same' };
  return delta < 0
    ? { words: `${formatNumberFa(-delta)} ${unit} کم`, tone: 'short' }
    : { words: `${formatNumberFa(delta)} ${unit} بیشتر`, tone: 'over' };
}

export type CountFilter = 'all' | 'left' | 'done' | 'differs';

/** «differs» is everything that needs a look before posting: a difference, or a figure that cannot be read. */
export function inCountFilter(row: CountedRow | undefined, filter: CountFilter): boolean {
  switch (filter) {
    case 'left':
      return !row;
    case 'done':
      return Boolean(row);
    case 'differs':
      return Boolean(row) && (row!.qty === null || row!.qty !== row!.systemQty);
    default:
      return true;
  }
}

/** Goods that can be counted: a service keeps no stock. */
export const countable = <T extends Pick<Product, 'kind'>>(products: readonly T[]): T[] => products.filter((p) => !isService(p));

export interface CountSummary {
  /** Goods that can be counted. */
  total: number;
  counted: number;
  same: number;
  short: number;
  over: number;
  /** Rows whose figure cannot be read: nothing can be posted while there is one. */
  wrong: number;
  /** What the shortages and the extras are worth at cost; zero for a person who is not shown costs. */
  shortRial: number;
  overRial: number;
}

type Counted = Pick<Product, 'id' | 'kind' | 'costPriceRial'>;

export function countSummary(products: readonly Counted[], sheet: CountSheet): CountSummary {
  const sum: CountSummary = { total: 0, counted: 0, same: 0, short: 0, over: 0, wrong: 0, shortRial: 0, overRial: 0 };
  for (const product of countable(products)) {
    sum.total += 1;
    const row = sheet[product.id];
    if (!row) continue;
    sum.counted += 1;
    if (row.qty === null) sum.wrong += 1;
    else if (row.qty === row.systemQty) sum.same += 1;
    else if (row.qty < row.systemQty) {
      sum.short += 1;
      sum.shortRial += (row.systemQty - row.qty) * Math.max(0, product.costPriceRial || 0);
    } else {
      sum.over += 1;
      sum.overRial += (row.qty - row.systemQty) * Math.max(0, product.costPriceRial || 0);
    }
  }
  return sum;
}

export interface CountDifference<T> {
  product: T;
  systemQty: number;
  countedQty: number;
  /** Counted less what the program had: negative for a shortage. */
  delta: number;
}

/** Every row that will change the stock: shortages first, the largest of each kind first. */
export function differencesOf<T extends Pick<Product, 'id' | 'kind'>>(products: readonly T[], sheet: CountSheet): CountDifference<T>[] {
  const list: CountDifference<T>[] = [];
  for (const product of countable(products)) {
    const row = sheet[product.id];
    if (!row || row.qty === null || row.qty === row.systemQty) continue;
    list.push({ product, systemQty: row.systemQty, countedQty: row.qty, delta: row.qty - row.systemQty });
  }
  return list.sort((a, b) => (a.delta < 0 ? 0 : 1) - (b.delta < 0 ? 0 : 1) || Math.abs(b.delta) - Math.abs(a.delta));
}

/** A count in progress, as this device keeps it. */
export interface KeptCount {
  /** Made with the first row; the same until the count is posted or thrown away. */
  id: string;
  startedAt: string;
  notes: string;
  rows: CountSheet;
}

const text = (v: unknown): v is string => typeof v === 'string';

/** What was kept, or `null` for anything that is not a count. A row that cannot be read is left out. Never throws. */
export function parseSheet(stored: string | null): KeptCount | null {
  if (!stored) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(stored);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || !text(v.id) || !v.id || !text(v.startedAt)) return null;
  if (!v.rows || typeof v.rows !== 'object' || Array.isArray(v.rows)) return null;
  const rows: CountSheet = {};
  for (const [productId, raw] of Object.entries(v.rows as Record<string, Record<string, unknown> | null>)) {
    if (!raw || !text(raw.text) || !raw.text.trim() || !text(raw.countedAt) || !Number.isFinite(Date.parse(raw.countedAt))) continue;
    if (typeof raw.systemQty !== 'number' || !Number.isFinite(raw.systemQty)) continue;
    rows[productId] = { text: raw.text, qty: readCount(raw.text), countedAt: raw.countedAt, systemQty: raw.systemQty };
  }
  return { id: v.id, startedAt: v.startedAt, notes: text(v.notes) ? v.notes.slice(0, 200) : '', rows };
}

export interface CountStore {
  read: (warehouseId: string) => KeptCount | null;
  /** `false` when this browser kept nothing. An emptied count is forgotten. */
  write: (warehouseId: string, count: { rows: CountSheet; notes: string }) => boolean;
  clear: (warehouseId: string) => void;
}

const PREFIX = 'beris.stock_count.';

/** The counts one person has in progress in one business, a count for each warehouse. `null` when the app does not know who is counting. */
export function countStore(scope: { businessId?: string; userId?: string } | null | undefined, storage?: Storage): CountStore | null {
  if (!scope?.businessId || !scope.userId) return null;
  const prefix = `${PREFIX}${scope.businessId}.${scope.userId}.`;
  const box = (): Storage | null => {
    try {
      return storage ?? localStorage;
    } catch {
      return null;
    }
  };
  const keyOf = (warehouseId: string) => prefix + (warehouseId || '-');
  const read = (warehouseId: string): KeptCount | null => {
    try {
      const kept = parseSheet(box()?.getItem(keyOf(warehouseId)) ?? null);
      return kept && Object.keys(kept.rows).length > 0 ? kept : null;
    } catch {
      return null;
    }
  };
  const clear = (warehouseId: string) => {
    try {
      box()?.removeItem(keyOf(warehouseId));
    } catch {
      // nothing was kept, so there is nothing to forget
    }
  };
  return {
    read,
    clear,
    write(warehouseId, count) {
      if (Object.keys(count.rows).length === 0) {
        clear(warehouseId);
        return true;
      }
      try {
        const store = box();
        if (!store) return false;
        const before = read(warehouseId);
        const rows: Record<string, Pick<CountedRow, 'text' | 'countedAt' | 'systemQty'>> = {};
        for (const [productId, row] of Object.entries(count.rows)) rows[productId] = { text: row.text, countedAt: row.countedAt, systemQty: row.systemQty };
        const kept = {
          id: before?.id ?? `cnt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
          startedAt: before?.startedAt ?? new Date().toISOString(),
          notes: count.notes.slice(0, 200),
          rows,
        };
        store.setItem(keyOf(warehouseId), JSON.stringify(kept));
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * The key one posting of a count carries. The same count with the same rows has the same key even after the page was
 * closed and opened again, so a posting whose answer was lost does not correct the stock a second time.
 */
export const countKey = (countId: string, body: unknown): string => keyOfRequest(countId, body);

/** The rows of a count that waited for an approval, as rows of the desk again: each keeps the moment it was counted. */
export function sheetFromHeld(rows: readonly HeldStockCountRow[]): CountSheet {
  const sheet: CountSheet = {};
  for (const row of rows) {
    sheet[row.productId] = { text: formatNumberFa(row.countedQty), qty: row.countedQty, countedAt: row.countedAt, systemQty: row.bookQty };
  }
  return sheet;
}

export interface HeldDifference {
  productId: string;
  name: string;
  bookQty: number;
  countedQty: number;
  words: string;
  short: boolean;
}

/**
 * What a count that waits adds up to, for the one who decides it: shortages first, the largest first.
 * It is valued only with the costs it is given, so one who does not see what goods cost is told no value.
 */
export function heldSummary(
  rows: readonly HeldStockCountRow[],
  costOf?: (productId: string) => number | undefined
): { counted: number; same: number; short: number; over: number; shortRial: number; overRial: number; differences: HeldDifference[] } {
  const sum = { counted: rows.length, same: 0, short: 0, over: 0, shortRial: 0, overRial: 0 };
  const differing: Array<HeldDifference & { delta: number }> = [];
  for (const row of rows) {
    const delta = row.countedQty - row.bookQty;
    if (delta === 0) {
      sum.same += 1;
      continue;
    }
    const value = Math.abs(delta) * (costOf?.(row.productId) ?? 0);
    if (delta < 0) {
      sum.short += 1;
      sum.shortRial += value;
    } else {
      sum.over += 1;
      sum.overRial += value;
    }
    const words = rowWords({ text: '', qty: row.countedQty, countedAt: row.countedAt, systemQty: row.bookQty }, row.unit).words;
    differing.push({ productId: row.productId, name: row.name, bookQty: row.bookQty, countedQty: row.countedQty, words, short: delta < 0, delta });
  }
  differing.sort((a, b) => Number(b.short) - Number(a.short) || Math.abs(b.delta) - Math.abs(a.delta));
  return { ...sum, differences: differing.map(({ delta: _delta, ...rest }) => rest) };
}
