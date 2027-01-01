/**
 * Rows of the workspace, built from the database once and used again while the database says the same.
 *
 * The rows are read from the database on every request; only turning them into objects (parsing JSON above
 * all) is saved. Every column is compared, so there is no moment at which a change can be missed, and
 * nothing to remember to clear. What is handed out is frozen: two requests may hold the same object.
 */
type DbRow = Record<string, unknown>;
interface Built {
  row: DbRow;
  also: unknown;
  value: object;
}

/** Enough for the lists of a few businesses; the one not asked for longest goes first. */
const LISTS = 40;
const lists = new Map<string, Map<string, Built>>();

function sameRow(a: DbRow, b: DbRow): boolean {
  const columns = Object.keys(a);
  if (columns.length !== Object.keys(b).length) return false;
  for (const column of columns) if (a[column] !== b[column]) return false;
  return true;
}

/** Makes an object and everything in it read-only. */
export function freezeAll<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const part of Object.values(value)) freezeAll(part);
  return Object.freeze(value);
}

/** `also` gives whatever a row is built from besides its own columns. */
export function builtRows<R extends { id: string }, T extends object>(
  list: string,
  rows: R[],
  build: (row: R) => T,
  also: (row: R) => unknown = () => undefined
): T[] {
  const before = lists.get(list);
  const now = new Map<string, Built>();
  const values = rows.map((row) => {
    const extra = also(row);
    const old = before?.get(row.id);
    const entry =
      old && old.also === extra && sameRow(old.row, row) ? old : { row, also: extra, value: freezeAll(build(row)) };
    now.set(row.id, entry);
    return entry.value as T;
  });
  lists.delete(list);
  lists.set(list, now);
  if (lists.size > LISTS) lists.delete(lists.keys().next().value as string);
  return values;
}
