import { describe, expect, it } from 'vitest';
import type { CapsuleEvent } from '../../os/capsuleTypes.ts';
import { mayShowEvent, selectCapsulePresentation } from '../activityPresentation.ts';
import { islandFace, panelFace, restFace, type IslandFaceContext } from '../islandFace.ts';
import { buildIslandEvents, NO_SIGNALS, type IslandSignals } from '../islandSignals.ts';
import { isPageNews } from '../pageContext.ts';

const NOW = Date.parse('2027-01-01T10:00:00');
const iso = (ms: number) => new Date(ms).toISOString();

function signals(overrides: Partial<IslandSignals> = {}): IslandSignals {
  return { ...NO_SIGNALS, businessId: 'b1', userId: 'u1', ...overrides };
}

function context(overrides: Partial<IslandFaceContext> = {}): IslandFaceContext {
  return {
    isEn: false,
    nowMs: NOW,
    remaining: 0,
    plansToday: [],
    granted: null,
    formatMoney: (rial) => `${rial} ریال`,
    can: {},
    ...overrides,
  };
}

/** How the island reads the first event of these signals. */
function read(s: Partial<IslandSignals>, c: Partial<IslandFaceContext> = {}) {
  const all = signals(s);
  const event = selectCapsulePresentation(buildIslandEvents(all), all, { granted: c.granted ?? null })[0];
  if (!event) throw new Error('nothing to show');
  return islandFace(event, all, context(c));
}

const figure = (face: ReturnType<typeof read>) => {
  if (face.body.kind !== 'figure') throw new Error(`not a figure: ${face.body.kind}`);
  return face.body;
};
const actions = (face: ReturnType<typeof read>) => figure(face).actions.map((a) => a.id);

describe('from what happens in the app to events', () => {
  it('has nothing to say when nothing happens', () => {
    expect(buildIslandEvents(signals())).toEqual([]);
  });

  it('orders what happens at once: talk, result, decision, running work, news', () => {
    const all = signals({
      voiceSinceMs: NOW,
      message: { id: 'm1', text: 'ثبت شد ✓', tone: 'success', atMs: NOW },
      waiting: 2,
      timer: { startedAtIso: iso(NOW), durationSeconds: 1500, accumulatedSeconds: 0, pausedAtIso: null },
      isOffline: true,
      news: { id: 'business_space/inventory', label: 'رو به اتمام', value: '۴ کالا' },
    });
    expect(selectCapsulePresentation(buildIslandEvents(all), all, { granted: null }).map((e) => e.face)).toEqual([
      'voice', 'message', 'waiting', 'timer', 'offline', 'news',
    ]);
  });

  it('keeps an event of the app as it is, permission and all', () => {
    const event: CapsuleEvent = { id: 'x', kind: 'document', priority: 'normal', title: 'سند', actions: [] };
    expect(buildIslandEvents(signals({ appEvents: [event] }))).toEqual([event]);
    expect(mayShowEvent(event, new Set(['anything']))).toBe(false);
  });

  it('treats a reminder that has come due like the end of a timer', () => {
    const plan = { id: 'p1', dateKey: '2027-01-01', time: '10:10', title: 'تماس با تأمین‌کننده', createdAtIso: iso(NOW) };
    const soon = buildIslandEvents(signals({ plan: { plan, due: false } }))[0];
    const due = buildIslandEvents(signals({ plan: { plan, due: true } }))[0];
    expect(soon.tier).toBe(4);
    expect(due.tier).toBe(1);
    expect(soon.id).not.toBe(due.id);
  });
});

describe('what counts as news of a page', () => {
  it('is only what asks for attention', () => {
    expect(isPageNews({ label: 'رو به اتمام', value: '۴ کالا', tone: 'warning' })).toBe(true);
    expect(isPageNews({ label: 'رو به اتمام', value: '۰ کالا', tone: 'positive' })).toBe(false);
    expect(isPageNews({ label: 'پول در دسترس', value: '۲۰۰', tone: 'neutral' })).toBe(false);
    expect(isPageNews(undefined)).toBe(false);
  });
});

