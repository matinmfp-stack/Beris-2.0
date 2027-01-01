import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import type { IslandFace } from './islandFace.ts';
import { gestureOutcome, IslandStage } from './islandStage.ts';
import type { SignState } from './nuqta.ts';
import { ISLAND_ROOT_ATTRIBUTE } from './useIslandBusy.ts';

export interface SurfaceDrop {
  id: string;
  label: string;
  sign: SignState;
}

export interface IslandSurfaceProps {
  isEn: boolean;
  face: IslandFace;
  /** Changes when the island speaks of something else; a clock that ticks keeps it. */
  faceId: string;
  faceName: string;
  open: 'no' | 'hover' | 'pinned' | 'auto';
  body: ReactNode;
  drops: readonly SurfaceDrop[];
  levels?: (() => readonly number[]) | null;
  canHover: boolean;
  /** Stand above an open dialog; otherwise the island is part of the header, which lies under it. */
  above: boolean;
  onToggle: () => void;
  onOpen: () => void;
  /** `elsewhere`: the person pressed something else, which may not have been about the island. */
  onClose: (elsewhere?: boolean) => void;
  onHover: (inside: boolean) => void;
  onPutAside: () => void;
  onUndo: () => void;
  onDrop: (id: string) => void;
  /** The title of this face does not fit on the bar. */
  onOverflow: (faceId: string) => void;
}

const DROPS = [0, 1] as const;
const SIDES = [0, 1] as const;
/** The mouse opens the island by resting on it, not by passing. */
const REST_MS = 260;
const STILL_MS = 60;
const LEAVE_MS = 220;
const SLOP = 6;

/**
 * Two places for one content: when the key changes, the new content takes the other place and the old one stays
 * as it was until the stage has faded it out. With the same key the content is refreshed where it is.
 */
function useTwoSides<T>(key: string, value: T): { current: 0 | 1; sides: [T | null, T | null]; forget: () => void } {
  const last = useRef(value);
  const [kept, setKept] = useState<{ key: string; current: 0 | 1; old: T | null }>({ key, current: 0, old: null });
  let now = kept;
  if (kept.key !== key) {
    now = { key, current: kept.current === 0 ? 1 : 0, old: last.current };
    setKept(now);
  }
  useLayoutEffect(() => {
    last.current = value;
  });
  const forget = useCallback(() => setKept((was) => (was.old === null ? was : { ...was, old: null })), []);
  return { current: now.current, sides: now.current === 0 ? [value, now.old] : [now.old, value], forget };
}

interface Hand {
  id: number;
  x: number;
  y: number;
  at: number;
  dx: number;
  dy: number;
  vx: number;
  vy: number;
  axis: 'x' | 'y' | null;
}

