import { safeReadJson } from './http.ts';

/**
 * How a screen that already holds the workspace is told only what changed.
 *
 * The server always reads the whole workspace afresh and compares it, row by row, with what it sent this
 * person last; nothing here decides what is true from an older copy. A reply is used only on exactly the
 * data it was worked out against, and anything that does not fit is refused, so the caller loads everything.
 */

/** A stretch of the list the screen already holds, `[from, count]`, or a row it does not have. */
export type ListPart = [number, number] | Record<string, unknown>;

export interface WorkspaceDelta {
  delta: {
    /** The load this was worked out against. */
    base: string;
    syncId: string;
    /** Whole sections that changed; a section that is gone is listed in `gone`. */
    set: Record<string, unknown>;
    gone: string[];
    /** Long lists: how many rows there are now, and where each comes from. */
    lists: Record<string, { count: number; parts: ListPart[] }>;
  };
}

export class DeltaMismatch extends Error {}

export function isWorkspaceDelta(value: unknown): value is WorkspaceDelta {
  return Boolean(value && typeof value === 'object' && 'delta' in value);
}

export function applyWorkspaceDelta<T extends object>(base: T & { syncId?: string }, reply: WorkspaceDelta): T & { syncId: string } {
  const { delta } = reply;
  if (!base.syncId || base.syncId !== delta.base) throw new DeltaMismatch('این تغییرها برای دادهٔ دیگری است.');
  const next: Record<string, unknown> = { ...base, ...delta.set, syncId: delta.syncId };
  for (const name of delta.gone) delete next[name];
  for (const [name, list] of Object.entries(delta.lists)) {
    const held = (base as Record<string, unknown>)[name];
    if (!Array.isArray(held)) throw new DeltaMismatch(`فهرست ${name} در صفحه نیست.`);
    const rows: unknown[] = [];
    for (const part of list.parts) {
      if (!Array.isArray(part)) {
        rows.push(part);
        continue;
      }
      const [from, count] = part;
      if (from < 0 || count < 1 || from + count > held.length) throw new DeltaMismatch(`فهرست ${name} جور درنیامد.`);
      for (let i = from; i < from + count; i++) rows.push(held[i]);
    }
    if (rows.length !== list.count) throw new DeltaMismatch(`شمار ردیف‌های ${name} جور درنیامد.`);
    next[name] = rows;
  }
  return next as T & { syncId: string };
}

/** Loads the workspace: what changed since `held`, or everything when that cannot be told. */
export async function loadWorkspace<T extends object>(token: string, held: (T & { syncId?: string }) | null): Promise<T & { syncId?: string }> {
  const read = async (query: string) => {
    const res = await fetch(`/api/workspace${query}`, { headers: { Authorization: `Bearer ${token}` } });
    return safeReadJson<(T & { syncId?: string }) | WorkspaceDelta>(res, 'خطا در بارگذاری اطلاعات کسب‌وکار');
  };
  const answer = await read(held?.syncId ? `?since=${encodeURIComponent(held.syncId)}` : '');
  if (!isWorkspaceDelta(answer)) return answer;
  try {
    return applyWorkspaceDelta(held as T & { syncId?: string }, answer);
  } catch (err) {
    if (!(err instanceof DeltaMismatch)) throw err;
    return (await read('')) as T & { syncId?: string };
  }
}
