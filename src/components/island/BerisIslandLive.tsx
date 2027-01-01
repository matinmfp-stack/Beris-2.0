import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../i18n/index.tsx';
import type { CapsuleEvent } from '../os/capsuleTypes.ts';
import { chooseIslandTurn, selectCapsulePresentation, type CapsuleAudienceContext } from './activityPresentation.ts';
import { getLocalDateKey } from './islandCompanion.ts';
import { islandFace, panelFace, restFace, type IslandFace, type IslandFaceContext, type IslandPanel } from './islandFace.ts';
import { buildIslandEvents, type IslandMessage, type IslandSignals } from './islandSignals.ts';
import { IslandSurface, type SurfaceDrop } from './IslandSurface.tsx';
import {
  BERIS_CAPSULE_PREFERENCES_EVENT,
  BERIS_TIMER_REQUEST_EVENT,
  ISLAND_HEADER_SLOT_ID,
  ISLAND_MOBILE_CAPSULE_SLOT_ID,
} from './slotIds.ts';
import { useIslandBusy } from './useIslandBusy.ts';
import { nextPlan, planTellId, useIslandPlans, useIslandPrefs, useIslandTimer, useIslandTold } from './useIslandMemory.ts';
import { IslandBody } from './views/IslandBody.tsx';
import './island-live.css';

export interface BerisIslandLiveProps {
  businessId: string;
  userId: string;
  workspaceId?: string | null;
  officeIds?: readonly string[];
  warehouseId?: string | null;
  isEn?: boolean;
  /** What the server granted; null while it is not known, and then nothing that needs a permission is shown. */
  grantedPermissions?: ReadonlySet<string> | null;
  isRecordingVoice?: boolean;
  /** Loudness of the microphone in five bands, 0..1. */
  voiceLevels?: (() => readonly number[]) | null;
  commandBusy?: boolean;
  /** What was asked. */
  heard?: string;
  /** The last thing the app said. The island keeps it as long as it needs and forgets it itself. */
  message?: IslandMessage | null;
  isOffline?: boolean;
  pendingQueueCount?: number;
  /** Work that waits for this person. */
  waitingCount?: number;
  news?: { id: string; label: string; value: string } | null;
  capsuleEvent?: CapsuleEvent | null;
  backgroundTasks?: readonly CapsuleEvent[];
  onFinishVoice?: () => void;
  onCancelVoice?: () => void;
  onCancelCommand?: () => void;
  onUndoInvoice?: (invoiceId: string) => void;
  onAction?: (event: CapsuleEvent, actionId: string) => void;
  onDismiss?: (eventId: string) => void;
  onOpenTarget?: (target: NonNullable<CapsuleEvent['target']>) => void;
  onOpenWaiting?: () => void;
  onPickFile?: () => void;
}

/** The living island in the header. Everything in it belongs to one person in one business, so a switch starts it anew. */
export function BerisIslandLive(props: BerisIslandLiveProps) {
  return <Island key={JSON.stringify([props.businessId, props.userId])} {...props} />;
}

/** The header changes at `md`, which is 48rem: with larger letters in the browser that is more than 768 px. */
const NARROW = 'not all and (min-width: 48rem)';

/** The place in the header that is in use at this width. */
function useSlot(): HTMLElement | null {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const look = useCallback(() => {
    const narrow = typeof window.matchMedia === 'function' && window.matchMedia(NARROW).matches;
    setSlot(document.getElementById(narrow ? ISLAND_MOBILE_CAPSULE_SLOT_ID : ISLAND_HEADER_SLOT_ID));
  }, []);
  // After every render too: the header may have been drawn anew.
  useEffect(look);
  useEffect(() => {
    window.addEventListener('resize', look);
    return () => window.removeEventListener('resize', look);
  }, [look]);
  return slot;
}

/** Since when something has been going on, or null. */
function useSince(on: boolean): number | null {
  const [since, setSince] = useState<number | null>(on ? Date.now() : null);
  if (on === (since !== null)) return since;
  const next = on ? Date.now() : null;
  setSince(next);
  return next;
}