/** The elements of the island and the hand on them. What it says and whether it is open is decided outside. */
export function IslandSurface(props: IslandSurfaceProps) {
  const { isEn, face, faceId, open, drops } = props;
  const isOpen = open !== 'no';
  const latest = useRef(props);
  latest.current = props;

  const [peek, setPeek] = useState(false);
  const [bodyUp, setBodyUp] = useState(isOpen);
  if ((isOpen || peek) && !bodyUp) setBodyUp(true);

  const title = useTwoSides(face.title, face.title);
  const trail = useTwoSides(face.trail === undefined ? '' : face.ticking ? `${faceId}~` : face.trail, face.trail ?? '');
  const body = useTwoSides(`${faceId}/${face.body.kind}`, props.body);
  const edgeId = useId();

  const root = useRef<HTMLDivElement>(null);
  const el = useRef<Record<string, HTMLElement | SVGElement | null>>({});
  const at = (name: string) => (node: HTMLElement | SVGElement | null) => {
    el.current[name] = node;
  };
  const stage = useRef<IslandStage | null>(null);

  // The top layer of the page is above every dialog, and going there does not build the island anew.
  const lifted = useRef(false);
  const standAbove = () => {
    const node = root.current;
    const slot = node?.parentElement;
    if (!node || !slot || typeof node.showPopover !== 'function') return;
    const place = slot.getBoundingClientRect();
    node.style.left = `${place.left + place.width / 2}px`;
    node.style.top = `${place.top + 2}px`;
    if (lifted.current) return;
    lifted.current = true;
    node.setAttribute('popover', 'manual');
    node.showPopover();
  };
  const standInHeader = () => {
    const node = root.current;
    if (!node || !lifted.current) return;
    lifted.current = false;
    node.hidePopover();
    node.removeAttribute('popover');
    node.style.left = '';
    node.style.top = '';
  };
  const headerAgain = useRef(standInHeader);

  // ---- the stage -------------------------------------------------------------------------------

  const { forget: forgetTitle } = title;
  const { forget: forgetTrail } = trail;
  const { forget: forgetBody } = body;
  const restingState = useRef({ isOpen, peek });
  restingState.current = { isOpen, peek };

  useLayoutEffect(() => {
    const slot = root.current?.parentElement;
    if (!slot) return;
    const html = (name: string) => el.current[name] as HTMLElement;
    const svg = (name: string) => el.current[name] as SVGElement;
    const calm = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    const made = new IslandStage(
      {
        slot,
        scale: html('scale'),
        shade: html('shade'),
        clip: html('clip'),
        ink: svg('ink'),
        rim: svg('rim'),
        necks: DROPS.map((i) => svg(`neck${i}`)),
        drops: DROPS.map((i) => svg(`drop${i}`)),
        glyph: svg('glyph'),
        titleBox: html('titleBox'),
        trailBox: html('trailBox'),
        titles: [html('title0'), html('title1')],
        trails: [html('trail0'), html('trail1')],
        bodies: [html('body0'), html('body1')],
        hit: html('hit'),
        undo: html('undo'),
        dropHits: DROPS.map((i) => html(`dropHit${i}`)),
        dropGlyphs: DROPS.map((i) => svg(`dropGlyph${i}`)),
      },
      {
        rtl: () => !latest.current.isEn,
        reduced: () => calm?.matches ?? false,
        viewport: () => window.innerWidth,
        centre: () => {
          const page = (slot.closest('header') ?? slot).getBoundingClientRect();
          return page.left + page.width / 2;
        },
        onRest: () => {
          if (!latest.current.above) headerAgain.current();
          forgetTitle();
          forgetTrail();
          forgetBody();
          if (!restingState.current.isOpen && !restingState.current.peek) setBodyUp(false);
        },
      }
    );
    stage.current = made;
    return () => {
      made.destroy();
      stage.current = null;
    };
  }, [forgetTitle, forgetTrail, forgetBody]);

  const aim = () => {
    const made = stage.current;
    if (!made) return;
    if (props.above || lifted.current) standAbove();
    made.levels = props.levels ?? null;
    const { overflows } = made.aim({
      open: isOpen,
      title: title.current,
      trail: face.trail === undefined ? null : trail.current,
      body: body.current,
      sign: face,
      drops: drops.map((drop) => drop.sign),
      hideTrailOpen: face.body.kind === 'timer' || Boolean(face.undo),
      undo: Boolean(face.undo),
    });
    if (overflows && !isOpen) props.onOverflow(faceId);
  };
  const aimLatest = useRef(aim);
  aimLatest.current = aim;
  useLayoutEffect(() => aimLatest.current());

  // Sizes that change without a render: the place in the header, the body, the font arriving.
  useEffect(() => {
    const again = () => aimLatest.current();
    void document.fonts?.ready.then(again);
    window.addEventListener('resize', again);
    if (typeof ResizeObserver === 'undefined') return () => window.removeEventListener('resize', again);
    const watch = new ResizeObserver(again);
    const slot = root.current?.parentElement;
    for (const node of [slot, el.current.body0, el.current.body1]) if (node) watch.observe(node);
    return () => {
      window.removeEventListener('resize', again);
      watch.disconnect();
    };
  }, []);

  const nodFor = face.nod ? faceId : null;
  useEffect(() => {
    if (nodFor) stage.current?.nod();
  }, [nodFor]);

  // ---- focus -----------------------------------------------------------------------------------

  const focusInside = useRef(false);
  useLayoutEffect(() => {
    if (isOpen || !focusInside.current) return;
    focusInside.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || el.current.clip?.contains(active)) {
      (el.current.hit as HTMLElement | null)?.focus({ preventScroll: true });
    }
  }, [isOpen]);
  // One body gives its place to another: whoever was in the first goes on in the second.
  const side = body.current;
  useLayoutEffect(() => {
    const next = el.current[`body${side}`];
    const active = document.activeElement;
    if (isOpen && active && el.current.clip?.contains(active) && !next?.contains(active)) {
      (next as HTMLElement | null)?.focus({ preventScroll: true });
    }
  }, [isOpen, side]);

  useEffect(() => {
    if (!isOpen) return;
    const press = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) latest.current.onClose(true);
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && event.target === document.body) latest.current.onClose();
    };
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('keydown', key);
    };
  }, [isOpen]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !isOpen) return;
    event.preventDefault();
    event.stopPropagation();
    props.onClose();
  };

  // ---- the mouse -------------------------------------------------------------------------------

  const mouse = useRef({ rest: 0, leave: 0, movedAt: 0, blocked: false });
  useEffect(() => {
    const timers = mouse.current;
    return () => {
      window.clearTimeout(timers.rest);
      window.clearTimeout(timers.leave);
    };
  }, []);

  const waitForRest = (ms: number) => {
    const m = mouse.current;
    window.clearTimeout(m.rest);
    m.rest = window.setTimeout(() => {
      m.rest = 0;
      if (latest.current.open !== 'no' || !latest.current.canHover || m.blocked || hand.current) return;
      if (Date.now() - m.movedAt < STILL_MS) waitForRest(STILL_MS);
      else latest.current.onHover(true);
    }, ms);
  };

  const onEnter = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    window.clearTimeout(mouse.current.leave);
    stage.current?.hover(true);
  };
  const onLeave = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    const m = mouse.current;
    window.clearTimeout(m.rest);
    window.clearTimeout(m.leave);
    m.rest = 0;
    m.blocked = false;
    stage.current?.hover(false);
    if (open === 'hover') m.leave = window.setTimeout(() => latest.current.onHover(false), LEAVE_MS);
  };

  // ---- the hand --------------------------------------------------------------------------------

  const hand = useRef<Hand | null>(null);
  const dragged = useRef(false);

  const onDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    dragged.current = false;
    hand.current = { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, dx: 0, dy: 0, vx: 0, vy: 0, axis: null };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (!isOpen) stage.current?.press(true);
  };

  const onMove = (event: PointerEvent) => {
    const h = hand.current;
    if (!h) {
      if (event.pointerType !== 'mouse' || event.buttons !== 0 || isOpen || !props.canHover || mouse.current.blocked) return;
      mouse.current.movedAt = Date.now();
      if (!mouse.current.rest) waitForRest(REST_MS);
      return;
    }
    if (event.pointerId !== h.id) return;
    const dx = event.clientX - h.x;
    const dy = event.clientY - h.y;
    const ms = Math.max(1, event.timeStamp - h.at);
    h.vx = (h.vx + ((dx - h.dx) / ms) * 1000) / 2;
    h.vy = (h.vy + ((dy - h.dy) / ms) * 1000) / 2;
    h.at = event.timeStamp;
    h.dx = dx;
    h.dy = dy;
    if (!h.axis) {
      if (Math.hypot(dx, dy) < SLOP) return;
      h.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      dragged.current = true;
      stage.current?.press(false);
      if (h.axis === 'y' && !isOpen && dy > 0) setPeek(true);
    }
    stage.current?.drag(h.axis, dx, dy);
  };

  const onUp = (event: PointerEvent, cancelled = false) => {
    const h = hand.current;
    if (!h || event.pointerId !== h.id) return;
    hand.current = null;
    const still = event.timeStamp - h.at > 80;
    const vx = still ? 0 : h.vx;
    const vy = still ? 0 : h.vy;
    const outcome = cancelled
      ? 'stay'
      : gestureOutcome({ moved: h.axis !== null, axis: h.axis ?? 'y', open: isOpen, dx: h.dx, dy: h.dy, vx, vy });
    stage.current?.release(vx, vy);
    setPeek(false);
    if (outcome === 'open') props.onOpen();
    else if (outcome === 'close') props.onClose();
    else if (outcome === 'dismiss') props.onPutAside();
  };

  /** A press without a drag, or Enter and the space bar. */
  const onClick = (event: MouseEvent) => {
    if (dragged.current && event.detail > 0) {
      dragged.current = false;
      return;
    }
    dragged.current = false;
    window.clearTimeout(mouse.current.rest);
    mouse.current.rest = 0;
    // Closed under the mouse, it stays closed until the mouse has left.
    if (open === 'pinned' || open === 'auto') mouse.current.blocked = true;
    props.onToggle();
  };

  return (
    <div
      ref={root}
      {...{ [ISLAND_ROOT_ATTRIBUTE]: '' }}
      className="isl"
      data-testid="beris-activity-capsule"
      data-face={props.faceName}
      data-tone={face.tone}
      data-open={open}
      dir={isEn ? 'ltr' : 'rtl'}
      onKeyDown={onKeyDown}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      <div ref={at('scale')} className="isl-scale">
        <div ref={at('shade')} className="isl-shade" aria-hidden="true" />
        <svg className="isl-ink" viewBox="-300 -20 600 60" width="600" height="60" aria-hidden="true">
          <defs>
            <linearGradient id={edgeId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="isl-edge-top" />
              <stop offset="1" className="isl-edge-end" />
            </linearGradient>
          </defs>
          <path ref={at('rim')} className="isl-rim" stroke={`url(#${edgeId})`} />
          {DROPS.map((i) => <path key={`d${i}`} ref={at(`drop${i}`)} />)}
          {DROPS.map((i) => <path key={`n${i}`} ref={at(`neck${i}`)} />)}
          <path ref={at('ink')} />
        </svg>
        <button
          ref={at('hit') as Ref<HTMLButtonElement>}
          type="button"
          data-testid="island-bar"
          className="isl-hit isl-bar"
          aria-expanded={isOpen}
          aria-label={isOpen ? `${face.name}. ${isEn ? 'Close' : 'بستن'}` : face.label}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={(event) => onUp(event, true)}
          onClick={onClick}
        />
        <button
          ref={at('undo') as Ref<HTMLButtonElement>}
          type="button"
          className="isl-hit isl-undo"
          hidden={!face.undo}
          tabIndex={face.undo && !isOpen ? undefined : -1}
          onClick={props.onUndo}
        >
          {face.undo && !isOpen ? face.trail : null}
        </button>
        <div
          ref={at('clip')}
          className="isl-clip"
          onFocus={() => {
            focusInside.current = true;
          }}
          onBlur={(event) => {
            if (event.relatedTarget) focusInside.current = el.current.clip?.contains(event.relatedTarget) ?? false;
          }}
        >
          <svg className="isl-glyph" viewBox="-16 -16 32 32" aria-hidden="true">
            <Sign groupRef={at('glyph')} />
          </svg>
          <div ref={at('titleBox')} className="isl-title-box" aria-hidden="true">
            {SIDES.map((i) => <span key={i} ref={at(`title${i}`)} className="isl-title">{title.sides[i]}</span>)}
          </div>
          <div ref={at('trailBox')} className="isl-trail-box" aria-hidden="true">
            {SIDES.map((i) => (
              <span key={i} ref={at(`trail${i}`)} className="isl-trail" data-undo={(face.undo && i === trail.current) || undefined}>
                {trail.sides[i]}
              </span>
            ))}
          </div>
          {SIDES.map((i) => (
            <div
              key={i}
              ref={at(`body${i}`)}
              className="isl-body"
              role="group"
              aria-label={i === body.current ? face.title : undefined}
              tabIndex={-1}
              inert={!isOpen || i !== body.current}
            >
              {bodyUp ? body.sides[i] : null}
            </div>
          ))}
        </div>
        {DROPS.map((i) => (
          <button
            key={i}
            ref={at(`dropHit${i}`) as Ref<HTMLButtonElement>}
            type="button"
            className="isl-hit isl-drop"
            aria-label={drops[i]?.label}
            disabled={!drops[i] || isOpen}
            onClick={() => {
              const drop = drops[i];
              if (!drop) return;
              // The drop goes into the island, and the keyboard with it.
              if (document.activeElement === el.current[`dropHit${i}`]) (el.current.hit as HTMLElement).focus({ preventScroll: true });
              props.onDrop(drop.id);
            }}
          >
            <svg viewBox="-20 -20 40 40" width="44" height="44" aria-hidden="true">
              <Sign groupRef={at(`dropGlyph${i}`)} />
            </svg>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Track, filled part and sign, in the order the stage expects. */
function Sign({ groupRef }: { groupRef: (node: SVGGElement | null) => void }) {
  return (
    <g ref={groupRef}>
      <circle r="9.2" fill="none" stroke="currentColor" strokeWidth="2.3" />
      <circle r="9.2" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" pathLength="1" transform="rotate(-90)" />
      <path fill="currentColor" />
    </g>
  );
}
