/**
 * How the living island reads an event: one sign, one sentence, at most one value, and what is under it when
 * it is opened. Every word here is the app's own; no model writes any of it, and no figure is made up here.
 */
import { toPersianDigits } from '../../engine/persian.ts';
import { filterPermittedCapsuleActions, type CapsuleEvent, type CapsuleEventKind } from '../os/capsuleTypes.ts';
import { formatTodayLabel, type IslandPersonalEvent } from './islandCompanion.ts';
import type { IslandSignals } from './islandSignals.ts';
import type { IslandTone, SignName } from './nuqta.ts';

export type IslandPanel = 'presets' | 'calendar' | 'customize';

export interface IslandAct {
  id: string;
  label: string;
  primary?: boolean;
}

export interface IslandRow {
  label: string;
  value: string;
  /** Makes the row a button. */
  action?: string;
}

export type IslandBodyContent =
  | { kind: 'figure'; big?: string; text?: string; rows?: IslandRow[]; actions: IslandAct[] }
  | { kind: 'timer' }
  | { kind: 'tools'; rows: IslandRow[] }
  | { kind: IslandPanel };

export interface IslandFace {
  title: string;
  /** Takes the place of a title that does not fit one line once the island is open; the whole text is in the body. */
  heading?: string;
  /** The one value, on the other side. */
  trail?: string;
  /** The trail changes all the time (a clock, a percentage): refreshed in place, never announced. */
  ticking?: boolean;
  sign: SignName;
  tone: IslandTone;
  part?: number | null;
  glow?: boolean;
  /** The invoice «برگردان» reverses. */
  undo?: string;
  /** One shake of the head: something needs the person. */
  nod?: boolean;
  /** The name of the button, without «باز کردن» or «بستن». */
  name: string;
  label: string;
  body: IslandBodyContent;
}

export interface IslandFaceContext {
  isEn: boolean;
  nowMs: number;
  /** Seconds left on the timer. */
  remaining: number;
  /** Today's open plans, the nearest first. */
  plansToday: readonly IslandPersonalEvent[];
  granted: ReadonlySet<string> | null | undefined;
  formatMoney: (rial: number) => string;
  /** What the shell around the island can really do; without it there is no button. */
  can: {
    finishVoice?: boolean;
    cancelVoice?: boolean;
    cancelCommand?: boolean;
    undo?: boolean;
    openTarget?: boolean;
    openWaiting?: boolean;
  };
}

export function formatClock(seconds: number, isEn: boolean): string {
  const safe = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor(safe / 60) % 60;
  const text = hours > 0 ? `${hours}:${two(minutes)}:${two(safe % 60)}` : `${two(minutes)}:${two(safe % 60)}`;
  return isEn ? text : toPersianDigits(text);
}

const KIND_LABELS: Readonly<Record<CapsuleEventKind, readonly [fa: string, en: string]>> = {
  command: ['فرمان', 'Command'],
  document: ['سند', 'Document'],
  cheque: ['وضعیت چک', 'Cheque status'],
  stock: ['وضعیت انبار', 'Stock status'],
  reminder: ['یادآور شخصی', 'Personal reminder'],
  approval: ['نیازمند بررسی', 'Needs review'],
  sync: ['همگام‌سازی', 'Sync'],
  system: ['وضعیت بریس', 'Beris status'],
};

/** The same while the work is still running. */
const RUNNING_LABELS: Partial<typeof KIND_LABELS> = {
  command: ['در حال انجام فرمان', 'Working on command'],
  document: ['در حال پردازش سند', 'Processing document'],
};

type Draft = Omit<IslandFace, 'label' | 'name'>;

function finish(face: Draft, isEn: boolean): IslandFace {
  const title = face.title.replace(/\.$/, '');
  const name = face.trail ? `${title}${isEn ? ', ' : '، '}${face.trail}` : title;
  return { ...face, name, label: `${name}. ${isEn ? 'Open' : 'باز کردن'}` };
}