describe('how the island reads what happens', () => {
  it('is a dot and today at rest', () => {
    const face = restFace(signals(), context());
    expect(face).toMatchObject({ title: 'جمعه ۱۱ دی', sign: 'dot', tone: 'teal' });
    expect(face.label).toBe('جمعه ۱۱ دی. باز کردن');
    expect(face.body).toEqual({ kind: 'tools', rows: [] });
  });

  it('names what is near and what waits when it is opened at rest', () => {
    const plansToday = [
      { id: 'p1', dateKey: '2027-01-01', time: '12:30', title: 'تماس با تأمین‌کننده', createdAtIso: iso(NOW) },
      { id: 'p2', dateKey: '2027-01-01', title: 'بسته‌ها', createdAtIso: iso(NOW) },
    ];
    expect(restFace(signals({ waiting: 2 }), context({ plansToday, can: { openWaiting: true } })).body).toEqual({
      kind: 'tools',
      rows: [
        { label: 'تماس با تأمین‌کننده', value: '۱۲:۳۰' },
        { label: 'بسته‌ها', value: '' },
        { label: 'منتظر شما', value: '۲ کار', action: 'waiting.open' },
      ],
    });
  });

  it('listens, and offers only what really works', () => {
    const face = read({ voiceSinceMs: NOW - 4200 }, { can: { finishVoice: true, cancelVoice: true } });
    expect(face).toMatchObject({ title: 'می‌شنوم', trail: '۰:۰۴', sign: 'wave', tone: 'teal' });
    expect(actions(face)).toEqual(['voice.finish', 'voice.cancel']);
    expect(actions(read({ voiceSinceMs: NOW }))).toEqual([]);
  });

  it('works on a request and repeats what was asked', () => {
    const face = read({ thinkingSinceMs: NOW, heard: 'چک‌های این هفته' }, { can: { cancelCommand: true } });
    expect(face).toMatchObject({ title: 'در حال بررسی درخواست', sign: 'think', tone: 'teal' });
    expect(figure(face).text).toBe('«چک‌های این هفته»');
    expect(actions(face)).toEqual(['command.cancel']);
    expect(actions(read({ thinkingSinceMs: NOW }))).toEqual([]);
  });

  it('says «ثبت شد» with the amount and the way back', () => {
    const message = {
      id: 'm1', text: 'فاکتور فروش ثبت شد ✓', tone: 'success' as const, atMs: NOW,
      undoInvoiceId: 'inv-1', posted: { number: '۱۲۴۸', amountRial: 12_400_000 },
    };
    const face = read({ message }, { can: { undo: true } });
    expect(face).toMatchObject({ title: 'فاکتور فروش ثبت شد', trail: 'برگردان', undo: 'inv-1', sign: 'check', tone: 'teal' });
    expect(figure(face)).toMatchObject({ big: '12400000 ریال' });
    expect(figure(face).text).toContain('۱۲۴۸');
    expect(figure(face).text).toContain('سند معکوس');
    expect(actions(face)).toEqual(['undo', 'dismiss']);
    // Without a way to reverse it there is no such promise.
    const plain = read({ message });
    expect(plain.undo).toBeUndefined();
    expect(plain.trail).toBeUndefined();
  });

  it('says a refusal in red, whole, and shakes its head once', () => {
    const text = 'فاکتور ثبت نشد: موجودی روغن ۱ کارتن است و فاکتور ۲ کارتن می‌خواهد. تعداد را کم کنید یا رسید انبار بزنید.';
    const face = read({ message: { id: 'm1', text, tone: 'error', atMs: NOW } });
    expect(face).toMatchObject({ title: text, heading: 'انجام نشد', sign: 'alert', tone: 'red', nod: true });
    expect(figure(face).text).toBe(text);
  });

  it('counts the timer down, and says when it is paused', () => {
    const timer = { startedAtIso: iso(NOW), durationSeconds: 1500, accumulatedSeconds: 0, pausedAtIso: null };
    expect(read({ timer }, { remaining: 1499 })).toMatchObject({
      title: 'زمان‌سنج', trail: '۲۴:۵۹', sign: 'ring', part: 1499 / 1500, tone: 'white', body: { kind: 'timer' },
    });
    expect(read({ timer: { ...timer, pausedAtIso: iso(NOW) } }, { remaining: 700 })).toMatchObject({
      title: 'مکث', trail: '۱۱:۴۰', sign: 'pause',
    });
    expect(read({ timer }, { remaining: 3600 }).trail).toBe('۱:۰۰:۰۰');
  });

  it('says that the time is up', () => {
    const face = read({ timerEndedAtIso: iso(NOW) });
    expect(face).toMatchObject({ title: 'وقت تمام شد', sign: 'alert', tone: 'amber', nod: true });
    expect(actions(face)).toEqual(['timer.more', 'timer.ok']);
  });

  it('reminds of a plan with the minutes left', () => {
    const plan = { id: 'p1', dateKey: '2027-01-01', time: '10:10', title: 'تماس با تأمین‌کننده', createdAtIso: iso(NOW) };
    const soon = read({ plan: { plan, due: false } });
    expect(soon).toMatchObject({ title: 'تماس با تأمین‌کننده', trail: '۱۰ دقیقه', sign: 'dot', tone: 'amber' });
    expect(actions(soon)).toEqual(['plan.done', 'plan.later']);
    expect(read({ plan: { plan: { ...plan, time: '10:00' }, due: true } }).trail).toBe('الان');
  });

  it('says where the work is while there is no connection', () => {
    const both = read({ isOffline: true, queued: 2 });
    expect(both).toMatchObject({ title: 'آفلاین', trail: '۲ در صف', sign: 'hollow', tone: 'white' });
    expect(figure(both).text).toContain('هنوز ثبت نشده');
    expect(read({ isOffline: true }).trail).toBeUndefined();
    expect(read({ queued: 1 })).toMatchObject({ title: 'در صف ارسال', trail: '۱ مورد' });
  });

  it('tells how much waits, without calling all of it documents', () => {
    const face = read({ waiting: 2 }, { can: { openWaiting: true } });
    expect(face).toMatchObject({ title: '۲ کار منتظر شما', sign: 'draft', tone: 'amber' });
    expect(actions(face)).toEqual(['waiting.open', 'dismiss']);
  });

  it('reads the news of a page', () => {
    const face = read({ news: { id: 'business_space/inventory', label: 'رو به اتمام', value: '۴ کالا' } });
    expect(face).toMatchObject({ title: 'رو به اتمام', trail: '۴ کالا', tone: 'amber' });
  });

  it('has an English text for each of them', () => {
    const all: Array<Partial<IslandSignals>> = [
      { voiceSinceMs: NOW }, { thinkingSinceMs: NOW }, { timerEndedAtIso: iso(NOW) }, { isOffline: true, queued: 2 }, { queued: 1 }, { waiting: 3 },
      { timer: { startedAtIso: iso(NOW), durationSeconds: 60, accumulatedSeconds: 0, pausedAtIso: null } },
    ];
    const can = { finishVoice: true, cancelVoice: true, cancelCommand: true, openWaiting: true };
    for (const s of all) expect(JSON.stringify(read(s, { isEn: true, can }))).not.toMatch(/[\u0600-\u06ff]/);
    expect(JSON.stringify(restFace(signals({ waiting: 1 }), context({ isEn: true, can })))).not.toMatch(/[\u0600-\u06ff]/);
    for (const panel of ['presets', 'calendar', 'customize'] as const) {
      expect(JSON.stringify(panelFace(panel, context({ isEn: true })))).not.toMatch(/[\u0600-\u06ff]/);
    }
  });
});

