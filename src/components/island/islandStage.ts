/**
 * Draws the living island frame by frame. React says what is on it and where it should end up (`aim`); this
 * class owns the springs and writes straight to the elements, so no frame waits for a render. It asks for
 * frames only while something moves or a sign of real work is alive.
 */
import {
  advance,
  BAR,
  bodyPath,
  clamp,
  COMPACT_MAX,
  ISLAND_SPRINGS,
  mix,
  neckPath,
  PAD,
  silhouette,
  Spring,
  WIDE,
} from './islandPhysics.ts';
import { isAlive, Nuqta, type SignState } from './nuqta.ts';

export interface StageParts {
  /** The place in the header; its width is the most the closed island may take, its centre is where it stands. */
  slot: HTMLElement;
  scale: HTMLElement;
  shade: HTMLElement;
  clip: HTMLElement;
  ink: SVGElement;
  rim: SVGElement;
  necks: readonly SVGElement[];
  drops: readonly SVGElement[];
  /** A group of three: the track of the ring, its filled part and the sign itself. */
  glyph: SVGElement;
  titleBox: HTMLElement;
  trailBox: HTMLElement;
  /** Two of each, so that the old text can leave while the new one comes. */
  titles: readonly [HTMLElement, HTMLElement];
  trails: readonly [HTMLElement, HTMLElement];
  bodies: readonly [HTMLElement, HTMLElement];
  hit: HTMLElement;
  undo: HTMLElement | null;
  dropHits: readonly HTMLElement[];
  dropGlyphs: readonly SVGElement[];
}

export interface StageEnv {
  rtl: () => boolean;
  reduced: () => boolean;
  viewport: () => number;
  /** The middle of the page, where the island stands as long as the buttons beside it leave it room. */
  centre: () => number;
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (id: number) => void;
  /** Everything stands still. */
  onRest?: () => void;
}

export interface StageAim {
  open: boolean;
  /** Which of the two title elements is the current one; the same for the trail (null: none) and the body. */
  title: 0 | 1;
  trail: 0 | 1 | null;
  body: 0 | 1;
  sign: SignState;
  /** What stands beside the island as a drop of its own, the nearest first. */
  drops: readonly SignState[];
  /** The body already shows the value of the trail. */
  hideTrailOpen: boolean;
  /** The trail is a button. */
  undo: boolean;
}

export type GestureOutcome = 'tap' | 'stay' | 'open' | 'close' | 'dismiss';

/** Distance a flick still travels after the hand has left, for a speed in px/s. */
const coast = (speed: number): number => speed * 0.06;

/** What the hand meant, from how far it went and how fast it left. */
export function gestureOutcome(hand: {
  moved: boolean;
  axis: 'x' | 'y';
  open: boolean;
  dx: number;
  dy: number;
  vx: number;
  vy: number;
}): GestureOutcome {
  if (!hand.moved) return 'tap';
  if (hand.axis === 'x') return !hand.open && Math.abs(hand.dx + coast(hand.vx)) > 110 ? 'dismiss' : 'stay';
  const end = hand.dy + coast(hand.vy);
  if (hand.open) return end < -40 ? 'close' : 'stay';
  return end > 34 ? 'open' : 'stay';
}

/** Gives way less and less the further it is pulled. */
const rubber = (offset: number, dimension: number): number =>
  (offset * dimension * 0.55) / (dimension + 0.55 * Math.abs(offset));

/** From the edge to the sign, the sign, from the sign to the text, and the far edge. */
const EDGE = 10;
const SIGN = 22;
const GAP = 6;
const END = 16;
const DROP = BAR + 8;
const TOUCH = 44;
/** The open head: 50 px, its middle at 28. */
const HEAD = 50;
const HEAD_MIDDLE = 28;
const MARGIN = 12;

const ISSUED = new WeakMap<Element, Map<string, string>>();

/** Write only what changed: the same outline set again would be parsed and painted again. */
function issue(element: Element, name: string, value: string, write: () => void): void {
  let last = ISSUED.get(element);
  if (!last) ISSUED.set(element, (last = new Map()));
  if (last.get(name) === value) return;
  last.set(name, value);
  write();
}
const attr = (element: Element, name: string, value: string) =>
  issue(element, name, value, () => element.setAttribute(name, value));
