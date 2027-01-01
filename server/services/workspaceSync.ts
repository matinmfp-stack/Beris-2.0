import crypto from 'node:crypto';

/**
 * Sends a screen that already holds the workspace only what changed since its last load.
 *
 * The workspace is read from the database on every request and scoped for the person who asks, exactly as
 * for a full load. What is kept here is the text that person was last sent, and it serves one purpose: to
 * leave out of the reply the rows the screen already has. So a change in the data, in a role or in who owns
 * a customer always shows, and a screen whose last load is not known here is simply answered in full.
 */
type Section = string | string[];
interface Sent {
  syncId: string;
  sections: Map<string, Section>;
}

/** A person with several tabs or devices keeps one load for each. Equal rows are shared, so a load costs little. */
const LOADS_PER_PERSON = 6;
const PEOPLE = 40;
const sent = new Map<string, Sent[]>();

/** Rows built once and frozen keep their text, see `rowMemo.ts`. */
const textOfFrozen = new WeakMap<object, string>();
function textOf(row: object): string {
  if (!Object.isFrozen(row)) return JSON.stringify(row);
  let text = textOfFrozen.get(row);
  if (text === undefined) textOfFrozen.set(row, (text = JSON.stringify(row)));
  return text;
}

function sectionsOf(snapshot: object): Map<string, Section> {
  const sections = new Map<string, Section>();
  for (const [name, value] of Object.entries(snapshot)) {
    if (value === undefined) continue;
    const isList = Array.isArray(value) && value.every((row) => row !== null && typeof row === 'object' && !Array.isArray(row));
    sections.set(name, isList ? (value as object[]).map(textOf) : JSON.stringify(value));
  }
  return sections;
}

const sectionText = (section: Section) => (typeof section === 'string' ? section : `[${section.join(',')}]`);

/** The new list as stretches of the old one and the rows it lacks; null when both are the same. */
function listChange(before: string[], after: string[]): string | null {
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) {
    // Equal rows are kept once, whatever number of loads holds them.
    after[head] = before[head];
    head++;
  }
  if (head === before.length && head === after.length) return null;
  let tail = 0;
  while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) {
    after[after.length - 1 - tail] = before[before.length - 1 - tail];
    tail++;
  }

  const parts: string[] = head > 0 ? [`[0,${head}]`] : [];
  const places = new Map<string, number>();
  for (let i = head; i < before.length - tail; i++) places.set(before[i], i);
  let from = -1;
  let count = 0;
  const closeStretch = () => {
    if (count > 0) parts.push(`[${from},${count}]`);
    count = 0;
  };
  for (let i = head; i < after.length - tail; i++) {
    const at = places.get(after[i]);
    if (at === undefined) {
      closeStretch();
      parts.push(after[i]);
      continue;
    }
    after[i] = before[at];
    if (count > 0 && at === from + count) {
      count++;
      continue;
    }
    closeStretch();
    from = at;
    count = 1;
  }
  closeStretch();
  if (tail > 0) parts.push(`[${before.length - tail},${tail}]`);
  return `{"count":${after.length},"parts":[${parts.join(',')}]}`;
}

/** The reply to one load, as JSON text. `since` is the `syncId` of the load the screen holds, if any. */
export function workspaceReply(person: { businessId: string; userId: string }, snapshot: object, since?: string): string {
  const key = `${person.businessId}|${person.userId}`;
  const loads = sent.get(key) ?? [];
  const base = since ? loads.find((load) => load.syncId === since) : undefined;
  const now: Sent = { syncId: crypto.randomBytes(12).toString('base64url'), sections: sectionsOf(snapshot) };

  let reply: string;
  if (!base) {
    const fields = [...now.sections].map(([name, section]) => `${JSON.stringify(name)}:${sectionText(section)}`);
    reply = `{${[...fields, `"syncId":"${now.syncId}"`].join(',')}}`;
  } else {
    const set: string[] = [];
    const lists: string[] = [];
    for (const [name, section] of now.sections) {
      const before = base.sections.get(name);
      const field = JSON.stringify(name);
      if (typeof section === 'string' || before === undefined || typeof before === 'string') {
        if (typeof before !== 'string' || before !== section) set.push(`${field}:${sectionText(section)}`);
        continue;
      }
      const change = listChange(before, section);
      if (change) lists.push(`${field}:${change}`);
    }
    const gone = [...base.sections.keys()].filter((name) => !now.sections.has(name));
    reply = `{"delta":{"base":"${base.syncId}","syncId":"${now.syncId}","set":{${set.join(',')}},"gone":${JSON.stringify(gone)},"lists":{${lists.join(',')}}}}`;
  }

  // The load just replaced goes last, in case this reply is lost on the way and the screen asks again.
  const kept = loads.filter((load) => load !== base);
  sent.delete(key);
  sent.set(key, [now, ...kept, ...(base ? [base] : [])].slice(0, LOADS_PER_PERSON));
  if (sent.size > PEOPLE) sent.delete(sent.keys().next().value as string);
  return reply;
}
