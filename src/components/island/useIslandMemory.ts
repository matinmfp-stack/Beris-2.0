/**
 * What the living island remembers for one person in one business, on this device only: a timer, plans, how much
 * they want to hear, and what they have already been told. Nothing here is accounting data and nothing is sent.
 */
import { useCallback, useEffect, useMemo, useReducer, useSyncExternalStore } from 'react';
import { toAsciiDigits } from '../../engine/persian.ts';
import type { CapsuleEventKind, IslandPresence } from '../os/capsuleTypes.ts';
import { getTimerElapsedSeconds, getTimerRemainingSeconds, type CapsuleTimerState } from './activityPresentation.ts';
import { getLocalDateKey, type IslandPersonalEvent } from './islandCompanion.ts';

// ---------------------------------------------------------------------------------------------
// One stored value per business and user. The text in storage is the truth, so switching the user
// can never write one person's value under another, and a second tab sees the change.
// ---------------------------------------------------------------------------------------------

const listeners = new Set<() => void>();
/** Used only where the browser refuses to store. */
const unstored = new Map<string, string | null>();

function readText(key: string): string | null {
  const kept = unstored.get(key);
  if (kept !== undefined) return kept;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeText(key: string, text: string | null): void {
  try {
    if (text === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, text);
    unstored.delete(key);
  } catch {
    unstored.set(key, text);
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** `parse` must be a constant function: it turns anything that may stand in storage into a valid value. */
function useStored<T>(
  name: string,
  businessId: string,
  userId: string,
  parse: (stored: unknown) => T
): readonly [value: T, update: (next: (current: T) => T) => void] {
  const key = `${name}.${encodeURIComponent(businessId)}.${encodeURIComponent(userId)}`;
  const text = useSyncExternalStore(subscribe, () => readText(key), () => null);
  const value = useMemo(() => parse(parseJson(text)), [text, parse]);
  const update = useCallback(
    (next: (current: T) => T) => {
      const result = next(parse(parseJson(readText(key))));
      writeText(key, result === null ? null : JSON.stringify(result));
    },
    [key, parse]
  );
  return [value, update];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// ---------------------------------------------------------------------------------------------
// Timer
// ---------------------------------------------------------------------------------------------

const MAX_TIMER_SECONDS = 8 * 60 * 60;
/** The end of a timer is told until it is seen, but not half a day later. */
const FORGET_END_MS = 12 * 60 * 60 * 1000;

const timerLength = (seconds: number) => Math.min(MAX_TIMER_SECONDS, Math.max(60, Math.floor(seconds)));

function parseTimer(stored: unknown): CapsuleTimerState | null {
  if (!isRecord(stored)) return null;
  const { startedAtIso, durationSeconds, accumulatedSeconds, pausedAtIso } = stored;
  if (typeof startedAtIso !== 'string' || !Number.isFinite(Date.parse(startedAtIso))) return null;
  if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds < 1) return null;
  return {
    startedAtIso,
    durationSeconds: timerLength(durationSeconds),
    accumulatedSeconds: typeof accumulatedSeconds === 'number' && Number.isFinite(accumulatedSeconds) ? Math.max(0, Math.floor(accumulatedSeconds)) : 0,
    pausedAtIso: typeof pausedAtIso === 'string' && Number.isFinite(Date.parse(pausedAtIso)) ? pausedAtIso : null,
  };
}

const nowIso = () => new Date().toISOString();
const isOver = (timer: CapsuleTimerState) => !timer.pausedAtIso && getTimerRemainingSeconds(timer, nowIso()) <= 0;
const endOf = (timer: CapsuleTimerState) =>
  Date.parse(timer.startedAtIso) + (timer.durationSeconds - (timer.accumulatedSeconds ?? 0)) * 1000;

export interface IslandTimer {
  /** Running or paused; null once it has ended. */
  timer: CapsuleTimerState | null;
  remaining: number;
  /** When it ended, until the person has seen it. */
  endedAtIso: string | null;
  start(seconds: number): void;
  add(seconds: number): void;
  toggle(): void;
  stop(): void;
}

export function useIslandTimer(businessId: string, userId: string): IslandTimer {
  const [stored, update] = useStored('beris.personal-timer', businessId, userId, parseTimer);
  const [tick, nextTick] = useReducer((n: number) => n + 1, 0);

  const over = stored !== null && isOver(stored);
  const running = stored !== null && !over && !stored.pausedAtIso;
  const forgotten = over && Date.now() - endOf(stored) > FORGET_END_MS;

  // On the second, so that no second is skipped or shown twice.
  useEffect(() => {
    if (!running || !stored) return;
    const into = (Date.now() - Date.parse(stored.startedAtIso)) % 1000;
    const id = window.setTimeout(nextTick, 1000 - Math.max(0, into));
    const wake = () => nextTick();
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [running, stored, tick]);

  useEffect(() => {
    if (forgotten) update(() => null);
  }, [forgotten, update]);

  const actions = useMemo(
    () => ({
      start: (seconds: number) =>
        update((current) =>
          current && !isOver(current)
            ? current.pausedAtIso
              ? fresh(seconds)
              : current
            : fresh(seconds)
        ),
      add: (seconds: number) =>
        update((current) => current && { ...current, durationSeconds: timerLength(current.durationSeconds + seconds) }),
      toggle: () =>
        update((current) => {
          if (!current) return current;
          const at = nowIso();
          return current.pausedAtIso
            ? { ...current, accumulatedSeconds: getTimerElapsedSeconds(current, at), startedAtIso: at, pausedAtIso: null }
            : { ...current, pausedAtIso: at };
        }),
      stop: () => update(() => null),
    }),
    [update]
  );

  return {
    timer: over ? null : stored,
    remaining: stored && !over ? getTimerRemainingSeconds(stored, nowIso()) : 0,
    endedAtIso: over && !forgotten ? new Date(endOf(stored)).toISOString() : null,
    ...actions,
  };
}

function fresh(seconds: number): CapsuleTimerState {
  return { startedAtIso: nowIso(), durationSeconds: timerLength(seconds), accumulatedSeconds: 0, pausedAtIso: null };
}

// ---------------------------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------------------------

const MAX_PLANS = 60;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A day that exists: anything else would break the calendar that has to write it out. */
const isDateKey = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T12:00:00`));

function parsePlans(stored: unknown): IslandPersonalEvent[] {
  if (!Array.isArray(stored)) return [];
  return stored
    .filter(isRecord)
    .filter((item) => typeof item.id === 'string' && typeof item.title === 'string' && isDateKey(item.dateKey))
    .map((item) => ({
      id: item.id as string,
      title: item.title as string,
      dateKey: item.dateKey as string,
      time: typeof item.time === 'string' && TIME.test(item.time) ? item.time : undefined,
      done: item.done === true,
      createdAtIso: typeof item.createdAtIso === 'string' ? item.createdAtIso : '',
    }))
    .slice(-MAX_PLANS);
}

const newId = () => `plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const clockOf = (date: Date) => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

export interface IslandPlans {
  plans: IslandPersonalEvent[];
  add(title: string, dateKey: string, time?: string): void;
  toggle(id: string): void;
  remove(id: string): void;
  /** Put it off until so many minutes from now. */
  snooze(id: string, minutes: number): void;
}

export function useIslandPlans(businessId: string, userId: string): IslandPlans {
  const [plans, update] = useStored('beris.island-calendar', businessId, userId, parsePlans);
  const actions = useMemo(() => {
    const change = (id: string, edit: (plan: IslandPersonalEvent) => IslandPersonalEvent) =>
      update((current) => current.map((plan) => (plan.id === id ? edit(plan) : plan)));
    return {
      add: (title: string, dateKey: string, time?: string) =>
        update((current) => {
          const today = getLocalDateKey();
          // What was done on an earlier day makes room first.
          const kept = current.filter((plan) => !(plan.done && plan.dateKey < today));
          return [...kept, { id: newId(), title, dateKey, time, createdAtIso: nowIso() }].slice(-MAX_PLANS);
        }),
      toggle: (id: string) => change(id, (plan) => ({ ...plan, done: !plan.done })),
      remove: (id: string) => update((current) => current.filter((plan) => plan.id !== id)),
      snooze: (id: string, minutes: number) =>
        change(id, (plan) => {
          const at = new Date(Date.now() + minutes * 60_000);
          return { ...plan, dateKey: getLocalDateKey(at), time: clockOf(at), done: false };
        }),
    };
  }, [update]);
  return { plans, ...actions };
}

/** «۱۶:۳۰ تماس با مشتری» or «ساعت ۹ تحویل بار»: the time is taken only from the beginning. Null when there is nothing to note. */
export function parsePlanInput(text: string): { title: string; time?: string } | null {
  const clean = text.trim();
  const found = /^(?:ساعت\s+)?(\d{1,2}):(\d{2})(?:\s+|$)/.exec(toAsciiDigits(clean)) ?? /^ساعت\s+(\d{1,2})()(?:\s+|$)/.exec(toAsciiDigits(clean));
  if (found) {
    const time = `${found[1].padStart(2, '0')}:${found[2] || '00'}`;
    const title = clean.slice(found[0].length).trim();
    if (TIME.test(time)) return title ? { title, time } : null;
  }
  return clean ? { title: clean, time: undefined } : null;
}

/** How long before its time a plan is brought up, and how long after. */
const SOON_MS = 10 * 60_000;
const LATE_MS = 60 * 60_000;

export const planTimeMs = (plan: IslandPersonalEvent): number =>
  plan.time ? new Date(`${plan.dateKey}T${plan.time}:00`).getTime() : Number.NaN;

/** The id a plan is told under; being told that it is near does not use up being told that it is time. */
export const planTellId = (plan: IslandPersonalEvent, due: boolean): string =>
  `plan:${plan.id}@${plan.dateKey}T${plan.time ?? ''}:${due ? 'due' : 'soon'}`;

export function nextPlan(
  plans: readonly IslandPersonalEvent[],
  nowMs: number,
  told: (id: string) => boolean
): { plan: IslandPersonalEvent; due: boolean } | null {
  return plans
    .filter((plan) => !plan.done && plan.time)
    .map((plan) => ({ plan, left: planTimeMs(plan) - nowMs }))
    // A plan written down after its time is a note.
    .filter(({ plan, left }) => left <= SOON_MS && left > -LATE_MS && !(Date.parse(plan.createdAtIso) > planTimeMs(plan)))
    .map(({ plan, left }) => ({ plan, left, due: left <= 0 }))
    .filter(({ plan, due }) => !told(planTellId(plan, due)))
    .sort((a, b) => a.left - b.left)
    .map(({ plan, due }) => ({ plan, due }))[0] ?? null;
}

// ---------------------------------------------------------------------------------------------
// Preferences and what was told
// ---------------------------------------------------------------------------------------------

/** The kinds a person can switch off; older versions could hide others, with no way back in this one. */
export const SWITCHABLE_KINDS = ['cheque', 'stock', 'reminder'] as const satisfies readonly CapsuleEventKind[];

export interface IslandPrefs {
  presence: IslandPresence;
  /** Resting the mouse on the island opens it. */
  hover: boolean;
  hiddenKinds: CapsuleEventKind[];
}

function parsePrefs(stored: unknown): IslandPrefs {
  const value = isRecord(stored) ? stored : {};
  return {
    presence: value.presence === 0 || value.presence === 2 ? value.presence : 1,
    hover: value.hover !== false,
    hiddenKinds: Array.isArray(value.hiddenKinds) ? SWITCHABLE_KINDS.filter((kind) => (value.hiddenKinds as unknown[]).includes(kind)) : [],
  };
}

export function useIslandPrefs(businessId: string, userId: string): { prefs: IslandPrefs; set(change: Partial<IslandPrefs>): void } {
  const [prefs, update] = useStored('beris.activity-prefs', businessId, userId, parsePrefs);
  const set = useCallback((change: Partial<IslandPrefs>) => update((current) => ({ ...current, ...change })), [update]);
  return { prefs, set };
}

interface Told {
  ids: Record<string, string>;
  waiting: { day: string; count: number } | null;
}

function parseTold(stored: unknown): Told {
  const value = isRecord(stored) ? stored : {};
  const ids = isRecord(value.ids) ? Object.fromEntries(Object.entries(value.ids).filter(([, day]) => typeof day === 'string')) : {};
  const { waiting } = value;
  return {
    ids: ids as Record<string, string>,
    waiting:
      isRecord(waiting) && typeof waiting.day === 'string' && typeof waiting.count === 'number'
        ? { day: waiting.day, count: waiting.count }
        : null,
  };
}

export function useIslandTold(businessId: string, userId: string) {
  const [state, update] = useStored('beris.island-told', businessId, userId, parseTold);
  const told = useCallback((id: string) => Object.hasOwn(state.ids, id), [state]);
  const tell = useCallback(
    (id: string) =>
      update((current) => {
        const weekAgo = getLocalDateKey(new Date(Date.now() - 7 * 86_400_000));
        const recent = Object.entries(current.ids).filter(([, day]) => day >= weekAgo);
        return { ...current, ids: { ...Object.fromEntries(recent), [id]: getLocalDateKey() } };
      }),
    [update]
  );
  const waitingIsNew = useCallback(
    (count: number) => count > 0 && (state.waiting?.day !== getLocalDateKey() || count > state.waiting.count),
    [state]
  );
  const tellWaiting = useCallback(
    (count: number) => update((current) => ({ ...current, waiting: { day: getLocalDateKey(), count } })),
    [update]
  );
  return { told, tell, waitingIsNew, tellWaiting, toldWaiting: state.waiting };
}