const css = (element: HTMLElement | SVGElement, name: string, value: string) =>
  issue(element, `:${name}`, value, () => element.style.setProperty(name, value));
const px = (value: number): string => `${value.toFixed(2)}px`;

export class IslandStage {
  /** Loudness of the microphone in five bands, 0..1, while there is a real recording. */
  levels: (() => readonly number[]) | null = null;

  private readonly w = new Spring(BAR * 3);
  private readonly h = new Spring(BAR);
  /** From the middle of the place to the middle of the island. */
  private readonly shift = new Spring(0);
  private readonly slide = new Spring(0, 0.42, 0.18);
  private readonly shake = new Spring(0, 0.32, 0.5);
  private readonly pressed = new Spring(1, 0.28, 0.1);
  private readonly near = new Spring(0, 0.3);
  private readonly away: Spring[];
  private readonly titles = [new Spring(0), new Spring(0)];
  private readonly trails = [new Spring(0), new Spring(0)];
  private readonly bodies = [new Spring(0), new Spring(0)];
  private readonly main = new Nuqta();
  private readonly sides: Nuqta[];
  private readonly springs: Spring[];

  private goal: StageAim | null = null;
  /** Where the middle of the place was when it was last measured. */
  private stood: number | null = null;
  private trailWidth = 0;
  /** The width at which the trail no longer touches the title. */
  private trailFits = 0;
  private hand: { axis: 'x' | 'y'; height: number; width: number; shift: number } | null = null;
  private time = 0;
  private last = 0;
  private frameId: number | null = null;
  private gone = false;

  constructor(
    private readonly parts: StageParts,
    private readonly env: StageEnv
  ) {
    this.away = parts.drops.map(() => new Spring(0));
    this.sides = parts.drops.map(() => new Nuqta());
    this.springs = [
      this.w, this.h, this.shift, this.slide, this.shake, this.pressed, this.near,
      ...this.away, ...this.titles, ...this.trails, ...this.bodies,
      ...this.main.springs, ...this.sides.flatMap((side) => side.springs),
    ];
  }

  /** The body as it is drawn now, from the middle of its place. */
  get box(): { x: number; width: number; height: number } {
    const { width, height } = silhouette(this.w, this.h);
    return { x: this.middle() - width / 2, width, height };
  }

