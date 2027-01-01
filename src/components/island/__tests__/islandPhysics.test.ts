import { describe, expect, it } from 'vitest';
import {
  advance,
  BAR,
  bodyPath,
  ISLAND_SPRINGS,
  neckPath,
  RMAX,
  silhouette,
  Spring,
} from '../islandPhysics.ts';

type SpringName = keyof typeof ISLAND_SPRINGS;

/** Time to come within 1% for good, in ms, and the largest pass beyond the target, in percent. */
function run(name: SpringName): { settled: number; overshoot: number } {
  const [d, b] = ISLAND_SPRINGS[name];
  const spring = new Spring(0).to(100, d, b);
  let settled = 0;
  let overshoot = 0;
  for (let t = 1; t <= 1500; t++) {
    spring.step(0.001);
    if (Math.abs(spring.x - 100) > 1) settled = t;
    overshoot = Math.max(overshoot, spring.x - 100);
  }
  return { settled, overshoot };
}

// Design document, section 6.
const TABLE: Array<[SpringName, number, number]> = [
  ['openWidth', 421, 1.5],
  ['openHeight', 324, 0.9],
  ['closeWidth', 285, 0.6],
  ['closeHeight', 320, 0],
  ['dropOut', 584, 4.5],
  ['dropIn', 318, 0],
  ['textIn', 360, 0],
  ['textOut', 181, 0],
  ['bodyIn', 445, 0],
  ['sign', 340, 1.5],
  ['press', 234, 0],
  ['release', 349, 6],
];

describe('the island spring', () => {
  it.each(TABLE)('%s arrives and passes its target as the design says', (name, settled, overshoot) => {
    const result = run(name);
    expect(Math.abs(result.settled - settled)).toBeLessThanOrEqual(15);
    expect(Math.abs(result.overshoot - overshoot)).toBeLessThanOrEqual(0.3);
  });

  it('comes to rest exactly on its target', () => {
    const spring = new Spring(36).to(261.5, 0.48, 0.17);
    let frames = 0;
    while (!advance([spring], 1 / 60) && frames < 200) frames++;
    expect(frames).toBeLessThan(90);
    expect(spring.x).toBe(261.5);
    expect(spring.v).toBe(0);
  });

  it('keeps its speed when it is sent somewhere else on the way', () => {
    const spring = new Spring(0).to(300, 0.42, 0.2);
    for (let i = 0; i < 6; i++) advance([spring], 1 / 60);
    const speed = spring.v;
    expect(speed).toBeGreaterThan(300);
    spring.to(0, 0.4, 0.15);
    expect(spring.v).toBe(speed);
    const before = spring.x;
    advance([spring], 1 / 120);
    expect(spring.x).toBeGreaterThan(before);
  });

  it('moves the same whether frames come at 60 or 30 a second', () => {
    const fast = new Spring(0).to(300, 0.42, 0.2);
    const slow = new Spring(0).to(300, 0.42, 0.2);
    for (let i = 0; i < 10; i++) {
      advance([fast], 0.017);
      advance([fast], 0.017);
      advance([slow], 0.034);
      expect(Math.abs(fast.x - slow.x)).toBeLessThan(0.5);
    }
  });

  it('does not leap after the page was asleep', () => {
    const spring = new Spring(0).to(300, 0.42, 0.2);
    advance([spring], 5);
    expect(spring.x).toBeLessThan(40);
  });
});

describe('the island body', () => {
  it('is exactly its size at rest, with the corner taken from the height', () => {
    expect(silhouette(new Spring(160), new Spring(BAR))).toEqual({ width: 160, height: BAR, radius: BAR / 2, openness: 0 });
    expect(silhouette(new Spring(380), new Spring(220))).toEqual({ width: 380, height: 220, radius: RMAX, openness: 1 });
  });

  it('gets thinner while its height grows fast, and never by more than 3.5%', () => {
    const height = new Spring(100);
    height.v = 900;
    const body = silhouette(new Spring(380), height);
    expect(body.width).toBeLessThan(380);
    height.v = 1e6;
    expect(silhouette(new Spring(380), height).width).toBeCloseTo(380 * 0.965, 5);
  });

  it('draws a closed outline that stays inside its box and touches every side', () => {
    const path = bodyPath(-190, 0, 380, 220, RMAX);
    expect(path.startsWith('M')).toBe(true);
    expect(path.endsWith('Z')).toBe(true);
    const points = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([-190, 190, 0, 220]);
  });

  it('draws the bar as a pill and a drop as a circle', () => {
    for (const [w, r] of [[36, 18], [200, 18]] as const) {
      const path = bodyPath(0, 0, w, 36, r);
      expect(path).not.toContain('NaN');
      // A quarter of the way round the end cap the outline is one radius from the cap's centre.
      const points = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
      const near = Math.min(...points.map(([x, y]) => Math.abs(Math.hypot(x - (w - 18), y - 18) - 18) + Math.abs((y - 18) - (x - (w - 18)))));
      expect(near).toBeLessThan(2);
    }
  });

  it('joins a leaving drop with a neck that breaks at about seven pixels', () => {
    expect(neckPath(0, 18, -36, 18, 18)).not.toBe('');
    expect(neckPath(0, 18, -40, 18, 18)).not.toBe('');
    expect(neckPath(0, 18, -43, 18, 18)).toBe('');
    expect(neckPath(0, 18, -60, 18, 18)).toBe('');
    expect(neckPath(0, 18, -30, 12, 18)).not.toContain('NaN');
  });
});
