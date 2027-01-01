// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { BAR, WIDE } from '../islandPhysics.ts';
import { gestureOutcome, IslandStage, type StageAim, type StageParts } from '../islandStage.ts';

const svg = (name: string) => document.createElementNS('http://www.w3.org/2000/svg', name) as SVGPathElement;
/** The ring's track, its filled part and the sign. */
const glyph = () => {
  const group = svg('g');
  group.append(svg('circle'), svg('circle'), svg('path'));
  return group;
};
const size = (el: HTMLElement, name: string, value: number) => Object.defineProperty(el, name, { value, configurable: true });

function build({ reduced = false, slotWidth = 500, slotCentre = 640, viewport = 1280, rtl = true, pageCentre = undefined as number | undefined } = {}) {
  let pending: FrameRequestCallback | null = null;
  let clock = 0;
  const div = () => document.createElement('div');
  const titles = [div(), div()] as [HTMLElement, HTMLElement];
  const trails = [div(), div()] as [HTMLElement, HTMLElement];
  const bodies = [div(), div()] as [HTMLElement, HTMLElement];
  titles.forEach((t) => size(t, 'scrollWidth', 90));
  trails.forEach((t) => size(t, 'offsetWidth', 40));
  bodies.forEach((b) => size(b, 'offsetHeight', 170));
  const slot = div();
  size(slot, 'clientWidth', slotWidth);
  slot.getBoundingClientRect = () => ({ left: slotCentre - slotWidth / 2, width: slotWidth }) as DOMRect;
  const parts: StageParts = {
    slot, scale: div(), shade: div(), clip: div(), ink: svg('path'), rim: svg('path'),
    necks: [svg('path'), svg('path')], drops: [svg('path'), svg('path')],
    glyph: glyph(), titleBox: div(), trailBox: div(), titles, trails, bodies,
    hit: document.createElement('button'), undo: null,
    dropHits: [document.createElement('button'), document.createElement('button')],
    dropGlyphs: [glyph(), glyph()],
  };
  const onRest = vi.fn();
  const stage = new IslandStage(parts, {
    rtl: () => rtl,
    reduced: () => reduced,
    viewport: () => viewport,
    centre: () => pageCentre ?? slotCentre,
    requestFrame: (f) => { pending = f; return 1; },
    cancelFrame: () => { pending = null; },
    onRest,
  });
  const step = (ms = 1000 / 60) => {
    const f = pending;
    pending = null;
    clock += ms;
    f?.(clock);
    return f !== null;
  };
  const settle = (most = 200) => {
    let n = 0;
    while (pending && n < most) { step(); n++; }
    return n;
  };
  const movePlace = (centre: number) => { pageCentre ??= slotCentre; slotCentre = centre; };
  return { stage, parts, step, settle, onRest, movePlace, isPending: () => pending !== null };
}

const rest: StageAim = { open: false, title: 0, trail: null, body: 0, sign: { sign: 'dot', tone: 'teal' }, drops: [], hideTrailOpen: false, undo: false };
const ring = { sign: 'ring', tone: 'white', part: 0.5 } as const;

