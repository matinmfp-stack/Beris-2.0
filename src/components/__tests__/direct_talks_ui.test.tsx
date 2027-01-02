// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationMessage, ConversationPerson, ConversationSummary } from '../../types/conversations.ts';
import type { Space, SpaceSetup } from '../../types/spaces.ts';
import { GroupsDesk } from '../spaces/GroupsDesk.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

const NAMES: Record<string, string> = { me: 'من', u2: 'رضا', u3: 'سارا', u4: 'مینا' };
const p = (userId: string, active = true): ConversationPerson => ({ userId, name: NAMES[userId] ?? userId, active });
const direct = (id: string, userIds: string[], over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: `dm_${id}`, kind: 'direct', spaceId: null, people: ['me', ...userIds].map((u) => p(u)), lastSeq: 0, lastReadSeq: 0, unread: 0, mentions: 0,
  lastMessageAtIso: null, mayPost: true, ...over,
});
const message = (seq: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${seq}`, seq, kind: 'text', authorUserId: 'u2', authorName: 'رضا', body: `پیام ${seq}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: false,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const GROUP: Space = {
  id: 'sp1', name: 'فروش پاییز', kind: 'project', purpose: '', archivedAtIso: null, createdByUserId: 'me',
  members: [{ userId: 'me', name: 'من', role: 'manager', active: true }, { userId: 'u2', name: 'رضا', role: 'member', active: true }],
  my: { role: 'manager', mayRead: true, mayPost: true, mayManage: true },
};
const SETUP: SpaceSetup = {
  colleagues: [
    { userId: 'me', name: 'من', role: 'owner' },
    { userId: 'u2', name: 'رضا', role: 'salesperson' },
    { userId: 'u3', name: 'سارا', role: 'warehouse' },
    { userId: 'u4', name: 'مینا', role: 'accountant' },
  ],
  kinds: ['project', 'temporary'],
  places: [],
  suggestions: [],
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface World {
  spaces?: Space[];
  setup?: SpaceSetup;
  directs?: ConversationSummary[];
  messages?: Record<string, ConversationMessage[]>;
  refuse?: Record<string, { status: number; error: string }>;
  wide?: boolean;
}

/** A small stand-in for the server: groups, conversations with colleagues, and the door that starts one. */
function serverWith(world: World) {
  const spaces = world.spaces ?? [GROUP];
  const directs = world.directs ?? [];
  const messages = world.messages ?? {};
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const fetchMock = vi.fn().mockImplementation((url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    if (method !== 'GET') calls.push({ method, url, body });
    const no = world.refuse?.[`${method} ${url}`];
    if (no) return Promise.resolve(json({ error: no.error }, no.status));
    if (method === 'GET' && url === '/api/spaces') return Promise.resolve(json({ spaces }));
    if (method === 'GET' && url === '/api/spaces/setup') return Promise.resolve(json(world.setup ?? SETUP));
    if (method === 'GET' && url === '/api/conversations') {
      return Promise.resolve(json({ conversations: [...spaces.map((s) => ({ ...direct('x', []), id: `cv_${s.id}`, kind: 'space', spaceId: s.id, people: [] })), ...directs] }));
    }
    if (method === 'POST' && url === '/api/conversations/direct') {
      const wanted = ['me', ...(body?.userIds as string[])].sort().join(',');
      let found = directs.find((d) => d.people.map((x) => x.userId).sort().join(',') === wanted);
      if (!found) {
        found = direct(`new${directs.length + 1}`, body?.userIds as string[]);
        directs.unshift(found);
      }
      return Promise.resolve(json({ conversation: found }));
    }
    const talk = /^\/api\/conversations\/((?:cv|dm)_[^/]+)\/(messages|read)$/.exec(url.split('?')[0]);
    if (talk) {
      const id = talk[1];
      const mine = directs.find((d) => d.id === id);
      if (id.startsWith('dm_') && !mine) return Promise.resolve(json({ error: 'گفت‌وگو پیدا نشد.' }, 404));
      const list = (messages[id] ??= []);
      if (talk[2] === 'read') {
        if (mine) Object.assign(mine, { unread: 0, mentions: 0, lastReadSeq: list.length });
        return Promise.resolve(json({ lastReadSeq: list.length }));
      }
      if (method === 'POST') {
        const made = message(list.length + 1, { authorUserId: 'me', authorName: 'من', body: String(body?.body), mine: true });
        list.push(made);
        return Promise.resolve(json({ message: made }, 201));
      }
      return Promise.resolve(json({ conversationId: id, messages: list, lastSeq: list.length, lastReadSeq: mine ? mine.lastReadSeq : list.length, hasEarlier: false, mayPost: true }));
    }
    return Promise.resolve(json({ error: 'پیدا نشد.' }, 404));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, directs };
}

async function open(world: World = {}) {
  const wide = world.wide ?? true;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  const server = serverWith(world);
  const onNews = vi.fn();
  render(<GroupsDesk token="tok" myUserId="me" stamp={1} onSaved={vi.fn()} talk="t0" onNews={onNews} />);
  await screen.findByRole('button', { name: 'گروه تازه' });
  await waitFor(() => expect(onNews).toHaveBeenCalled());
  return { ...server, onNews };
}

const talks = () => screen.getByRole('region', { name: 'گفت‌وگو با همکاران' });
const talkRows = () => within(screen.getByRole('list', { name: 'گفت‌وگوهای من با همکاران' })).getAllByRole('listitem');
const startButton = () => within(talks()).getByRole('button', { name: 'گفت‌وگو با همکار' });
const sheet = () => screen.getByRole('dialog', { name: 'گفت‌وگو با همکار' });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('conversations with colleagues on the groups page', () => {
  it('lists them under the groups, each named by the other person, with what is new', async () => {
    await open({ directs: [direct('1', ['u2'], { unread: 2 }), direct('2', ['u3', 'u4'])] });
    const [first, second] = talkRows();
    expect(within(first).getByRole('button', { name: 'رضا' })).toBeTruthy();
    expect(within(first).getByText('گفت‌وگوی دو نفره')).toBeTruthy();
    expect(within(first).getByRole('img', { name: '۲ پیام تازه' })).toBeTruthy();
    expect(within(second).getByRole('button', { name: 'سارا، مینا' })).toBeTruthy();
    expect(within(second).getByText('گفت‌وگوی ۳ نفره')).toBeTruthy();
    expect(within(second).queryByRole('img')).toBeNull();
    expect(document.body.textContent ?? '').not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('says there is none yet, and still offers to start one', async () => {
    await open();
    expect(within(talks()).getByText('هنوز با همکاری گفت‌وگو نکرده‌اید.')).toBeTruthy();
    expect(startButton()).toBeTruthy();
  });

  it('is not shown to somebody who has no colleague and no conversation', async () => {
    await open({ setup: { ...SETUP, colleagues: [SETUP.colleagues[0]] } });
    expect(screen.queryByRole('region', { name: 'گفت‌وگو با همکاران' })).toBeNull();
  });

  it('keeps the list but offers no start to somebody whose only colleagues no longer work here', async () => {
    await open({ setup: { ...SETUP, colleagues: [SETUP.colleagues[0]] }, directs: [{ ...direct('1', ['u2']), people: [p('me'), p('u2', false)] }] });
    expect(within(talkRows()[0]).getByRole('button', { name: 'رضا' })).toBeTruthy();
    expect(within(talks()).queryByRole('button', { name: 'گفت‌وگو با همکار' })).toBeNull();
  });

  it('says when the other person no longer works here', async () => {
    await open({ directs: [{ ...direct('1', ['u2']), people: [p('me'), p('u2', false)] }] });
    expect(within(talkRows()[0]).getByText('حساب این همکار غیرفعال است')).toBeTruthy();
  });

  it('opens one beside the list, in place of the group that was open', async () => {
    await open({ directs: [direct('1', ['u2'])], messages: { dm_1: [message(1, { body: 'قیمت تازه را دیدی؟' })] } });
    expect(screen.getByRole('region', { name: 'گروه فروش پاییز' })).toBeTruthy();
    fireEvent.click(within(talkRows()[0]).getByRole('button', { name: 'رضا' }));
    const pane = await screen.findByRole('region', { name: 'گفت‌وگو با رضا' });
    expect(await within(pane).findByText('قیمت تازه را دیدی؟')).toBeTruthy();
    expect(within(pane).getByRole('log', { name: 'گفت‌وگو با همکار' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'گروه فروش پاییز' })).toBeNull();
    expect(talkRows()[0].getAttribute('aria-current')).toBe('true');
    expect(within(screen.getByRole('list', { name: 'گروه‌های باز' })).getAllByRole('listitem')[0].getAttribute('aria-current')).toBeNull();
  });

  it('goes back to a group when a group is pressed', async () => {
    await open({ directs: [direct('1', ['u2'])] });
    fireEvent.click(within(talkRows()[0]).getByRole('button', { name: 'رضا' }));
    await screen.findByRole('region', { name: 'گفت‌وگو با رضا' });
    fireEvent.click(screen.getByRole('button', { name: 'فروش پاییز' }));
    expect(await screen.findByRole('region', { name: 'گروه فروش پاییز' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'گفت‌وگو با رضا' })).toBeNull();
    expect(talkRows()[0].getAttribute('aria-current')).toBeNull();
  });

  it('drops the count once the conversation was read', async () => {
    await open({ directs: [direct('1', ['u2'], { unread: 1, lastSeq: 1 })], messages: { dm_1: [message(1)] } });
    expect(within(talkRows()[0]).getByRole('img', { name: '۱ پیام تازه' })).toBeTruthy();
    fireEvent.click(within(talkRows()[0]).getByRole('button', { name: 'رضا' }));
    await waitFor(() => expect(within(talkRows()[0]).queryByRole('img')).toBeNull());
  });

  it('is written in through the same door as a group', async () => {
    const { calls } = await open({ directs: [direct('1', ['u2'])] });
    fireEvent.click(within(talkRows()[0]).getByRole('button', { name: 'رضا' }));
    const pane = await screen.findByRole('region', { name: 'گفت‌وگو با رضا' });
    expect(await within(pane).findByText('هنوز چیزی در این گفت‌وگو گفته نشده است.')).toBeTruthy();
    fireEvent.change(within(pane).getByRole('textbox', { name: 'پیام شما' }), { target: { value: 'فردا می‌آیی؟' } });
    fireEvent.click(within(pane).getByRole('button', { name: 'فرستادن' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/conversations/dm_1/messages' && c.body?.body === 'فردا می‌آیی؟')).toBe(true));
    expect(await within(pane).findByText('فردا می‌آیی؟')).toBeTruthy();
  });

  it('is found by the page\'s search box together with the groups', async () => {
    await open({ directs: [direct('1', ['u2']), direct('2', ['u3']), direct('3', ['u4']), direct('4', ['u2', 'u3']), direct('5', ['u3', 'u4'])] });
    const box = screen.getByRole('searchbox', { name: 'جست‌وجو در گروه‌ها و گفت‌وگوها' });
    fireEvent.change(box, { target: { value: 'مینا' } });
    expect(talkRows().map((row) => within(row).getByRole('button').textContent)).toEqual(['مینا', 'سارا، مینا']);
    // A word that finds no conversation takes the whole part away, rather than saying there is none yet.
    fireEvent.change(box, { target: { value: 'پاییز' } });
    expect(screen.queryByRole('region', { name: 'گفت‌وگو با همکاران' })).toBeNull();
    expect(screen.getByRole('button', { name: 'فروش پاییز' })).toBeTruthy();
    fireEvent.change(box, { target: { value: '' } });
    expect(talkRows().length).toBe(5);
  });

  it('has no search box while there are only a few things to look through', async () => {
    await open({ directs: [direct('1', ['u2']), direct('2', ['u3'])] });
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('keeps the open conversation beside the list while a word hides its row', async () => {
    await open({ directs: [direct('1', ['u2']), direct('2', ['u3']), direct('3', ['u4']), direct('4', ['u2', 'u3']), direct('5', ['u3', 'u4'])] });
    fireEvent.click(within(talkRows()[0]).getByRole('button', { name: 'رضا' }));
    await screen.findByRole('region', { name: 'گفت‌وگو با رضا' });
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجو در گروه‌ها و گفت‌وگوها' }), { target: { value: 'مینا' } });
    expect(screen.getByRole('region', { name: 'گفت‌وگو با رضا' })).toBeTruthy();
  });

  it('opens in a sheet on a phone', async () => {
    await open({ wide: false, directs: [direct('1', ['u2'])], messages: { dm_1: [message(1, { body: 'سلام' })] } });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(within(talkRows()[0]).getByRole('button', { name: 'رضا' }));
    const phone = await screen.findByRole('dialog', { name: 'رضا' });
    expect(await within(phone).findByText('سلام')).toBeTruthy();
    expect(within(phone).getByText('گفت‌وگوی دو نفره')).toBeTruthy();
    // No row is marked as open on a phone: the sheet covers the list.
    expect(talkRows()[0].getAttribute('aria-current')).toBeNull();
  });
});

describe('starting a conversation with a colleague', () => {
  it('asks who, waits for a choice, and opens the conversation', async () => {
    const { calls } = await open();
    fireEvent.click(startButton());
    const start = within(sheet()).getByRole('button', { name: 'شروع گفت‌وگو' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    // Everybody but the person themselves, each with their job.
    expect(within(sheet()).getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual(['رضا، فروشنده', 'سارا، انباردار', 'مینا، حسابدار']);
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'سارا، انباردار' }));
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    const pane = await screen.findByRole('region', { name: 'گفت‌وگو با سارا' });
    expect(calls.filter((c) => c.url === '/api/conversations/direct').map((c) => c.body)).toEqual([{ userIds: ['u3'] }]);
    // The sheet leaves with a short movement, so it is waited for.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(talkRows()[0]).getByRole('button', { name: 'سارا' })).toBeTruthy();
    expect(talkRows()[0].getAttribute('aria-current')).toBe('true');
    expect(await within(pane).findByRole('textbox', { name: 'پیام شما' })).toBeTruthy();
  });

  it('takes several colleagues for one conversation', async () => {
    const { calls } = await open();
    fireEvent.click(startButton());
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'رضا، فروشنده' }));
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'مینا، حسابدار' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'شروع گفت‌وگو' }));
    expect(await screen.findByRole('region', { name: 'گفت‌وگو با رضا، مینا' })).toBeTruthy();
    expect(calls.find((c) => c.url === '/api/conversations/direct')?.body).toEqual({ userIds: ['u2', 'u4'] });
  });

  it('opens the one they already have instead of a second', async () => {
    const { directs } = await open({ directs: [direct('1', ['u2'])], messages: { dm_1: [message(1, { body: 'از دیروز' })] } });
    fireEvent.click(startButton());
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'رضا، فروشنده' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'شروع گفت‌وگو' }));
    const pane = await screen.findByRole('region', { name: 'گفت‌وگو با رضا' });
    expect(await within(pane).findByText('از دیروز')).toBeTruthy();
    expect(directs.length).toBe(1);
    expect(talkRows().length).toBe(1);
  });

  it('starts with nobody chosen each time it is opened', async () => {
    await open();
    fireEvent.click(startButton());
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'رضا، فروشنده' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'بستن' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(startButton());
    expect((within(sheet()).getByRole('checkbox', { name: 'رضا، فروشنده' }) as HTMLInputElement).checked).toBe(false);
  });

  it('says what the server refused on the sheet, and keeps the choice', async () => {
    await open({ refuse: { 'POST /api/conversations/direct': { status: 400, error: 'این همکار در کسب‌وکار شما نیست یا حسابش غیرفعال است.' } } });
    fireEvent.click(startButton());
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'سارا، انباردار' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'شروع گفت‌وگو' }));
    expect((await within(sheet()).findByRole('alert')).textContent).toBe('این همکار در کسب‌وکار شما نیست یا حسابش غیرفعال است.');
    expect((within(sheet()).getByRole('checkbox', { name: 'سارا، انباردار' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole('region', { name: 'گفت‌وگو با سارا' })).toBeNull();
  });

  it('asks once while the server is answering', async () => {
    const { calls } = await open();
    fireEvent.click(startButton());
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'سارا، انباردار' }));
    const start = within(sheet()).getByRole('button', { name: 'شروع گفت‌وگو' });
    fireEvent.click(start);
    fireEvent.click(start);
    await screen.findByRole('region', { name: 'گفت‌وگو با سارا' });
    expect(calls.filter((c) => c.url === '/api/conversations/direct').length).toBe(1);
  });

  it('sends a circle larger than the server takes to a group', async () => {
    const many = Array.from({ length: 13 }, (_, i) => ({ userId: `c${i}`, name: `همکار ${i + 1}`, role: 'salesperson' as const }));
    const { calls } = await open({ setup: { ...SETUP, colleagues: [SETUP.colleagues[0], ...many] } });
    fireEvent.click(startButton());
    for (const box of within(sheet()).getAllByRole('checkbox').slice(0, 12)) fireEvent.click(box);
    fireEvent.click(within(sheet()).getByRole('button', { name: 'شروع گفت‌وگو' }));
    expect((await within(sheet()).findByRole('alert')).textContent).toBe('برای بیش از ۱۱ همکار یک گروه بسازید.');
    expect(calls.some((c) => c.url === '/api/conversations/direct')).toBe(false);
  });

  it('finds a colleague by name when there are many', async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ userId: `c${i}`, name: i === 7 ? 'نرگس' : `همکار ${i + 1}`, role: 'salesperson' as const }));
    await open({ setup: { ...SETUP, colleagues: [SETUP.colleagues[0], ...many] } });
    fireEvent.click(startButton());
    fireEvent.change(within(sheet()).getByRole('searchbox', { name: 'جست‌وجوی همکار' }), { target: { value: 'نرگس' } });
    expect(within(sheet()).getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual(['نرگس، فروشنده']);
  });

  it('has no search box for a handful of colleagues', async () => {
    await open();
    fireEvent.click(startButton());
    expect(within(sheet()).queryByRole('searchbox')).toBeNull();
  });
});