const PANELS: Readonly<Record<string, IslandPanel>> = { 'panel:presets': 'presets', 'panel:calendar': 'calendar', 'panel:customize': 'customize' };
const REST = 'rest';

const LONG_TEXT = 60;
/** An older message than this was told before the island was there. */
const MESSAGE_MS = 12_000;
const WAITING_MS = 8_000;
const NEWS_MS = 5_000;
/** Opened by the mouse for less than this, a message does not count as read. */
const READ_MS = 1_000;
/** Work that appears this soon after the person's own save is theirs. */
const OWN_WORK_MS = 10_000;

interface Opening {
  /** `hover` closes when the mouse leaves, `auto` opened by itself, `pinned` was opened by the person. */
  how: 'hover' | 'pinned' | 'auto';
  /** The id of an event, REST or one of PANELS: what is open stays what it is until it is closed. */
  on: string;
  sinceMs: number;
}

/** How long the island shows this by itself; null: until it is seen or ends. */
function lifeOf(event: CapsuleEvent, message: IslandMessage | null): number | null {
  if (event.face === 'waiting') return WAITING_MS;
  if (event.face === 'news') return NEWS_MS;
  if (event.face !== 'message' || !message || message.tone === 'error') return null;
  // A reversal is offered for the same few seconds whatever the length of the text.
  return message.text.length > LONG_TEXT && !message.undoInvoiceId ? MESSAGE_MS : 6_000;
}

/** When a text is too long for the bar, or the body would only repeat it, the open head names it instead. */
function whenOpen(face: IslandFace, tooLong: boolean): IslandFace {
  const { body, heading, title } = face;
  if (!heading || body.kind !== 'figure') return face;
  const repeats = body.text === title;
  if (!tooLong && !repeats) return face;
  return { ...face, title: heading, body: repeats ? body : { ...body, text: [title, body.text].filter(Boolean).join('\n') } };
}

