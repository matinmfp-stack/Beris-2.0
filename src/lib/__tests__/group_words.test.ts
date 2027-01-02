/**
 * A work group is called «گروه» everywhere a person reads. The older words («غرفه», «اتاق همکاری») are
 * kept out of screens and server messages by this test. They may stay in two places only: the home
 * figures whose exact text is pinned by a golden file, and the patterns that still understand the old
 * word when somebody types it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const OLD_WORDS = /غرفه|اتاق‌های همکاری|اتاق همکاری|Work Pod\)/;

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' || entry.name === 'node_modules' ? [] : filesUnder(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** The lines of the home bundle builder: their text is compared with a stored file, word for word. */
function pinnedHomeLines(file: string, lines: string[]): (n: number) => boolean {
  if (!file.endsWith(path.join('services', 'homeAggregation.ts'))) return () => false;
  const from = lines.findIndex((l) => l.startsWith('export function buildHomeDataBundle('));
  const to = lines.findIndex((l) => l.startsWith('export function buildPersonalWorkspaceBundle('));
  return (n) => from >= 0 && to > from && n > from && n < to;
}

describe('the word for a work group', () => {
  it('is «گروه»: the older words are not shown or sent anywhere', () => {
    const found: string[] = [];
    for (const file of [...filesUnder(path.join(ROOT, 'src')), ...filesUnder(path.join(ROOT, 'server'))]) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      const pinned = pinnedHomeLines(file, lines);
      lines.forEach((line, n) => {
        if (!OLD_WORDS.test(line)) return;
        if (pinned(n)) return;
        // A pattern that reads what a person typed may still know the old word.
        if (/\/\.test\(/.test(line)) return;
        found.push(`${path.relative(ROOT, file)}:${n + 1}`);
      });
    }
    expect(found).toEqual([]);
  });
});
