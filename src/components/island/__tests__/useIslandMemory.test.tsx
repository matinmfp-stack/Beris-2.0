// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  nextPlan,
  parsePlanInput,
  useIslandPlans,
  useIslandPrefs,
  useIslandTimer,
  useIslandTold,
} from '../useIslandMemory.ts';
import { useIslandBusy } from '../useIslandBusy.ts';

const NOW = new Date('2027-01-01T10:00:00');

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const timerKey = (b: string, u: string) => `beris.personal-timer.${b}.${u}`;
const plansKey = (b: string, u: string) => `beris.island-calendar.${b}.${u}`;

describe('the timer of this person', () => {
  const use = (b = 'b1', u = 'u1') => renderHook(({ b, u }) => useIslandTimer(b, u), { initialProps: { b, u } });

  it('counts down every second and ends with a time, until it is seen', () => {
    const { result } = use();
    expect(result.current).toMatchObject({ timer: null, remaining: 0, endedAtIso: null });
    act(() => result.current.start(60));
    expect(result.current.remaining).toBe(60);
    act(() => void vi.advanceTimersByTime(1000));
    expect(result.current.remaining).toBe(59);
    act(() => void vi.advanceTimersByTime(59_000));
    expect(result.current.timer).toBeNull();
    expect(result.current.endedAtIso).toBe(new Date(NOW.getTime() + 60_000).toISOString());
    act(() => void vi.advanceTimersByTime(600_000));
    expect(result.current.endedAtIso).not.toBeNull();
    act(() => result.current.stop());
    expect(result.current.endedAtIso).toBeNull();
    expect(window.localStorage.getItem(timerKey('b1', 'u1'))).toBeNull();
  });

  it('tells the end after a reload or a sleep, but not half a day later', () => {
    const { result, unmount } = use();
    act(() => result.current.start(60));
    unmount();
    vi.setSystemTime(NOW.getTime() + 3 * 3600_000);
    expect(use().result.current.endedAtIso).toBe(new Date(NOW.getTime() + 60_000).toISOString());
    cleanup();
    vi.setSystemTime(NOW.getTime() + 13 * 3600_000);
    expect(use().result.current).toMatchObject({ timer: null, endedAtIso: null });
    expect(window.localStorage.getItem(timerKey('b1', 'u1'))).toBeNull();
  });

  it('pauses, goes on from the same second, and takes more time', () => {
    const { result } = use();
    act(() => result.current.start(1500));
    act(() => void vi.advanceTimersByTime(10_000));
    act(() => result.current.toggle());
    act(() => void vi.advanceTimersByTime(3600_000));
    expect(result.current.remaining).toBe(1490);
    act(() => result.current.toggle());
    expect(result.current.timer?.pausedAtIso).toBeNull();
    act(() => void vi.advanceTimersByTime(5_000));
    expect(result.current.remaining).toBe(1485);
    act(() => result.current.add(300));
    expect(result.current.remaining).toBe(1785);
  });

  it('does not restart a running timer, and starts again once it has ended', () => {
    const { result } = use();
    act(() => result.current.start(600));
    act(() => void vi.advanceTimersByTime(100_000));
    act(() => result.current.start(60));
    expect(result.current.remaining).toBe(500);
    act(() => void vi.advanceTimersByTime(500_000));
    act(() => result.current.start(300));
    expect(result.current).toMatchObject({ remaining: 300, endedAtIso: null });
  });

  it('belongs to one business and one user, in both directions', () => {
    const { result, rerender } = use('b1', 'u1');
    act(() => result.current.start(600));
    rerender({ b: 'b2', u: 'u1' });
    expect(result.current.timer).toBeNull();
    act(() => result.current.start(60));
    rerender({ b: 'b1', u: 'u2' });
    expect(result.current.timer).toBeNull();
    rerender({ b: 'b1', u: 'u1' });
    expect(result.current.remaining).toBe(600);
    rerender({ b: 'b2', u: 'u1' });
    expect(result.current.remaining).toBe(60);
  });

  it('ignores rubbish and keeps working when nothing can be stored', () => {
    for (const raw of ['{', 'null', '[]', '{"startedAtIso":"x","durationSeconds":60}', '{"startedAtIso":"2027-01-01T10:00:00Z","durationSeconds":"60"}']) {
      window.localStorage.setItem(timerKey('b1', 'u1'), raw);
      expect(use().result.current.timer).toBeNull();
      cleanup();
    }
    window.localStorage.clear();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    const { result } = use('b9', 'u9');
    act(() => result.current.start(60));
    expect(result.current.remaining).toBe(60);
    act(() => result.current.stop());
    expect(result.current.timer).toBeNull();
  });
});

