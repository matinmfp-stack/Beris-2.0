import { describe, expect, it } from 'vitest';
import { filterPermittedCapsuleActions, SELF, type CapsuleEvent } from '../../os/capsuleTypes.ts';
import {
  chooseIslandTurn,
  getTimerElapsedSeconds,
  getTimerRemainingSeconds,
  isCapsuleEventInAudience,
  mayShowEvent,
  selectCapsulePresentation,
  tierOf,
} from '../activityPresentation.ts';

function event(overrides: Partial<CapsuleEvent> = {}): CapsuleEvent {
  return {
    id: 'event-1',
    kind: 'document',
    priority: 'normal',
    title: 'پردازش فاکتور',
    actions: [],
    permission: SELF,
    ...overrides,
  };
}

const context = {
  businessId: 'business-a',
  userId: 'buyer-1',
  workspaceId: 'purchases',
  officeIds: ['office-a'],
  warehouseIds: ['warehouse-a'],
};

describe('who may see an event', () => {
  it('keeps every scope the event names', () => {
    expect(isCapsuleEventInAudience(event(), context)).toBe(true);
    expect(isCapsuleEventInAudience(event({ audience: { userIds: ['accountant-1'] } }), context)).toBe(false);
    expect(isCapsuleEventInAudience(event({ audience: { workspaceIds: ['sales'] } }), context)).toBe(false);
    expect(isCapsuleEventInAudience(event({ audience: { officeIds: ['office-b'] } }), context)).toBe(false);
    expect(isCapsuleEventInAudience(event({ audience: { warehouseIds: ['warehouse-b'] } }), context)).toBe(false);
    expect(isCapsuleEventInAudience(event({ audience: { userIds: ['buyer-1'], workspaceIds: ['purchases'], officeIds: ['office-a'], warehouseIds: ['warehouse-a'] } }), context)).toBe(true);
  });

  it('shows nothing whose permission is missing, unknown or not granted', () => {
    const granted = new Set(['view_checks']);
    expect(mayShowEvent(event({ permission: undefined }), granted)).toBe(false);
    expect(mayShowEvent(event({ permission: 'view_sales' }), granted)).toBe(false);
    expect(mayShowEvent(event({ permission: 'view_checks' }), null)).toBe(false);
    expect(mayShowEvent(event({ permission: 'view_checks' }), undefined)).toBe(false);
    expect(mayShowEvent(event({ permission: 'view_checks' }), granted)).toBe(true);
    // What concerns only this person on this device needs no grant.
    expect(mayShowEvent(event({ permission: SELF }), null)).toBe(true);
  });

  it('hides actions whose permission the server did not grant', () => {
    const actions = [
      { id: 'see', label: 'دیدن', intent: 'primary' as const },
      { id: 'approve', label: 'تأیید', intent: 'primary' as const, permission: 'approve' },
    ];
    expect(filterPermittedCapsuleActions(actions, null).map((a) => a.id)).toEqual(['see']);
    expect(filterPermittedCapsuleActions(actions, new Set(['approve'])).map((a) => a.id)).toEqual(['see', 'approve']);
  });
});

describe('the order of events', () => {
  const order = (events: CapsuleEvent[], preferences = {}) =>
    selectCapsulePresentation(events, context, { granted: null, ...preferences }).map((item) => item.id);

  it('goes by tier, then what the person started, then the newest', () => {
    expect(order([
      event({ id: 'news', tier: 5 }),
      event({ id: 'due', tier: 4 }),
      event({ id: 'job-old', tier: 3, startedAtIso: '2027-01-01T08:00:00Z' }),
      event({ id: 'job-new', tier: 3, startedAtIso: '2027-01-01T09:00:00Z' }),
      event({ id: 'mine', tier: 3, own: true, startedAtIso: '2027-01-01T07:00:00Z' }),
      event({ id: 'decide', tier: 2 }),
      event({ id: 'result', tier: 1 }),
      event({ id: 'talk', tier: 0 }),
    ])).toEqual(['talk', 'result', 'decide', 'mine', 'job-new', 'job-old', 'due', 'news']);
  });

  it('gives an event without a tier the place its contents ask for', () => {
    expect(tierOf(event({ tier: undefined, status: 'failed' }))).toBe(1);
    expect(tierOf(event({ tier: undefined, draft: { ref: 'd', fields: [] } }))).toBe(2);
    expect(tierOf(event({ tier: undefined, kind: 'approval' }))).toBe(2);
    expect(tierOf(event({ tier: undefined, progress: 0.4 }))).toBe(3);
    expect(tierOf(event({ tier: undefined, kind: 'cheque' }))).toBe(4);
    expect(tierOf(event({ tier: undefined, kind: 'system' }))).toBe(5);
  });

  it('leaves out other people, finished things and kinds the person switched off', () => {
    expect(order([
      event({ id: 'foreign', audience: { businessIds: ['business-b'] } }),
      event({ id: 'gone', status: 'dismissed' }),
      event({ id: 'done', status: 'completed' }),
      event({ id: 'quiet', kind: 'stock' }),
      event({ id: 'hidden', permission: 'view_checks' }),
      event({ id: 'seen' }),
    ], { hiddenKinds: ['stock'] })).toEqual(['seen']);
  });

  it('shows less when the person asks for less', () => {
    const all = [0, 1, 2, 3, 4, 5].map((tier) => event({ id: `t${tier}`, tier: tier as 0 }));
    expect(order(all, { presence: 2 })).toEqual(['t0', 't1', 't2', 't3', 't4', 't5']);
    expect(order(all, { presence: 1 })).toEqual(['t0', 't1', 't2', 't3', 't4']);
    expect(order(all, { presence: 0 })).toEqual(['t0', 't1']);
    // A timer the person started, or a broken connection, is no news: it stays.
    expect(order([event({ id: 'timer', tier: 3, presence: 0 })], { presence: 0 })).toEqual(['timer']);
  });
});

