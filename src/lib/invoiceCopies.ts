import { priceFor, type PriceSource } from '../engine/invoiceDraft.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type { InvoiceType, Party, Product } from '../engine/types.ts';

/**
 * A half-written invoice as it is kept on this device, from its first row until it is posted or thrown away.
 * It is not a document: nothing in the books knows about it, and only the person who wrote it sees it.
 */
export interface WorkingCopy {
  id: string;
  type: InvoiceType;
  partyId: string;
  warehouseId: string;
  lines: Array<{
    productId: string;
    qty: number | null;
    unitPriceRial: number | null;
    /** Somebody changed the price by hand. */
    typed: boolean;
    /** For goods kept by lot, on a document that brings them in. */
    lotNumber?: string;
    expiryDateIso?: string;
  }>;
  paymentMode: 'credit' | 'cash' | 'bank' | 'check';
  /** Left out while it follows the customer's terms. */
  dueDays?: number | null;
  /** Left out while it follows the customer's contract. */
  discountRial?: number | null;
  cheque?: { sayadId: string; serialNumber: string; bankName: string };
  /** Why a price is under the list, as far as it has been written. */
  priceReason?: string;
  createdAt: string;
  updatedAt: string;
  /** A posting of this invoice got no answer then: the server may already hold it. */
  unansweredAt?: string;
}

const PREFIX = 'beris.invoice_copy.';
const MOST = 30;
const MODES = ['credit', 'cash', 'bank', 'check'];
const TYPES = ['sale', 'purchase', 'sale_return', 'purchase_return'];

const text = (v: unknown): v is string => typeof v === 'string';
const amount = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);

/** What was kept, or `null` for anything that is not a half-written invoice. Never throws. */
export function parseCopy(stored: string | null): WorkingCopy | null {
  if (!stored) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(stored);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || !text(v.id) || !v.id || !Array.isArray(v.lines) || !text(v.updatedAt)) return null;
  const lines: WorkingCopy['lines'] = [];
  for (const l of v.lines as Array<Record<string, unknown>>) {
    if (!l || !text(l.productId) || !amount(l.qty) || !amount(l.unitPriceRial)) return null;
    lines.push({
      productId: l.productId,
      qty: l.qty,
      unitPriceRial: l.unitPriceRial,
      typed: l.typed === true,
      ...(text(l.lotNumber) && l.lotNumber ? { lotNumber: l.lotNumber } : {}),
      ...(text(l.expiryDateIso) && /^\d{4}-\d{2}-\d{2}$/.test(l.expiryDateIso) ? { expiryDateIso: l.expiryDateIso } : {}),
    });
  }
  const cheque = v.cheque as Record<string, unknown> | undefined;
  return {
    id: v.id,
    type: TYPES.includes(v.type as string) ? (v.type as InvoiceType) : 'sale',
    partyId: text(v.partyId) ? v.partyId : '',
    warehouseId: text(v.warehouseId) ? v.warehouseId : '',
    lines,
    paymentMode: MODES.includes(v.paymentMode as string) ? (v.paymentMode as WorkingCopy['paymentMode']) : 'credit',
    ...(v.dueDays !== undefined && amount(v.dueDays) ? { dueDays: v.dueDays } : {}),
    ...(v.discountRial !== undefined && amount(v.discountRial) ? { discountRial: v.discountRial } : {}),
    ...(cheque && text(cheque.sayadId) && text(cheque.serialNumber) && text(cheque.bankName)
      ? { cheque: { sayadId: cheque.sayadId, serialNumber: cheque.serialNumber, bankName: cheque.bankName } }
      : {}),
    createdAt: text(v.createdAt) ? v.createdAt : v.updatedAt,
    updatedAt: v.updatedAt,
    ...(text(v.unansweredAt) ? { unansweredAt: v.unansweredAt } : {}),
    ...(text(v.priceReason) && v.priceReason ? { priceReason: v.priceReason.slice(0, 200) } : {}),
  };
}

export interface CopyStore {
  /** Newest first. */
  list: () => WorkingCopy[];
  /** `false` when this browser kept nothing: the person must then be asked before their work is closed. */
  put: (copy: WorkingCopy) => boolean;
  drop: (id: string) => void;
}

