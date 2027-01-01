/**
 * Nuqta: the sign of the island. One dot of the reed pen, a diamond, made of five pieces of ink that lie on
 * each other; every other sign is the same five pieces moved apart. So the eye follows one thing that changes
 * and never meets a new icon.
 */
import { clamp, ISLAND_SPRINGS, Spring } from './islandPhysics.ts';

export interface InkPiece {
  /** Centre, in a 22 px frame whose middle is 0,0. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Turn in degrees. */
  r: number;
}

export type IslandTone = 'teal' | 'white' | 'amber' | 'red';

export const TONES: Readonly<Record<IslandTone, readonly [number, number, number]>> = {
  teal: [45, 212, 191],
  white: [245, 246, 250],
  amber: [251, 191, 36],
  red: [255, 122, 114],
};

export const toneColour = (tone: IslandTone): string => `rgb(${TONES[tone].join(',')})`;

const DIAMOND = 45;
const p = (x: number, y: number, w: number, h: number, r = 0): InkPiece => ({ x, y, w, h, r });
const five = (piece: InkPiece): InkPiece[] => Array.from({ length: 5 }, () => ({ ...piece }));

/** `t` is the running time in seconds, `levels` the loudness of five bands of the real sound, 0..1. */
const SIGNS = {
  dot: () => five(p(0, 0, 8.4, 8.4, DIAMOND)),
  wave: (_t: number, levels: readonly number[]) =>
    [0, 1, 2, 3, 4].map((i) => p((i - 2) * 4.2, 0, 2.6, 3.4 + clamp(levels[i] ?? 0) * 14)),
  think: (t: number) => {
    const size = (i: number) => 3.5 + 2.7 * Math.max(0, Math.sin(t * 4.4 - i * 1.05));
    return [0, 0, 1, 2, 2].map((i) => p((1 - i) * 6.6, 0, size(i), size(i), DIAMOND));
  },
  check: () => [
    p(-4.3, 2.3, 2.7, 7, -45),
    p(-4.3, 2.3, 2.7, 7, -45),
    p(1.9, -0.2, 2.7, 13.2, 40.5),
    p(1.9, -0.2, 2.7, 13.2, 40.5),
    p(1.9, -0.2, 2.7, 13.2, 40.5),
  ],
  alert: () => [
    p(0, -2.9, 2.9, 9.6),
    p(0, -2.9, 2.9, 9.6),
    p(0, -2.9, 2.9, 9.6),
    p(0, 6, 3.5, 3.5, DIAMOND),
    p(0, 6, 3.5, 3.5, DIAMOND),
  ],
  read: (t: number) => [
    ...[0, 1, 2].map((i) =>
      p(i === 2 ? 2.6 : 0, (i - 1) * 5, (i === 2 ? 8.4 : 13.6) * (0.82 + 0.18 * Math.sin(t * 5 - i * 1.1)), 2.3)
    ),
    p(2.6, 5, 8.4, 2.3),
    p(0, 0, 13.6, 2.3),
  ],
  draft: () => [
    p(0, -5, 13.6, 2.3),
    p(0, 0, 13.6, 2.3),
    p(0, 0, 13.6, 2.3),
    p(4.4, 5.4, 3.9, 3.9, DIAMOND),
    p(4.4, 5.4, 3.9, 3.9, DIAMOND),
  ],
  hollow: () => [
    p(3.3, -3.3, 2.2, 9.9, -45),
    p(-3.3, 3.3, 2.2, 9.9, -45),
    p(3.3, 3.3, 2.2, 9.9, 45),
    p(-3.3, -3.3, 2.2, 9.9, 45),
    p(-3.3, -3.3, 2.2, 9.9, 45),
  ],
  cheque: () => [p(0, -5.2, 17, 2.1), p(0, 5.2, 17, 2.1), p(-7.5, 0, 2.1, 12), p(7.5, 0, 2.1, 12), p(-2.8, 1, 3.9, 3.9, DIAMOND)],
  stock: () => [p(5.6, 0, 3.1, 13), p(0, 2.6, 3.1, 7.8), p(0, 2.6, 3.1, 7.8), p(-5.6, 4.8, 3.1, 3.4), p(-5.6, 4.8, 3.1, 3.4)],
  down: () => [
    p(0, -1.3, 2.6, 13),
    p(0, -1.3, 2.6, 13),
    p(0, -1.3, 2.6, 13),
    p(-2.4, 3.6, 2.6, 7.4, -45),
    p(2.4, 3.6, 2.6, 7.4, 45),
  ],
  /** The small dot inside a ring of progress. */
  ring: () => five(p(0, 0, 4.8, 4.8, DIAMOND)),
  pause: () => [p(-2.4, 0, 2.4, 7), p(-2.4, 0, 2.4, 7), p(2.4, 0, 2.4, 7), p(2.4, 0, 2.4, 7), p(2.4, 0, 2.4, 7)],
} satisfies Record<string, (t: number, levels: readonly number[]) => InkPiece[]>;

