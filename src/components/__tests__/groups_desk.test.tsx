// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Space, SpaceSetup } from '../../types/spaces.ts';
import { GroupsDesk } from '../spaces/GroupsDesk.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

const person = (userId: string, name: string, role: 'manager' | 'member' | 'follower' = 'member', active = true) => ({ userId, name, role, active });
const group = (id: string, name: string, over: Partial<Space> = {}): Space => ({
  id, name, kind: 'project', purpose: '', archivedAtIso: null, createdByUserId: 'me',
  members: [person('me', 'من', 'manager'), person('u2', 'رضا')],
  my: { role: 'manager', mayRead: true, mayPost: true, mayManage: true },
  ...over,
});
const SETUP: SpaceSetup = {
  colleagues: [
    { userId: 'me', name: 'من', role: 'owner' },
    { userId: 'u2', name: 'رضا', role: 'salesperson' },
    { userId: 'u3', name: 'سارا', role: 'warehouse' },
  ],
  kinds: ['team', 'department', 'branch', 'warehouse', 'project', 'temporary'],
  places: [
    { type: 'warehouse', id: 'wh_a', name: 'انبار الف', taken: false },
    { type: 'warehouse', id: 'wh_b', name: 'انبار ب', taken: true },
  ],
  suggestions: [{ key: 'job:salesperson', name: 'تیم فروش', kind: 'team', memberUserIds: ['u2'], why: '۲ نفر در فروش کار می‌کنند' }],
};
const PLAIN_SETUP: SpaceSetup = { ...SETUP, kinds: ['project', 'temporary'], places: [], suggestions: [] };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A small stand-in for the server: it keeps the groups and answers the way the real routes do. */
function serverWith(spaces: Space[], setup: SpaceSetup = SETUP, refuse: Record<string, { status: number; error: string }> = {}) {
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown>; key?: string }> = [];
  const fetchMock = vi.fn().mockImplementation((url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    if (method !== 'GET') calls.push({ method, url, body, key: (init.headers as Record<string, string>)['Idempotency-Key'] });
    const no = refuse[`${method} ${url}`];
    if (no) return Promise.resolve(json({ error: no.error }, no.status));
    if (method === 'GET' && url === '/api/spaces') return Promise.resolve(json({ spaces }));
    if (method === 'GET' && url === '/api/spaces/setup') return Promise.resolve(json(setup));
    if (method === 'POST' && url === '/api/spaces') {
      const made = group(`sp_${spaces.length + 1}`, String(body?.name), {
        kind: body?.kind as Space['kind'],
        members: [person('me', 'من', 'manager'), ...((body?.memberUserIds as string[]) ?? []).map((id) => person(id, setup.colleagues.find((c) => c.userId === id)?.name ?? id))],
      });
      spaces.push(made);
      return Promise.resolve(json({ space: made }, 201));
    }
    const [, id, rest] = /^\/api\/spaces\/([^/]+)(.*)$/.exec(url) ?? [];
    const found = spaces.find((s) => s.id === id);
    if (!found) return Promise.resolve(json({ error: 'گروه پیدا نشد.' }, 404));
    if (method === 'PATCH') Object.assign(found, body);
    if (method === 'POST' && rest === '/archive') found.archivedAtIso = '2027-01-02T00:00:00.000Z';
    if (method === 'POST' && rest === '/restore') found.archivedAtIso = null;
    const memberId = /^\/members\/(.+)$/.exec(rest ?? '')?.[1];
    if (memberId && method === 'PUT') {
      const there = found.members.find((m) => m.userId === memberId);
      if (there) there.role = body?.role as 'member';
      else found.members.push(person(memberId, setup.colleagues.find((c) => c.userId === memberId)?.name ?? memberId, body?.role as 'member'));
      if (memberId === 'me') found.my = { role: body?.role as 'member', mayRead: true, mayPost: body?.role !== 'follower', mayManage: true };
    }
    if (memberId && method === 'DELETE') {
      found.members = found.members.filter((m) => m.userId !== memberId);
      return Promise.resolve(json({ ok: true }));
    }
    return Promise.resolve(json({ space: found }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

async function open(spaces: Space[], setup: SpaceSetup = SETUP, refuse: Record<string, { status: number; error: string }> = {}, wide = true) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  const server = serverWith(spaces, setup, refuse);
  const onSaved = vi.fn();
  const onChoose = vi.fn();
  render(<GroupsDesk token="tok" myUserId="me" stamp={1} onSaved={onSaved} onChoose={onChoose} />);
  await screen.findByRole('button', { name: 'گروه تازه' });
  return { ...server, onSaved, onChoose };
}

const rows = (label = 'گروه‌های باز') => within(screen.getByRole('list', { name: label })).getAllByRole('listitem');
const card = (name: string) => screen.getByRole('region', { name: `گروه ${name}` });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the list of groups', () => {
  it('shows each group with its kind, its people and my place in it, and the first one beside the list', async () => {
    await open([group('a', 'نمایشگاه پاییز'), group('b', 'انبار ب', { kind: 'warehouse', my: { role: 'follower', mayRead: true, mayPost: false, mayManage: false } })]);
    const list = rows();
    expect(list.map((r) => r.textContent)).toEqual([expect.stringContaining('انبار ب'), expect.stringContaining('نمایشگاه پاییز')]);
    expect(list[0].textContent).toContain('انبار، ۲ نفر');
    expect(list[0].textContent).toContain('دنبال‌کننده');
    expect(list[1].textContent).toContain('مدیر گروه');
    expect(screen.getByRole('list', { name: 'گروه‌های باز' }).textContent).not.toMatch(DOT_BESIDE_DIGIT);
    // On a wide screen the first group is already open beside the list.
    expect(card('انبار ب')).toBeTruthy();
    fireEvent.click(within(list[1]).getByRole('button', { name: 'نمایشگاه پاییز' }));
    expect(card('نمایشگاه پاییز')).toBeTruthy();
  });

  it('says so when there is no group yet, in words that lead to making one', async () => {
    await open([], PLAIN_SETUP);
    expect(screen.getByText('هنوز در هیچ گروهی نیستید.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'گروه‌های باز' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'پیشنهادها' })).toBeNull();
  });

  it('keeps closed groups out of the way until asked for', async () => {
    await open([group('a', 'نمایشگاه پاییز'), group('d', 'کار قدیمی', { archivedAtIso: '2026-01-01T00:00:00.000Z' })]);
    expect(screen.queryByRole('list', { name: 'گروه‌های بسته' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'گروه‌های بسته (۱)' }));
    expect(rows('گروه‌های بسته').map((r) => r.textContent)).toEqual([expect.stringContaining('کار قدیمی')]);
  });

  it('shows what the server said when the list cannot be read, and tries again on request', async () => {
    const { fetchMock } = await open([], PLAIN_SETUP, { 'GET /api/spaces': { status: 500, error: 'کار انجام نشد. دوباره تلاش کن.' } });
    expect((await screen.findByRole('alert')).textContent).toContain('کار انجام نشد');
    const before = fetchMock.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'تلاش دوباره' }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before));
  });
});

