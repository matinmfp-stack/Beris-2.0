import { SELF, type CapsuleEvent, type CapsuleEventKind, type IslandPresence, type IslandTier } from '../os/capsuleTypes.ts';

export interface CapsuleAudienceContext {
  businessId: string;
  userId: string;
  workspaceId?: string | null;
  officeIds?: readonly string[];
  warehouseIds?: readonly string[];
}

export interface CapsuleTimerState {
  startedAtIso: string;
  durationSeconds: number;
  /** Time already elapsed before the current running segment. */
  accumulatedSeconds?: number;
  /** Non-null means paused; the clock stops at this timestamp. */
  pausedAtIso?: string | null;
}

/**
 * An audience restriction is an intersection, not a union: every scope dimension
 * supplied by the event must match the current authenticated workspace context.
 * An event without an audience passes here, but only its kind is shown, never its text.
 */
export function isCapsuleEventInAudience(
  event: CapsuleEvent,
  context: CapsuleAudienceContext
): boolean {
  const audience = event.audience;
  if (!audience) return true;

  if (audience.businessIds?.length && !audience.businessIds.includes(context.businessId)) return false;
  if (audience.userIds?.length && !audience.userIds.includes(context.userId)) return false;
  if (audience.workspaceIds?.length) {
    if (!context.workspaceId || !audience.workspaceIds.includes(context.workspaceId)) return false;
  }
  if (audience.officeIds?.length) {
    const offices = new Set(context.officeIds ?? []);
    if (!audience.officeIds.some((id) => offices.has(id))) return false;
  }
  if (audience.warehouseIds?.length) {
    const warehouses = new Set(context.warehouseIds ?? []);
    if (!audience.warehouseIds.some((id) => warehouses.has(id))) return false;
  }
  return true;
}

/** Nobody sees an event that does not say what permission it needs, or whose permission the server did not grant. */
export function mayShowEvent(event: CapsuleEvent, granted: ReadonlySet<string> | null | undefined): boolean {
  if (event.permission === SELF) return true;
  return Boolean(event.permission && granted?.has(event.permission));
}

/** Its own tier, or the one its contents ask for. */
export function tierOf(event: CapsuleEvent): IslandTier {
  if (event.tier !== undefined) return event.tier;
  if (event.status === 'failed') return 1;
  if (event.draft || event.question || event.kind === 'approval') return 2;
  if (typeof event.progress === 'number') return 3;
  if (event.kind === 'cheque' || event.kind === 'stock' || event.kind === 'reminder') return 4;
  return 5;
}

/** An event is let in only when its level is above how busy the person is (0 looking, 1 typing, 2 recording). */
export function levelOf(event: CapsuleEvent): 1 | 2 | 3 {
  const tier = tierOf(event);
  return tier === 0 ? 3 : tier === 1 ? 2 : 1;
}

const PRESENCE_OF_TIER: readonly IslandPresence[] = [0, 0, 1, 1, 1, 2];

function timeOf(event: CapsuleEvent): number {
  const timestamp = Date.parse(event.updatedAtIso ?? event.startedAtIso ?? '');
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export interface IslandFilter {
  granted: ReadonlySet<string> | null | undefined;
  hiddenKinds?: readonly CapsuleEventKind[];
  presence?: IslandPresence;
}

/** What this person may and wants to see, in the order of importance. The server still authorises every action. */
export function selectCapsulePresentation(
  events: readonly CapsuleEvent[],
  context: CapsuleAudienceContext,
  { granted, hiddenKinds = [], presence = 2 }: IslandFilter
): CapsuleEvent[] {
  return events
    .filter((event) => event.status !== 'dismissed' && event.status !== 'completed')
    .filter((event) => !hiddenKinds.includes(event.kind))
    .filter((event) => (event.presence ?? PRESENCE_OF_TIER[tierOf(event)]) <= presence)
    .filter((event) => mayShowEvent(event, granted) && isCapsuleEventInAudience(event, context))
    .sort(
      (a, b) =>
        tierOf(a) - tierOf(b) ||
        Number(b.own ?? false) - Number(a.own ?? false) ||
        timeOf(b) - timeOf(a) ||
        a.id.localeCompare(b.id)
    );
}

/** A message that only replaces another stays at least this long, so they do not chase each other. */
export const MIN_STAY_MS = 1200;
/** What nobody asked for has to last this long before it is shown at all. */
export const SETTLE_MS = 350;

export interface IslandTurnInput {
  /** As selectCapsulePresentation returns them. */
  events: readonly CapsuleEvent[];
  busy: 0 | 1 | 2;
  /** What the island is showing now, and since when. */
  shown: { id: string; sinceMs: number } | null;
  /** Events that have been shown before: they may come back while the person types. */
  seen: ReadonlySet<string>;
  arrivedAt: ReadonlyMap<string, number>;
  /** What the person touched. */
  front: string | null;
  maxDrops: number;
  nowMs: number;
}

export interface IslandTurn {
  primary: CapsuleEvent | null;
  /** Running work beside the island. */
  drops: CapsuleEvent[];
  /** The first event that is held back because the person is busy; the dot takes its colour. */
  waiting: CapsuleEvent | null;
  /** Ask again after this long, or null when nothing will change by itself. */
  recheckInMs: number | null;
}

export function chooseIslandTurn(input: IslandTurnInput): IslandTurn {
  const { events, busy, shown, seen, arrivedAt, front, maxDrops, nowMs } = input;
  let recheckInMs: number | null = null;
  const askAgainIn = (ms: number) => {
    recheckInMs = recheckInMs === null ? ms : Math.min(recheckInMs, ms);
  };

  let waiting: CapsuleEvent | null = null;
  const ready = events.filter((event) => {
    if (seen.has(event.id) || event.id === front) return true;
    if (levelOf(event) <= busy) {
      waiting ??= event;
      return false;
    }
    const age = nowMs - (arrivedAt.get(event.id) ?? -Infinity);
    if (tierOf(event) >= 2 && !event.own && age < SETTLE_MS) {
      askAgainIn(SETTLE_MS - age);
      return false;
    }
    return true;
  });

  let primary = ready[0] ?? null;
  const current = shown && ready.find((event) => event.id === shown.id);
  if (primary && current && primary !== current && tierOf(primary) >= 2) {
    const left = MIN_STAY_MS - (nowMs - shown.sinceMs);
    if (left > 0) {
      primary = current;
      askAgainIn(left);
    }
  }
  const touched = front === null ? undefined : ready.find((event) => event.id === front);
  const covered = touched && touched !== primary ? primary : null;
  if (touched) primary = touched;

  const drops = ready.filter((event) => event !== primary && (event === covered ? tierOf(event) <= 3 : tierOf(event) === 3));
  return { primary, drops: drops.slice(0, maxDrops), waiting, recheckInMs };
}

/** Calculate elapsed time from timestamps so sleep/reload never resets a timer. */
export function getTimerElapsedSeconds(timer: CapsuleTimerState, nowIso: string): number {
  const start = Date.parse(timer.startedAtIso);
  const end = Date.parse(timer.pausedAtIso || nowIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return Math.max(0, timer.accumulatedSeconds ?? 0);
  const runningSeconds = Math.max(0, Math.floor((end - start) / 1000));
  return Math.max(0, Math.floor(timer.accumulatedSeconds ?? 0) + runningSeconds);
}

export function getTimerRemainingSeconds(timer: CapsuleTimerState, nowIso: string): number {
  return Math.max(0, Math.floor(timer.durationSeconds) - getTimerElapsedSeconds(timer, nowIso));
}