  /** Measure the current texts and send everything to its new place. Says whether the title fits on the bar. */
  aim(goal: StageAim): { overflows: boolean } {
    const { parts } = this;
    const first = this.goal === null;
    this.goal = goal;
    const wide = this.openWidth();
    const dropsOut = goal.open ? 0 : Math.min(goal.drops.length, this.away.length);

    for (const title of parts.titles) css(title, 'max-width', 'none');
    const natural = parts.titles[goal.title].scrollWidth + 1;
    const trail = goal.trail === null ? 0 : parts.trails[goal.trail].offsetWidth;
    const cap = Math.min(COMPACT_MAX, (parts.slot.clientWidth || COMPACT_MAX) - dropsOut * DROP);
    const before = EDGE + SIGN + GAP;
    const barRoom = cap - before - END - (trail ? trail + END : 0);
    const room = goal.open ? wide - PAD * 2 - SIGN - GAP - 1 - (trail && !goal.hideTrailOpen ? trail + 14 : 0) : barRoom;
    for (const title of parts.titles) css(title, 'max-width', `${Math.max(24, Math.floor(room))}px`);
    const overflows = natural > barRoom;

    this.trailWidth = trail;
    this.trailFits = trail ? before + Math.min(natural, room) + trail + 22 : 0;
    // Even, so that both edges fall on a whole pixel.
    const width = goal.open ? wide : Math.min(cap, Math.ceil((before + Math.min(natural, room) + (trail ? END + trail : 0) + END) / 2) * 2);
    const height = goal.open ? HEAD + parts.bodies[goal.body].offsetHeight : BAR;
    const grows = height > this.h.t + 2;
    const falls = height < this.h.t - 2;
    const S = ISLAND_SPRINGS;
    const across = grows ? S.openWidth : falls ? S.closeWidth : S.moveWidth;
    this.w.to(width, ...across);
    const place = this.parts.slot.getBoundingClientRect();
    const stood = place.left + place.width / 2;
    // Its place has moved under it, because a button came or went: it stays where it was and goes on from there.
    const moved = this.stood === null ? 0 : this.stood - stood;
    this.stood = stood;
    this.shift.x += moved;
    if (moved) this.paint();
    const spare = Math.max(0, (place.width - width - dropsOut * DROP) / 2);
    const middle = goal.open ? this.onScreen(wide) : Math.round(clamp(this.env.centre(), stood - spare, stood + spare));
    this.shift.to(middle - stood, ...across);
    this.h.to(height, ...(grows ? S.openHeight : falls ? S.closeHeight : S.moveHeight));

    const veil = (pair: readonly Spring[], current: number | null, shown: boolean, coming: readonly [number, number]) =>
      pair.forEach((spring, i) => {
        const on = shown && i === current;
        spring.to(on ? 1 : 0, ...(on ? coming : S.textOut));
      });
    veil(this.titles, goal.title, true, S.textIn);
    veil(this.trails, goal.trail, !(goal.open && goal.hideTrailOpen), S.textIn);
    veil(this.bodies, goal.body, goal.open, S.bodyIn);

    this.main.set(goal.sign);
    this.away.forEach((spring, i) => {
      const out = i < dropsOut;
      spring.to(out ? 1 : 0, ...(out ? S.dropOut : S.dropIn));
      if (i < goal.drops.length) this.sides[i].set(goal.drops[i]);
    });

    if (first) {
      for (const spring of this.springs) spring.set(spring.t);
      this.aimSigns();
      for (const spring of this.main.springs) spring.set(spring.t);
    }
    this.wake();
    return { overflows };
  }

  /** One shake of the head. */
  nod(): void {
    if (this.env.reduced()) return;
    this.shake.v = 170;
    this.wake();
  }

  press(on: boolean): void {
    this.pressed.to(on ? 0.965 : 1, ...(on ? ISLAND_SPRINGS.press : ISLAND_SPRINGS.release));
    this.wake();
  }

  hover(on: boolean): void {
    this.near.to(on ? 1 : 0);
    this.wake();
  }

  /** The island follows the hand. */
  drag(axis: 'x' | 'y', dx: number, dy: number): void {
    const goal = this.goal;
    if (!goal || this.env.reduced()) return;
    this.hand ??= { axis, height: this.h.x, width: this.w.x, shift: this.shift.x };
    if (this.hand.axis === 'x') {
      if (!goal.open) this.slide.set(rubber(dx, 150));
    } else {
      const pull = goal.open ? (dy < 0 ? dy * 0.8 : rubber(dy, 90)) : rubber(dy, dy > 0 ? 260 : 14);
      const body = this.parts.bodies[goal.body].offsetHeight;
      this.h.set(Math.max(BAR - 4, this.hand.height + pull));
      if (goal.open) {
        this.bodies[goal.body].set(clamp((this.h.x - 60) / (this.hand.height * 0.7)));
      } else {
        // Pulled down, it already shows what is inside.
        const share = clamp(pull / (HEAD + (body || 120) - BAR));
        const wide = this.openWidth();
        this.w.set(mix(this.hand.width, wide, share));
        this.shift.set(mix(this.hand.shift, this.onScreen(wide) - (this.stood ?? 0), share));
        this.bodies[goal.body].set(share);
        this.away.forEach((spring) => spring.set(Math.min(spring.x, 1 - clamp(share * 4))));
      }
    }
    this.wake();
  }

  /** The hand let go, at a speed in px/s. What happens next is the next `aim`; without one it goes back. */
  release(vx: number, vy: number): void {
    const axis = this.hand?.axis;
    this.hand = null;
    this.press(false);
    if (axis === 'x') {
      this.slide.v = clamp(vx, -900, 900);
      this.slide.to(0);
    } else if (axis === 'y') {
      const speed = clamp(vy, -2200, 2200);
      if (this.goal) this.aim(this.goal);
      this.h.v = speed;
    }
    this.wake();
  }