describe('making a group', () => {
  it('takes a name and the people, and makes it with one request', async () => {
    const { calls, onSaved } = await open([group('z', 'انبار ب')], PLAIN_SETUP);
    fireEvent.click(screen.getByRole('button', { name: 'گروه تازه' }));
    const sheet = screen.getByRole('dialog', { name: 'گروه تازه' });
    const make = within(sheet).getByRole('button', { name: 'ساخت گروه' });
    fireEvent.click(make);
    expect(within(sheet).getByRole('alert').textContent).toBe('نام گروه را بنویسید.');
    expect(calls).toEqual([]);

    // Somebody who does not run the business is offered the two kinds they may make, and no place.
    expect(within(within(sheet).getByRole('radiogroup', { name: 'نوع گروه' })).getAllByRole('radio').map((r) => r.textContent)).toEqual(['پروژه', 'موقت']);
    expect(within(sheet).queryByRole('combobox')).toBeNull();
    fireEvent.change(within(sheet).getByLabelText('نام گروه'), { target: { value: ' نمایشگاه پاییز ' } });
    const people = within(sheet).getByRole('group', { name: 'چه کسانی در گروه باشند؟' });
    // I am in my own group without being asked.
    expect(within(people).getAllByRole('checkbox').map((c) => (c as HTMLInputElement).getAttribute('aria-label'))).toEqual(['رضا، فروشنده', 'سارا، انباردار']);
    fireEvent.click(within(people).getByRole('checkbox', { name: 'سارا، انباردار' }));
    fireEvent.click(make);

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/spaces', body: { name: 'نمایشگاه پاییز', kind: 'project', memberUserIds: ['u3'] } });
    expect(calls[0].key).toBeTruthy();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('گروه «نمایشگاه پاییز» ساخته شد'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'گروه تازه' })).toBeNull());
    // The new group is in the list, and it is the one open beside it, not the first of the list.
    expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('انبار ب'), expect.stringContaining('نمایشگاه پاییز')]);
    expect(card('نمایشگاه پاییز')).toBeTruthy();
  });

  it('offers whoever runs the business every kind, and for a warehouse group the warehouses that have none', async () => {
    const { calls } = await open([]);
    fireEvent.click(screen.getByRole('button', { name: 'گروه تازه' }));
    const sheet = screen.getByRole('dialog', { name: 'گروه تازه' });
    expect(within(sheet).getAllByRole('radio').map((r) => r.textContent)).toEqual(['تیم', 'واحد', 'شعبه', 'انبار', 'پروژه', 'موقت']);
    fireEvent.click(within(sheet).getByRole('radio', { name: 'انبار' }));
    const place = within(sheet).getByLabelText('برای کدام انبار؟') as HTMLSelectElement;
    expect([...place.options].map((o) => [o.textContent, o.disabled])).toEqual([['انتخاب کنید', false], ['انبار الف', false], ['انبار ب (گروه دارد)', true]]);
    fireEvent.change(place, { target: { value: 'wh_a' } });
    // Choosing the place names the group, so nothing has to be typed.
    expect((within(sheet).getByLabelText('نام گروه') as HTMLInputElement).value).toBe('انبار الف');
    fireEvent.click(within(sheet).getByRole('button', { name: 'ساخت گروه' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toMatchObject({ name: 'انبار الف', kind: 'warehouse', linked: { type: 'warehouse', id: 'wh_a' } });
  });

  it('keeps what was typed and shows the reason when the server refuses', async () => {
    await open([], PLAIN_SETUP, { 'POST /api/spaces': { status: 409, error: 'گروهی به نام «نمایشگاه» هست؛ همان را باز کن یا نام دیگری بده.' } });
    fireEvent.click(screen.getByRole('button', { name: 'گروه تازه' }));
    const sheet = screen.getByRole('dialog', { name: 'گروه تازه' });
    fireEvent.change(within(sheet).getByLabelText('نام گروه'), { target: { value: 'نمایشگاه' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'ساخت گروه' }));
    expect((await within(sheet).findByRole('alert')).textContent).toContain('گروهی به نام «نمایشگاه» هست');
    expect((within(sheet).getByLabelText('نام گروه') as HTMLInputElement).value).toBe('نمایشگاه');
  });

  it('makes a suggested group with one press, and drops the suggestion', async () => {
    const setup = { ...SETUP, suggestions: [...SETUP.suggestions] };
    const spaces: Space[] = [];
    const { calls, fetchMock } = await open(spaces, setup);
    const suggested = screen.getByRole('region', { name: 'پیشنهادها' });
    expect(suggested.textContent).toContain('تیم فروش');
    expect(suggested.textContent).toContain('۲ نفر در فروش کار می‌کنند');
    fetchMock.mockImplementationOnce((url: string, init: RequestInit) => {
      // The server stops suggesting a group once it is made.
      setup.suggestions.length = 0;
      const body = JSON.parse(String(init.body));
      calls.push({ method: 'POST', url, body });
      const made = group('sp_s', body.name, { kind: 'team' });
      spaces.push(made);
      return Promise.resolve(json({ space: made }, 201));
    });
    fireEvent.click(within(suggested).getByRole('button', { name: 'ساخت گروه تیم فروش' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toMatchObject({ name: 'تیم فروش', kind: 'team', memberUserIds: ['u2'], originKey: 'job:salesperson' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'پیشنهادها' })).toBeNull());
    expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('تیم فروش')]);
  });
});