describe('the plans of this person', () => {
  const use = (b = 'b1', u = 'u1') => renderHook(({ b, u }) => useIslandPlans(b, u), { initialProps: { b, u } });

  it('reads what was saved before, and leaves out rubbish', () => {
    window.localStorage.setItem(plansKey('b1', 'u1'), JSON.stringify([
      { id: 'old', dateKey: '2027-01-01', title: 'گرفتن فاکتورها', createdAtIso: NOW.toISOString() },
      { id: 7, title: 'x' }, null, 'y',
      { id: 'no-day', dateKey: 'rubbish', title: 'x' }, { id: 'no-month', dateKey: '2027-13-45', title: 'x' },
    ]));
    expect(use().result.current.plans.map((p) => p.id)).toEqual(['old']);
    expect(use('b2').result.current.plans).toEqual([]);
  });

  it('adds, ticks off, removes and puts off, past midnight too', () => {
    const { result } = use();
    act(() => result.current.add('تماس', '2027-01-01', '10:05'));
    act(() => result.current.add('بسته‌ها', '2027-01-02'));
    const [call, parcels] = result.current.plans;
    expect(call).toMatchObject({ title: 'تماس', dateKey: '2027-01-01', time: '10:05' });
    act(() => result.current.toggle(call.id));
    expect(result.current.plans[0].done).toBe(true);
    act(() => result.current.toggle(call.id));
    act(() => result.current.snooze(call.id, 30));
    expect(result.current.plans[0]).toMatchObject({ dateKey: '2027-01-01', time: '10:30' });
    vi.setSystemTime(new Date('2027-01-01T23:45:00'));
    act(() => result.current.snooze(call.id, 30));
    expect(result.current.plans[0]).toMatchObject({ dateKey: '2027-01-02', time: '00:15' });
    act(() => result.current.remove(parcels.id));
    expect(result.current.plans).toHaveLength(1);
  });

  it('understands the time at the beginning, in either digits', () => {
    expect(parsePlanInput('۱۶:۳۰ تماس با مشتری')).toEqual({ title: 'تماس با مشتری', time: '16:30' });
    expect(parsePlanInput('9:05 call')).toEqual({ title: 'call', time: '09:05' });
    expect(parsePlanInput('ساعت ۹ تحویل بار')).toEqual({ title: 'تحویل بار', time: '09:00' });
    expect(parsePlanInput('  تماس با مشتری ')).toEqual({ title: 'تماس با مشتری', time: undefined });
    expect(parsePlanInput('۲۵:۰۰ کارتن')).toEqual({ title: '۲۵:۰۰ کارتن', time: undefined });
    expect(parsePlanInput('   ')).toBeNull();
    expect(parsePlanInput('۱۶:۳۰')).toBeNull();
  });

  it('brings up the plan whose time is near, then again when it has come, once each', () => {
    const plan = (id: string, time: string, extra = {}) => ({ id, dateKey: '2027-01-01', time, title: id, createdAtIso: '2027-01-01T04:00:00Z', ...extra });
    const at = (time: string) => new Date(`2027-01-01T${time}:00`).getTime();
    const never = () => false;
    expect(nextPlan([plan('a', '10:20')], at('10:00'), never)).toBeNull();
    expect(nextPlan([plan('a', '10:20')], at('10:10'), never)).toMatchObject({ plan: { id: 'a' }, due: false });
    expect(nextPlan([plan('a', '10:20')], at('10:20'), never)).toMatchObject({ due: true });
    expect(nextPlan([plan('a', '10:20')], at('11:21'), never)).toBeNull();
    expect(nextPlan([plan('a', '10:20', { done: true })], at('10:20'), never)).toBeNull();
    expect(nextPlan([plan('a', '10:20')], at('10:15'), (id) => id.endsWith(':soon'))).toBeNull();
    expect(nextPlan([plan('a', '10:20')], at('10:20'), (id) => id.endsWith(':soon'))).toMatchObject({ due: true });
    expect(nextPlan([plan('b', '10:10'), plan('a', '10:00')], at('10:03'), never)).toMatchObject({ plan: { id: 'a' }, due: true });
    // Written down after its time: a note, not a reminder.
    expect(nextPlan([plan('late', '09:50', { createdAtIso: new Date(at('09:58')).toISOString() })], at('10:00'), never)).toBeNull();
    // Just before midnight the next day counts.
    expect(nextPlan([{ ...plan('n', '00:05'), dateKey: '2027-01-02' }], at('23:58'), never)).toMatchObject({ plan: { id: 'n' } });
  });
});

