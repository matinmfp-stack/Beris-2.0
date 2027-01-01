import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowUpRight,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  FileText,
  FileUp,
  Package,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Timer,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { toPersianDigits } from '../../engine/persian.ts';
import type { CapsuleEvent, CapsuleEventKind } from '../os/capsuleTypes.ts';
import { filterPermittedCapsuleActions } from '../os/capsuleTypes.ts';
import {
  BERIS_CAPSULE_PREFERENCES_EVENT,
  BERIS_TIMER_REQUEST_EVENT,
  ISLAND_HEADER_SLOT_ID,
  ISLAND_MOBILE_CAPSULE_SLOT_ID,
} from './slotIds.ts';
import {
  getTimerElapsedSeconds,
  getTimerRemainingSeconds,
  selectCapsulePresentation,
  type CapsuleAudienceContext,
  type CapsulePresetPreferences,
  type CapsuleTimerState,
} from './activityPresentation.ts';
import {
  DEFAULT_ISLAND_MODULE_PREFS,
  findNextTodayEvent,
  formatFileSize,
  formatMinutesLabel,
  formatTodayLabel,
  getContextualCompanionPrompts,
  getGreeting,
  getLocalDateKey,
  getSectionAccent,
  type IslandAuraStyle,
  type IslandModuleId,
  type IslandModulePreferences,
  type IslandPersonalEvent,
} from './islandCompanion.ts';
import { messageTone } from './islandModel.ts';
import './activity-capsule.css';

type CapsuleTarget = NonNullable<CapsuleEvent['target']>;
const PERSONAL_TIMER_EVENT_ID = 'beris-personal-timer';
const EMPTY_OFFICE_IDS: readonly string[] = [];

const ACTIVITY_KINDS: Array<{ kind: CapsuleEventKind; fa: string; en: string }> = [
  { kind: 'command', fa: 'فرمان‌ها', en: 'Commands' },
  { kind: 'document', fa: 'اسناد', en: 'Documents' },
  { kind: 'cheque', fa: 'چک‌ها', en: 'Cheques' },
  { kind: 'stock', fa: 'انبار', en: 'Inventory' },
  { kind: 'reminder', fa: 'زمان‌سنج و یادآور', en: 'Timer & reminders' },
  { kind: 'approval', fa: 'تأییدها', en: 'Approvals' },
  { kind: 'sync', fa: 'همگام‌سازی', en: 'Sync' },
  { kind: 'system', fa: 'وضعیت سیستم', en: 'System status' },
];

const TIMER_PRESETS_MIN = [15, 25, 45] as const;

function capsulePreferencesKey(businessId: string, userId: string): string {
  return 'beris.activity-prefs.' + encodeURIComponent(businessId) + '.' + encodeURIComponent(userId);
}

function modulePreferencesKey(businessId: string, userId: string): string {
  return 'beris.island-modules.' + encodeURIComponent(businessId) + '.' + encodeURIComponent(userId);
}

function personalCalendarKey(businessId: string, userId: string): string {
  return 'beris.island-calendar.' + encodeURIComponent(businessId) + '.' + encodeURIComponent(userId);
}

function timerStorageKey(businessId: string, userId: string): string {
  return 'beris.personal-timer.' + encodeURIComponent(businessId) + '.' + encodeURIComponent(userId);
}

function readCapsulePreferences(key: string): CapsulePresetPreferences {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? '{}') as Partial<CapsulePresetPreferences>;
    const kinds = new Set(ACTIVITY_KINDS.map((item) => item.kind));
    return {
      hiddenKinds: Array.isArray(parsed.hiddenKinds)
        ? parsed.hiddenKinds.filter((kind): kind is CapsuleEventKind => typeof kind === 'string' && kinds.has(kind as CapsuleEventKind))
        : [],
      pinnedEventIds: Array.isArray(parsed.pinnedEventIds)
        ? parsed.pinnedEventIds.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 20)
        : [],
    };
  } catch {
    return {};
  }
}

function readModulePreferences(key: string): IslandModulePreferences {
  if (typeof window === 'undefined') return DEFAULT_ISLAND_MODULE_PREFS;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? '{}') as Partial<IslandModulePreferences>;
    const mods = (parsed.enabledModules ?? {}) as Partial<IslandModulePreferences['enabledModules']>;
    const validAura = parsed.auraStyle === 'calm' || parsed.auraStyle === 'siri_soft' || parsed.auraStyle === 'siri_vivid';
    return {
      enabledModules: {
        timer: typeof mods.timer === 'boolean' ? mods.timer : true,
        files: typeof mods.files === 'boolean' ? mods.files : true,
        calendar: typeof mods.calendar === 'boolean' ? mods.calendar : true,
        companion: typeof mods.companion === 'boolean' ? mods.companion : true,
      },
      auraStyle: validAura ? parsed.auraStyle! : 'siri_soft',
    };
  } catch {
    return DEFAULT_ISLAND_MODULE_PREFS;
  }
}

function readPersonalCalendar(key: string): IslandPersonalEvent[] {
  if (typeof window === 'undefined') return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is IslandPersonalEvent => Boolean(item && typeof item.id === 'string' && typeof item.title === 'string' && typeof item.dateKey === 'string'))
      .slice(0, 60);
  } catch {
    return [];
  }
}

function readTimer(key: string): CapsuleTimerState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<CapsuleTimerState>;
    if (
      typeof value.startedAtIso !== 'string' ||
      !Number.isFinite(Date.parse(value.startedAtIso)) ||
      typeof value.durationSeconds !== 'number' ||
      !Number.isFinite(value.durationSeconds) ||
      value.durationSeconds < 1
    ) return null;
    return {
      startedAtIso: value.startedAtIso,
      durationSeconds: Math.min(8 * 60 * 60, Math.max(60, Math.floor(value.durationSeconds))),
      accumulatedSeconds: Number.isFinite(value.accumulatedSeconds) ? Math.max(0, Math.floor(value.accumulatedSeconds ?? 0)) : 0,
      pausedAtIso: typeof value.pausedAtIso === 'string' ? value.pausedAtIso : null,
    };
  } catch {
    return null;
  }
}

function formatTimer(seconds: number, isEn: boolean): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  const value = String(minutes).padStart(2, '0') + ':' + String(remainder).padStart(2, '0');
  return isEn ? value : value.replace(/\d/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
}

function labelForKind(kind: CapsuleEvent['kind'], isEn: boolean): string {
  const labels: Record<CapsuleEvent['kind'], [string, string]> = {
    command: ['در حال انجام فرمان', 'Working on command'],
    document: ['در حال پردازش سند', 'Processing document'],
    cheque: ['وضعیت چک', 'Cheque status'],
    stock: ['وضعیت انبار', 'Stock status'],
    reminder: ['یادآور شخصی', 'Personal reminder'],
    approval: ['نیازمند بررسی', 'Needs review'],
    sync: ['همگام‌سازی', 'Sync'],
    system: ['وضعیت بریس', 'Beris status'],
  };
  return labels[kind][isEn ? 1 : 0];
}