const figure = (body: Omit<Extract<IslandBodyContent, { kind: 'figure' }>, 'kind'>): IslandBodyContent => ({ kind: 'figure', ...body });

export function islandFace(event: CapsuleEvent, signals: IslandSignals, ctx: IslandFaceContext): IslandFace {
  return finish(draw(event, signals, ctx), ctx.isEn);
}

function draw(event: CapsuleEvent, signals: IslandSignals, ctx: IslandFaceContext): Draft {
  const { isEn, can } = ctx;
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const num = (n: number) => (isEn ? String(n) : toPersianDigits(n));
  const act = (on: boolean | undefined, id: string, fa: string, en: string, primary = false): IslandAct[] =>
    on ? [{ id, label: tr(fa, en), primary }] : [];
  const ok = act(true, 'dismiss', 'باشد', 'OK');

  switch (event.face) {
    case 'voice': {
      const seconds = Math.floor((ctx.nowMs - (signals.voiceSinceMs ?? ctx.nowMs)) / 1000);
      const clock = `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.max(0, seconds) % 60).padStart(2, '0')}`;
      return {
        title: tr('می‌شنوم', 'Listening'),
        trail: isEn ? clock : toPersianDigits(clock),
        ticking: true,
        sign: 'wave',
        tone: 'teal',
        glow: true,
        body: figure({
          text: tr('بگویید چه بنویسم. پیش از هر ثبتی، متن و مبلغ را می‌بینید.', 'Say what to write. You see the text and the amount before anything is recorded.'),
          actions: [...act(can.finishVoice, 'voice.finish', 'تمام شد', 'Done', true), ...act(can.cancelVoice, 'voice.cancel', 'لغو', 'Cancel')],
        }),
      };
    }

    case 'think':
      return {
        title: tr('در حال بررسی درخواست', 'Working on your request'),
        sign: 'think',
        tone: 'teal',
        glow: true,
        body: figure({
          text: signals.heard ? (isEn ? `“${signals.heard}”` : `«${signals.heard}»`) : tr('بدون تأیید شما چیزی ثبت نمی‌شود.', 'Nothing is recorded without your approval.'),
          actions: act(can.cancelCommand, 'command.cancel', 'لغو درخواست', 'Cancel request'),
        }),
      };

    case 'message': {
      const message = signals.message;
      // The sign already is the tick.
      const title = (message?.text ?? '').replace(/\s*✓\s*/g, ' ').trim();
      const tone = message?.tone ?? 'info';
      const undo = can.undo ? message?.undoInvoiceId : undefined;
      const { number, amountRial } = message?.posted ?? {};
      const about = [
        number ? tr(`فاکتور ${number}.`, `Invoice ${number}.`) : '',
        undo ? tr('برگردان، سند معکوس می‌زند و چیزی پاک نمی‌شود.', 'Undo posts a reversing entry; nothing is deleted.') : '',
      ].filter(Boolean).join(' ');
      return {
        title,
        heading: tone === 'error' ? tr('انجام نشد', 'Not done') : tone === 'success' ? tr('انجام شد', 'Done') : tr('پیام بریس', 'Message'),
        trail: undo ? tr('برگردان', 'Undo') : undefined,
        undo,
        sign: tone === 'error' ? 'alert' : tone === 'success' ? 'check' : 'dot',
        tone: tone === 'error' ? 'red' : tone === 'success' ? 'teal' : 'white',
        nod: tone === 'error',
        body: figure({
          big: amountRial ? ctx.formatMoney(amountRial) : undefined,
          text: about || title,
          actions: [...act(Boolean(undo), 'undo', 'برگردان', 'Undo'), ...ok],
        }),
      };
    }

    case 'timer': {
      const length = signals.timer?.durationSeconds ?? 1;
      const paused = Boolean(signals.timer?.pausedAtIso);
      return {
        title: paused ? tr('مکث', 'Paused') : tr('زمان‌سنج', 'Timer'),
        trail: formatClock(ctx.remaining, isEn),
        ticking: true,
        sign: paused ? 'pause' : 'ring',
        part: ctx.remaining / length,
        tone: 'white',
        body: { kind: 'timer' },
      };
    }

    case 'timerEnd':
      return {
        title: tr('وقت تمام شد', 'Time is up'),
        sign: 'alert',
        tone: 'amber',
        nod: true,
        body: figure({
          text: tr('زمان‌سنج به پایان رسید.', 'The timer has ended.'),
          actions: [...act(true, 'timer.more', '۵ دقیقهٔ دیگر', '5 more minutes', true), ...act(true, 'timer.ok', 'باشد', 'OK')],
        }),
      };

    case 'plan': {
      const plan = signals.plan?.plan;
      const due = signals.plan?.due ?? false;
      const [hours, minutes] = (plan?.time ?? '').split(':').map(Number);
      const now = new Date(ctx.nowMs);
      const left = Number.isFinite(hours) ? hours * 60 + minutes - now.getHours() * 60 - now.getMinutes() : 0;
      return {
        title: plan?.title ?? '',
        heading: tr('یادآور', 'Reminder'),
        trail: due || left <= 0 ? tr('الان', 'Now') : tr(`${num(left)} دقیقه`, `${left} min`),
        ticking: true,
        sign: 'dot',
        tone: 'amber',
        nod: due,
        body: figure({
          text: plan?.time ? tr(`ساعت ${toPersianDigits(plan.time)}`, `At ${plan.time}`) : undefined,
          actions: [...act(true, 'plan.done', 'انجام شد', 'Done', true), ...act(true, 'plan.later', 'نیم ساعت بعد', 'In half an hour')],
        }),
      };
    }

    case 'offline': {
      const { isOffline, queued } = signals;
      const waits = tr(
        `${num(queued)} مورد روی همین دستگاه مانده و هنوز ثبت نشده است. با وصل شدن اینترنت فرستاده می‌شود.`,
        `${queued} waiting on this device, not recorded yet. Sent when you are back online.`
      );
      return {
        title: isOffline ? tr('آفلاین', 'Offline') : tr('در صف ارسال', 'Waiting to be sent'),
        trail: queued > 0 ? (isOffline ? tr(`${num(queued)} در صف`, `${queued} queued`) : tr(`${num(queued)} مورد`, String(queued))) : undefined,
        sign: 'hollow',
        tone: 'white',
        body: figure({
          text: queued > 0 ? waits : tr('کارتان را ادامه دهید. آنچه ثبت کنید روی همین دستگاه می‌ماند تا اینترنت وصل شود.', 'Keep working. What you save stays on this device until you are back online.'),
          actions: [],
        }),
      };
    }

    case 'waiting':
      return {
        title: tr(`${num(signals.waiting)} کار منتظر شما`, `${signals.waiting} waiting for you`),
        sign: 'draft',
        tone: 'amber',
        body: figure({
          text: tr('پیش‌نویس، سند اسکن‌شده، چک برگشتی یا درخواست همکار که تصمیم شما را می‌خواهد.', 'Drafts, scanned documents, returned cheques or requests that need your decision.'),
          actions: [...act(can.openWaiting, 'waiting.open', 'دیدن', 'See them', true), ...act(true, 'dismiss', 'بعداً', 'Later')],
        }),
      };

    case 'news':
      return {
        title: signals.news?.label ?? '',
        trail: signals.news?.value,
        sign: 'dot',
        tone: 'amber',
        body: figure({ big: signals.news?.value, text: signals.news?.label, actions: ok }),
      };

    default:
      return drawAppEvent(event, signals, ctx);
  }
}

