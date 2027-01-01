// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CapsuleEvent } from '../../os/capsuleTypes.ts';
import { BerisIslandLive, type BerisIslandLiveProps } from '../BerisIslandLive.tsx';
import type { IslandMessage } from '../islandSignals.ts';
import {
  BERIS_CAPSULE_PREFERENCES_EVENT,
  ISLAND_HEADER_SLOT_ID,
  ISLAND_MOBILE_CAPSULE_SLOT_ID,
  requestPersonalTimer,
} from '../slotIds.ts';

const NOW = new Date('2027-01-01T10:00:00');
let messages = 0;

function message(text: string, extra: Partial<IslandMessage> = {}): IslandMessage {
  messages += 1;
  return { id: `m${messages}`, text, tone: 'success', atMs: Date.now(), ...extra };
}

function event(overrides: Partial<CapsuleEvent> = {}): CapsuleEvent {
  return {
    id: 'scan-1',
    kind: 'document',
    priority: 'attention',
    title: 'فاکتور خرید تأمین‌کننده',
    subtitle: 'سه قلم برای بازبینی استخراج شد',
    actions: [{ id: 'review', label: 'بازبینی سند', intent: 'primary' }],
    status: 'active',
    privacy: 'summary',
    permission: 'purchase.review',
    tier: 2,
    audience: { businessIds: ['b1'], userIds: ['u1'] },
    ...overrides,
  };
}

const GRANTED = new Set(['purchase.review']);

/** A viewport of this width; less motion, so what is tested is what is shown and not how it moves. */
function screenOf(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion') || (query === NARROW && window.innerWidth < 768),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function show(props: Partial<BerisIslandLiveProps> = {}) {
  const ui = (p: Partial<BerisIslandLiveProps>) => <BerisIslandLive businessId="b1" userId="u1" grantedPermissions={GRANTED} {...p} />;
  const view = render(ui(props));
  pass(50);
  return { change: (p: Partial<BerisIslandLiveProps>) => { view.rerender(ui(p)); pass(50); }, unmount: view.unmount };
}

/** The same border as `md` in the header, which follows the size of the letters; see useSlot. */
const NARROW = 'not all and (min-width: 48rem)';
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const island = () => screen.getByTestId('beris-activity-capsule');
const bar = () => within(island()).getByTestId('island-bar');
const face = () => island().getAttribute('data-face');
const open = () => bar().getAttribute('aria-expanded') === 'true';
const said = () => bar().getAttribute('aria-label') ?? '';
const press = (name: string | RegExp) => { fireEvent.click(within(island()).getByRole('button', { name })); pass(50); };
const tap = () => { fireEvent.click(bar()); pass(50); };
const announced = () => screen.getByTestId('island-announcer').textContent;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  screenOf(1280);
  for (const id of [ISLAND_HEADER_SLOT_ID, ISLAND_MOBILE_CAPSULE_SLOT_ID]) {
    const slot = document.createElement('div');
    slot.id = id;
    document.body.append(slot);
  }
});