describe('the stage of the island', () => {
  it('stands exactly on its size and then asks for no more frames', () => {
    const { stage, settle, isPending, onRest } = build();
    stage.aim(rest);
    settle();
    // 10 + 22 + 6 + text + 16, even so that both edges fall on a pixel.
    expect(stage.box).toMatchObject({ width: 146, height: BAR, x: -73 });
    expect(isPending()).toBe(false);
    stage.aim({ ...rest, open: true });
    onRest.mockClear();
    expect(settle()).toBeLessThan(75);
    expect(stage.box).toMatchObject({ width: WIDE, height: 220, x: -WIDE / 2 });
    expect(onRest).toHaveBeenCalledTimes(1);
    expect(isPending()).toBe(false);
  });

  it('never jumps, however fast it is opened and closed', () => {
    const { stage, settle, step } = build();
    stage.aim(rest);
    settle();
    let last = stage.box;
    let largest = 0;
    const walk = (frames: number) => {
      for (let i = 0; i < frames; i++) {
        step();
        const now = stage.box;
        largest = Math.max(largest, Math.abs(now.width - last.width) / 2, Math.abs(now.height - last.height));
        last = now;
      }
    };
    for (let i = 0; i < 3; i++) {
      stage.aim({ ...rest, open: true });
      walk(5);
      stage.aim(rest);
      walk(5);
    }
    expect(largest).toBeGreaterThan(2);
    expect(largest).toBeLessThan(40);
    settle();
    expect(stage.box).toMatchObject({ width: 146, height: BAR });
  });

  it('is there at once when the person asked for less motion', () => {
    const { stage, step, isPending } = build({ reduced: true });
    stage.aim(rest);
    step();
    stage.aim({ ...rest, open: true });
    step();
    expect(stage.box).toMatchObject({ width: WIDE, height: 220 });
    expect(isPending()).toBe(false);
    stage.aim({ ...rest, sign: { sign: 'think', tone: 'teal' } });
    step();
    expect(isPending()).toBe(false);
  });

  it('goes on drawing only while a sign is alive, and a wave only with a real sound', () => {
    const { stage, settle, isPending } = build();
    stage.aim({ ...rest, sign: { sign: 'think', tone: 'teal' } });
    settle(300);
    expect(isPending()).toBe(true);
    stage.aim({ ...rest, sign: { sign: 'wave', tone: 'teal' } });
    settle(300);
    expect(isPending()).toBe(false);
    stage.levels = () => [0, 0, 0.5, 0, 0];
    stage.aim({ ...rest, sign: { sign: 'wave', tone: 'teal' } });
    settle(300);
    expect(isPending()).toBe(true);
  });

  it('keeps the island and its drops centred together, and joins them with a neck on the way', () => {
    for (const rtl of [true, false]) {
      const { stage, settle, step, parts } = build({ rtl });
      stage.aim(rest);
      settle();
      stage.aim({ ...rest, drops: [ring] });
      let necks = 0;
      for (let i = 0; i < 12; i++) { step(); if (parts.necks[0].getAttribute('d')) necks++; }
      expect(necks).toBeGreaterThan(0);
      settle();
      expect(parts.necks[0].getAttribute('d')).toBe('');
      const one = stage.box;
      // The drop is on the far side of the text: left in Persian, right in English.
      expect(one.x).toBe(rtl ? -73 + 22 : -73 - 22);
      stage.aim({ ...rest, drops: [ring, ring] });
      settle();
      expect(stage.box.x).toBe(rtl ? -73 + 44 : -73 - 44);
      stage.aim(rest);
      settle();
      expect(stage.box.x).toBe(-73);
      expect(parts.drops[0].getAttribute('d')).toBe('');
    }
  });

  it('has one edge round all of it, also round a drop that is still on its way', () => {
    const { stage, parts, settle, step } = build();
    stage.aim(rest);
    settle();
    stage.aim({ ...rest, drops: [ring] });
    const edge = () => parts.rim.getAttribute('d') ?? '';
    let joined = 0;
    let apart = 0;
    while (step()) {
      const drop = parts.drops[0].getAttribute('d') ?? '';
      const neck = parts.necks[0].getAttribute('d') ?? '';
      expect(edge()).toContain(parts.ink.getAttribute('d'));
      if (!drop) continue;
      expect(edge()).toContain(drop);
      expect(edge()).toContain(neck);
      if (neck) joined++;
      else apart++;
    }
    expect(joined).toBeGreaterThan(3);
    expect(apart).toBeGreaterThan(3);
  });

  it('takes its drops back in while it is open', () => {
    const { stage, settle, parts } = build();
    stage.aim({ ...rest, open: true, drops: [ring] });
    settle();
    expect(parts.drops[0].getAttribute('d')).toBe('');
    expect(parts.dropHits[0].style.visibility).toBe('hidden');
  });

  it('stays inside a narrow screen when it opens off centre, and inside its place when it is closed', () => {
    const { stage, settle, parts } = build({ viewport: 390, slotWidth: 200, slotCentre: 175 });
    size(parts.titles[0], 'scrollWidth', 400);
    stage.aim(rest);
    settle();
    expect(stage.box.width).toBe(200);
    stage.aim({ ...rest, open: true });
    settle();
    expect(stage.box.width).toBe(366);
    expect(175 + stage.box.x).toBe(12);
  });

  it('stands in the middle of the page, not of the room that the buttons leave, as long as there is room', () => {
    // The buttons leave 190..690 of a page whose middle is 500.
    const { stage, settle, parts } = build({ slotCentre: 440, slotWidth: 500, pageCentre: 500 });
    const middle = () => 440 + stage.box.x + stage.box.width / 2;
    stage.aim(rest);
    settle();
    expect(middle()).toBe(500);
    stage.aim({ ...rest, drops: [ring] });
    settle();
    const drop = parseFloat(parts.dropHits[0].style.transform.slice('translateX('.length)) + 22;
    expect((440 + stage.box.x + stage.box.width + 440 + drop - BAR / 2) / 2).toBeCloseTo(500, 0);
    stage.aim({ ...rest, open: true });
    settle();
    expect(middle()).toBe(500);
  });

  it('does not move when a button beside it comes or goes', () => {
    const { stage, parts, settle, step, movePlace } = build();
    stage.aim(rest);
    settle();
    const left = () => parseFloat(parts.clip.style.transform.slice('translateX('.length));
    expect(640 + left()).toBe(567);
    movePlace(600);
    stage.aim(rest);
    // Already before the next frame, or it would flash in the wrong place for one.
    expect(600 + left()).toBe(567);
    step();
    expect(600 + left()).toBe(567);
    settle();
    expect(600 + left()).toBe(567);
  });

  it('opens under the hand from where it stands to where it will be open', () => {
    const { stage, settle } = build({ slotCentre: 300, slotWidth: 200, pageCentre: 500 });
    const middle = () => 300 + stage.box.x + stage.box.width / 2;
    stage.aim(rest);
    settle();
    const from = middle();
    stage.drag('y', 0, 7);
    expect(Math.abs(middle() - from)).toBeLessThan(12);
    stage.drag('y', 0, 4000);
    expect(middle()).toBeCloseTo(500, 0);
    stage.release(0, 0);
    settle();
    expect(middle()).toBe(from);
  });

  it('gives way to the buttons when there is no room in the middle', () => {
    const { stage, settle } = build({ slotCentre: 300, slotWidth: 200, pageCentre: 500 });
    stage.aim(rest);
    settle();
    expect(300 + stage.box.x + stage.box.width).toBe(400);
  });

  it('tells whether the title fits on the bar', () => {
    const { stage, parts } = build();
    expect(stage.aim(rest).overflows).toBe(false);
    size(parts.titles[0], 'scrollWidth', 600);
    expect(stage.aim(rest).overflows).toBe(true);
    expect(stage.aim({ ...rest, open: true }).overflows).toBe(true);
  });

  it('leaves no frame behind when it goes', () => {
    const { stage, isPending } = build();
    stage.aim({ ...rest, open: true });
    expect(isPending()).toBe(true);
    stage.destroy();
    expect(isPending()).toBe(false);
    stage.aim(rest);
    expect(isPending()).toBe(false);
  });
});