/** What another part of the app sends. Without «summary» and a named business only its kind is said. */
function drawAppEvent(event: CapsuleEvent, signals: IslandSignals, ctx: IslandFaceContext): Draft {
  const { isEn, can } = ctx;
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const open = event.privacy === 'summary' && Boolean(event.audience?.businessIds?.includes(signals.businessId));
  const failed = event.status === 'failed' || event.tone === 'error';
  const progress = typeof event.progress === 'number' ? Math.min(1, Math.max(0, event.progress)) : null;
  const percent = progress === null ? undefined : String(Math.round(progress * 100));

  const actions: IslandAct[] = filterPermittedCapsuleActions(event.actions, ctx.granted)
    .filter((action) => action.id !== 'dismiss')
    .slice(0, 2)
    .map((action, i) => ({ id: `event:${action.id}`, label: action.label, primary: i === 0 }));
  if (actions.length === 0 && event.target && can.openTarget) actions.push({ id: 'target', label: tr('دیدن', 'Open'), primary: true });
  // A running job ends by itself, and a second action of the app leaves no room.
  if (progress === null && actions.length < 2) actions.push({ id: 'dismiss', label: tr('بعداً', 'Later') });

  const rows = open ? (event.items ?? event.draft?.fields ?? []).slice(0, 3).map(({ label, value }) => ({ label, value })) : [];
  const look: Pick<Draft, 'sign' | 'tone'> = failed
    ? { sign: 'alert', tone: 'red' }
    : progress !== null
      ? { sign: 'ring', tone: 'teal' }
      : event.kind === 'cheque'
        ? { sign: 'cheque', tone: 'amber' }
        : event.kind === 'stock'
          ? { sign: 'stock', tone: 'amber' }
          : event.draft || event.tier === 2 || event.kind === 'approval'
            ? { sign: 'draft', tone: 'amber' }
            : { sign: 'dot', tone: event.priority === 'attention' ? 'amber' : 'white' };

  const kind = ((progress !== null && RUNNING_LABELS[event.kind]) || KIND_LABELS[event.kind])[isEn ? 1 : 0];

  return {
    ...look,
    title: open ? event.title : kind,
    heading: kind,
    trail: percent === undefined ? undefined : isEn ? `${percent}%` : `${toPersianDigits(percent)}٪`,
    ticking: percent !== undefined,
    part: progress,
    nod: failed,
    body: figure({ text: open ? event.subtitle : undefined, rows: rows.length > 0 ? rows : undefined, actions }),
  };
}

