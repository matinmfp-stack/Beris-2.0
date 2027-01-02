// The warehouses of a business and a load that goes from one to another: what each warehouse holds, what a load
// adds up to, why it cannot go yet, and how it is kept on this device until it is posted. Nothing here draws or posts.
import { computeWarehouseStockMap, isService } from '../engine/inventory.ts';
import { formatNumberFa, parsePersianInteger, toPersianDigits } from '../engine/persian.ts';
import type { InventoryMovement, Product, Warehouse, WarehouseStockRow } from '../engine/types.ts';
import { findGoods, goodsIndexOf, movementWords } from './goodsList.ts';
import { keyOfRequest } from './invoiceCopies.ts';

export interface WarehouseFacts {
  id: string;
  name: string;
  location: string;
  isDefault: boolean;
  /** Goods with something on the shelf. */
  goods: number;
  units: number;
  /** At what the goods cost; told only to one who sees costs. */
  valueRial: number;
}

/** What each warehouse holds. A figure below zero is not goods on a shelf, so it adds nothing. */
export function warehouseFacts(warehouses: readonly Warehouse[], products: readonly Product[], stock: readonly WarehouseStockRow[] | undefined): WarehouseFacts[] {
  const goods = products.filter((p) => !isService(p));
  const map = computeWarehouseStockMap(goods as Product[], warehouses as Warehouse[], stock);
  return warehouses.map((w) => {
    const facts: WarehouseFacts = { id: w.id, name: w.name, location: w.location ?? '', isDefault: w.isDefault, goods: 0, units: 0, valueRial: 0 };
    for (const p of goods) {
      const qty = map[p.id]?.[w.id] ?? 0;
      if (qty <= 0) continue;
      facts.goods += 1;
      facts.units += qty;
      facts.valueRial += qty * Math.max(0, p.costPriceRial ?? 0);
    }
    return facts;
  });
}

/** One of the goods of a load, with the quantity as it was typed. */
export interface TransferLine {
  productId: string;
  text: string;
}

export interface TransferDraft {
  id: string;
  from: string;
  to: string;
  lines: TransferLine[];
  notes: string;
}

export type LineTone = 'ok' | 'empty' | 'wrong' | 'over';

/** A quantity that can go: a whole number above zero that the source warehouse holds. */
export function lineState(text: string, held: number): { qty: number | null; tone: LineTone } {
  if (!text.trim()) return { qty: null, tone: 'empty' };
  const qty = parsePersianInteger(text);
  if (qty === null || qty <= 0) return { qty: null, tone: 'wrong' };
  return { qty, tone: qty > held ? 'over' : 'ok' };
}

/** What is wrong with a line, in the words of the person; nothing when it can go. */
export function lineWords(tone: LineTone, held: number, unit: string): string {
  if (tone === 'wrong') return 'عدد درست نیست';
  if (tone === 'over') return held > 0 ? `فقط ${formatNumberFa(held)} ${unit} در مبدأ هست` : 'در مبدأ نیست';
  return '';
}

export interface TransferSummary {
  goods: number;
  units: number;
  valueRial: number;
  over: number;
  wrong: number;
  empty: number;
  ready: boolean;
}

/** What a load adds up to. It is valued only with the costs it is given. */
export function transferSummary(draft: TransferDraft, heldOf: (productId: string) => number, costOf?: (productId: string) => number | undefined): TransferSummary {
  const sum: TransferSummary = { goods: draft.lines.length, units: 0, valueRial: 0, over: 0, wrong: 0, empty: 0, ready: false };
  for (const line of draft.lines) {
    const { qty, tone } = lineState(line.text, heldOf(line.productId));
    if (tone === 'empty') sum.empty += 1;
    else if (tone === 'wrong') sum.wrong += 1;
    else if (tone === 'over') sum.over += 1;
    if (qty !== null) {
      sum.units += qty;
      sum.valueRial += qty * Math.max(0, costOf?.(line.productId) ?? 0);
    }
  }
  sum.ready = Boolean(draft.from && draft.to && draft.from !== draft.to) && sum.goods > 0 && sum.over + sum.wrong + sum.empty === 0;
  return sum;
}

/** The one thing that keeps a load from going, the first thing first; null when it can go. */
export function whyNotReady(draft: TransferDraft, sum: TransferSummary): string | null {
  if (!draft.from) return 'انبار مبدأ را انتخاب کنید.';
  if (!draft.to) return 'انبار مقصد را انتخاب کنید.';
  if (draft.from === draft.to) return 'مبدأ و مقصد یک انبار است.';
  if (sum.goods === 0) return 'کالایی را که می‌رود اضافه کنید.';
  if (sum.empty > 0) return `تعداد ${formatNumberFa(sum.empty)} کالا نوشته نشده است.`;
  if (sum.wrong > 0) return `تعداد ${formatNumberFa(sum.wrong)} کالا عدد درستی نیست.`;
  if (sum.over > 0) return `${formatNumberFa(sum.over)} کالا بیشتر از موجودی مبدأ است.`;
  return null;
}