export type SignName = keyof typeof SIGNS;
export const SIGN_NAMES = Object.keys(SIGNS) as SignName[];

export function signPieces(name: SignName, t: number, levels: readonly number[]): InkPiece[] {
  return SIGNS[name](t, levels);
}

/** Signs that go on moving, and only while the work they stand for goes on. */
export function isAlive(name: SignName): boolean {
  return name === 'wave' || name === 'think' || name === 'read';
}

const n = (value: number): string => value.toFixed(2);

/** One outline for all pieces: rounded bars, each turned about its own centre. */
export function inkPath(pieces: readonly InkPiece[]): string {
  let path = '';
  for (const piece of pieces) {
    const w = Math.max(0.5, piece.w);
    const h = Math.max(0.5, piece.h);
    const long = clamp((Math.abs(w - h) / Math.max(w, h)) * 1.8);
    // A bar has round ends; a diamond only takes the edge off its corners.
    const r = (Math.min(w, h) / 2) * (0.4 + 0.6 * long);
    const a = (piece.r * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const at = (x: number, y: number) => `${n(piece.x + x * cos - y * sin)} ${n(piece.y + x * sin + y * cos)}`;
    const arc = `A${n(r)} ${n(r)} 0 0 1 `;
    const x = w / 2;
    const y = h / 2;
    path +=
      `M${at(-x + r, -y)}L${at(x - r, -y)}${arc}${at(x, -y + r)}L${at(x, y - r)}${arc}${at(x - r, y)}` +
      `L${at(-x + r, y)}${arc}${at(-x, y - r)}L${at(-x, -y + r)}${arc}${at(-x + r, -y)}Z`;
  }
  return path;
}

type PieceSprings = Record<keyof InkPiece, Spring>;
const SIDES = ['x', 'y', 'w', 'h', 'r'] as const;

export interface SignState {
  sign: SignName;
  tone: IslandTone;
  /** 0..1 of a real quantity (time left, bytes sent), or nothing for no ring. */
  part?: number | null;
  glow?: boolean;
}

export class Nuqta {
  readonly springs: Spring[];
  name: SignName = 'dot';
  private pieces: PieceSprings[];
  private shade: [Spring, Spring, Spring];
  private ringShown = new Spring(0, 0.3);
  private ringPart = new Spring(0, 0.3);
  private light = new Spring(0, 0.4);
  private popping = new Spring(1, 0.36, 0.3);

  constructor() {
    const [d, b] = ISLAND_SPRINGS.sign;
    this.pieces = signPieces('dot', 0, []).map(
      (piece) => Object.fromEntries(SIDES.map((side) => [side, new Spring(piece[side], d, b)])) as PieceSprings
    );
    // Kept as shares of 255 so «at rest» means the same for a colour as for the rest.
    this.shade = TONES.teal.map((v) => new Spring(v / 255, 0.3)) as [Spring, Spring, Spring];
    this.springs = [
      ...this.pieces.flatMap((piece) => SIDES.map((side) => piece[side])),
      ...this.shade,
      this.ringShown,
      this.ringPart,
      this.light,
      this.popping,
    ];
  }

  set({ sign, tone, part = null, glow = false }: SignState): void {
    if (sign !== this.name) this.popping.v += 1.6;
    this.name = sign;
    TONES[tone].forEach((v, i) => this.shade[i].to(v / 255));
    this.ringShown.to(part === null ? 0 : 1);
    if (part !== null) this.ringPart.to(clamp(part));
    this.light.to(glow ? 1 : 0);
  }

  aim(t: number, levels: readonly number[]): void {
    signPieces(this.name, t, levels).forEach((piece, i) => {
      for (const side of SIDES) this.pieces[i][side].t = piece[side];
    });
  }

  path(): string {
    return inkPath(
      this.pieces.map((piece) => ({ x: piece.x.x, y: piece.y.x, w: piece.w.x, h: piece.h.x, r: piece.r.x }))
    );
  }

  colour(): string {
    return `rgb(${this.shade.map((s) => Math.round(clamp(s.x) * 255)).join(',')})`;
  }

  ring(): { shown: number; part: number } {
    return { shown: clamp(this.ringShown.x), part: clamp(this.ringPart.x) };
  }

  glow(): number {
    return clamp(this.light.x);
  }

  pop(): number {
    return this.popping.x;
  }
}