/** Said on the window whenever a half-written invoice is kept or dropped: a list that counts them listens. */
export const COPIES_CHANGED = 'beris:invoice-copies';
const changed = () => {
  try {
    window.dispatchEvent(new Event(COPIES_CHANGED));
  } catch {
    // no window (a test of the store alone, or the server): nobody listens
  }
};

/** The half-written invoices of one person in one business. `null` when the app does not know who is writing. */
export function copyStore(scope: { businessId?: string; userId?: string } | null | undefined, storage?: Storage): CopyStore | null {
  if (!scope?.businessId || !scope.userId) return null;
  const prefix = `${PREFIX}${scope.businessId}.${scope.userId}.`;
  const box = (): Storage | null => {
    try {
      return storage ?? localStorage;
    } catch {
      return null;
    }
  };
  const list = (): WorkingCopy[] => {
    const kept: WorkingCopy[] = [];
    try {
      const store = box();
      if (!store) return [];
      const keys: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key?.startsWith(prefix)) keys.push(key);
      }
      for (const key of keys) {
        const copy = parseCopy(store.getItem(key));
        if (copy) kept.push(copy);
        else store.removeItem(key);
      }
    } catch {
      return [];
    }
    return kept.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  };
  const drop = (id: string) => {
    try {
      box()?.removeItem(prefix + id);
    } catch {
      // nothing was kept, so there is nothing to forget
    }
    changed();
  };
  return {
    list,
    drop,
    put(copy) {
      try {
        const store = box();
        if (!store) return false;
        store.setItem(prefix + copy.id, JSON.stringify(copy));
      } catch {
        return false;
      }
      for (const old of list().filter((c) => c.id !== copy.id).slice(MOST - 1)) drop(old.id);
      changed();
      return true;
    },
  };
}

export interface RevivedCopy {
  party: Party | undefined;
  lines: Array<{ product: Product; qty: number | null; unitPriceRial: number | null; source: PriceSource | 'typed'; lotNumber?: string; expiryDateIso?: string }>;
  /** Rows left out because their goods are no longer in the list. */
  goneGoods: number;
}

/**
 * The rows of a kept invoice against the goods and customers of today. A price nobody typed is today's price for this
 * customer, so a price list that changed overnight is not undone by an invoice begun yesterday.
 */
export function reviveCopy(copy: WorkingCopy, products: readonly Product[], parties: readonly Party[]): RevivedCopy {
  const party = parties.find((p) => p.id === copy.partyId);
  const lines: RevivedCopy['lines'] = [];
  for (const line of copy.lines) {
    const product = products.find((p) => p.id === line.productId);
    if (!product) continue;
    const lot = { ...(line.lotNumber ? { lotNumber: line.lotNumber } : {}), ...(line.expiryDateIso ? { expiryDateIso: line.expiryDateIso } : {}) };
    if (line.typed) lines.push({ product, qty: line.qty, unitPriceRial: line.unitPriceRial, source: 'typed', ...lot });
    else {
      const price = priceFor(product, party, copy.type);
      lines.push({ product, qty: line.qty, unitPriceRial: price.rial, source: price.source, ...lot });
    }
  }
  return { party, lines, goneGoods: copy.lines.length - lines.length };
}

/** «۷ دقیقه پیش», «دیروز»: how long ago something was left. Empty when the time cannot be read. */
export function ageWords(iso: string, nowMs: number = Date.now()): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return '';
  const minutes = Math.floor(Math.max(0, nowMs - then) / 60_000);
  if (minutes < 1) return 'همین حالا';
  if (minutes < 60) return `${toPersianDigits(minutes)} دقیقه پیش`;
  if (minutes < 24 * 60) return `${toPersianDigits(Math.floor(minutes / 60))} ساعت پیش`;
  if (minutes < 48 * 60) return 'دیروز';
  return `${toPersianDigits(Math.floor(minutes / (24 * 60)))} روز پیش`;
}

/** 53 bits of a text, enough to tell two versions of one invoice apart (cyrb53). */
function shortHash(value: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * The key one posting of a kept invoice carries. The same invoice with the same contents has the same key even after
 * the page was closed and opened again, so a posting whose answer was lost is not recorded a second time; anything
 * that was changed is a new request.
 */
export function keyOfRequest(seed: string, body: unknown): string {
  return `idem_${seed}_${shortHash(JSON.stringify(body))}`;
}