describe('what the person wants and has heard', () => {
  it('starts with the usual and keeps what is changed, for this person only', () => {
    const { result, rerender } = renderHook(({ u }) => useIslandPrefs('b1', u), { initialProps: { u: 'u1' } });
    expect(result.current.prefs).toEqual({ presence: 1, hover: true, hiddenKinds: [] });
    act(() => result.current.set({ presence: 0, hiddenKinds: ['reminder'] }));
    expect(result.current.prefs).toEqual({ presence: 0, hover: true, hiddenKinds: ['reminder'] });
    rerender({ u: 'u2' });
    expect(result.current.prefs.presence).toBe(1);
  });

  it('reads the older preferences, without kinds that can no longer be switched back on', () => {
    window.localStorage.setItem('beris.activity-prefs.b1.u1', JSON.stringify({ hiddenKinds: ['reminder', 'command', 'nope'], pinnedEventIds: ['x'] }));
    const { result } = renderHook(() => useIslandPrefs('b1', 'u1'));
    expect(result.current.prefs).toEqual({ presence: 1, hover: true, hiddenKinds: ['reminder'] });
  });

  it('remembers what was told, and forgets it after a week', () => {
    const { result } = renderHook(() => useIslandTold('b1', 'u1'));
    expect(result.current.told('plan:a:soon')).toBe(false);
    act(() => result.current.tell('plan:a:soon'));
    expect(result.current.told('plan:a:soon')).toBe(true);
    vi.setSystemTime(NOW.getTime() + 8 * 86_400_000);
    act(() => result.current.tell('other'));
    expect(result.current.told('plan:a:soon')).toBe(false);
  });

  it('tells of waiting work once a day, and again only when it grows', () => {
    const { result } = renderHook(() => useIslandTold('b1', 'u1'));
    expect(result.current.waitingIsNew(2)).toBe(true);
    act(() => result.current.tellWaiting(2));
    expect(result.current.waitingIsNew(2)).toBe(false);
    expect(result.current.waitingIsNew(1)).toBe(false);
    expect(result.current.waitingIsNew(3)).toBe(true);
    act(() => result.current.tellWaiting(1));
    expect(result.current.waitingIsNew(2)).toBe(true);
    vi.setSystemTime(NOW.getTime() + 86_400_000);
    expect(result.current.waitingIsNew(1)).toBe(true);
    expect(result.current.waitingIsNew(0)).toBe(false);
  });
});

describe('how busy the person is', () => {
  function Page({ asked }: { asked: boolean }) {
    const busy = useIslandBusy(asked);
    return (
      <div>
        <output>{busy.outside ? 'outside' : busy.inside ? 'inside' : 'free'}</output>
        <input aria-label="مبلغ" />
        <input aria-label="گزینه" type="checkbox" />
        <div data-island-root=""><input aria-label="یادآور" /></div>
      </div>
    );
  }
  const state = (c: HTMLElement) => c.querySelector('output')?.textContent;

  it('is typing while a text field has the caret, and not in a tick box', () => {
    const { container, getByLabelText } = render(<Page asked={false} />);
    expect(state(container)).toBe('free');
    act(() => getByLabelText('مبلغ').focus());
    expect(state(container)).toBe('outside');
    act(() => getByLabelText('گزینه').focus());
    expect(state(container)).toBe('free');
    act(() => getByLabelText('یادآور').focus());
    expect(state(container)).toBe('inside');
    act(() => getByLabelText('یادآور').blur());
    expect(state(container)).toBe('free');
  });

  it('has finished typing once the request is sent, until the next letter', () => {
    const { container, getByLabelText, rerender } = render(<Page asked={false} />);
    act(() => getByLabelText('مبلغ').focus());
    rerender(<Page asked />);
    expect(state(container)).toBe('free');
    rerender(<Page asked={false} />);
    expect(state(container)).toBe('free');
    fireEvent.input(getByLabelText('مبلغ'), { target: { value: '1' } });
    expect(state(container)).toBe('outside');
  });
});