  destroy(): void {
    this.gone = true;
    if (this.frameId !== null) (this.env.cancelFrame ?? window.cancelAnimationFrame.bind(window))(this.frameId);
    this.frameId = null;
  }

  private openWidth(): number {
    return Math.min(WIDE, this.env.viewport() - MARGIN * 2);
  }

  /** Where the middle of an open body of this width stands. */
  private onScreen(wide: number): number {
    const low = MARGIN + wide / 2;
    return Math.round(clamp(this.env.centre(), low, Math.max(low, this.env.viewport() - MARGIN - wide / 2)));
  }

  private side(): 1 | -1 {
    return this.env.rtl() ? -1 : 1;
  }

  private middle(): number {
    // The island gives half of the room that each drop takes, so the group stays in the middle.
    const given = this.away.reduce((sum, spring) => sum + clamp(spring.x, 0, 1.2), 0) * (DROP / 2);
    return this.shift.x + this.slide.x + this.shake.x - this.side() * given;
  }

  private aimSigns(): void {
    const time = this.env.reduced() ? 0.35 : this.time;
    const levels = this.levels?.() ?? [];
    this.main.aim(time, levels);
    for (const side of this.sides) side.aim(time, []);
  }

  private alive(): boolean {
    if (this.env.reduced() || !this.goal) return false;
    const sounds = this.main.name !== 'wave' || this.levels !== null;
    return (isAlive(this.main.name) && sounds) || this.sides.some((side, i) => this.away[i].t > 0 && isAlive(side.name) && side.name !== 'wave');
  }

  private wake(): void {
    if (this.frameId !== null || this.gone) return;
    this.last = 0;
    this.frameId = (this.env.requestFrame ?? window.requestAnimationFrame.bind(window))(this.frame);
  }

  private readonly frame = (now: number): void => {
    this.frameId = null;
    if (this.gone) return;
    const dt = this.last ? (now - this.last) / 1000 : 1 / 60;
    this.time += Math.min(0.034, dt);
    this.aimSigns();
    let still = true;
    if (this.env.reduced()) for (const spring of this.springs) spring.set(spring.t);
    else still = advance(this.springs, dt);
    this.paint();
    if (!still || this.alive()) {
      this.wake();
      this.last = now;
    } else {
      this.env.onRest?.();
    }
  };