describe('whose turn it is', () => {
  const at = 1_000_000;
  const turn = (events: CapsuleEvent[], extra: Partial<Parameters<typeof chooseIslandTurn>[0]> = {}) => {
    const t = chooseIslandTurn({
      events,
      busy: 0,
      shown: null,
      seen: new Set(),
      arrivedAt: new Map(),
      front: null,
      maxDrops: 2,
      nowMs: at,
      ...extra,
    });
    return { ...t, primary: t.primary?.id ?? null, drops: t.drops.map((d) => d.id), waiting: t.waiting?.id ?? null };
  };
  const talk = event({ id: 'talk', tier: 0 });
  const result = event({ id: 'result', tier: 1 });
  const decide = event({ id: 'decide', tier: 2 });
  const job = event({ id: 'job', tier: 3 });
  const job2 = event({ id: 'job2', tier: 3 });
  const job3 = event({ id: 'job3', tier: 3 });
  const due = event({ id: 'due', tier: 4 });

  it('rests when there is nothing', () => {
    expect(turn([])).toEqual({ primary: null, drops: [], waiting: null, recheckInMs: null });
  });

  it('lets only the answer to the person through while they type', () => {
    expect(turn([talk, decide], { busy: 1 }).primary).toBe('talk');
    expect(turn([result, decide], { busy: 1 }).primary).toBe('result');
    expect(turn([decide, due], { busy: 1 })).toMatchObject({ primary: null, waiting: 'decide' });
  });

  it('keeps what was already there when typing begins', () => {
    expect(turn([job], { busy: 1, seen: new Set(['job']), shown: { id: 'job', sinceMs: at - 9000 } }).primary).toBe('job');
    expect(turn([job], { busy: 1 })).toMatchObject({ primary: null, waiting: 'job' });
  });

  it('lets nothing in while the person is recording, not even a result', () => {
    expect(turn([talk, result], { busy: 2 }).primary).toBe('talk');
    expect(turn([result], { busy: 2 })).toMatchObject({ primary: null, waiting: 'result' });
  });

  it('gives a message its 1.2 seconds, except to an answer', () => {
    const shown = { id: 'job', sinceMs: at - 400 };
    expect(turn([decide, job], { shown })).toMatchObject({ primary: 'job', recheckInMs: 800 });
    expect(turn([decide, job], { shown: { id: 'job', sinceMs: at - 1200 } }).primary).toBe('decide');
    expect(turn([result, job], { shown }).primary).toBe('result');
    // Once it is over there is nothing to hold.
    expect(turn([decide], { shown }).primary).toBe('decide');
  });

  it('waits a moment before it speaks up unasked, so a flicker is never shown', () => {
    const arrivedAt = new Map([['due', at - 100]]);
    expect(turn([due], { arrivedAt })).toMatchObject({ primary: null, recheckInMs: 250 });
    expect(turn([due], { arrivedAt: new Map([['due', at - 350]]) }).primary).toBe('due');
    expect(turn([{ ...job, own: true }], { arrivedAt: new Map([['job', at]]) }).primary).toBe('job');
    expect(turn([result], { arrivedAt: new Map([['result', at]]) }).primary).toBe('result');
  });

  it('lets running work leave as drops, as many as fit, and nothing else', () => {
    expect(turn([result, job, job2, job3, due])).toMatchObject({ primary: 'result', drops: ['job', 'job2'] });
    expect(turn([result, job, job2], { maxDrops: 1 }).drops).toEqual(['job']);
    expect(turn([job, job2]).drops).toEqual(['job2']);
    expect(turn([decide, due]).drops).toEqual([]);
  });

  it('puts first what the person touched, and keeps what it covers within reach', () => {
    expect(turn([talk, job], { front: 'job' })).toMatchObject({ primary: 'job', drops: ['talk'] });
    expect(turn([job, job2], { front: 'job2' })).toMatchObject({ primary: 'job2', drops: ['job'] });
    expect(turn([job], { front: 'gone' }).primary).toBe('job');
  });
});

describe('timestamp-based timers', () => {
  const timer = {
    startedAtIso: '2026-12-31T10:00:00.000Z',
    durationSeconds: 1800,
    accumulatedSeconds: 120,
  };

  it('continues accurately after the app sleeps or reloads', () => {
    expect(getTimerElapsedSeconds(timer, '2026-12-31T10:10:00.000Z')).toBe(720);
    expect(getTimerRemainingSeconds(timer, '2026-12-31T10:10:00.000Z')).toBe(1080);
  });

  it('stops elapsed time at the saved pause timestamp', () => {
    expect(getTimerElapsedSeconds({ ...timer, pausedAtIso: '2026-12-31T10:05:00.000Z' }, '2026-12-31T11:00:00.000Z')).toBe(420);
  });

  it('never returns negative elapsed or remaining values', () => {
    expect(getTimerElapsedSeconds({ ...timer, startedAtIso: '2026-12-31T11:00:00.000Z' }, '2026-12-31T10:00:00.000Z')).toBe(120);
    expect(getTimerRemainingSeconds({ ...timer, accumulatedSeconds: 5000 }, '2026-12-31T12:00:00.000Z')).toBe(0);
  });
});
