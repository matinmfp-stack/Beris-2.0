// The warehouses of a business and a load that goes from one to another: what each warehouse holds, what a load
// adds up to, why it cannot go yet, and how it is kept on this device until it is posted. Nothing here draws or posts.
import { computeWarehouseStockMap, isService } from '../engine/inventory.ts';
import { formatNumberFa, parsePersianInteger } from '../engine/persian.ts';
import type { Product, Warehouse, WarehouseStockRow } from '../engine/types.ts';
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