  private paint(): void {
    const { parts, goal } = this;
    if (!goal) return;
    const { width, height, radius, openness: e } = silhouette(this.w, this.h);
    const side = this.side();
    const middle = this.middle();
    const x = middle - width / 2;
    const near = clamp(this.near.x) * (1 - e);
    css(parts.scale, 'transform', `scale(${(this.pressed.x * (1 + near * 0.018)).toFixed(4)})`);

    const ink = bodyPath(x, 0, width, height, radius);
    attr(parts.ink, 'd', ink);
    // The edge is one line behind all of the ink: only what reaches past the whole shape is seen of it.
    let rim = ink;

    // Each drop leaves from the end of the one before it: the first from the body, the second from the first.
    const end = middle + side * (width / 2);
    let from = { x: end - side * (height / 2), r: height / 2 };
    let inside = end - side * (BAR / 2);
    parts.drops.forEach((drop, i) => {
      const a = clamp(this.away[i].x, 0, 1.2);
      const out = a > 0.01;
      const r = mix(11, BAR / 2, clamp(a));
      const at = inside + side * DROP * a;
      const round = out ? bodyPath(at - r, BAR / 2 - r, r * 2, r * 2, r) : '';
      const neck = out && height < BAR + 8 ? neckPath(from.x, from.r, at, r, BAR / 2) : '';
      attr(drop, 'd', round);
      attr(parts.necks[i], 'd', neck);
      rim += round + neck;
      const shown = clamp((a - 0.55) / 0.35);
      const hit = parts.dropHits[i];
      css(hit, 'transform', `translateX(${px(at - TOUCH / 2)})`);
      css(hit, 'visibility', shown > 0.02 ? 'visible' : 'hidden');
      if (shown > 0.02) this.sign(parts.dropGlyphs[i], this.sides[i], shown);
      from = { x: at, r };
      inside = at;
    });
    attr(parts.rim, 'd', rim);

    for (const el of [parts.shade, parts.clip]) {
      css(el, 'width', px(width));
      css(el, 'height', px(height));
      css(el, 'transform', `translateX(${px(x)})`);
      css(el, 'border-radius', px(radius));
    }
    css(
      parts.shade,
      'box-shadow',
      `0 1px 2px rgba(0,0,0,.18), 0 ${px(mix(6, 22, e))} ${px(mix(18, 56, e))} ${px(mix(-8, -16, e))} rgba(0,0,0,${(mix(0.32, 0.5, e) + near * 0.08).toFixed(3)})`
    );

    const edge = mix(EDGE, PAD - 2, e);
    const line = mix(Math.min(height, BAR) / 2, HEAD_MIDDLE, e);
    const ownSvg = (parts.glyph.parentNode ?? parts.glyph) as SVGElement;
    css(ownSvg, 'transform', `translate(${px(side * (edge - 5))}, ${px(line - 16)})`);
    this.sign(parts.glyph, this.main, 1);
    css(parts.titleBox, 'transform', `translate(${px(side * (edge + SIGN + GAP))}, ${px(line - 12)})`);
    css(parts.trailBox, 'transform', `translate(${px(-side * mix(END, PAD, e))}, ${px(line - 12)})`);

    const veil = (element: HTMLElement, shown: number, blur: number) => {
      const o = clamp(shown);
      css(element, 'opacity', o.toFixed(3));
      css(element, 'filter', o > 0.985 ? 'none' : `blur(${px((1 - o) * blur)})`);
      css(element, 'visibility', o < 0.01 ? 'hidden' : 'visible');
      return o;
    };
    this.titles.forEach((o, i) => veil(parts.titles[i], o.x, 5));
    const fits = clamp((width - this.trailFits + 14) / 14);
    this.trails.forEach((o, i) => veil(parts.trails[i], o.x * fits, 5));
    this.bodies.forEach((spring, i) => {
      const o = veil(parts.bodies[i], spring.x * clamp((e - 0.12) / 0.6), 9);
      css(parts.bodies[i], 'transform', `translateY(${px(HEAD - (1 - o) * 10)}) scale(${(0.965 + 0.035 * o).toFixed(4)})`);
    });

    const undo = goal.undo && !goal.open ? this.trailWidth + 26 : 0;
    css(parts.hit, 'width', px(Math.max(TOUCH, width - undo)));
    css(parts.hit, 'height', `${goal.open ? HEAD : TOUCH}px`);
    css(parts.hit, 'transform', `translateX(${px(x + (side < 0 ? undo : 0))})`);
    if (parts.undo) {
      css(parts.undo, 'display', undo ? 'block' : 'none');
      css(parts.undo, 'width', px(this.trailWidth + 28));
      css(parts.undo, 'transform', `translateX(${px(side < 0 ? x : x + width - this.trailWidth - 28)})`);
    }
  }

  private sign(group: SVGElement, sign: Nuqta, alpha: number): void {
    const [track, arc, ink] = group.children;
    const colour = sign.colour();
    const { shown, part } = sign.ring();
    const glow = sign.glow();
    attr(group, 'transform', `scale(${sign.pop().toFixed(4)})`);
    attr(group, 'color', colour);
    attr(group, 'opacity', alpha.toFixed(3));
    attr(track, 'opacity', (0.24 * shown).toFixed(3));
    attr(arc, 'opacity', (part > 0.004 ? shown : 0).toFixed(3));
    attr(arc, 'stroke-dasharray', `${part.toFixed(4)} 1`);
    attr(ink, 'd', sign.path());
    css(group, 'filter', glow > 0.02 ? `drop-shadow(0 0 ${px(3.5 * glow)} ${colour})` : 'none');
  }
}