afterEach(() => {
  cleanup();
  document.getElementById(ISLAND_HEADER_SLOT_ID)?.remove();
  document.getElementById(ISLAND_MOBILE_CAPSULE_SLOT_ID)?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('what the island says', () => {
  it('rests on today, with its tools inside and no greeting', () => {
    show();
    expect(face()).toBe('rest');
    expect(said()).toMatch(/^جمعه ۱۱ دی\. باز کردن$/);
    expect(island().textContent).not.toMatch(/بخیر|آماده‌به‌کار/);
    tap();
    expect(open()).toBe(true);
    for (const name of ['زمان‌سنج', 'تقویم', 'تنظیم']) expect(within(island()).getByRole('button', { name })).toBeTruthy();
    expect(within(island()).queryByRole('textbox')).toBeNull();
    expect(within(island()).queryByRole('button', { name: 'فاکتور' })).toBeNull();
  });

  it('says what the app has to say, with its tone, and then goes back to rest', () => {
    const { change } = show({ message: message('هزینه ثبت شد ✓') });
    expect(said()).toContain('هزینه ثبت شد');
    expect(island().getAttribute('data-tone')).toBe('teal');
    expect(announced()).toBe('هزینه ثبت شد');
    pass(6100);
    expect(face()).toBe('rest');
    change({ message: message('ارتباط با سرور برقرار نشد.', { tone: 'error' }) });
    expect(island().getAttribute('data-tone')).toBe('red');
    pass(60_000);
    expect(face()).toBe('message');
    tap();
    tap();
    expect(face()).toBe('rest');
  });

  it('shows the last of two messages, tells the same sentence twice, and brings no old failure back', () => {
    const { change } = show({ message: message('ثبت نشد', { tone: 'error' }) });
    change({ message: message('ثبت شد') });
    expect(said()).toContain('ثبت شد');
    pass(6100);
    expect(face()).toBe('rest');
    change({ message: message('ثبت شد') });
    expect(face()).toBe('message');
    // A screen reader speaks only when something in the region is new.
    const before = screen.getByTestId('island-announcer').firstElementChild;
    change({ message: message('ثبت شد') });
    expect(announced()).toBe('ثبت شد');
    expect(screen.getByTestId('island-announcer').firstElementChild).not.toBe(before);
  });

  it('opens by itself for a message that does not fit one line, whole, but not while the person types', () => {
    const long = 'مبلغ این برگشت از ماندهٔ قابل برگشت فاکتور بیشتر است؛ قیمت و تخفیف را مطابق فاکتور فروش وارد کنید.';
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(600);
    const { change } = show({ message: message(long, { tone: 'error' }) });
    expect(open()).toBe(true);
    expect(within(island()).getByText(long)).toBeTruthy();
    expect(within(island()).getByText('انجام نشد')).toBeTruthy();
    pass(60_000);
    expect(open()).toBe(true);
    // A press elsewhere may have been meant for what was there before it opened: it folds, and stays red until it is seen.
    fireEvent.pointerDown(document.body);
    pass(60_000);
    expect(open()).toBe(false);
    expect(face()).toBe('message');
    expect(island().getAttribute('data-tone')).toBe('red');
    tap();
    fireEvent.pointerDown(document.body);
    pass(50);
    expect(face()).toBe('rest');

    const field = document.createElement('input');
    document.body.append(field);
    act(() => field.focus());
    change({ message: message(long, { tone: 'error' }) });
    expect(face()).toBe('message');
    expect(open()).toBe(false);
    field.remove();
  });

  it('takes a message back in a recording and shows it afterwards for its whole time', () => {
    const { change } = show({ isRecordingVoice: true });
    const done = message('ثبت شد');
    change({ isRecordingVoice: true, message: done });
    expect(face()).toBe('voice');
    pass(20_000);
    change({ message: done });
    expect(face()).toBe('message');
    pass(5000);
    expect(face()).toBe('message');
    pass(1200);
    expect(face()).toBe('rest');
  });

  it('counts the recording, offers to stop or throw it away, and reads no seconds aloud', () => {
    const onFinishVoice = vi.fn();
    const onCancelVoice = vi.fn();
    show({ isRecordingVoice: true, onFinishVoice, onCancelVoice });
    expect(said()).toContain('می‌شنوم، ۰:۰۰');
    pass(4000);
    expect(said()).toContain('۰:۰۴');
    expect(announced()).toBe('می‌شنوم');
    tap();
    press('لغو');
    expect(onCancelVoice).toHaveBeenCalledTimes(1);
    expect(onFinishVoice).not.toHaveBeenCalled();
  });

  it('shows what was asked while the assistant works and can let it go', () => {
    const onCancelCommand = vi.fn();
    show({ commandBusy: true, heard: 'فروش دو کارتن روغن', onCancelCommand });
    expect(face()).toBe('think');
    tap();
    expect(within(island()).getByText('«فروش دو کارتن روغن»')).toBeTruthy();
    press('لغو درخواست');
    expect(onCancelCommand).toHaveBeenCalledTimes(1);
  });

  it('undoes a posted invoice through the app, within its few seconds', () => {
    const onUndoInvoice = vi.fn();
    const { change } = show({ onUndoInvoice, message: message('فاکتور ثبت شد', { undoInvoiceId: 'inv-9' }) });
    press('برگردان');
    expect(onUndoInvoice).toHaveBeenCalledWith('inv-9');
    expect(face()).toBe('rest');
    change({ onUndoInvoice, message: message('پیش‌نویس ذخیره شد') });
    expect(within(island()).queryByRole('button', { name: 'برگردان' })).toBeNull();
  });

  it('says it is offline for as long as it lasts, with the tools still at hand', () => {
    show({ isOffline: true, pendingQueueCount: 2 });
    expect(said()).toContain('آفلاین، ۲ در صف');
    tap();
    expect(island().textContent).toContain('هنوز ثبت نشده');
    expect(within(island()).getByRole('button', { name: 'تقویم' })).toBeTruthy();
  });

  it('tells of waiting work once a day, then keeps it inside', () => {
    const onOpenWaiting = vi.fn();
    const { change } = show({ waitingCount: 2, onOpenWaiting });
    pass(400);
    expect(said()).toContain('۲ کار منتظر شما');
    pass(8100);
    expect(face()).toBe('rest');
    tap();
    fireEvent.click(within(island()).getByText('منتظر شما'));
    expect(onOpenWaiting).toHaveBeenCalledTimes(1);
    pass(60_000);
    change({ waitingCount: 3, onOpenWaiting });
    pass(400);
    expect(said()).toContain('۳ کار منتظر شما');
  });

  it('does not report the work that the person has just made', () => {
    const { change } = show({ waitingCount: 1 });
    pass(9000);
    change({ waitingCount: 2, message: message('پیش‌نویس ذخیره شد') });
    pass(6500);
    expect(face()).toBe('rest');
    pass(60_000);
    expect(face()).toBe('rest');
  });

  it('has one full stop after a sentence that already ends with one', () => {
    show({ message: message('سند معکوس ثبت شد.') });
    expect(said()).toBe('سند معکوس ثبت شد. باز کردن');
  });

  it('works in English, left to right', () => {
    show({ isEn: true, isOffline: true });
    expect(island().getAttribute('dir')).toBe('ltr');
    expect(said()).toBe('Offline. Open');
  });
});

describe('over an open dialog', () => {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const show_ = vi.fn();
  const hide = vi.fn();
  beforeEach(() => {
    show_.mockClear();
    hide.mockClear();
    proto.showPopover = show_;
    proto.hidePopover = hide;
  });
  afterEach(() => {
    delete proto.showPopover;
    delete proto.hidePopover;
  });

  it('a message stands above everything, and the island goes back to the header when it is over', () => {
    const { change } = show();
    expect(show_).not.toHaveBeenCalled();
    const same = island();
    change({ message: message('این سند در دورهٔ بسته است.', { tone: 'error' }) });
    expect(show_).toHaveBeenCalledTimes(1);
    expect(island()).toBe(same);
    expect(island().getAttribute('popover')).toBe('manual');
    tap();
    // jsdom has no top layer and takes a popover for hidden.
    fireEvent.click(within(island()).getByText('باشد'));
    pass(1500);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(island().hasAttribute('popover')).toBe(false);
    expect(island().style.left).toBe('');
  });

  it('nothing else does', () => {
    show({ isOffline: true, waitingCount: 3 });
    tap();
    expect(show_).not.toHaveBeenCalled();
  });
});

describe('with the keyboard', () => {
  it('goes along when one panel gives its place to another', () => {
    show();
    tap();
    const tool = screen.getByRole('button', { name: 'تقویم' });
    tool.focus();
    fireEvent.click(tool);
    pass(50);
    const inside = document.activeElement;
    expect(inside?.contains(screen.getByRole('textbox'))).toBe(true);
    expect(inside).not.toBe(document.body);
  });
});

describe('who sees what', () => {
  it.each([
    ['privacy is private', { privacy: 'private' }],
    ['privacy is not said', { privacy: undefined }],
    ['the business is not named', { audience: undefined }],
  ] as const)('says only the kind when %s', (_, overrides) => {
    show({ capsuleEvent: event(overrides as Partial<CapsuleEvent>) });
    expect(said()).toBe('سند. باز کردن');
    tap();
    expect(document.body.textContent).not.toContain('فاکتور خرید');
    expect(document.body.textContent).not.toContain('سه قلم');
  });

  it.each([
    ['another business', { audience: { businessIds: ['b2'] } }],
    ['another user', { audience: { businessIds: ['b1'], userIds: ['u2'] } }],
    ['a permission the server did not grant', { permission: 'payroll.view' }],
    ['no stated permission', { permission: undefined }],
  ] as const)('shows nothing of an event for %s', (_, overrides) => {
    show({ capsuleEvent: event(overrides as unknown as Partial<CapsuleEvent>) });
    expect(face()).toBe('rest');
    expect(document.body.textContent).not.toContain('فاکتور خرید');
  });

  it('offers only what the person may do, and the app does it', () => {
    const onAction = vi.fn();
    const scan = event({ actions: [
      { id: 'review', label: 'بازبینی سند', intent: 'primary', permission: 'purchase.review' },
      { id: 'post', label: 'ثبت قطعی', intent: 'secondary', permission: 'purchase.post' },
    ] });
    show({ capsuleEvent: scan, onAction });
    tap();
    expect(within(island()).queryByRole('button', { name: 'ثبت قطعی' })).toBeNull();
    press('بازبینی سند');
    expect(onAction).toHaveBeenCalledWith(scan, 'review');
    expect(open()).toBe(false);
  });

  it('opens the record an event is about, and puts the event aside on request', () => {
    const onOpenTarget = vi.fn();
    const onDismiss = vi.fn();
    const target = { pillar: 'business_space', subTarget: 'purchases', recordId: 'draft-42' };
    show({ capsuleEvent: event({ actions: [], target }), onOpenTarget, onDismiss });
    tap();
    press('دیدن');
    expect(onOpenTarget).toHaveBeenCalledWith(target);
    tap();
    press('بعداً');
    expect(onDismiss).toHaveBeenCalledWith('scan-1');
    expect(face()).toBe('rest');
  });

  it('shows nothing of the first person to the second', () => {
    const { change } = show({ message: message('حقوق پرداخت شد', { tone: 'error', forUserId: 'u1' }) });
    act(() => requestPersonalTimer(600));
    pass(50);
    const old = message('حقوق پرداخت شد', { tone: 'error', forUserId: 'u1' });
    change({ message: old });
    change({ userId: 'u2', message: old });
    expect(face()).toBe('rest');
    expect(document.body.textContent).not.toContain('حقوق');
    act(() => requestPersonalTimer(120));
    pass(50);
    expect(JSON.parse(window.localStorage.getItem('beris.personal-timer.b1.u1') ?? '{}').durationSeconds).toBe(600);
    expect(JSON.parse(window.localStorage.getItem('beris.personal-timer.b1.u2') ?? '{}').durationSeconds).toBe(120);
  });
});

describe('the timer', () => {
  it('starts from the dock, runs, pauses, takes more time and stops', () => {
    show();
    act(() => requestPersonalTimer(300));
    pass(1000);
    expect(open()).toBe(true);
    expect(said()).toContain('زمان‌سنج، ۰۴:۵۹');
    press('مکث');
    pass(5000);
    expect(said()).toContain('مکث، ۰۴:۵۹');
    press('ادامه');
    press('پنج دقیقه بیشتر');
    expect(said()).toContain('۰۹:۵');
    press('پایان زمان‌سنج');
    expect(face()).toBe('rest');
    expect(open()).toBe(false);
    expect(window.localStorage.getItem('beris.personal-timer.b1.u1')).toBeNull();
  });

  it('is started from rest with a chosen length', () => {
    show();
    tap();
    press('زمان‌سنج');
    press('۱۵ دقیقه');
    expect(face()).toBe('timer');
    expect(open()).toBe(false);
    expect(said()).toContain('۱۵:۰۰');
  });

  it('takes the length that is chosen while another one runs', () => {
    const { change } = show();
    act(() => requestPersonalTimer(300));
    change({ isOffline: true });
    fireEvent.pointerDown(document.body);
    pass(1500);
    pass(50);
    press(/^آفلاین/);
    press('زمان‌سنج');
    press('۴۵ دقیقه');
    expect(JSON.parse(window.localStorage.getItem('beris.personal-timer.b1.u1') ?? '{}').durationSeconds).toBe(2700);
  });

  it('announces its end once, also when the computer slept through it', () => {
    window.localStorage.setItem('beris.personal-timer.b1.u1', JSON.stringify({ startedAtIso: new Date(NOW.getTime() - 7200_000).toISOString(), durationSeconds: 1500 }));
    const first = show();
    expect(said()).toContain('وقت تمام شد');
    tap();
    press('باشد');
    expect(face()).toBe('rest');
    first.unmount();
    show();
    expect(face()).toBe('rest');
  });

  it('stands beside other work as a drop, which opens it', () => {
    const { change } = show();
    act(() => requestPersonalTimer(600));
    pass(50);
    tap();
    change({ commandBusy: true });
    expect(face()).toBe('think');
    const drop = within(island()).getByRole('button', { name: /^زمان‌سنج/ });
    drop.focus();
    fireEvent.click(drop);
    pass(50);
    // The drop is gone into the island; whoever came by the keyboard goes on from there.
    expect(document.activeElement).toBe(bar());
    expect(face()).toBe('timer');
    expect(open()).toBe(true);
    fireEvent.pointerDown(document.body);
    pass(50);
    expect(face()).toBe('think');
  });
});

describe('the calendar', () => {
  const openCalendar = () => { tap(); press('تقویم'); return within(island()).getByRole('textbox') as HTMLInputElement; };

  it('notes a plan, brings it up in time and puts it off', () => {
    show();
    const field = openCalendar();
    fireEvent.change(field, { target: { value: '۱۰:۱۵ تماس با مشتری' } });
    fireEvent.submit(field.form as HTMLFormElement);
    pass(50);
    expect(within(island()).getByText('تماس با مشتری')).toBeTruthy();
    expect(field.value).toBe('');
    fireEvent.pointerDown(document.body);
    act(() => field.blur());
    pass(50);
    expect(face()).toBe('rest');
    pass(5 * 60_000);
    expect(said()).toContain('تماس با مشتری، ۱۰ دقیقه');
    tap();
    press('نیم ساعت بعد');
    expect(face()).toBe('rest');
    pass(20 * 60_000 + 30_000);
    expect(said()).toContain('تماس با مشتری');
  });

  it('keeps a message that comes while the person writes in it, and shows it afterwards', () => {
    const { change } = show();
    const field = openCalendar();
    act(() => field.focus());
    change({ message: message('ثبت شد') });
    expect(within(island()).getByRole('textbox')).toBe(field);
    pass(20_000);
    fireEvent.keyDown(field, { key: 'Escape' });
    pass(50);
    expect(face()).toBe('message');
  });

  it('puts a time that has passed today on tomorrow', () => {
    show();
    const field = openCalendar();
    fireEvent.change(field, { target: { value: '۹:۰۰ تحویل بار' } });
    fireEvent.submit(field.form as HTMLFormElement);
    pass(50);
    expect(within(island()).getByText('فردا ۰۹:۰۰')).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem('beris.island-calendar.b1.u1') ?? '[]')[0].dateKey).toBe('2027-01-02');
  });
});