function statusLabel(event: CapsuleEvent, isEn: boolean): string {
  if (event.status === 'failed') return isEn ? 'Needs attention' : 'نیازمند رسیدگی';
  if (event.status === 'paused') return isEn ? 'Paused' : 'متوقف‌شده';
  if (event.status === 'completed') return isEn ? 'Completed' : 'تکمیل شد';
  if (event.status === 'dismissed') return isEn ? 'Dismissed' : 'بسته‌شده';
  if (event.draft) return isEn ? 'Draft ready for review' : 'پیش‌نویس آمادهٔ بررسی';
  if (typeof event.progress === 'number') return isEn ? 'In progress' : 'در حال انجام';
  if (event.priority === 'attention') return isEn ? 'Needs your attention' : 'نیازمند توجه شما';
  return isEn ? 'Active' : 'در جریان';
}

function iconForKind(kind: CapsuleEvent['kind']) {
  switch (kind) {
    case 'document': return FileText;
    case 'stock': return Package;
    case 'approval': return CheckCircle2;
    case 'reminder': return Timer;
    case 'cheque': return Clock;
    case 'sync': return RefreshCw;
    case 'system': return Sparkles;
    case 'command': return Users;
  }
}

function useCapsulePortalTarget(): HTMLElement | null {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const update = () => {
      const mobile = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;
      const slotId = mobile ? ISLAND_MOBILE_CAPSULE_SLOT_ID : ISLAND_HEADER_SLOT_ID;
      setTarget(document.getElementById(slotId));
    };
    update();
    window.addEventListener('resize', update, { passive: true });
    return () => window.removeEventListener('resize', update);
  }, []);
  return target;
}

function ProgressRing({ progress, size = 22 }: { progress: number; size?: number }) {
  const stroke = 2.5;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.min(1, Math.max(0, progress));
  const offset = c * (1 - clamped);
  return (
    <svg className="beris-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle className="beris-ring-track" cx={size / 2} cy={size / 2} r={r} />
      <circle
        className="beris-ring-fill"
        cx={size / 2}
        cy={size / 2}
        r={r}
        strokeDasharray={c}
        strokeDashoffset={offset}
      />
    </svg>
  );
}

interface BerisActivityCapsuleProps {
  businessId: string;
  userId: string;
  userName?: string;
  activePillar?: string;
  activeSubTarget?: string;
  pageTitle?: string;
  pendingApprovals?: number;
  notificationCount?: number;
  workspaceId?: string | null;
  warehouseId?: string | null;
  officeIds?: readonly string[];
  isEn?: boolean;
  idleLabel?: string;
  capsuleEvent?: CapsuleEvent | null;
  backgroundTasks?: CapsuleEvent[];
  grantedPermissions?: ReadonlySet<string> | null;
  commandBusy?: boolean;
  isRecordingVoice?: boolean;
  onCancelCommand?: () => void;
  isOffline?: boolean;
  pendingQueueCount?: number;
  liveActivity?: { message: string; undoInvoiceId?: string } | null;
  onAction?: (event: CapsuleEvent, actionId: string, answerOption?: string) => void;
  onDismiss?: () => void;
  onOpenTarget?: (target: CapsuleTarget) => void;
  onUndoInvoice?: (invoiceId: string) => void;
  onTriggerUploadFile?: () => void;
  onRunAiPrompt?: (prompt: string) => void;
}

/**
 * Intelligent Header Dynamic Island (Apple Live Activities-inspired).
 * Inline with the top header modules, zero voice recorder, zero chat composer dock.
 * Built-in customizable modules: live activity companion, focus timer, quick file drop,
 * personal Shamsi calendar, and contextual AI quick actions.
 */
