// WRK-01, WRK-02, STK-13: decision buttons sat under the phone menu, the dock or the header.
// A browser is needed to see that, but the two causes can be read from the source:
// a page area with its own layer (everything opened inside it stays below the dock), and an overlay with a lower layer.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(process.cwd(), 'src');
const read = (path: string) => readFileSync(join(SRC, path), 'utf8');

const shell = read('components/OsShellLayout.tsx');
const island = read('components/island/island.css');
const dockLayer = Math.max(...[...island.matchAll(/^\.island-anchor[^{]*\{[^}]*?z-index:\s*(\d+)/gm)].map((m) => Number(m[1])));
const headerLayer = Number(/<header className="[^"]*\bz-(\d+)/.exec(shell)?.[1]);

const layerOf = (classes: string) => {
  const found = /(?:^|\s)z-\[?(\d+)\]?/.exec(classes);
  return found ? Number(found[1]) : 0;
};

function componentFiles(dir = 'components'): string[] {
  return readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : componentFiles(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

describe('sheets and panels stay above the header, the dock and the phone menu', () => {
  it('reads the two layers they must beat', () => {
    expect(headerLayer).toBeGreaterThan(0);
    expect(dockLayer).toBeGreaterThan(headerLayer);
  });

  it('gives the page area no layer of its own', () => {
    const main = /<main className="([^"]*)"/.exec(shell)?.[1] ?? '';
    expect(main).toContain('--island-clearance');
    expect(main).not.toMatch(/(?:^|\s)(?:z-|isolate|transform)/);
  });

  it('puts every full-screen overlay above the dock', () => {
    const low: string[] = [];
    for (const path of [...componentFiles(), 'App.tsx']) {
      for (const [, classes] of read(path).matchAll(/className=(?:"|\{?`)([^"`]*\bfixed\b[^"`]*\binset-0\b[^"`]*)/g)) {
        // A scrim inside an overlay takes its parent's layer and carries none itself.
        if (/(?:^|\s)z-/.test(classes) && layerOf(classes) <= dockLayer) low.push(`${path}: ${classes}`);
      }
    }
    expect(low).toEqual([]);
  });
});
