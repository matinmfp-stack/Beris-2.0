import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

/**
 * DSN-01: the build drops the standard `backdrop-filter` when its `-webkit-` form is written after it, and Chromium
 * reads only the standard one. Every frosted surface was then plain glass with the page showing through its text.
 */
it('the -webkit- form of a property never follows the standard one', () => {
  const src = path.resolve(import.meta.dirname, '../..');
  const files = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.css'));
  expect(files).toContain('index.css');
  const wrong = files.flatMap((file) => {
    const css = fs.readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    return [...css.matchAll(/[{;\s]([a-z-]+)\s*:[^;{}]*;\s*-webkit-\1\s*:/g)].map((m) => `${file}:${css.slice(0, m.index).split('\n').length} ${m[1]}`);
  });
  expect(wrong).toEqual([]);
});
