/**
 * Motion and outline of the living island: springs that keep their speed when they are sent somewhere else,
 * and the shapes drawn from them. Pure arithmetic, no DOM, so every frame can be tested.
 *
 * Design: docs/superpowers/specs/2027-01-01-beris-island-design.md, section 6 and the appendix.
 */

/** Height of the bar, largest corner, inner margin of the open body, width of the open body and of the bar at most. */
export const BAR = 36;
export const RMAX = 38;
export const PAD = 20;
export const WIDE = 380;
export const COMPACT_MAX = 330;

/** Apple's terms: `d` is the perceived duration in seconds, `b` the bounce. */
export const ISLAND_SPRINGS = {
  openWidth: [0.42, 0.2],
  openHeight: [0.48, 0.17],
  closeWidth: [0.4, 0.15],
  closeHeight: [0.35, 0.06],
  /** The bar growing or shrinking for another text. */
  moveWidth: [0.4, 0.16],
  moveHeight: [0.4, 0.1],
  dropOut: [0.56, 0.3],
  dropIn: [0.3, 0],
  textIn: [0.34, 0],
  textOut: [0.17, 0],
  bodyIn: [0.42, 0],
  sign: [0.34, 0.2],
  press: [0.22, 0],
  release: [0.34, 0.34],
} as const satisfies Record<string, readonly [number, number]>;

const STILL = 0.02;
const MAX_FRAME = 0.034;
const MAX_STEP = 0.0021;

/** One number on a spring of mass 1. Sending it elsewhere never touches its speed. */
export class Spring {
  x: number;
  v = 0;
  t: number;
  private k = 0;
  private c = 0;

  constructor(x: number, d = 0.4, b = 0) {
    this.x = x;
    this.t = x;
    this.tune(d, b);
  }

  private tune(d: number, b: number) {
    this.k = (2 * Math.PI / d) ** 2;
    this.c = (4 * Math.PI * (1 - b)) / d;
  }

  to(target: number, d?: number, b = 0): this {
    this.t = target;
    if (d !== undefined) this.tune(d, b);
    return this;
  }

  /** Put it there at once. */
  set(x: number): void {
    this.x = x;
    this.t = x;
    this.v = 0;
  }

  step(h: number): void {
    this.v += (this.k * (this.t - this.x) - this.c * this.v) * h;
    this.x += this.v * h;
  }

  /** True once it has arrived; it then stands exactly on its target. */
  rest(): boolean {
    if (Math.abs(this.v) >= STILL || Math.abs(this.t - this.x) >= STILL) return false;
    this.x = this.t;
    this.v = 0;
    return true;
  }
}

/** Move all springs by one frame. Returns true when every one of them is at rest. */
export function advance(springs: readonly Spring[], dt: number): boolean {
  const time = Math.min(MAX_FRAME, Math.max(0, dt));
  const steps = Math.max(1, Math.ceil(time / MAX_STEP));
  const h = time / steps;
  for (let i = 0; i < steps; i++) for (const spring of springs) spring.step(h);
  let still = true;
  for (const spring of springs) if (!spring.rest()) still = false;
  return still;
}

export const clamp = (value: number, low = 0, high = 1): number => Math.max(low, Math.min(high, value));
export const mix = (from: number, to: number, share: number): number => from + (to - from) * share;

export interface Silhouette {
  width: number;
  height: number;
  radius: number;
  /** 0 as a bar, 1 as an open body. */
  openness: number;
}

/** What grows fast gets thinner and what falls back fast gets fuller. At rest both factors are exactly 1. */
export function silhouette(w: Spring, h: Spring): Silhouette {
  const width = Math.max(BAR, w.x * clamp(1 - h.v / 52000, 0.965, 1.03));
  const height = Math.max(BAR - 5, h.x * clamp(1 - Math.abs(w.v) / 42000, 0.95, 1));
  return { width, height, radius: Math.min(height / 2, RMAX), openness: clamp((height - BAR) / 60) };
}

const px = (value: number): string => value.toFixed(2);
const CORNER_STEPS = 14;