describe('suggestions once there are groups', () => {
  it('stay off the page, and wait on the new-group sheet where one press fills everything in', async () => {
    const { calls } = await open([group('a', 'نمایشگاه پاییز')]);
    expect(screen.queryByRole('region', { name: 'پیشنهادها' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'گروه تازه' }));
    const sheet = screen.getByRole('dialog', { name: 'گروه تازه' });
    fireEvent.click(within(within(sheet).getByRole('group', { name: 'پیشنهادها' })).getByRole('button', { name: 'تیم فروش' }));
    expect((within(sheet).getByLabelText('نام گروه') as HTMLInputElement).value).toBe('تیم فروش');
    expect(within(sheet).getByRole('radio', { name: 'تیم' }).getAttribute('aria-checked')).toBe('true');
    expect((within(sheet).getByRole('checkbox', { name: 'رضا، فروشنده' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(sheet).getByRole('button', { name: 'ساخت گروه' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toMatchObject({ name: 'تیم فروش', kind: 'team', memberUserIds: ['u2'], originKey: 'job:salesperson' });
  });

  it('are not on the sheet of somebody who has none', async () => {
    await open([group('a', 'نمایشگاه پاییز')], PLAIN_SETUP);
    fireEvent.click(screen.getByRole('button', { name: 'گروه تازه' }));
    expect(within(screen.getByRole('dialog', { name: 'گروه تازه' })).queryByRole('group', { name: 'پیشنهادها' })).toBeNull();
  });
});

describe('the people of a group', () => {
  it('lets its manager add a colleague, change a place, and take somebody out', async () => {
    const { calls, onSaved } = await open([group('a', 'نمایشگاه پاییز')]);
    const c = card('نمایشگاه پاییز');
    const people = () => within(within(c).getByRole('list', { name: 'اعضای گروه' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(people()).toEqual([expect.stringContaining('من'), expect.stringContaining('رضا')]);
    expect(people()[1]).toContain('فروشنده');
    // Leaving is its own button; there is no "take me out" beside my own name.
    expect(within(c).queryByRole('button', { name: 'برداشتن من از گروه' })).toBeNull();
    expect(within(c).getByRole('button', { name: 'بیرون رفتن از گروه' })).toBeTruthy();

    // Only who is not in the group yet is offered.
    const adder = within(c).getByLabelText('افزودن همکار') as HTMLSelectElement;
    expect([...adder.options].map((o) => o.textContent)).toEqual(['افزودن همکار…', 'سارا، انباردار']);
    fireEvent.change(adder, { target: { value: 'u3' } });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/spaces/a/members/u3', body: { role: 'member' } });
    await waitFor(() => expect(people()).toHaveLength(3));
    expect(onSaved).toHaveBeenCalledWith('سارا به گروه افزوده شد');

    fireEvent.change(within(c).getByLabelText('جای سارا در گروه'), { target: { value: 'follower' } });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ method: 'PUT', url: '/api/spaces/a/members/u3', body: { role: 'follower' } });

    fireEvent.click(within(c).getByRole('button', { name: 'برداشتن رضا از گروه' }));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]).toMatchObject({ method: 'DELETE', url: '/api/spaces/a/members/u2' });
    await waitFor(() => expect(people()).toHaveLength(2));
  });

  it('shows a member the people without anything to change, and lets them leave after asking', async () => {
    const { calls } = await open([group('a', 'نمایشگاه پاییز', { members: [person('u2', 'رضا', 'manager'), person('me', 'من')], my: { role: 'member', mayRead: true, mayPost: true, mayManage: false } })], PLAIN_SETUP);
    const c = card('نمایشگاه پاییز');
    expect(within(c).queryByLabelText('افزودن همکار')).toBeNull();
    expect(within(c).queryByRole('combobox')).toBeNull();
    expect(within(c).queryByRole('button', { name: /برداشتن/ })).toBeNull();
    expect(within(c).queryByRole('button', { name: 'بستن گروه' })).toBeNull();
    fireEvent.click(within(c).getByRole('button', { name: 'بیرون رفتن از گروه' }));
    expect(calls).toEqual([]);
    fireEvent.click(within(c).getByRole('button', { name: 'بله، بیرون می‌روم' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'DELETE', url: '/api/spaces/a/members/me' });
  });

  it('tells whoever runs the business that a group is not theirs to read, and lets them join', async () => {
    const { calls } = await open([group('c', 'تیم فروش', { kind: 'team', members: [person('u2', 'رضا', 'manager'), person('u3', 'سارا')], my: { role: null, mayRead: false, mayPost: false, mayManage: true } })]);
    const c = card('تیم فروش');
    expect(c.textContent).toContain('عضو این گروه نیستید');
    // Nobody leaves a group they are not in.
    expect(within(c).queryByRole('button', { name: 'بیرون رفتن از گروه' })).toBeNull();
    fireEvent.click(within(c).getByRole('button', { name: 'پیوستن به گروه' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/spaces/c/members/me', body: { role: 'member' } });
  });

  it('marks a person whose account is off', async () => {
    await open([group('a', 'نمایشگاه پاییز', { members: [person('me', 'من', 'manager'), person('u9', 'کاوه', 'member', false)] })]);
    expect(within(card('نمایشگاه پاییز')).getByRole('list', { name: 'اعضای گروه' }).textContent).toContain('حساب غیرفعال');
  });

  it('shows the reason beside the people when a change is refused', async () => {
    await open([group('a', 'نمایشگاه پاییز')], SETUP, { 'DELETE /api/spaces/a/members/u2': { status: 409, error: 'گروه بی‌مدیر می‌ماند؛ اول یک نفر دیگر را مدیر گروه کن.' } });
    const c = card('نمایشگاه پاییز');
    fireEvent.click(within(c).getByRole('button', { name: 'برداشتن رضا از گروه' }));
    expect((await within(c).findByRole('alert')).textContent).toContain('گروه بی‌مدیر می‌ماند');
  });
});

describe('the group itself', () => {
  it('is renamed and described on a short sheet', async () => {
    const { calls } = await open([group('a', 'نمایشگاه پاییز', { purpose: 'غرفهٔ مشهد' })]);
    expect(card('نمایشگاه پاییز').textContent).toContain('غرفهٔ مشهد');
    fireEvent.click(within(card('نمایشگاه پاییز')).getByRole('button', { name: 'تغییر نام و توضیح' }));
    const sheet = screen.getByRole('dialog', { name: 'تغییر گروه' });
    fireEvent.change(within(sheet).getByLabelText('نام گروه'), { target: { value: 'نمایشگاه زمستان' } });
    fireEvent.change(within(sheet).getByLabelText('این گروه برای چیست؟ (اختیاری)'), { target: { value: 'غرفهٔ تبریز' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'ذخیره' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'PATCH', url: '/api/spaces/a', body: { name: 'نمایشگاه زمستان', purpose: 'غرفهٔ تبریز' } });
    await waitFor(() => expect(card('نمایشگاه زمستان')).toBeTruthy());
  });

  it('is closed after asking, and a closed group can be opened again', async () => {
    const { calls } = await open([group('a', 'نمایشگاه پاییز')]);
    fireEvent.click(within(card('نمایشگاه پاییز')).getByRole('button', { name: 'بستن گروه' }));
    expect(calls).toEqual([]);
    fireEvent.click(within(card('نمایشگاه پاییز')).getByRole('button', { name: 'بله، بسته شود' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/spaces/a/archive' });
    // It stays open beside the list, now marked closed, with nothing to change but opening it again.
    await waitFor(() => expect(card('نمایشگاه پاییز').textContent).toContain('بسته شده'));
    expect(within(card('نمایشگاه پاییز')).queryByLabelText('افزودن همکار')).toBeNull();
    fireEvent.click(within(card('نمایشگاه پاییز')).getByRole('button', { name: 'باز کردن گروه' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ method: 'POST', url: '/api/spaces/a/restore' });
  });

  it('tells the page which group is chosen, so what belongs to it can be shown with it', async () => {
    const { onChoose } = await open([group('a', 'نمایشگاه پاییز'), group('b', 'انبار ب')]);
    await waitFor(() => expect(onChoose).toHaveBeenLastCalledWith('b'));
    fireEvent.click(within(rows()[1]).getByRole('button', { name: 'نمایشگاه پاییز' }));
    await waitFor(() => expect(onChoose).toHaveBeenLastCalledWith('a'));
  });
});

describe('on a phone', () => {
  it('opens a group over the list instead of beside it', async () => {
    await open([group('a', 'نمایشگاه پاییز')], SETUP, {}, false);
    expect(screen.queryByRole('region', { name: 'گروه نمایشگاه پاییز' })).toBeNull();
    fireEvent.click(within(rows()[0]).getByRole('button', { name: 'نمایشگاه پاییز' }));
    expect(within(screen.getByRole('dialog', { name: 'نمایشگاه پاییز' })).getByRole('list', { name: 'اعضای گروه' })).toBeTruthy();
  });

  it('still tells the page the first group of the list before any is pressed, then the one that was', async () => {
    const { onChoose } = await open([group('a', 'نمایشگاه پاییز'), group('b', 'انبار ب')], SETUP, {}, false);
    await waitFor(() => expect(onChoose).toHaveBeenLastCalledWith('b'));
    // Nothing is opened over the list by that.
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(within(rows()[1]).getByRole('button', { name: 'نمایشگاه پاییز' }));
    await waitFor(() => expect(onChoose).toHaveBeenLastCalledWith('a'));
  });
});
