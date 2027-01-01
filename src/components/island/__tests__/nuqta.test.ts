import { describe, expect, it } from 'vitest';
import { inkPath, isAlive, Nuqta, SIGN_NAMES, signPieces, TONES } from '../nuqta.ts';
import { advance } from '../islandPhysics.ts';

const SILENCE = [0, 0, 0, 0, 0];

function corners(name: (typeof SIGN_NAMES)[number], t: number) {
  return signPieces(name, t, [1, 1, 1, 1, 1]).flatMap(({ x, y, w, h, r }) => {
    const a = (r * Math.PI) / 180;
    return [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([sx, sy]) => [
      x + (sx * w / 2) * Math.cos(a) - (sy * h / 2) * Math.sin(a),
      y + (sx * w / 2) * Math.sin(a) + (sy * h / 2) * Math.cos(a),
    ]);
  });
}

describe('nuqta, the sign of the island', () => {
  it.each(SIGN_NAMES.map((name) => [name]))('%s is made of the same five pieces, inside its frame', (name) => {
    for (const t of [0, 0.4, 1.3]) {
      expect(signPieces(name, t, SILENCE)).toHaveLength(5);
      for (const [x, y] of corners(name, t)) {
        expect(Math.abs(x)).toBeLessThanOrEqual(11);
        expect(Math.abs(y)).toBeLessThanOrEqual(11);
      }
    }
  });

  it('is one diamond at rest', () => {
    const pieces = signPieces('dot', 0, SILENCE);
    for (const piece of pieces) expect(piece).toEqual({ x: 0, y: 0, w: 8.4, h: 8.4, r: 45 });
  });

  it('moves by itself only while real work goes on', () => {
    for (const name of SIGN_NAMES) {
      const moves = JSON.stringify(signPieces(name, 0.2, SILENCE)) !== JSON.stringify(signPieces(name, 0.5, SILENCE));
      expect(moves).toBe(name === 'think' || name === 'read');
      expect(isAlive(name)).toBe(name === 'think' || name === 'read' || name === 'wave');
    }
  });

  it('shows the sound it is given and nothing when it is quiet', () => {
    const quiet = signPieces('wave', 3, SILENCE).map((p) => p.h);
    expect(new Set(quiet).size).toBe(1);
    const loud = signPieces('wave', 3, [0, 0, 1, 0, 0]).map((p) => p.h);
    expect(loud[2]).toBeGreaterThan(loud[0] + 10);
  });

  it('draws each piece turned about its own centre', () => {
    const path = inkPath([{ x: 5, y: 0, w: 4, h: 4, r: 45 }]);
    // Every corner once: the ends of the four sides and of the four arcs.
    const ends = [...path.matchAll(/[LA][^LAZ]*/g)].map((m) => m[0].slice(1).trim().split(' ').slice(-2).map(Number));
    expect(ends).toHaveLength(8);
    const cx = ends.reduce((sum, p) => sum + p[0], 0) / ends.length;
    const cy = ends.reduce((sum, p) => sum + p[1], 0) / ends.length;
    expect(cx).toBeCloseTo(5, 1);
    expect(cy).toBeCloseTo(0, 1);
    expect(path).not.toContain('NaN');
  });

  it('keeps its speed when it changes its mind half way', () => {
    const sign = new Nuqta();
    sign.set({ sign: 'check', tone: 'teal' });
    sign.aim(0, SILENCE);
    for (let i = 0; i < 4; i++) advance(sign.springs, 1 / 60);
    const speeds = sign.springs.map((s) => s.v);
    sign.set({ sign: 'alert', tone: 'red' });
    sign.aim(0, SILENCE);
    // The pop of a new sign adds to one of them; the rest go on as they were.
    expect(sign.springs.filter((s, i) => s.v !== speeds[i])).toHaveLength(1);
  });

  it('settles on its sign, its colour and its share of the ring', () => {
    const sign = new Nuqta();
    sign.set({ sign: 'ring', tone: 'amber', part: 0.64 });
    sign.aim(0, SILENCE);
    let n = 0;
    while (!advance(sign.springs, 1 / 60) && n < 200) n++;
    expect(n).toBeLessThan(120);
    expect(sign.colour()).toBe(`rgb(${TONES.amber.join(',')})`);
    expect(sign.ring()).toEqual({ shown: 1, part: 0.64 });
    sign.set({ sign: 'dot', tone: 'teal' });
    while (!advance(sign.springs, 1 / 60) && n < 400) n++;
    expect(sign.ring().shown).toBe(0);
  });
});