/** Nothing to say: the dot and today. */
export function restFace(signals: IslandSignals, ctx: IslandFaceContext): IslandFace {
  const { isEn } = ctx;
  const count = signals.waiting;
  const rows: IslandRow[] = ctx.plansToday.slice(0, 2).map((plan) => ({
    label: plan.title,
    value: plan.time ? (isEn ? plan.time : toPersianDigits(plan.time)) : '',
  }));
  if (count > 0) {
    rows.push({
      label: isEn ? 'Waiting for you' : 'منتظر شما',
      value: isEn ? String(count) : `${toPersianDigits(count)} کار`,
      ...(ctx.can.openWaiting ? { action: 'waiting.open' } : {}),
    });
  }
  return finish({ title: formatTodayLabel(new Date(ctx.nowMs), isEn), sign: 'dot', tone: 'teal', body: { kind: 'tools', rows } }, isEn);
}

/** The island's own tools, opened from rest. */
export function panelFace(panel: IslandPanel, ctx: IslandFaceContext): IslandFace {
  const { isEn } = ctx;
  const look = {
    presets: { title: isEn ? 'Timer' : 'زمان‌سنج', sign: 'ring', tone: 'white', part: 1 },
    calendar: { title: formatTodayLabel(new Date(ctx.nowMs), isEn), sign: 'dot', tone: 'teal' },
    customize: { title: isEn ? 'Island settings' : 'تنظیم جزیره', sign: 'dot', tone: 'teal' },
  } as const;
  return finish({ ...look[panel], body: { kind: panel } }, isEn);
}