/**
 * A rounded box whose corners bend gradually, as a superellipse instead of a quarter circle.
 * Where there is no room to spare (the bar, a drop) the corner is a true quarter circle.
 */
export function bodyPath(x: number, y: number, w: number, h: number, r: number): string {
  const spare = r > 0 ? clamp((Math.min(w, h) / 2 - r) / (0.24 * r)) : 0;
  const reach = r * (1 + 0.24 * spare);
  const power = r > 0 ? Math.LN2 / -Math.log(Math.max(0.3, 1 - (0.2929 * r) / reach)) : 2;
  const curve: Array<[number, number]> = [];
  for (let i = 0; i <= CORNER_STEPS; i++) {
    const a = (i / CORNER_STEPS) * (Math.PI / 2);
    curve.push([Math.abs(Math.cos(a)) ** (2 / power), Math.abs(Math.sin(a)) ** (2 / power)]);
  }
  const right = x + w;
  const bottom = y + h;
  const back = [...curve].reverse();
  let path = `M${px(right)} ${px(y + h / 2)}`;
  const line = (a: number, b: number) => {
    path += `L${px(a)} ${px(b)}`;
  };
  for (const [p, q] of curve) line(right - reach + reach * p, bottom - reach + reach * q);
  for (const [p, q] of back) line(x + reach - reach * p, bottom - reach + reach * q);
  for (const [p, q] of curve) line(x + reach - reach * p, y + reach - reach * q);
  for (const [p, q] of back) line(right - reach + reach * p, y + reach - reach * q);
  return `${path}Z`;
}

/** The gap, in pixels, at which the neck between two bodies breaks. */
const NECK = 7;

/** The neck of ink between a body and the drop that leaves it; empty once it has broken. */
export function neckPath(x1: number, r1: number, x2: number, r2: number, y: number): string {
  const d = Math.abs(x2 - x1);
  const strength = 0.5 * clamp(1 - (d - r1 - r2) / NECK);
  if (strength < 0.02 || d <= Math.abs(r1 - r2) + 1) return '';
  const toward = x2 > x1 ? 0 : Math.PI;
  const overlap = d < r1 + r2;
  const u1 = overlap ? Math.acos(clamp((r1 * r1 + d * d - r2 * r2) / (2 * r1 * d), -1, 1)) : 0;
  const u2 = overlap ? Math.acos(clamp((r2 * r2 + d * d - r1 * r1) / (2 * r2 * d), -1, 1)) : 0;
  const m = Math.acos(clamp((r1 - r2) / d, -1, 1));
  const a1 = toward + u1 + (m - u1) * strength;
  const a2 = toward - u1 - (m - u1) * strength;
  const a3 = toward + Math.PI - u2 - (Math.PI - u2 - m) * strength;
  const a4 = toward - Math.PI + u2 + (Math.PI - u2 - m) * strength;
  const at = (cx: number, cy: number, angle: number, r: number): [number, number] => [
    cx + r * Math.cos(angle),
    cy + r * Math.sin(angle),
  ];
  const p1 = at(x1, y, a1, r1);
  const p2 = at(x1, y, a2, r1);
  const p3 = at(x2, y, a3, r2);
  const p4 = at(x2, y, a4, r2);
  const pull =
    Math.min(strength * 2.4, Math.hypot(p1[0] - p3[0], p1[1] - p3[1]) / (r1 + r2)) * Math.min(1, (d * 2) / (r1 + r2));
  const half = Math.PI / 2;
  const say = ([a, b]: [number, number]) => `${px(a)} ${px(b)}`;
  const h1 = at(...p1, a1 - half, r1 * pull);
  const h2 = at(...p3, a3 + half, r2 * pull);
  const h3 = at(...p4, a4 - half, r2 * pull);
  const h4 = at(...p2, a2 + half, r1 * pull);
  return `M${say(p1)}C${say(h1)} ${say(h2)} ${say(p3)}L${say(p4)}C${say(h3)} ${say(h4)} ${say(p2)}Z`;
}