describe('what a movement of the hand means', () => {
  const hand = { moved: true, axis: 'y' as const, open: false, dx: 0, dy: 0, vx: 0, vy: 0 };
  it('is a tap when the hand hardly moved', () => {
    expect(gestureOutcome({ ...hand, moved: false })).toBe('tap');
  });
  it('opens when it is pulled down far or fast enough', () => {
    expect(gestureOutcome({ ...hand, dy: 20 })).toBe('stay');
    expect(gestureOutcome({ ...hand, dy: 40 })).toBe('open');
    expect(gestureOutcome({ ...hand, dy: 20, vy: 600 })).toBe('open');
    expect(gestureOutcome({ ...hand, dy: -60 })).toBe('stay');
  });
  it('closes when it is pushed up', () => {
    expect(gestureOutcome({ ...hand, open: true, dy: -50 })).toBe('close');
    expect(gestureOutcome({ ...hand, open: true, dy: -20 })).toBe('stay');
    expect(gestureOutcome({ ...hand, open: true, dy: 80 })).toBe('stay');
  });
  it('puts a message aside when it is pushed to either side', () => {
    expect(gestureOutcome({ ...hand, axis: 'x', dx: 120 })).toBe('dismiss');
    expect(gestureOutcome({ ...hand, axis: 'x', dx: -60, vx: -1000 })).toBe('dismiss');
    expect(gestureOutcome({ ...hand, axis: 'x', dx: 60 })).toBe('stay');
    expect(gestureOutcome({ ...hand, axis: 'x', dx: 200, open: true })).toBe('stay');
  });
});