function Island(props: BerisIslandLiveProps) {
  const { businessId, userId, isEn = false, grantedPermissions: granted = null, pendingQueueCount = 0, waitingCount = 0 } = props;
  const { formatMoney } = useI18n();
  const slot = useSlot();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const nowMs = Date.now();

  const timer = useIslandTimer(businessId, userId);
  const plans = useIslandPlans(businessId, userId);
  const { prefs, set: setPrefs } = useIslandPrefs(businessId, userId);
  const memory = useIslandTold(businessId, userId);
  const busy = useIslandBusy(Boolean(props.commandBusy));
  const voiceSinceMs = useSince(Boolean(props.isRecordingVoice));
  const thinkingSinceMs = useSince(Boolean(props.commandBusy));

  const [opening, setOpening] = useState<Opening | null>(null);
  const openOn = useCallback((on: string, how: Opening['how'] = 'pinned') => setOpening({ how, on, sinceMs: Date.now() }), []);

  // ---- the last message ------------------------------------------------------------------------

  const [held, setHeld] = useState<{ seenId: string | null; message: IslandMessage | null }>({ seenId: null, message: null });
  const incoming = props.message;
  if (incoming && incoming.id !== held.seenId) {
    const mine = (incoming.forUserId ?? userId) === userId && nowMs - incoming.atMs < MESSAGE_MS;
    setHeld({ seenId: incoming.id, message: mine ? incoming : held.message });
  }
  const message = held.message;

  // ---- what is going on ------------------------------------------------------------------------

  const newsTellId = props.news ? `news:${props.news.id}:${props.news.value}:${getLocalDateKey()}` : '';
  const signals: IslandSignals & CapsuleAudienceContext = {
    businessId,
    userId,
    workspaceId: props.workspaceId,
    officeIds: props.officeIds,
    warehouseIds: props.warehouseId ? [props.warehouseId] : [],
    voiceSinceMs,
    thinkingSinceMs,
    heard: props.heard,
    message,
    timer: timer.timer,
    timerEndedAtIso: timer.endedAtIso,
    plan: nextPlan(plans.plans, nowMs, memory.told),
    isOffline: Boolean(props.isOffline),
    queued: pendingQueueCount,
    news: props.news && !memory.told(newsTellId) ? props.news : null,
    waiting: waitingCount,
    appEvents: [...(props.capsuleEvent ? [props.capsuleEvent] : []), ...(props.backgroundTasks ?? [])],
  };
  const [aside, setAside] = useState<ReadonlySet<string>>(new Set());
  const asideId = (event: CapsuleEvent) => `${event.id}\n${event.signature ?? ''}`;
  const events = selectCapsulePresentation(
    buildIslandEvents({ ...signals, waiting: memory.waitingIsNew(waitingCount) ? waitingCount : 0 }),
    signals,
    { granted, hiddenKinds: prefs.hiddenKinds, presence: prefs.presence }
  ).filter((event) => !aside.has(asideId(event)));

  // ---- whose turn it is ------------------------------------------------------------------------

  const history = useRef({
    started: false,
    shown: null as { id: string; sinceMs: number } | null,
    seen: new Set<string>(),
    arrivedAt: new Map<string, number>(),
  });
  const past = history.current;
  const ownTools = opening !== null && (opening.on === REST || opening.on in PANELS);
  const turn = chooseIslandTurn({
    events,
    busy: voiceSinceMs !== null ? 2 : busy.outside ? 1 : 0,
    shown: past.shown,
    seen: past.seen,
    arrivedAt: new Map(events.map((event) => [event.id, past.arrivedAt.get(event.id) ?? (past.started ? nowMs : -Infinity)])),
    front: ownTools ? null : (opening?.on ?? null),
    maxDrops: slot?.id === ISLAND_MOBILE_CAPSULE_SLOT_ID ? 1 : 2,
    nowMs,
  });
  const primary = ownTools ? null : turn.primary;
  const currentId = primary?.id ?? REST;

  useEffect(() => {
    const now = Date.now();
    const present = new Set(events.map((event) => event.id));
    for (const event of events) if (!past.arrivedAt.has(event.id)) past.arrivedAt.set(event.id, past.started ? now : -Infinity);
    for (const id of past.arrivedAt.keys()) if (!present.has(id)) past.arrivedAt.delete(id);
    for (const id of past.seen) if (!present.has(id)) past.seen.delete(id);
    for (const event of [primary, ...turn.drops]) if (event) past.seen.add(event.id);
    if (past.shown?.id !== currentId) past.shown = { id: currentId, sinceMs: now };
    past.started = true;
  });

  // What was open is over, or the person has begun to talk to Beris: the island closes.
  const talking = voiceSinceMs !== null ? 'voice' : thinkingSinceMs !== null ? 'think' : null;
  const [lastTalking, setLastTalking] = useState(talking);
  if (talking !== lastTalking) setLastTalking(talking);
  const begun = talking !== null && talking !== lastTalking && opening?.on !== talking;
  if (opening && (begun || (!ownTools && opening.on !== currentId))) setOpening(null);

  // ---- putting aside ---------------------------------------------------------------------------

  /** `asked`: the person pushed it away or pressed the button; otherwise it was only read or its time is up. */
  const putAside = (event: CapsuleEvent, asked: boolean) => {
    switch (event.face) {
      case 'message':
        return setHeld((was) => ({ ...was, message: null }));
      case 'timerEnd':
        return timer.stop();
      case 'waiting':
        return memory.tellWaiting(waitingCount);
      case 'news':
        return memory.tell(newsTellId);
      case 'plan':
        return asked && signals.plan ? memory.tell(planTellId(signals.plan.plan, signals.plan.due)) : undefined;
      case undefined:
        if (!asked) return;
        setAside((was) => new Set(was).add(asideId(event)));
        return props.onDismiss?.(event.id);
      default:
        // A recording, a request, a timer and a lost connection last as long as they last.
    }
  };

  const close = (elsewhere = false) => {
    if (!opening) return;
    setOpening(null);
    // What opened by itself may have come under a press that was on its way to something else. It folds and stays.
    const read = opening.how === 'hover' ? Date.now() - opening.sinceMs >= READ_MS : !(opening.how === 'auto' && elsewhere);
    if (primary && read) putAside(primary, false);
  };

  const life = primary ? lifeOf(primary, message) : null;
  const held_open = opening !== null && opening.how !== 'auto';
  const expire = useRef(() => {});
  expire.current = () => {
    setOpening(null);
    if (primary) putAside(primary, false);
  };
  useEffect(() => {
    if (life === null || held_open) return;
    const left = (history.current.shown?.sinceMs ?? 0) + life - Date.now();
    const id = window.setTimeout(() => expire.current(), Math.max(0, left));
    return () => window.clearTimeout(id);
  }, [life, held_open, currentId]);

  // The person knows of the work they have just made, and of what they have just finished.
  const resultAt = held.message?.tone === 'error' ? 0 : (held.message?.atMs ?? 0);
  const lastResultAt = useRef(0);
  if (resultAt > lastResultAt.current) lastResultAt.current = resultAt;
  const toldWaiting = memory.toldWaiting?.day === getLocalDateKey() ? memory.toldWaiting.count : null;
  const { tellWaiting } = memory;
  useEffect(() => {
    if (toldWaiting === null || waitingCount === toldWaiting) return;
    const mine = waitingCount > toldWaiting && Date.now() - lastResultAt.current < OWN_WORK_MS;
    if (waitingCount < toldWaiting || mine) tellWaiting(waitingCount);
  }, [waitingCount, toldWaiting, tellWaiting, resultAt]);

  // ---- clocks ----------------------------------------------------------------------------------

  const recheck = turn.recheckInMs;
  useEffect(() => {
    if (recheck === null) return;
    const id = window.setTimeout(refresh, recheck + 1);
    return () => window.clearTimeout(id);
  });
  useEffect(() => {
    if (voiceSinceMs === null) return;
    const id = window.setInterval(refresh, 1000);
    return () => window.clearInterval(id);
  }, [voiceSinceMs]);
  useEffect(() => {
    // The day, and how long until a reminder, change on the minute.
    let id = 0;
    const wait = () => {
      id = window.setTimeout(() => {
        refresh();
        wait();
      }, 60_000 - (Date.now() % 60_000) + 20);
    };
    wait();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  // ---- asked for from elsewhere in the app -----------------------------------------------------

  const { start: startTimer } = timer;
  useEffect(() => {
    const onTimer = (event: Event) => {
      const seconds = Number((event as CustomEvent<{ durationSeconds?: number }>).detail?.durationSeconds);
      startTimer(Number.isFinite(seconds) && seconds > 0 ? seconds : 25 * 60);
      openOn('timer');
    };
    const onPreferences = () => openOn('panel:customize');
    window.addEventListener(BERIS_TIMER_REQUEST_EVENT, onTimer);
    window.addEventListener(BERIS_CAPSULE_PREFERENCES_EVENT, onPreferences);
    return () => {
      window.removeEventListener(BERIS_TIMER_REQUEST_EVENT, onTimer);
      window.removeEventListener(BERIS_CAPSULE_PREFERENCES_EVENT, onPreferences);
    };
  }, [startTimer, openOn]);

  // ---- how it reads ----------------------------------------------------------------------------

  const today = getLocalDateKey();
  const clock = new Date(nowMs);
  const minute = `${String(clock.getHours()).padStart(2, '0')}:${String(clock.getMinutes()).padStart(2, '0')}`;
  const context: IslandFaceContext = {
    isEn,
    nowMs,
    remaining: timer.remaining,
    plansToday: plans.plans
      .filter((plan) => !plan.done && plan.dateKey === today && (plan.time ?? '99') >= minute)
      .sort((a, b) => (a.time ?? '99').localeCompare(b.time ?? '99')),
    granted,
    formatMoney,
    can: {
      finishVoice: Boolean(props.onFinishVoice),
      cancelVoice: Boolean(props.onCancelVoice),
      cancelCommand: Boolean(props.onCancelCommand),
      undo: Boolean(props.onUndoInvoice),
      openTarget: Boolean(props.onOpenTarget),
      openWaiting: Boolean(props.onOpenWaiting),
    },
  };

  const [tooLong, setTooLong] = useState('');
  const panel = opening ? PANELS[opening.on] : undefined;
  let face: IslandFace;
  if (panel) face = panelFace(panel, context);
  else if (primary) face = islandFace(primary, signals, context);
  else {
    face = restFace(signals, context);
    // Held back while the person writes: only the dot says that something is there.
    if (turn.waiting) face = { ...face, tone: islandFace(turn.waiting, signals, context).tone };
  }
  const spoken = primary ? (face.ticking ? face.title : face.name) : '';
  if (opening) face = whenOpen(face, tooLong === currentId);
  const faceId = panel ?? currentId;

  const openable = primary?.face === 'message' && tooLong === primary.id && !opening && !busy.outside;
  const [openedFor, setOpenedFor] = useState('');
  if (openable && openedFor !== primary.id) {
    setOpenedFor(primary.id);
    openOn(primary.id, 'auto');
  }

  const act = (id: string) => {
    setOpening(null);
    if (id.startsWith('event:')) {
      if (primary) props.onAction?.(primary, id.slice('event:'.length));
      return;
    }
    switch (id) {
      case 'voice.finish':
        return props.onFinishVoice?.();
      case 'voice.cancel':
        return props.onCancelVoice?.();
      case 'command.cancel':
        return props.onCancelCommand?.();
      case 'undo':
        if (!message?.undoInvoiceId) return;
        setHeld((was) => ({ ...was, message: null }));
        return props.onUndoInvoice?.(message.undoInvoiceId);
      case 'timer.more':
        return timer.start(300);
      case 'timer.ok':
      case 'timer.stop':
        return timer.stop();
      case 'plan.done':
        return signals.plan ? plans.toggle(signals.plan.plan.id) : undefined;
      case 'plan.later':
        return signals.plan ? plans.snooze(signals.plan.plan.id, 30) : undefined;
      case 'waiting.open':
        memory.tellWaiting(waitingCount);
        return props.onOpenWaiting?.();
      case 'target':
        return primary?.target ? props.onOpenTarget?.(primary.target) : undefined;
      case 'dismiss':
        return primary ? putAside(primary, true) : undefined;
    }
  };

  const drops: SurfaceDrop[] = ownTools
    ? []
    : turn.drops.map((event) => {
        const read = islandFace(event, signals, context);
        return { id: event.id, label: read.label, sign: read };
      });

  return (
    <>
      {slot &&
        createPortal(
          <IslandSurface
            isEn={isEn}
            face={face}
            faceId={faceId}
            faceName={panel ?? (primary ? (primary.face ?? 'event') : REST)}
            open={opening?.how ?? 'no'}
            drops={drops}
            levels={primary?.face === 'voice' ? props.voiceLevels : null}
            canHover={prefs.hover && !busy.outside}
            above={primary?.face === 'message'}
            onToggle={() => (!opening ? openOn(currentId) : opening.how === 'hover' ? openOn(opening.on) : close())}
            onOpen={() => openOn(currentId)}
            onClose={close}
            onHover={(inside) => (inside ? openOn(currentId, 'hover') : opening?.how === 'hover' ? close() : undefined)}
            onPutAside={() => primary && putAside(primary, true)}
            onUndo={() => act('undo')}
            onDrop={(id) => openOn(id)}
            onOverflow={setTooLong}
            body={
              <IslandBody
                face={face}
                isEn={isEn}
                act={act}
                openPanel={(next) => openOn(`panel:${next}`)}
                onPickFile={props.onPickFile && (() => {
                  setOpening(null);
                  props.onPickFile?.();
                })}
                withTools={primary?.face === 'timer' || primary?.face === 'offline'}
                timer={timer}
                onStartTimer={(seconds) => {
                  setOpening(null);
                  // Chosen here, a length replaces the timer that runs.
                  timer.stop();
                  timer.start(seconds);
                }}
                plans={plans}
                prefs={prefs}
                setPrefs={setPrefs}
              />
            }
          />,
          slot
        )}
      <div className="sr-only" aria-live="polite" data-testid="island-announcer">
        {/* New for every event, or the same sentence twice would be read once. */}
        {spoken && <span key={currentId}>{spoken}</span>}
      </div>
    </>
  );
}