describe('an event the app sends', () => {
  const scan: CapsuleEvent = {
    id: 'ocr_1',
    kind: 'document',
    priority: 'normal',
    tier: 2,
    title: 'عکس فاکتور خوانده شد',
    subtitle: 'بریس ۶ قلم پیدا کرد',
    items: [{ label: 'عنوان', value: 'خرید روغن' }],
    actions: [
      { id: 'open_review', label: 'بازبینی', intent: 'primary' },
      { id: 'approve', label: 'تأیید', intent: 'secondary', permission: 'approve' },
    ],
    permission: 'manage_ocr',
    privacy: 'summary',
    audience: { businessIds: ['b1'] },
  };
  const granted = new Set(['manage_ocr']);

  it('is read with its rows and the actions this person may take', () => {
    const face = read({ appEvents: [scan] }, { granted });
    expect(face).toMatchObject({ title: 'عکس فاکتور خوانده شد', sign: 'draft', tone: 'amber' });
    expect(figure(face)).toMatchObject({ text: 'بریس ۶ قلم پیدا کرد', rows: [{ label: 'عنوان', value: 'خرید روغن' }] });
    expect(actions(face)).toEqual(['event:open_review', 'dismiss']);
  });

  it('shows no more than its kind when it is private or does not say whose it is', () => {
    for (const hidden of [{ ...scan, privacy: 'private' as const }, { ...scan, privacy: undefined }, { ...scan, audience: undefined }]) {
      const face = read({ appEvents: [hidden] }, { granted });
      expect(face.title).toBe('سند');
      // Only work that is still running is said to be running.
      expect(read({ appEvents: [{ ...hidden, progress: 0.4 }] }, { granted }).title).toBe('در حال پردازش سند');
      expect(JSON.stringify(face)).not.toContain('روغن');
      expect(JSON.stringify(face)).not.toContain('۶ قلم');
    }
  });

  it('shows the real share of a running job and the failure of a broken one', () => {
    const job = { ...scan, tier: 3 as const, progress: 0.64, items: undefined, actions: [] };
    expect(read({ appEvents: [job] }, { granted })).toMatchObject({ sign: 'ring', part: 0.64, trail: '۶۴٪' });
    expect(read({ appEvents: [{ ...job, progress: undefined, tier: undefined, status: 'failed' }] }, { granted }))
      .toMatchObject({ sign: 'alert', tone: 'red', nod: true });
  });

  it('opens the record it is about, where the shell can', () => {
    const due: CapsuleEvent = { ...scan, kind: 'cheque', tier: 4, actions: [], items: undefined, target: { pillar: 'business_space', subTarget: 'checks', recordId: 'c1' } };
    const face = read({ appEvents: [due] }, { granted, can: { openTarget: true } });
    expect(face.sign).toBe('cheque');
    expect(actions(face)).toEqual(['target', 'dismiss']);
    expect(actions(read({ appEvents: [due] }, { granted }))).toEqual(['dismiss']);
  });

});