/** A load as the server takes it. Only for a load that is ready: a line that is not a number is left out. */
export function transferBody(draft: TransferDraft): { fromWarehouseId: string; toWarehouseId: string; notes: string; lines: Array<{ productId: string; qty: number }> } {
  const lines: Array<{ productId: string; qty: number }> = [];
  for (const line of draft.lines) {
    const qty = parsePersianInteger(line.text);
    if (qty !== null && qty > 0) lines.push({ productId: line.productId, qty });
  }
  return { fromWarehouseId: draft.from, toWarehouseId: draft.to, notes: draft.notes.trim().slice(0, 200), lines };
}

/** The key one posting of a load carries: the same load sent again moves nothing a second time. */
export const transferKey = (loadId: string, body: unknown): string => keyOfRequest(loadId, body);

export const newTransferId = (): string => `trf_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export interface TransferStore {
  read: () => TransferDraft | null;
  /** `false` when this browser kept nothing. A load with no goods is forgotten. */
  write: (draft: TransferDraft) => boolean;
  clear: () => void;
}

const text = (v: unknown): v is string => typeof v === 'string';

function parseDraft(stored: string | null): TransferDraft | null {
  if (!stored) return null;
  try {
    const v = JSON.parse(stored) as Partial<TransferDraft> | null;
    if (!v || typeof v !== 'object' || !text(v.id) || !text(v.from) || !text(v.to) || !Array.isArray(v.lines)) return null;
    const lines: TransferLine[] = [];
    for (const line of v.lines as unknown[]) {
      const l = line as Partial<TransferLine> | null;
      if (!l || !text(l.productId) || !text(l.text)) return null;
      lines.push({ productId: l.productId, text: l.text.slice(0, 12) });
    }
    return lines.length > 0 ? { id: v.id, from: v.from, to: v.to, notes: text(v.notes) ? v.notes.slice(0, 200) : '', lines } : null;
  } catch {
    return null;
  }
}

/** The load one person has in hand in one business. `null` when the app does not know who is at the screen. */
export function transferStore(scope: { businessId?: string; userId?: string } | null | undefined, storage?: Storage): TransferStore | null {
  if (!scope?.businessId || !scope.userId) return null;
  const key = `beris.transfer.${scope.businessId}.${scope.userId}`;
  const box = (): Storage | null => {
    try {
      return storage ?? localStorage;
    } catch {
      return null;
    }
  };
  const clear = () => {
    try {
      box()?.removeItem(key);
    } catch {
      // nothing was kept, so there is nothing to forget
    }
  };
  return {
    clear,
    read() {
      try {
        return parseDraft(box()?.getItem(key) ?? null);
      } catch {
        return null;
      }
    },
    write(draft) {
      if (draft.lines.length === 0) {
        clear();
        return true;
      }
      try {
        const store = box();
        if (!store) return false;
        store.setItem(key, JSON.stringify({ id: draft.id, from: draft.from, to: draft.to, notes: draft.notes.slice(0, 200), lines: draft.lines }));
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** One of the goods on the shelves. */
export interface StockRow {
  id: string;
  name: string;
  unit: string;
  /** In the chosen warehouse, or in all of them together. */
  qty: number;
  /** Where it is, when every warehouse is looked at and there is more than one. */
  places: Array<{ name: string; qty: number }>;
}

/**
 * What is on the shelves: of one warehouse when one is chosen, of all of them otherwise. Goods nobody holds are
 * counted and not listed, but a search finds them too, so nobody thinks they do not exist.
 */
export function stockRows(
  products: readonly Product[],
  warehouses: readonly Warehouse[],
  stock: readonly WarehouseStockRow[] | undefined,
  look: { warehouseId?: string; typed?: string },
): { rows: StockRow[]; none: number } {
  const goods = products.filter((p) => !isService(p));
  const map = computeWarehouseStockMap(goods as Product[], warehouses as Warehouse[], stock);
  const searching = Boolean(look.typed?.trim());
  const listed = searching ? findGoods(goodsIndexOf(goods as Product[]), look.typed ?? '') : [...goods].sort((a, b) => a.name.localeCompare(b.name, 'fa'));
  const rows: StockRow[] = [];
  let none = 0;
  for (const p of listed) {
    const held = map[p.id] ?? {};
    const qty = look.warehouseId ? (held[look.warehouseId] ?? 0) : warehouses.reduce((sum, w) => sum + (held[w.id] ?? 0), 0);
    if (qty === 0 && !searching) {
      none += 1;
      continue;
    }
    const places = look.warehouseId || warehouses.length < 2 ? [] : warehouses.filter((w) => (held[w.id] ?? 0) !== 0).map((w) => ({ name: w.name, qty: held[w.id] }));
    rows.push({ id: p.id, name: p.name, unit: p.unit, qty, places });
  }
  return { rows, none };
}

export type MovementKind = 'in' | 'out' | 'move' | 'count';

/** One movement of stock as a person reads it. */
export interface MovementRow {
  id: string;
  productId: string;
  name: string;
  unit: string;
  kind: MovementKind;
  /** What happened: a purchase, a sale, a count. */
  words: string;
  /** The warehouse, or "from one to another" for a transfer. */
  where: string;
  /** Signed; the amount that moved, unsigned, for a transfer told as one line. */
  qty: number;
  notes: string;
  at: string;
  warehouseIds: string[];
}

/**
 * A note as a person reads it: digits in Persian, except inside a code such as an invoice number, and without the
 * words the server puts before the note of a transfer, which the line already says.
 */
const noteWords = (note: string): string =>
  note
    .replace(/^انتقال (?:خروجی|ورودی):\s*/, '')
    .trim()
    .replace(/(?<![A-Za-z\d-])\d+(?![A-Za-z-])/g, (run) => toPersianDigits(run));

const isTransferHalf = (m: InventoryMovement) => (m.movementType === 'transfer_in' || m.movementType === 'transfer_out') && Boolean(m.referenceId);

/**
 * The movements in the order they came, each with its kind, place and amount in words. The two halves of a transfer
 * are told as one line; half a transfer stays as it is when the other half is not among what this person sees.
 */
export function movementRows(
  movements: readonly InventoryMovement[],
  products: readonly Product[],
  warehouses: ReadonlyArray<Pick<Warehouse, 'id' | 'name'>>,
  otherNames: ReadonlyArray<Pick<Warehouse, 'id' | 'name'>> = [],
): MovementRow[] {
  const productOf = new Map(products.map((p) => [p.id, p]));
  const placeName = (id: string) => warehouses.find((w) => w.id === id)?.name ?? otherNames.find((w) => w.id === id)?.name ?? '';
  const pairKey = (m: InventoryMovement) => `${m.referenceId}|${m.productId}`;
  const pairs = new Map<string, { out: InventoryMovement[]; in: InventoryMovement[] }>();
  for (const m of movements) {
    if (!isTransferHalf(m)) continue;
    const pair = pairs.get(pairKey(m)) ?? { out: [], in: [] };
    (m.movementType === 'transfer_out' ? pair.out : pair.in).push(m);
    pairs.set(pairKey(m), pair);
  }
  const told = new Set<string>();
  const rows: MovementRow[] = [];
  for (const m of movements) {
    const product = productOf.get(m.productId);
    const base = { id: m.id, productId: m.productId, name: product?.name ?? 'کالای حذف‌شده', unit: product?.unit ?? '', notes: noteWords(m.notes ?? ''), at: m.createdAt };
    const pair = isTransferHalf(m) ? pairs.get(pairKey(m)) : undefined;
    if (pair && pair.out.length > 0 && pair.in.length > 0) {
      if (told.has(pairKey(m))) continue;
      told.add(pairKey(m));
      const from = pair.out[0].warehouseId;
      const to = pair.in[0].warehouseId;
      rows.push({ ...base, kind: 'move', words: 'انتقال', where: `از ${placeName(from)} به ${placeName(to)}`, qty: pair.in.reduce((sum, half) => sum + half.qtyDelta, 0), warehouseIds: [from, to] });
      continue;
    }
    const kind: MovementKind = isTransferHalf(m) || m.movementType === 'transfer_in' || m.movementType === 'transfer_out'
      ? 'move'
      : m.referenceType !== 'opening' && (m.movementType === 'stocktake' || m.movementType === 'adjustment')
        ? 'count'
        : m.qtyDelta >= 0
          ? 'in'
          : 'out';
    rows.push({ ...base, kind, words: movementWords(m), where: placeName(m.warehouseId), qty: m.qtyDelta, warehouseIds: [m.warehouseId] });
  }
  return rows;
}

/** The movements of one warehouse, of one kind, or of both. */
export function narrowMovements(rows: readonly MovementRow[], look: { warehouseId?: string; kind?: MovementKind }): MovementRow[] {
  return rows.filter((row) => (!look.kind || row.kind === look.kind) && (!look.warehouseId || row.warehouseIds.includes(look.warehouseId)));
}