describe('how much the person wants to hear', () => {
  it('opens from the dock and is kept', () => {
    const { change } = show();
    act(() => void window.dispatchEvent(new Event(BERIS_CAPSULE_PREFERENCES_EVENT)));
    pass(50);
    expect(open()).toBe(true);
    press('کم');
    expect(JSON.parse(window.localStorage.getItem('beris.activity-prefs.b1.u1') ?? '{}').presence).toBe(0);
    fireEvent.pointerDown(document.body);
    change({ waitingCount: 4, capsuleEvent: event() });
    pass(1000);
    expect(face()).toBe('rest');
    change({ message: message('خطا', { tone: 'error' }) });
    expect(face()).toBe('message');
  });

  it('brings the news of a page only to those who want it', () => {
    const news = { id: 'business_space/inventory', label: 'کالای رو به اتمام', value: '۴' };
    const { change } = show({ news });
    pass(1000);
    expect(face()).toBe('rest');
    act(() => void window.dispatchEvent(new Event(BERIS_CAPSULE_PREFERENCES_EVENT)));
    pass(50);
    press('کامل');
    fireEvent.pointerDown(document.body);
    pass(1000);
    expect(said()).toContain('کالای رو به اتمام، ۴');
    pass(5100);
    expect(face()).toBe('rest');
    change({ news: { ...news } });
    pass(1000);
    expect(face()).toBe('rest');
    change({ news: { ...news, value: '۵' } });
    pass(1000);
    expect(said()).toContain('۵');
  });
});

