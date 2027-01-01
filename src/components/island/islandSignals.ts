/**
 * From what really happens in the app to events the living island can choose from. Pure: the same signals
 * always give the same events. The words are in islandFace.ts.
 */
import { SELF, type CapsuleEvent } from '../os/capsuleTypes.ts';
import type { CapsuleTimerState } from './activityPresentation.ts';
import type { IslandPersonalEvent } from './islandCompanion.ts';

/** One thing the app says: «recorded», a refusal with its reason, or a notice. */
export interface IslandMessage {
  /** New for every message, so the same sentence twice is told twice. */
  id: string;
  text: string;
  tone: 'success' | 'error' | 'info';
  atMs: number;
  /** Only for a posted invoice that can be reversed. */
  undoInvoiceId?: string;
  /** What was posted, from the books. */
  posted?: { number?: string; amountRial?: number };
  /** Who it was said to; someone who signs in right after does not read it. */
  forUserId?: string;
}

export interface IslandSignals {
  businessId: string;
  userId: string;
  workspaceId?: string | null;
  officeIds?: readonly string[];
  warehouseIds?: readonly string[];
  /** Recording since, or null. */
  voiceSinceMs: number | null;
  thinkingSinceMs: number | null;
  /** What was asked. */
  heard?: string;
  message: IslandMessage | null;
  timer: CapsuleTimerState | null;
  timerEndedAtIso: string | null;
  plan: { plan: IslandPersonalEvent; due: boolean } | null;
  isOffline: boolean;
  /** Saves that wait on this device. */
  queued: number;
  /** The figure of the page in front of the person, when it asks for attention. */
  news: { id: string; label: string; value: string } | null;
  /** Work that waits for this person, as the badge of the shell counts it. */
  waiting: number;
  /** Events other parts of the app send. They carry their own permission and audience. */
  appEvents: readonly CapsuleEvent[];
}

export const NO_SIGNALS: Omit<IslandSignals, 'businessId' | 'userId'> = {
  voiceSinceMs: null,
  thinkingSinceMs: null,
  message: null,
  timer: null,
  timerEndedAtIso: null,
  plan: null,
  isOffline: false,
  queued: 0,
  news: null,
  waiting: 0,
  appEvents: [],
};

/**
 * These all carry SELF: they are this person's own voice, saves, timer and device, or a figure that their own
 * page already shows from data the server gave them.
 */
function own(event: Pick<CapsuleEvent, 'id' | 'face' | 'tier' | 'kind'> & Partial<CapsuleEvent>): CapsuleEvent {
  return { priority: 'normal', title: '', actions: [], permission: SELF, own: true, ...event };
}

export function buildIslandEvents(signals: IslandSignals): CapsuleEvent[] {
  const events: CapsuleEvent[] = [];
  const isoOf = (ms: number) => new Date(ms).toISOString();

  if (signals.voiceSinceMs !== null) {
    events.push(own({ id: 'voice', face: 'voice', tier: 0, kind: 'command', startedAtIso: isoOf(signals.voiceSinceMs) }));
  }
  if (signals.thinkingSinceMs !== null) {
    events.push(own({ id: 'think', face: 'think', tier: 0, kind: 'command', startedAtIso: isoOf(signals.thinkingSinceMs) }));
  }
  if (signals.message) {
    const { id, atMs, tone } = signals.message;
    events.push(own({ id: `message:${id}`, face: 'message', tier: 1, kind: 'system', tone, startedAtIso: isoOf(atMs) }));
  }
  if (signals.timerEndedAtIso) {
    const at = signals.timerEndedAtIso;
    events.push(own({ id: `timer-end:${at}`, face: 'timerEnd', tier: 1, kind: 'command', startedAtIso: at }));
  }
  if (signals.timer) {
    events.push(own({ id: 'timer', face: 'timer', tier: 3, kind: 'command', presence: 0, startedAtIso: signals.timer.startedAtIso }));
  }
  if (signals.plan) {
    // What the person asked to be told at ten o'clock is, at ten, an answer to them.
    const { plan, due } = signals.plan;
    events.push(own({
      id: `plan:${plan.id}@${plan.time ?? ''}:${due ? 'due' : 'soon'}`,
      face: 'plan',
      tier: due ? 1 : 4,
      kind: 'reminder',
      presence: 0,
    }));
  }
  if (signals.isOffline || signals.queued > 0) {
    events.push(own({ id: 'offline', face: 'offline', tier: 3, kind: 'sync', own: false, presence: 0 }));
  }
  if (signals.waiting > 0) {
    events.push(own({ id: 'waiting', face: 'waiting', tier: 2, kind: 'approval', own: false }));
  }
  if (signals.news) {
    events.push(own({ id: `news:${signals.news.id}`, face: 'news', tier: 5, kind: 'system', own: false }));
  }
  return [...events, ...signals.appEvents];
}
