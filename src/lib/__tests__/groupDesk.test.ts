import { describe, expect, it } from 'vitest';
import type { Space, SpaceSetup } from '../../types/spaces.ts';
import { GROUP_DRAFT_START, draftFromSuggestion, groupRows, myPlaceWords, newGroupBody, newGroupProblem, whoCanBeAdded } from '../groupDesk.ts';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

const member = (userId: string, role: 'manager' | 'member' | 'follower' = 'member', active = true) => ({ userId, name: `نام ${userId}`, role, active });
const space = (id: string, name: string, over: Partial<Space> = {}): Space => ({
  id, name, kind: 'project', purpose: '', archivedAtIso: null, createdByUserId: 'me',
  members: [member('me', 'manager'), member('u2')],
  my: { role: 'manager', mayRead: true, mayPost: true, mayManage: true },
  ...over,
});
const SETUP: SpaceSetup = {
  colleagues: [
    { userId: 'me', name: 'من', role: 'owner' },
    { userId: 'u2', name: 'نام u2', role: 'salesperson' },
    { userId: 'u3', name: 'سارا', role: 'warehouse' },
  ],
  kinds: ['team', 'department', 'branch', 'warehouse', 'project', 'temporary'],
  places: [
    { type: 'warehouse', id: 'wh_a', name: 'انبار الف', taken: false },
    { type: 'warehouse', id: 'wh_b', name: 'انبار ب', taken: true },
  ],
  suggestions: [{ key: 'job:salesperson', name: 'تیم فروش', kind: 'team', memberUserIds: ['u2'], why: '۲ نفر در فروش کار می‌کنند' }],
};

describe('the list of groups', () => {
  const spaces = [
    space('a', 'نمایشگاه پاییز', { purpose: 'غرفهٔ مشهد' }),
    space('b', 'انبار ب', { kind: 'warehouse', linked: { type: 'warehouse', id: 'wh_b', name: 'انبار ب' }, my: { role: 'follower', mayRead: true, mayPost: false, mayManage: false } }),
    space('c', 'تیم فروش', { kind: 'team', members: [member('u2', 'manager'), member('u3')], my: { role: null, mayRead: false, mayPost: false, mayManage: true } }),
    space('d', 'کار قدیمی', { archivedAtIso: '2026-01-01T00:00:00.000Z' }),
  ];

  it('keeps the open groups apart from the closed ones, mine before the ones I only arrange', () => {
    const view = groupRows(spaces, '');
    expect(view.open.map((r) => r.space.id)).toEqual(['b', 'a', 'c']);
    expect(view.closed.map((r) => r.space.id)).toEqual(['d']);
  });

  it('says in each row what kind it is, how many people, and my place in it', () => {
    const [b, a, c] = groupRows(spaces, '').open;
    expect(a.about).toBe('پروژه، ۲ نفر');
    expect(a.mine).toBe('مدیر گروه');
    expect(b.about).toBe('انبار، ۲ نفر');
    expect(b.mine).toBe('دنبال‌کننده');
    expect(c.mine).toBe('عضو نیستید');
    for (const row of [a, b, c]) expect(`${row.about} ${row.mine}`).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('finds a group by its name, what it is for, or a person in it', () => {
    expect(groupRows(spaces, 'مشهد').open.map((r) => r.space.id)).toEqual(['a']);
    expect(groupRows(spaces, 'نام u3').open.map((r) => r.space.id)).toEqual(['c']);
    expect(groupRows(spaces, 'قدیمی')).toMatchObject({ open: [], closed: [{ space: { id: 'd' } }] });
    expect(groupRows(spaces, 'نیست‌درجهان')).toEqual({ open: [], closed: [] });
  });

  it('puts my place in a group into words', () => {
    expect(myPlaceWords(spaces[0])).toBe('مدیر گروه');
    expect(myPlaceWords(spaces[2])).toBe('عضو نیستید');
  });
});

describe('a new group', () => {
  it('needs a name, and a kind this person may make', () => {
    expect(newGroupProblem(GROUP_DRAFT_START, SETUP)).toBe('نام گروه را بنویسید.');
    expect(newGroupProblem({ ...GROUP_DRAFT_START, name: 'ن' }, SETUP)).toBe('نام گروه دست‌کم دو حرف می‌خواهد.');
    expect(newGroupProblem({ ...GROUP_DRAFT_START, name: 'نمایشگاه' }, SETUP)).toBeNull();
    expect(newGroupProblem({ ...GROUP_DRAFT_START, name: 'تیم', kind: 'team' }, { ...SETUP, kinds: ['project', 'temporary'] })).toBe('این نوع گروه را مدیر کسب‌وکار می‌سازد.');
  });

  it('does not tie a second group to a place that has one', () => {
    expect(newGroupProblem({ ...GROUP_DRAFT_START, name: 'انبار ب', kind: 'warehouse', placeId: 'wh_b' }, SETUP)).toBe('برای «انبار ب» از پیش گروهی هست.');
    expect(newGroupProblem({ ...GROUP_DRAFT_START, name: 'انبار الف', kind: 'warehouse', placeId: 'wh_a' }, SETUP)).toBeNull();
  });

  it('sends the name trimmed, the people chosen, and the place only for a kind that has one', () => {
    expect(newGroupBody({ ...GROUP_DRAFT_START, name: '  نمایشگاه  پاییز ', purpose: ' غرفه ', memberUserIds: ['u2', 'u3'] })).toEqual({
      name: 'نمایشگاه پاییز', kind: 'project', purpose: 'غرفه', memberUserIds: ['u2', 'u3'],
    });
    expect(newGroupBody({ ...GROUP_DRAFT_START, name: 'انبار الف', kind: 'warehouse', placeId: 'wh_a' })).toMatchObject({ kind: 'warehouse', linked: { type: 'warehouse', id: 'wh_a' } });
    // A place chosen and then a kind without places: the place is not sent.
    expect(newGroupBody({ ...GROUP_DRAFT_START, name: 'تیم', kind: 'team', placeId: 'wh_a' })).not.toHaveProperty('linked');
  });

  it('starts from a suggestion with everything filled, and says which suggestion it was', () => {
    const draft = draftFromSuggestion(SETUP.suggestions[0]);
    expect(draft).toMatchObject({ name: 'تیم فروش', kind: 'team', memberUserIds: ['u2'], originKey: 'job:salesperson' });
    expect(newGroupBody(draft)).toMatchObject({ name: 'تیم فروش', originKey: 'job:salesperson' });
  });
});

describe('who can be added to a group', () => {
  it('lists the working colleagues who are not in it yet', () => {
    expect(whoCanBeAdded(space('a', 'x'), SETUP.colleagues).map((c) => c.userId)).toEqual(['u3']);
  });
});