export function BerisActivityCapsule({
  businessId,
  userId,
  userName,
  activePillar,
  activeSubTarget,
  pageTitle,
  pendingApprovals = 0,
  notificationCount = 0,
  workspaceId = null,
  warehouseId = null,
  officeIds = EMPTY_OFFICE_IDS,
  isEn = false,
  idleLabel,
  capsuleEvent = null,
  backgroundTasks = [],
  grantedPermissions = null,
  commandBusy = false,
  isRecordingVoice = false,
  onCancelCommand,
  isOffline = false,
  pendingQueueCount = 0,
  liveActivity = null,
  onAction,
  onDismiss,
  onOpenTarget,
  onUndoInvoice,
  onTriggerUploadFile,
  onRunAiPrompt,
}: BerisActivityCapsuleProps) {
  const [expanded, setExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<IslandModuleId>('now');
  const [dragOver, setDragOver] = useState(false);
  const [stagedFile, setStagedFile] = useState<{ name: string; size: number; type: string } | null>(null);
  const [newCalTitle, setNewCalTitle] = useState('');
  const [newCalTime, setNewCalTime] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const capsuleRootRef = useRef<HTMLDivElement>(null);
  const portalTarget = useCapsulePortalTarget();
  const reducedMotion = useReducedMotion();

  // Per-user scoped storage keys
  const preferencesKey = useMemo(() => capsulePreferencesKey(businessId, userId), [businessId, userId]);
  const modPrefsKey = useMemo(() => modulePreferencesKey(businessId, userId), [businessId, userId]);
  const calKey = useMemo(() => personalCalendarKey(businessId, userId), [businessId, userId]);
  const storageKey = useMemo(() => timerStorageKey(businessId, userId), [businessId, userId]);

  // Activity display preferences
  const [preferencesEntry, setPreferencesEntry] = useState<{ key: string; value: CapsulePresetPreferences }>(() => ({
    key: preferencesKey,
    value: readCapsulePreferences(preferencesKey),
  }));
  const preferences = preferencesEntry.key === preferencesKey
    ? preferencesEntry.value
    : readCapsulePreferences(preferencesKey);
  const setPreferences = (next: CapsulePresetPreferences | ((current: CapsulePresetPreferences) => CapsulePresetPreferences)) => {
    setPreferencesEntry((current) => {
      const base = current.key === preferencesKey ? current.value : readCapsulePreferences(preferencesKey);
      return { key: preferencesKey, value: typeof next === 'function' ? next(base) : next };
    });
  };
  useEffect(() => {
    if (preferencesEntry.key !== preferencesKey) {
      setPreferencesEntry({ key: preferencesKey, value: readCapsulePreferences(preferencesKey) });
    }
  }, [preferencesKey, preferencesEntry.key]);
  useEffect(() => {
    if (preferencesEntry.key !== preferencesKey) return;
    try { window.localStorage.setItem(preferencesKey, JSON.stringify(preferencesEntry.value)); } catch { /* private */ }
  }, [preferencesKey, preferencesEntry]);

  // Island built-in module & aura preferences
  const [modPrefsEntry, setModPrefsEntry] = useState<{ key: string; value: IslandModulePreferences }>(() => ({
    key: modPrefsKey,
    value: readModulePreferences(modPrefsKey),
  }));
  const modPrefs = modPrefsEntry.key === modPrefsKey ? modPrefsEntry.value : readModulePreferences(modPrefsKey);
  const setModPrefs = (next: IslandModulePreferences | ((current: IslandModulePreferences) => IslandModulePreferences)) => {
    setModPrefsEntry((current) => {
      const base = current.key === modPrefsKey ? current.value : readModulePreferences(modPrefsKey);
      return { key: modPrefsKey, value: typeof next === 'function' ? next(base) : next };
    });
  };
  useEffect(() => {
    if (modPrefsEntry.key !== modPrefsKey) {
      setModPrefsEntry({ key: modPrefsKey, value: readModulePreferences(modPrefsKey) });
    }
  }, [modPrefsKey, modPrefsEntry.key]);
  useEffect(() => {
    if (modPrefsEntry.key !== modPrefsKey) return;
    try { window.localStorage.setItem(modPrefsKey, JSON.stringify(modPrefsEntry.value)); } catch { /* private */ }
  }, [modPrefsKey, modPrefsEntry]);

  // Personal daily calendar (per business + user)
  const [calEntry, setCalEntry] = useState<{ key: string; value: IslandPersonalEvent[] }>(() => ({
    key: calKey,
    value: readPersonalCalendar(calKey),
  }));
  const calEvents = calEntry.key === calKey ? calEntry.value : readPersonalCalendar(calKey);
  const setCalEvents = (next: IslandPersonalEvent[] | ((current: IslandPersonalEvent[]) => IslandPersonalEvent[])) => {
    setCalEntry((current) => {
      const base = current.key === calKey ? current.value : readPersonalCalendar(calKey);
      return { key: calKey, value: typeof next === 'function' ? next(base) : next };
    });
  };
  useEffect(() => {
    if (calEntry.key !== calKey) {
      setCalEntry({ key: calKey, value: readPersonalCalendar(calKey) });
    }
  }, [calKey, calEntry.key]);
  useEffect(() => {
    if (calEntry.key !== calKey) return;
    try { window.localStorage.setItem(calKey, JSON.stringify(calEntry.value)); } catch { /* private */ }
  }, [calKey, calEntry]);

  // Timer state
  const [timerEntry, setTimerEntry] = useState<{ key: string; value: CapsuleTimerState | null }>(() => ({
    key: storageKey,
    value: readTimer(storageKey),
  }));
  const timer = timerEntry.key === storageKey ? timerEntry.value : readTimer(storageKey);
  const setTimer = (next: CapsuleTimerState | null | ((current: CapsuleTimerState | null) => CapsuleTimerState | null)) => {
    setTimerEntry((current) => {
      const base = current.key === storageKey ? current.value : readTimer(storageKey);
      return { key: storageKey, value: typeof next === 'function' ? next(base) : next };
    });
  };
  const [clockNow, setClockNow] = useState(() => Date.now());

  useEffect(() => {
    if (timerEntry.key !== storageKey) {
      setTimerEntry({ key: storageKey, value: readTimer(storageKey) });
    }
  }, [storageKey, timerEntry.key]);

  useEffect(() => {
    if (timerEntry.key !== storageKey) return;
    if (!timerEntry.value) {
      try { window.localStorage.removeItem(storageKey); } catch { /* private */ }
      return;
    }
    try { window.localStorage.setItem(storageKey, JSON.stringify(timerEntry.value)); } catch { /* private */ }
  }, [storageKey, timerEntry]);

  // Tick timer live every second when running, or refresh greeting/calendar minute-by-minute when idle
  useEffect(() => {
    const running = Boolean(timer && !timer.pausedAtIso);
    const interval = window.setInterval(() => setClockNow(Date.now()), running ? 1000 : 60_000);
    return () => window.clearInterval(interval);
  }, [timer?.startedAtIso, timer?.pausedAtIso]);

  // Global custom events (keep backwards compatibility with dock tools)
  useEffect(() => {
    const openPrefs = () => {
      setActiveTab('customize');
      setExpanded(true);
    };
    window.addEventListener(BERIS_CAPSULE_PREFERENCES_EVENT, openPrefs);
    return () => window.removeEventListener(BERIS_CAPSULE_PREFERENCES_EVENT, openPrefs);
  }, []);

  useEffect(() => {
    const startTimer = (rawEvent: Event) => {
      const detail = (rawEvent as CustomEvent<{ durationSeconds?: number }>).detail;
      const durationSeconds = Math.min(8 * 60 * 60, Math.max(60, Math.floor(detail?.durationSeconds ?? 25 * 60)));
      setTimer((current) => {
        if (current && !current.pausedAtIso) return current;
        return {
          startedAtIso: new Date().toISOString(),
          durationSeconds,
          accumulatedSeconds: 0,
          pausedAtIso: null,
        };
      });
    };
    window.addEventListener(BERIS_TIMER_REQUEST_EVENT, startTimer);
    return () => window.removeEventListener(BERIS_TIMER_REQUEST_EVENT, startTimer);
  }, [storageKey]);

  // Close on outside click or Escape
  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (capsuleRootRef.current && ev.target instanceof Node && !capsuleRootRef.current.contains(ev.target)) {
        setExpanded(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        setExpanded(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [expanded]);

  const context = useMemo<CapsuleAudienceContext>(() => ({
    businessId,
    userId,
    workspaceId,
    officeIds,
    warehouseIds: warehouseId && warehouseId !== 'all' ? [warehouseId] : [],
  }), [businessId, userId, workspaceId, officeIds, warehouseId]);

  const nowDate = new Date(clockNow);
  const nowIso = nowDate.toISOString();
  const timerElapsed = timer ? getTimerElapsedSeconds(timer, nowIso) : 0;
  const timerRemaining = timer ? getTimerRemainingSeconds(timer, nowIso) : 0;

  useEffect(() => {
    if (timer && !timer.pausedAtIso && timerRemaining <= 0) setTimer(null);
  }, [timer, timerRemaining]);

  const timerEvent = useMemo<CapsuleEvent | null>(() => {
    if (!timer || timerRemaining <= 0 || !modPrefs.enabledModules.timer) return null;
    return {
      id: PERSONAL_TIMER_EVENT_ID,
      kind: 'reminder',
      priority: 'background',
      title: isEn ? 'Personal timer' : 'زمان‌سنج شخصی',
      subtitle: formatTimer(timerRemaining, isEn),
      progress: Math.min(1, Math.max(0, timerElapsed / timer.durationSeconds)),
      status: timer.pausedAtIso ? 'paused' : 'active',
      startedAtIso: timer.startedAtIso,
      updatedAtIso: timer.startedAtIso,
      audience: { businessIds: [businessId], userIds: [userId] },
      privacy: 'summary',
      actions: [],
    };
  }, [timer, timerElapsed, timerRemaining, isEn, businessId, userId, modPrefs.enabledModules.timer]);

  const events = useMemo(
    () => [...(capsuleEvent ? [capsuleEvent] : []), ...backgroundTasks, ...(timerEvent ? [timerEvent] : [])],
    [capsuleEvent, backgroundTasks, timerEvent]
  );
  const presentation = useMemo(() => selectCapsulePresentation(events, context, preferences), [events, context, preferences]);
  const event = presentation.primary;
  const actions = useMemo(
    () => event ? filterPermittedCapsuleActions(event.actions, grantedPermissions).slice(0, 1) : [],
    [event, grantedPermissions]
  );

  // If a new non-timer event arrives while collapsed, return to Now tab cleanly
  useEffect(() => {
    if (event?.id && activeTab !== 'customize' && !expanded) {
      setActiveTab('now');
    }
  }, [event?.id, activeTab, expanded]);

  // Next upcoming calendar event today (only when enabled)
  const nextCalItem = useMemo(
    () => (modPrefs.enabledModules.calendar ? findNextTodayEvent(calEvents, nowDate) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [modPrefs.enabledModules.calendar, calEvents, nowDate.getMinutes(), nowDate.getHours(), nowDate.toDateString()]
  );

  const companionPrompts = useMemo(
    () => getContextualCompanionPrompts(activePillar, activeSubTarget),
    [activePillar, activeSubTarget]
  );

  const todayKey = getLocalDateKey(nowDate);
  const todayEvents = useMemo(
    () => calEvents.filter((item) => item.dateKey === todayKey).sort((a, b) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99')),
    [calEvents, todayKey]
  );

  if (!portalTarget) return null;

  const hasBusinessAudience = Boolean(event?.audience?.businessIds?.includes(businessId));
  const isPrivate = Boolean(event && (event.privacy !== 'summary' || !hasBusinessAudience));
  const totalAttentionCount = pendingApprovals + notificationCount;

  // Smart context-aware resting copy
  const activityFallbackTitle =
    (dragOver ? (isEn ? 'Drop file to analyze' : 'فایل را اینجا رها کنید') : '')
    || (isRecordingVoice ? (isEn ? 'Listening for your command' : 'در حال شنیدن فرمان صوتی') : '')
    || (commandBusy ? (isEn ? 'Beris is working' : 'بریس در حال پردازش') : '')
    || (pendingQueueCount > 0
      ? (isEn ? `${pendingQueueCount} waiting to sync` : `در صف همگام‌سازی ${toPersianDigits(pendingQueueCount)}`)
      : liveActivity?.undoInvoiceId
        ? (isEn ? 'Last saved invoice' : 'آخرین فاکتور ثبت‌شده')
        : '');

  const restingTitle = idleLabel || pageTitle || (isEn ? 'Beris' : 'بریس');
  const isIdle = !event && !dragOver && !isRecordingVoice && !commandBusy && pendingQueueCount <= 0
    && !liveActivity?.undoInvoiceId && !isOffline && !expanded;

  const title = event
    ? (isPrivate ? labelForKind(event.kind, isEn) : event.title)
    : activityFallbackTitle || restingTitle;

  const status = dragOver
    ? (isEn ? 'PDF, image or Excel' : 'PDF، عکس یا اکسل')
    : event?.id === PERSONAL_TIMER_EVENT_ID
      ? (timer?.pausedAtIso ? (isEn ? 'Paused' : 'متوقف') : formatTimer(timerRemaining, isEn))
      : event
        ? statusLabel(event, isEn)
        : isRecordingVoice
          ? (isEn ? 'Listening' : 'در حال شنیدن')
          : commandBusy
            ? (isEn ? 'Thinking…' : 'در حال انجام')
            : liveActivity?.undoInvoiceId
              ? (isEn ? 'Saved · undo ready' : 'ثبت شد · برگردان')
              : pendingQueueCount > 0
                ? (isEn ? 'Waiting to sync' : 'در انتظار همگام‌سازی')
                : isOffline
                  ? (isEn ? 'Offline' : 'آفلاین')
                  : nextCalItem && nextCalItem.minutesUntil !== null && nextCalItem.minutesUntil <= 180
                    ? `${nextCalItem.event.title} · ${formatMinutesLabel(nextCalItem.minutesUntil, isEn)}`
                    : totalAttentionCount > 0
                      ? (isEn ? `${totalAttentionCount} pending` : `${toPersianDigits(totalAttentionCount)} مورد منتظر`)
                      : (isEn ? 'Ready' : 'آماده‌به‌کار');

  const subtitle = event && !isPrivate && event.id !== PERSONAL_TIMER_EVENT_ID ? event.subtitle : undefined;
  const progress = event && typeof event.progress === 'number'
    ? Math.min(1, Math.max(0, event.progress))
    : null;
  const remaining = presentation.remainingCount;
  const canOpenTarget = Boolean(event?.target && onOpenTarget);
  const additionalEvents = presentation.visibleEvents.slice(1, 3);
  const secondaryEvent = additionalEvents[0] ?? null;
  const secondaryPrivate = Boolean(
    secondaryEvent &&
      (secondaryEvent.privacy !== 'summary' || !secondaryEvent.audience?.businessIds?.includes(businessId))
  );
  const secondaryTitle = secondaryEvent
    ? (secondaryPrivate ? labelForKind(secondaryEvent.kind, isEn) : secondaryEvent.title)
    : '';
  const SecondaryIcon = secondaryEvent ? iconForKind(secondaryEvent.kind) : null;
  const presentationMode = expanded ? 'expanded' : secondaryEvent ? 'split' : 'compact';
  const isTimerActivity = event?.id === PERSONAL_TIMER_EVENT_ID;

  const progressValue = progress === null ? '' : String(Math.round(progress * 100));
  const progressLabel = !progressValue ? '' : isEn ? progressValue : toPersianDigits(progressValue);
  const progressAriaLabel = progress === null ? '' : isEn ? `${progressLabel}%` : `${progressLabel}٪`;

  const Icon = event ? iconForKind(event.kind) : dragOver ? FileUp : liveActivity?.undoInvoiceId ? CheckCircle2 : isOffline ? RefreshCw : Sparkles;
  const useOrb = !event && !dragOver && !liveActivity?.undoInvoiceId && !isOffline && (commandBusy || modPrefs.auraStyle !== 'calm');
  const sectionAccent = getSectionAccent(activePillar, activeSubTarget);

  // Handlers
  const startPresetTimer = (minutes: number) => {
    setTimer({
      startedAtIso: new Date().toISOString(),
      durationSeconds: minutes * 60,
      accumulatedSeconds: 0,
      pausedAtIso: null,
    });
  };
  const pauseTimer = () => {
    if (!timer) return;
    setTimer({ ...timer, pausedAtIso: new Date().toISOString() });
  };
  const resumeTimer = () => {
    if (!timer) return;
    setTimer({
      ...timer,
      startedAtIso: new Date().toISOString(),
      accumulatedSeconds: timerElapsed,
      pausedAtIso: null,
    });
  };
  const extendTimer = (extraSeconds: number) => {
    if (!timer) return;
    setTimer({ ...timer, durationSeconds: Math.min(8 * 60 * 60, timer.durationSeconds + extraSeconds) });
  };
  const finishTimer = () => setTimer(null);

  const toggleActivityKind = (kind: CapsuleEventKind) => {
    setPreferences((current) => {
      const hidden = new Set(current.hiddenKinds ?? []);
      if (hidden.has(kind)) hidden.delete(kind);
      else hidden.add(kind);
      return { ...current, hiddenKinds: [...hidden] };
    });
  };

  const togglePinnedActivity = () => {
    if (!event) return;
    setPreferences((current) => {
      const pinned = current.pinnedEventIds ?? [];
      return {
        ...current,
        pinnedEventIds: pinned.includes(event.id)
          ? pinned.filter((id) => id !== event.id)
          : [...pinned, event.id].slice(-20),
      };
    });
  };

  const resetActivityPreferences = () => {
    setPreferences({ hiddenKinds: [], pinnedEventIds: [] });
    setModPrefs(DEFAULT_ISLAND_MODULE_PREFS);
  };

  const addCalendarItem = () => {
    const clean = newCalTitle.trim();
    if (!clean) return;
    const item: IslandPersonalEvent = {
      id: `cal_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      dateKey: todayKey,
      time: /^\d{2}:\d{2}$/.test(newCalTime.trim()) ? newCalTime.trim() : undefined,
      title: clean.slice(0, 80),
      done: false,
      createdAtIso: new Date().toISOString(),
    };
    setCalEvents((prev) => [item, ...prev].slice(0, 60));
    setNewCalTitle('');
    setNewCalTime('');
  };

  const toggleCalDone = (id: string) => {
    setCalEvents((prev) => prev.map((item) => (item.id === id ? { ...item, done: !item.done } : item)));
  };

  const deleteCalItem = (id: string) => {
    setCalEvents((prev) => prev.filter((item) => item.id !== id));
  };

  // Drag & Drop handlers on the Island itself (MacBook Dynamic Island shelf!)
  const onDragOverIsland = (ev: DragEvent<HTMLElement>) => {
    if (!modPrefs.enabledModules.files) return;
    if (!ev.dataTransfer?.types?.includes('Files')) return;
    ev.preventDefault();
    if (!dragOver) setDragOver(true);
  };
  const onDragLeaveIsland = (ev: DragEvent<HTMLElement>) => {
    if (ev.currentTarget.contains(ev.relatedTarget as Node | null)) return;
    setDragOver(false);
  };
  const onDropOnIsland = (ev: DragEvent<HTMLElement>) => {
    if (!modPrefs.enabledModules.files) return;
    ev.preventDefault();
    setDragOver(false);
    const file = ev.dataTransfer?.files?.[0];
    if (!file) return;
    setStagedFile({ name: file.name, size: file.size, type: file.type || 'file' });
    setActiveTab('files');
    setExpanded(true);
  };

  const visibleTabs: Array<{ id: IslandModuleId; label: string }> = [
    { id: 'now', label: isEn ? 'Now' : 'الان' },
    ...(modPrefs.enabledModules.timer ? [{ id: 'timer' as const, label: isEn ? 'Timer' : 'زمان‌سنج' }] : []),
    ...(modPrefs.enabledModules.files ? [{ id: 'files' as const, label: isEn ? 'Drop' : 'فایل' }] : []),
    ...(modPrefs.enabledModules.calendar ? [{ id: 'calendar' as const, label: isEn ? 'Today' : 'تقویم' }] : []),
    { id: 'customize', label: isEn ? 'Setup' : 'تنظیمات' },
  ];

  const effectiveTab: IslandModuleId = visibleTabs.some((t) => t.id === activeTab) ? activeTab : 'now';

  const content = (
    <div
      ref={capsuleRootRef}
      className="beris-capsule-slot"
      dir={isEn ? 'ltr' : 'rtl'}
      data-has-activity={event || isRecordingVoice || commandBusy || pendingQueueCount > 0 || liveActivity?.undoInvoiceId ? 'true' : 'false'}
      data-idle={isIdle ? 'true' : 'false'}
      data-presentation={presentationMode}
    >
      <AnimatePresence initial={false}>
        <motion.section
          key="beris-live-activity"
          layout="size"
          initial={{ opacity: 0, y: -6, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -4, scale: 0.97 }}
          transition={reducedMotion
            ? { duration: 0.1 }
            : { type: 'spring', stiffness: 460, damping: 38, mass: 0.72 }}
          className={
            'beris-activity-capsule' +
            (expanded ? ' is-expanded' : '') +
            (dragOver ? ' is-drag-over' : '') +
            (liveActivity ? ' has-message' : '')
          }
          style={!event ? ({ '--activity-accent': sectionAccent } as Record<string, string>) : undefined}
          data-testid="beris-activity-capsule"
          data-has-activity={event || isRecordingVoice || commandBusy || pendingQueueCount > 0 || liveActivity?.undoInvoiceId ? 'true' : 'false'}
          data-presentation={presentationMode}
          data-activity-kind={event?.kind ?? (commandBusy ? 'command' : 'system')}
          data-idle={isIdle ? 'true' : 'false'}
          data-private={isPrivate ? 'true' : 'false'}
          data-aura={modPrefs.auraStyle}
          data-ai-busy={commandBusy || isRecordingVoice ? 'true' : 'false'}
          aria-label={isEn ? 'Beris live activity' : 'فعالیت زنده بریس'}
          onDragOver={onDragOverIsland}
          onDragLeave={onDragLeaveIsland}
          onDrop={onDropOnIsland}
        >
          {/* Compact 40px Header-Aligned Row */}
          <div className="beris-activity-capsule-row">
            <span className="beris-activity-capsule-icon" aria-hidden="true">
              {useOrb ? (
                <span className={'beris-ai-orb' + (commandBusy ? ' is-busy' : modPrefs.auraStyle === 'siri_soft' ? ' is-calm' : '')} />
              ) : (
                <Icon size={16} strokeWidth={1.85} />
              )}
            </span>

            <button
              type="button"
              className="beris-activity-capsule-main"
              onClick={() => {
                if (canOpenTarget && event?.target) onOpenTarget?.(event.target);
                else setExpanded((value) => !value);
              }}
              aria-label={canOpenTarget ? (isEn ? 'Open ' + title : 'رفتن به ' + title) : `${title}. ${status}`}
            >
              <span className="beris-activity-capsule-copy">
                <span className="beris-activity-capsule-title">{title}</span>
                <span className="beris-activity-capsule-status">{status}</span>
              </span>

              {progress !== null && (
                isTimerActivity ? (
                  <ProgressRing progress={progress} size={22} />
                ) : (
                  <span className="beris-activity-capsule-progress" aria-label={progressAriaLabel}>
                    <span style={{ transform: `scaleX(${progress})` }} />
                  </span>
                )
              )}

              {remaining > 0 && (
                <span
                  className="beris-activity-capsule-count"
                  aria-label={isEn ? `${remaining} more activities` : `${remaining} فعالیت دیگر`}
                >
                  +{remaining}
                </span>
              )}
            </button>

            <button
              type="button"
              className="beris-activity-capsule-expand"
              aria-expanded={expanded}
              aria-controls="beris-activity-capsule-details"
              aria-label={expanded ? (isEn ? 'Collapse activity details' : 'بستن جزئیات فعالیت') : (isEn ? 'Expand activity details' : 'نمایش جزئیات فعالیت')}
              onClick={() => setExpanded((value) => !value)}
            >
              <ChevronDown className="beris-activity-capsule-chevron" size={14} aria-hidden="true" />
            </button>

            {event?.status === 'completed' && (
              <span className="beris-activity-capsule-state is-complete" aria-label={isEn ? 'Completed' : 'تکمیل شد'}>
                <Check size={13} />
              </span>
            )}
            {event?.status === 'failed' && (
              <span className="beris-activity-capsule-state is-failed" aria-label={isEn ? 'Failed' : 'ناموفق'}>
                <AlertCircle size={13} />
              </span>
            )}
          </div>

          {/* What the app just said, in full. The dock already reads it out to screen readers. */}
          {liveActivity && (
            <p
              className="beris-activity-capsule-message"
              data-testid="beris-capsule-message"
              data-tone={messageTone(liveActivity.message)}
              aria-hidden="true"
            >
              {liveActivity.message}
            </p>
          )}

          {/* Expanded Live Activity Panel */}
          <motion.div
            id="beris-activity-capsule-details"
            className="beris-activity-capsule-details"
            aria-hidden={!expanded}
            data-expanded={expanded ? 'true' : 'false'}
            animate={{ height: expanded ? 'auto' : 0, opacity: expanded ? 1 : 0 }}
            transition={reducedMotion
              ? { duration: 0.1 }
              : { height: { type: 'spring', stiffness: 420, damping: 38 }, opacity: { duration: 0.16 } }}
            style={{ overflow: 'hidden', pointerEvents: expanded ? 'auto' : 'none' }}
            inert={!expanded}
          >
            {expanded && (
              <div className="beris-activity-capsule-details-inner">
                {/* Clean Segmented Module Switcher */}
                <div className="beris-activity-capsule-tabs" role="tablist" aria-label={isEn ? 'Dynamic Island modules' : 'ماژول‌های داینامیک آیلند'}>
                  {visibleTabs.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={effectiveTab === tab.id}
                      className="beris-activity-capsule-tab"
                      onClick={() => setActiveTab(tab.id)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* NOW TAB: Live activity + friendly companion greeting + contextual AI shortcuts */}
                {effectiveTab === 'now' && (
                  <>
                    <div className="beris-companion-line">
                      <span className="beris-companion-greeting">
                        {getGreeting(nowDate, userName, isEn)}
                      </span>
                      <span className="beris-companion-date">{formatTodayLabel(nowDate, isEn)}</span>
                    </div>

                    {!event && (nextCalItem || (!timer && modPrefs.enabledModules.timer)) && (
                      <div className="beris-glance-row">
                        <span className="truncate font-medium">
                          {nextCalItem
                            ? (nextCalItem.minutesUntil !== null
                                ? `${nextCalItem.event.title} · ${formatMinutesLabel(nextCalItem.minutesUntil, isEn)}`
                                : `${isEn ? 'Today:' : 'امروز:'} ${nextCalItem.event.title}`)
                            : (isEn ? 'Ready for a calm focus session?' : 'آماده یک بازه تمرکز ۲۵ دقیقه‌ای؟')}
                        </span>
                        {!nextCalItem && !timer && modPrefs.enabledModules.timer && (
                          <button
                            type="button"
                            className="beris-activity-capsule-action"
                            onClick={() => startPresetTimer(25)}
                          >
                            <Timer size={13} aria-hidden="true" />
                            <span>{isEn ? 'Start 25m' : 'شروع'}</span>
                          </button>
                        )}
                      </div>
                    )}

                    {subtitle && <p className="beris-activity-capsule-subtitle">{subtitle}</p>}
                    {event && progress !== null && (
                      <div className="beris-activity-capsule-progress-copy">
                        {isEn ? `${progressLabel}% complete` : `پیشرفت ${progressLabel}٪`}
                      </div>
                    )}

                    {/* Primary contextual action */}
                    <div className="beris-capsule-actions-row">
                      {isTimerActivity && timer ? (
                        <>
                          <button
                            type="button"
                            className="beris-activity-capsule-action is-primary"
                            onClick={timer.pausedAtIso ? resumeTimer : pauseTimer}
                          >
                            {timer.pausedAtIso ? <Play size={13} /> : <Pause size={13} />}
                            {timer.pausedAtIso ? (isEn ? 'Resume timer' : 'ادامه زمان‌سنج') : (isEn ? 'Pause timer' : 'مکث زمان‌سنج')}
                          </button>
                          <button type="button" className="beris-activity-capsule-dismiss" onClick={finishTimer}>
                            <X size={13} />
                            {isEn ? 'End timer' : 'پایان زمان‌سنج'}
                          </button>
                        </>
                      ) : liveActivity?.undoInvoiceId && onUndoInvoice ? (
                        <button type="button" className="beris-activity-capsule-action is-primary" onClick={() => onUndoInvoice(liveActivity.undoInvoiceId!)}>
                          {isEn ? 'Undo last invoice' : 'برگرداندن فاکتور'}
                        </button>
                      ) : commandBusy && onCancelCommand ? (
                        <button type="button" className="beris-activity-capsule-action is-primary" onClick={onCancelCommand}>
                          {isEn ? 'Cancel request' : 'لغو درخواست'}
                        </button>
                      ) : event && actions[0] ? (
                        <button
                          type="button"
                          className={'beris-activity-capsule-action' + (actions[0].intent === 'primary' ? ' is-primary' : '')}
                          onClick={() => onAction?.(event, actions[0].id)}
                        >
                          {actions[0].label}
                        </button>
                      ) : null}

                      {event && capsuleEvent?.id === event.id && onDismiss && (
                        <button type="button" className="beris-activity-capsule-dismiss" onClick={onDismiss}>
                          <X size={13} />
                          {isEn ? 'Dismiss' : 'بستن'}
                        </button>
                      )}
                    </div>

                    {/* Concurrent live activities */}
                    {additionalEvents.map((item) => {
                      const itemTitle = item.privacy !== 'summary' || !item.audience?.businessIds?.includes(businessId)
                        ? labelForKind(item.kind, isEn)
                        : item.title;
                      return (
                        <button
                          type="button"
                          key={item.id}
                          className="beris-activity-capsule-secondary"
                          disabled={!item.target || !onOpenTarget}
                          onClick={() => item.target && onOpenTarget?.(item.target)}
                        >
                          <span>{itemTitle}</span>
                          <span>{statusLabel(item, isEn)}</span>
                        </button>
                      );
                    })}

                    {/* Contextual AI companion shortcuts (no voice, no text dock) */}
                    {modPrefs.enabledModules.companion && onRunAiPrompt && (
                      <div className="beris-companion-chips">
                        <span className="beris-companion-label">
                          {isEn ? 'Quick companion actions' : `پیشنهاد هوشمند${pageTitle ? ` برای ${pageTitle}` : ''}`}
                        </span>
                        {companionPrompts.map((prompt) => (
                          <button
                            key={prompt.id}
                            type="button"
                            className="beris-activity-capsule-chip"
                            onClick={() => {
                              setExpanded(false);
                              onRunAiPrompt(isEn ? prompt.promptEn : prompt.promptFa);
                            }}
                          >
                            <span>{isEn ? prompt.labelEn : prompt.labelFa}</span>
                            <ArrowUpRight size={14} aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Quick personalize shortcut */}
                    <div className="beris-capsule-actions-row">
                      <button
                        type="button"
                        className="beris-activity-capsule-action"
                        onClick={() => setActiveTab('customize')}
                      >
                        <SlidersHorizontal size={13} />
                        {isEn ? 'Personalize activities' : 'شخصی‌سازی فعالیت‌ها'}
                      </button>
                    </div>
                  </>
                )}

                {/* TIMER TAB: True focus timer with quick presets */}
                {effectiveTab === 'timer' && (
                  <>
                    <div className="beris-timer-display">
                      <div>
                        <div className="beris-companion-label">
                          {timer
                            ? (timer.pausedAtIso ? (isEn ? 'Paused' : 'متوقف شده') : (isEn ? 'Focus session running' : 'در حال شمارش معکوس'))
                            : (isEn ? 'Start a quick focus timer' : 'شروع سریع زمان‌سنج تمرکز')}
                        </div>
                        <div className="beris-timer-clock">
                          {timer ? formatTimer(timerRemaining, isEn) : formatTimer(25 * 60, isEn)}
                        </div>
                      </div>
                      <ProgressRing
                        progress={timer ? Math.min(1, Math.max(0, timerElapsed / timer.durationSeconds)) : 0}
                        size={48}
                      />
                    </div>

                    {timer ? (
                      <div className="beris-capsule-actions-row">
                        <button
                          type="button"
                          className="beris-activity-capsule-action is-primary"
                          onClick={timer.pausedAtIso ? resumeTimer : pauseTimer}
                        >
                          {timer.pausedAtIso ? <Play size={13} /> : <Pause size={13} />}
                          {timer.pausedAtIso ? (isEn ? 'Resume' : 'ادامه') : (isEn ? 'Pause' : 'مکث')}
                        </button>
                        <button
                          type="button"
                          className="beris-activity-capsule-action"
                          onClick={() => extendTimer(5 * 60)}
                        >
                          +۵ {isEn ? 'min' : 'دقیقه'}
                        </button>
                        <button
                          type="button"
                          className="beris-activity-capsule-dismiss"
                          onClick={finishTimer}
                        >
                          <RotateCcw size={13} />
                          {isEn ? 'Reset' : 'پایان'}
                        </button>
                      </div>
                    ) : (
                      <div className="beris-timer-presets">
                        {TIMER_PRESETS_MIN.map((m) => (
                          <button
                            key={m}
                            type="button"
                            className="beris-activity-capsule-preset"
                            onClick={() => startPresetTimer(m)}
                          >
                            {isEn ? `${m} min` : `${toPersianDigits(m)} دقیقه`}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {/* FILES TAB: MacBook Dynamic Island-style Drag & Drop Shelf */}
                {effectiveTab === 'files' && (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*,.pdf,.xlsx,.xls,.csv"
                      className="sr-only"
                      onChange={(ev) => {
                        const file = ev.target.files?.[0];
                        if (file) setStagedFile({ name: file.name, size: file.size, type: file.type || 'file' });
                        ev.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      className={'beris-activity-capsule-dropzone' + (dragOver ? ' is-over' : '')}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload size={20} strokeWidth={1.75} aria-hidden="true" />
                      <span className="beris-dropzone-title">
                        {isEn ? 'Drop a file or click to pick' : 'فایل را اینجا بکشید یا انتخاب کنید'}
                      </span>
                      <span className="beris-dropzone-hint">
                        {isEn ? 'PDF, invoice photo, Excel or CSV' : 'PDF، عکس فاکتور/چک، اکسل یا CSV'}
                      </span>
                    </button>

                    {stagedFile && (
                      <div className="beris-staged-file">
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="beris-activity-capsule-title">{stagedFile.name}</div>
                          <div className="beris-activity-capsule-status">{formatFileSize(stagedFile.size, isEn)}</div>
                        </div>
                        <button
                          type="button"
                          className="beris-activity-capsule-action is-primary"
                          onClick={() => {
                            setStagedFile(null);
                            setExpanded(false);
                            onTriggerUploadFile?.();
                          }}
                        >
                          {isEn ? 'Send to Beris' : 'ارسال به بریس'}
                        </button>
                      </div>
                    )}

                    {!stagedFile && onTriggerUploadFile && (
                      <div className="beris-capsule-actions-row">
                        <button
                          type="button"
                          className="beris-activity-capsule-action is-primary"
                          onClick={() => {
                            setExpanded(false);
                            onTriggerUploadFile();
                          }}
                        >
                          <FileUp size={13} />
                          {isEn ? 'Open document upload' : 'باز کردن بارگذاری سند'}
                        </button>
                      </div>
                    )}
                  </>
                )}

                {/* CALENDAR TAB: Personal Shamsi Daily Schedule */}
                {effectiveTab === 'calendar' && (
                  <>
                    <div className="beris-companion-line">
                      <span className="beris-companion-greeting">{formatTodayLabel(nowDate, isEn)}</span>
                      <span className="beris-companion-date">
                        {isEn ? `${todayEvents.length} items` : `${toPersianDigits(todayEvents.length)} مورد`}
                      </span>
                    </div>

                    <div className="beris-cal-form">
                      <input
                        type="text"
                        value={newCalTitle}
                        onChange={(ev) => setNewCalTitle(ev.target.value)}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter') {
                            ev.preventDefault();
                            addCalendarItem();
                          }
                        }}
                        placeholder={isEn ? 'Add a personal note or event…' : 'یادآور یا برنامه امروز…'}
                        className="beris-cal-input"
                        style={{ flex: 1 }}
                      />
                      <input
                        type="time"
                        value={newCalTime}
                        onChange={(ev) => setNewCalTime(ev.target.value)}
                        aria-label={isEn ? 'Time' : 'ساعت'}
                        className="beris-cal-input"
                        style={{ width: 92 }}
                      />
                      <button
                        type="button"
                        className="beris-activity-capsule-action is-primary beris-cal-add-btn"
                        aria-label={isEn ? 'Add event' : 'افزودن'}
                        onClick={addCalendarItem}
                      >
                        <Plus size={15} />
                      </button>
                    </div>

                    <div className="beris-cal-list">
                      {todayEvents.length === 0 ? (
                        <p className="beris-activity-capsule-subtitle text-center py-2.5">
                          {isEn ? 'Your personal schedule is clear today.' : 'برنامه شخصی امروزت خالیه؛ هر وقت خواستی اضافه کن.'}
                        </p>
                      ) : (
                        todayEvents.map((item) => (
                          <div key={item.id} className={'beris-cal-item' + (item.done ? ' is-done' : '')}>
                            <button
                              type="button"
                              aria-label={item.done ? (isEn ? 'Mark incomplete' : 'انجام‌نشده') : (isEn ? 'Mark done' : 'انجام شد')}
                              onClick={() => toggleCalDone(item.id)}
                              className={'beris-cal-icon-btn' + (item.done ? ' is-done-check' : '')}
                            >
                              <CheckCircle2 size={15} />
                            </button>
                            <span className="flex-1 min-w-0 truncate">
                              {item.title}
                            </span>
                            {item.time && (
                              <span className="beris-companion-date">
                                {isEn ? item.time : toPersianDigits(item.time)}
                              </span>
                            )}
                            <button
                              type="button"
                              aria-label={isEn ? 'Delete event' : 'حذف'}
                              onClick={() => deleteCalItem(item.id)}
                              className="beris-cal-icon-btn is-delete"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        ))
                      )}
                    </div>

                    {onRunAiPrompt && (
                      <button
                        type="button"
                        className="beris-activity-capsule-chip"
                        onClick={() => {
                          setExpanded(false);
                          onRunAiPrompt(
                            isEn
                              ? 'Summarize my personal schedule using only tasks and due dates assigned to me.'
                              : 'برنامه شخصی من را بر اساس وظایف و موعدهای مجاز خودم، به ترتیب تاریخ و اولویت خلاصه کن.'
                          );
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <CalendarDays size={13} />
                          {isEn ? 'Ask Beris for my work schedule' : 'خلاصه موعدهای کاری من از بریس'}
                        </span>
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    )}
                  </>
                )}

                {/* CUSTOMIZE TAB: Built-in Modules + Siri Aura Style + Activity Filters */}
                {effectiveTab === 'customize' && (
                  <div className="beris-activity-capsule-preferences" role="group" aria-label={isEn ? 'Activity display preferences' : 'تنظیم نمایش فعالیت‌ها'}>
                    <span className="beris-companion-label">
                      {isEn ? 'Built-in modules' : 'ماژول‌های فعال جزیره'}
                    </span>
                    <div className="beris-activity-capsule-kind-grid">
                      {([
                        ['timer', isEn ? 'Focus timer' : 'زمان‌سنج'],
                        ['files', isEn ? 'File drop' : 'ارسال فایل'],
                        ['calendar', isEn ? 'Calendar' : 'تقویم شخصی'],
                        ['companion', isEn ? 'AI tips' : 'همراه هوشمند'],
                      ] as const).map(([key, label]) => {
                        const on = modPrefs.enabledModules[key];
                        return (
                          <button
                            key={key}
                            type="button"
                            aria-pressed={on}
                            className="beris-activity-capsule-kind-toggle"
                            onClick={() =>
                              setModPrefs((cur) => ({
                                ...cur,
                                enabledModules: { ...cur.enabledModules, [key]: !cur.enabledModules[key] },
                              }))
                            }
                          >
                            <span>{label}</span>
                            <span>{on ? (isEn ? 'On' : 'فعال') : (isEn ? 'Off' : 'خاموش')}</span>
                          </button>
                        );
                      })}
                    </div>

                    <span className="beris-companion-label" style={{ marginTop: 4 }}>
                      {isEn ? 'AI glow effect' : 'جلوه نوری هوش مصنوعی'}
                    </span>
                    <div className="beris-aura-row">
                      {([
                        ['calm', isEn ? 'Calm' : 'آرام'],
                        ['siri_soft', isEn ? 'Siri Soft' : 'سیری ملایم'],
                        ['siri_vivid', isEn ? 'Siri Vivid' : 'سیری پویا'],
                      ] as Array<[IslandAuraStyle, string]>).map(([styleId, label]) => (
                        <button
                          key={styleId}
                          type="button"
                          aria-pressed={modPrefs.auraStyle === styleId}
                          className="beris-aura-btn"
                          onClick={() => setModPrefs((cur) => ({ ...cur, auraStyle: styleId }))}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <span className="beris-companion-label" style={{ marginTop: 4 }}>
                      {isEn ? 'Visible activity types' : 'نمایش نوع فعالیت‌ها'}
                    </span>
                    <div className="beris-activity-capsule-kind-grid">
                      {ACTIVITY_KINDS.map((item) => {
                        const visible = !(preferences.hiddenKinds ?? []).includes(item.kind);
                        return (
                          <button
                            type="button"
                            key={item.kind}
                            aria-pressed={visible}
                            className="beris-activity-capsule-kind-toggle"
                            onClick={() => toggleActivityKind(item.kind)}
                          >
                            <span>{isEn ? item.en : item.fa}</span>
                            <span>{visible ? (isEn ? 'Shown' : 'نمایش') : (isEn ? 'Hidden' : 'پنهان')}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="beris-capsule-actions-row" style={{ marginTop: 4 }}>
                      {event && (
                        <button
                          type="button"
                          className="beris-activity-capsule-action"
                          aria-pressed={(preferences.pinnedEventIds ?? []).includes(event.id)}
                          onClick={togglePinnedActivity}
                        >
                          {(preferences.pinnedEventIds ?? []).includes(event.id)
                            ? (isEn ? 'Unpin this activity' : 'برداشتن سنجاق این فعالیت')
                            : (isEn ? 'Pin this activity' : 'سنجاق‌کردن این فعالیت')}
                        </button>
                      )}
                      <button type="button" className="beris-activity-capsule-dismiss" onClick={resetActivityPreferences}>
                        {isEn ? 'Reset display preferences' : 'بازنشانی تنظیمات نمایش'}
                      </button>
                      <button
                        type="button"
                        className="beris-activity-capsule-action"
                        onClick={() => setActiveTab('now')}
                      >
                        {isEn ? 'Close display settings' : 'بستن تنظیمات نمایش'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </motion.section>

        {/* Split companion bubble when 2+ live activities run simultaneously */}
        {!expanded && secondaryEvent && SecondaryIcon && (
          <motion.button
            type="button"
            layout
            initial={{ opacity: 0, scale: 0.82, x: isEn ? -6 : 6 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={{ opacity: 0, scale: 0.82, x: isEn ? -6 : 6 }}
            transition={reducedMotion
              ? { duration: 0.1 }
              : { type: 'spring', stiffness: 460, damping: 34, mass: 0.68 }}
            className="beris-activity-capsule-split"
            data-testid="beris-activity-capsule-split"
            aria-label={isEn ? 'Other activity: ' + secondaryTitle : 'فعالیت هم‌زمان: ' + secondaryTitle}
            title={secondaryTitle}
            onClick={() => setExpanded(true)}
          >
            <SecondaryIcon size={15} strokeWidth={1.85} aria-hidden="true" />
            {remaining > 1 && (
              <span className="beris-activity-capsule-split-count">
                +{isEn ? remaining - 1 : toPersianDigits(remaining - 1)}
              </span>
            )}
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );

  return createPortal(content, portalTarget, `${businessId}:${userId}`);
}