describe('not in the way', () => {
  it('holds back what nobody asked for while the person types; only the dot changes colour', () => {
    const field = document.createElement('input');
    document.body.append(field);
    const { change } = show();
    act(() => field.focus());
    change({ capsuleEvent: event() });
    pass(1000);
    expect(face()).toBe('rest');
    expect(island().getAttribute('data-tone')).toBe('amber');
    change({ capsuleEvent: event(), message: message('ثبت شد') });
    expect(face()).toBe('message');
    pass(6100);
    act(() => field.blur());
    pass(50);
    expect(said()).toContain('فاکتور خرید');
    field.remove();
  });

  it('closes with Escape, an outside press or a second click, and gives the focus back', () => {
    show();
    bar().focus();
    tap();
    within(island()).getByRole('button', { name: 'تقویم' }).focus();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    pass(50);
    expect(open()).toBe(false);
    expect(document.activeElement).toBe(bar());
    tap();
    fireEvent.pointerDown(document.body);
    pass(50);
    expect(open()).toBe(false);
    tap();
    tap();
    expect(open()).toBe(false);
  });
});

describe('the mouse', () => {
  const mouse = (type: 'pointerEnter' | 'pointerMove' | 'pointerLeave', x = 5, pointerType = 'mouse') =>
    act(() => void fireEvent[type](bar(), { pointerType, clientX: x, clientY: 5, buttons: 0 }));

  it('does not open the island by passing over it', () => {
    show();
    mouse('pointerEnter');
    for (let x = 0; x < 200; x += 20) { mouse('pointerMove', x); pass(16); }
    mouse('pointerLeave');
    pass(1000);
    expect(open()).toBe(false);
  });

  it('opens it by resting, closes it by leaving, and a click keeps it', () => {
    show();
    mouse('pointerEnter');
    mouse('pointerMove');
    pass(200);
    expect(open()).toBe(false);
    pass(150);
    expect(open()).toBe(true);
    mouse('pointerLeave');
    pass(150);
    expect(open()).toBe(true);
    pass(150);
    expect(open()).toBe(false);

    mouse('pointerEnter');
    mouse('pointerMove');
    pass(400);
    tap();
    mouse('pointerLeave');
    pass(1000);
    expect(open()).toBe(true);
  });

  it('does not reopen what was just closed under it, and is only for a mouse that moved', () => {
    show();
    mouse('pointerEnter');
    pass(1000);
    expect(open()).toBe(false);
    mouse('pointerMove', 5, 'touch');
    pass(1000);
    expect(open()).toBe(false);
    mouse('pointerMove');
    pass(400);
    tap();
    tap();
    mouse('pointerMove', 9);
    pass(1000);
    expect(open()).toBe(false);
  });

  it('can be switched off', () => {
    show();
    act(() => void window.dispatchEvent(new Event(BERIS_CAPSULE_PREFERENCES_EVENT)));
    pass(50);
    fireEvent.click(within(island()).getByRole('switch', { name: 'باز شدن با موس' }));
    fireEvent.pointerDown(document.body);
    pass(50);
    mouse('pointerEnter');
    mouse('pointerMove');
    pass(1000);
    expect(open()).toBe(false);
  });
});

describe('where it stands', () => {
  it('moves to the place of a narrow screen while it is open, and keeps working', () => {
    show({ isOffline: true });
    tap();
    expect(document.getElementById(ISLAND_HEADER_SLOT_ID)?.contains(island())).toBe(true);
    screenOf(600);
    act(() => void window.dispatchEvent(new Event('resize')));
    pass(50);
    expect(document.getElementById(ISLAND_MOBILE_CAPSULE_SLOT_ID)?.contains(island())).toBe(true);
    expect(open()).toBe(true);
    tap();
    expect(open()).toBe(false);
  });

  it('asks for no frame once it stands still', () => {
    show();
    pass(1000);
    const frames = vi.spyOn(window, 'requestAnimationFrame');
    pass(30_000);
    expect(frames.mock.calls.length).toBeLessThan(3);
  });
});
