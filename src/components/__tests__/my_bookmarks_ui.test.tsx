// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookmarkedMessage, ConversationMessage, ConversationSummary } from '../../types/conversations.ts';
import type { Space, SpaceSetup } from '../../types/spaces.ts';
import { GroupsDesk } from '../spaces/GroupsDesk.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;
const person = (userId: string, name: string, active = true) => ({ userId, name, active });
const group = (id: string, name: string, over: Partial<Space> = {}): Space => ({
  id, name, kind: 'project', purpose: '', archivedAtIso: null, createdByUserId: 'me',
  members: [{ ...person('me', 'من'), role: 'manager' }, { ...person('u2', 'رضا'), role: 'member' }],
  my: { role: 'manager', mayRead: true, mayPost: true, mayManage: true },
  ...over,
});
const SETUP: SpaceSetup = { colleagues: [{ userId: 'me', name: 'من', role: 'owner' }, { userId: 'u2', name: 'رضا', role: 'salesperson' }], kinds: ['project'], places: [], suggestions: [] };
const message = (id: string, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id, seq: 1, kind: 'text', authorUserId: 'u2', authorName: 'رضا', body: `متن ${id}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: true,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const summary = (id: string, over: Partial<ConversationSummary>): ConversationSummary => ({
  id, kind: 'direct', spaceId: null, people: [], lastSeq: 1, lastReadSeq: 1, unread: 0, mentions: 0, lastMessageAtIso: null, mayPost: true, ...over,
});
const PARTY = { type: 'party' as const, id: 'p1', label: 'فروشگاه امید', what: 'مشتری' };
const TWO = [person('me', 'من'), person('u2', 'رضا')];
const inGroup = (m: ConversationMessage, spaceId = 'sp1'): BookmarkedMessage => ({ conversationId: `cv_${spaceId}`, kind: 'space', spaceId, people: [], message: m, savedAtIso: '2026-12-23T08:00:00.000Z' });
const withReza = (m: ConversationMessage): BookmarkedMessage => ({ conversationId: 'dm_1', kind: 'direct', spaceId: null, people: TWO, message: m, savedAtIso: '2026-12-23T07:00:00.000Z' });
const aboutParty = (m: ConversationMessage): BookmarkedMessage => ({ conversationId: 'rc_party_p1', kind: 'record', spaceId: null, record: PARTY, people: [], message: m, savedAtIso: '2026-12-23T06:00:00.000Z' });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface World {
  spaces: Space[];
  bookmarks: BookmarkedMessage[];
  /** What the list of conversations holds besides the groups. */
  talks: ConversationSummary[];
  refuse: Record<string, { status: number; error: string }>;
}

/** A small stand-in for the server: one group, and whatever conversations and bookmarks the test gives. */
function serverWith(start: Partial<World> = {}) {
  const world: World = { spaces: [group('sp1', 'فروش پاییز')], bookmarks: [], talks: [], refuse: {}, ...start };
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  /** What is said in each conversation: the kept messages, which stay said after their bookmark is let go. */
  const saidIn = new Map<string, ConversationMessage[]>();
  for (const b of world.bookmarks) saidIn.set(b.conversationId, [...(saidIn.get(b.conversationId) ?? []), b.message]);
  /** A conversation's messages, paged as the real server pages them: the newest, before a place, after a place. */
  const page = (conversationId: string, query: string) => {
    const all = [...(saidIn.get(conversationId) ?? [])].sort((a, b) => a.seq - b.seq);
    const q = new URLSearchParams(query);
    const limit = Number(q.get('limit') ?? 50);
    const messages = q.get('after') ? all.filter((m) => m.seq > Number(q.get('after'))).slice(0, limit) : all.filter((m) => !q.get('before') || m.seq < Number(q.get('before'))).slice(-limit);
    const lastSeq = all.reduce((n, m) => Math.max(n, m.seq), 1);
    return { conversationId, messages, lastSeq, lastReadSeq: lastSeq, hasEarlier: messages.length > 0 && messages[0].seq > 1, mayPost: true };
  };
  vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ method, url, body });
    const no = world.refuse[`${method} ${url}`];
    if (no) {
      delete world.refuse[`${method} ${url}`];
      return Promise.resolve(json({ error: no.error }, no.status));
    }
    if (url === '/api/spaces') return Promise.resolve(json({ spaces: world.spaces }));
    if (url === '/api/spaces/setup') return Promise.resolve(json(SETUP));
    if (url === '/api/conversations') return Promise.resolve(json({ conversations: world.talks }));
    if (url === '/api/conversations/bookmarks') return Promise.resolve(json({ bookmarks: world.bookmarks }));
    if (url === '/api/conversations/record/party/p1') {
      return Promise.resolve(json({ conversationId: 'rc_party_p1', label: PARTY.label, what: PARTY.what, lastSeq: 1, unread: 0, mentions: 0, people: TWO }));
    }
    const talk = /^\/api\/conversations\/([^/]+)\/(messages|pins|read)(?:\?(.*))?$/.exec(url);
    if (talk) return Promise.resolve(json(talk[2] === 'messages' ? page(talk[1], talk[3] ?? '') : talk[2] === 'pins' ? { pins: [] } : { lastReadSeq: 1 }));
    const mark = /^\/api\/conversations\/messages\/([^/]+)\/bookmark$/.exec(url);
    const found = mark && world.bookmarks.find((b) => b.message.id === mark[1]);
    if (method === 'PUT' && found) {
      world.bookmarks = world.bookmarks.filter((b) => b !== found);
      const now = { ...found.message, bookmarked: false };
      saidIn.set(found.conversationId, (saidIn.get(found.conversationId) ?? []).map((m) => (m.id === now.id ? now : m)));
      return Promise.resolve(json({ message: now }));
    }
    return Promise.resolve(json({ error: 'پیام پیدا نشد.' }, 404));
  }));
  /** The pages of one conversation that were asked for: '' for the newest, or what was asked after the question mark. */
  const pagesOf = (conversationId: string) => calls.filter((c) => c.url.startsWith(`/api/conversations/${conversationId}/messages`)).map((c) => c.url.split('?')[1] ?? '');
  return { world, calls, pagesOf, asked: (url: string) => calls.filter((c) => c.method === 'GET' && c.url === url).length, sent: () => calls.filter((c) => c.method === 'PUT') };
}

async function desk(start: Partial<World> = {}, wide = true) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  const server = serverWith(start);
  render(<GroupsDesk token="tok" myUserId="me" stamp={1} onSaved={vi.fn()} talk="t0" />);
  await screen.findByRole('button', { name: 'گروه تازه' });
  return server;
}
const SHEET = 'نشانک‌های من';
const openSheet = async () => {
  fireEvent.click(screen.getByRole('button', { name: SHEET }));
  const sheet = await screen.findByRole('dialog', { name: SHEET });
  await waitFor(() => expect(sheet.getAttribute('aria-busy')).not.toBe('true'));
  await waitFor(() => expect(within(sheet).queryByText('کمی صبر کنید…')).toBeNull());
  return sheet;
};
const items = (sheet: HTMLElement) => within(within(sheet).getByRole('list', { name: 'پیام‌های نشانک‌شده' })).getAllByRole('listitem');
const sheetGone = () => waitFor(() => expect(screen.queryByRole('dialog', { name: SHEET })).toBeNull());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the list of my bookmarks', () => {
  it('is asked from the server only when its button is pressed, and again each time', async () => {
    const { asked } = await desk({ bookmarks: [inGroup(message('m1'))] });
    expect(asked('/api/conversations/bookmarks')).toBe(0);
    const sheet = await openSheet();
    expect(asked('/api/conversations/bookmarks')).toBe(1);
    fireEvent.click(within(sheet).getByRole('button', { name: 'بستن' }));
    await sheetGone();
    await openSheet();
    expect(asked('/api/conversations/bookmarks')).toBe(2);
  });

  it('says it is the reader\'s alone, and shows each message with where it was said, who said it and when', async () => {
    await desk({
      bookmarks: [inGroup(message('m1', { body: 'نشانی انبار تازه' })), withReza(message('m2', { body: 'قیمت فردا عوض می‌شود' })), aboutParty(message('m3', { body: 'چک برگشت خورد', authorUserId: 'me', authorName: 'من', mine: true }))],
      talks: [summary('dm_1', { people: TWO })],
    });
    const sheet = await openSheet();
    expect(sheet.textContent).toContain('فقط خودتان این فهرست را می‌بینید.');
    const [first, second, third] = items(sheet);
    expect(first.textContent).toContain('فروش پاییز');
    expect(first.textContent).toContain('گروه');
    expect(first.textContent).toContain('رضا، ');
    expect(first.textContent).toContain('ساعت ۱۱:۳۰');
    expect(first.textContent).toContain('نشانی انبار تازه');
    expect(second.textContent).toContain('گفت‌وگوی دو نفره');
    expect(second.textContent).toContain('قیمت فردا عوض می‌شود');
    expect(third.textContent).toContain('فروشگاه امید');
    expect(third.textContent).toContain('مشتری');
    expect(third.textContent).toContain('شما، ');
    expect(third.textContent).toContain('چک برگشت خورد');
    expect(sheet.textContent).not.toContain('هنوز پیامی را نشانک نکرده‌اید.');
    expect(sheet.textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('names a kept message that is only a file by what it carries', async () => {
    const photo = { id: 'f1', name: 'IMG_1.jpg', size: 2048, mime: 'image/jpeg', kind: 'image' as const, durationMs: null };
    await desk({ bookmarks: [inGroup(message('m1', { body: '', files: [photo] }))] });
    expect(items(await openSheet())[0].textContent).toContain('عکس');
  });

  it('says so when nothing is kept, and how to keep one', async () => {
    await desk();
    const sheet = await openSheet();
    expect(within(sheet).queryByRole('list')).toBeNull();
    expect(sheet.textContent).toContain('هنوز پیامی را نشانک نکرده‌اید.');
    expect(sheet.textContent).toContain('دکمهٔ «نشانک» روی هر پیام');
  });

  it('says why when the list does not come, and asks again on request', async () => {
    await desk({ bookmarks: [inGroup(message('m1'))], refuse: { 'GET /api/conversations/bookmarks': { status: 500, error: 'کار انجام نشد. دوباره تلاش کنید.' } } });
    fireEvent.click(screen.getByRole('button', { name: SHEET }));
    const sheet = await screen.findByRole('dialog', { name: SHEET });
    expect((await within(sheet).findByRole('alert')).textContent).toContain('کار انجام نشد. دوباره تلاش کنید.');
    expect(sheet.textContent).not.toContain('هنوز پیامی را نشانک نکرده‌اید.');
    fireEvent.click(within(sheet).getByRole('button', { name: 'تلاش دوباره' }));
    await waitFor(() => expect(items(sheet)).toHaveLength(1));
    expect(within(sheet).queryByRole('alert')).toBeNull();
  });
});

describe('letting a bookmark go from the list', () => {
  it('tells the server, and the message leaves the list', async () => {
    const { sent } = await desk({ bookmarks: [inGroup(message('m1')), withReza(message('m2'))], talks: [summary('dm_1', { people: TWO })] });
    const sheet = await openSheet();
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'برداشتن نشانک' }));
    await waitFor(() => expect(items(sheet)).toHaveLength(1));
    expect(sent()).toEqual([{ method: 'PUT', url: '/api/conversations/messages/m1/bookmark', body: { on: false } }]);
    expect(items(sheet)[0].textContent).toContain('متن m2');
    // The last one gone, the list says it is empty.
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'برداشتن نشانک' }));
    await waitFor(() => expect(sheet.textContent).toContain('هنوز پیامی را نشانک نکرده‌اید.'));
  });

  it('keeps the message and says why when the server refuses', async () => {
    await desk({ bookmarks: [inGroup(message('m1'))], refuse: { 'PUT /api/conversations/messages/m1/bookmark': { status: 429, error: 'چند کار پشت سر هم خواسته شد. چند لحظه صبر کنید.' } } });
    const sheet = await openSheet();
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'برداشتن نشانک' }));
    expect((await within(sheet).findByRole('alert')).textContent).toBe('چند کار پشت سر هم خواسته شد. چند لحظه صبر کنید.');
    expect(items(sheet)).toHaveLength(1);
    // Asking for the list again would not let the bookmark go: it is not offered.
    expect(within(sheet).queryByRole('button', { name: 'تلاش دوباره' })).toBeNull();
  });

  it('has the open conversation read again, so the sign leaves the message there too', async () => {
    const { asked } = await desk({ bookmarks: [inGroup(message('m1'))] });
    const panel = screen.getByRole('region', { name: 'گروه فروش پاییز' });
    await within(panel).findByRole('img', { name: 'نشانک شما' });
    const before = asked('/api/conversations/cv_sp1/messages');
    const sheet = await openSheet();
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'برداشتن نشانک' }));
    await waitFor(() => expect(within(panel).queryByRole('img', { name: 'نشانک شما' })).toBeNull());
    expect(asked('/api/conversations/cv_sp1/messages')).toBeGreaterThan(before);
  });
});

describe('opening the conversation of a kept message', () => {
  it('closes the list and opens the conversation with a colleague beside the groups', async () => {
    const { pagesOf } = await desk({ bookmarks: [withReza(message('m2', { seq: 9, body: 'قیمت فردا عوض می‌شود' }))], talks: [summary('dm_1', { people: TWO })] });
    const sheet = await openSheet();
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    const pane = screen.getByRole('region', { name: 'گفت‌وگو با رضا' });
    expect(await within(pane).findByText('قیمت فردا عوض می‌شود')).toBeTruthy();
    // The reader is put on the kept message itself: the part around it is asked for, not the newest page.
    expect(pagesOf('dm_1').sort()).toEqual(['after=9&limit=25', 'before=10&limit=25']);
    await waitFor(() => expect(document.activeElement?.getAttribute('data-seq')).toBe('9'));
    expect(screen.queryByRole('region', { name: 'گروه فروش پاییز' })).toBeNull();
    // The list already held it: it is there once.
    expect(within(screen.getByRole('region', { name: 'گفت‌وگو با همکاران' })).getAllByRole('listitem')).toHaveLength(1);
  });

  it('opens one with a colleague that the list of conversations does not hold', async () => {
    await desk({ bookmarks: [withReza(message('m2', { body: 'قیمت فردا عوض می‌شود' }))] });
    fireEvent.click(within(items(await openSheet())[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    expect(await within(screen.getByRole('region', { name: 'گفت‌وگو با رضا' })).findByText('قیمت فردا عوض می‌شود')).toBeTruthy();
  });

  it('opens the conversation of a customer, whether the list holds it or not', async () => {
    await desk({ bookmarks: [aboutParty(message('m3', { body: 'چک برگشت خورد' }))] });
    fireEvent.click(within(items(await openSheet())[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    const pane = screen.getByRole('region', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' });
    expect(await within(pane).findByText('چک برگشت خورد')).toBeTruthy();
  });

  it('keeps a conversation the list does not hold in the list only while it is open', async () => {
    await desk({ bookmarks: [aboutParty(message('m3', { body: 'چک برگشت خورد' }))] });
    const RECORDS = 'گفت‌وگوهای مشتری، فاکتور، کالا و وظیفه';
    expect(screen.queryByRole('region', { name: RECORDS })).toBeNull();
    fireEvent.click(within(items(await openSheet())[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    expect(within(screen.getByRole('region', { name: RECORDS })).getAllByRole('listitem')).toHaveLength(1);
    // Going to a group: the server's own list decides again, and it does not hold this one.
    fireEvent.click(within(within(screen.getByRole('list', { name: 'گروه‌های باز' })).getAllByRole('listitem')[0]).getByRole('button'));
    expect(screen.getByRole('region', { name: 'گروه فروش پاییز' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: RECORDS })).toBeNull();
  });

  it('goes back to the group from a conversation with a colleague', async () => {
    await desk({ bookmarks: [inGroup(message('m1', { body: 'نشانی انبار تازه' })), withReza(message('m2'))], talks: [summary('dm_1', { people: TWO })] });
    fireEvent.click(within(items(await openSheet())[1]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    expect(screen.getByRole('region', { name: 'گفت‌وگو با رضا' })).toBeTruthy();
    fireEvent.click(within(items(await openSheet())[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    const panel = screen.getByRole('region', { name: 'گروه فروش پاییز' });
    expect(await within(panel).findByText('نشانی انبار تازه')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'گفت‌وگو با رضا' })).toBeNull();
  });

  it('goes back to the group from the conversation of a customer', async () => {
    await desk({ bookmarks: [inGroup(message('m1', { body: 'نشانی انبار تازه' })), aboutParty(message('m3'))] });
    fireEvent.click(within(items(await openSheet())[1]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    expect(screen.getByRole('region', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' })).toBeTruthy();
    fireEvent.click(within(items(await openSheet())[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    expect(await within(screen.getByRole('region', { name: 'گروه فروش پاییز' })).findByText('نشانی انبار تازه')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' })).toBeNull();
  });

  it('shows the conversation of a group even when the group was on its people', async () => {
    await desk({ bookmarks: [inGroup(message('m1', { body: 'نشانی انبار تازه' }))] });
    const panel = screen.getByRole('region', { name: 'گروه فروش پاییز' });
    fireEvent.click(within(panel).getByRole('tab', { name: 'اعضا' }));
    expect(within(panel).queryByRole('log')).toBeNull();
    fireEvent.click(within(items(await openSheet())[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    expect(await within(panel).findByText('نشانی انبار تازه')).toBeTruthy();
  });

  it('opens a group the page has not heard of yet, by asking for the groups again', async () => {
    const { world } = await desk({ bookmarks: [inGroup(message('m9', { body: 'کلید انبار پیش نگهبان است' }), 'sp2')] });
    const sheet = await openSheet();
    expect(items(sheet)[0].textContent).toContain('یک گروه');
    world.spaces = [...world.spaces, group('sp2', 'انبار مرکزی')];
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    expect(await within(await screen.findByRole('region', { name: 'گروه انبار مرکزی' })).findByText('کلید انبار پیش نگهبان است')).toBeTruthy();
  });

  it('opens the conversation of a closed group too', async () => {
    const closed = group('sp3', 'نمایشگاه تابستان', { archivedAtIso: '2026-11-01T08:00:00.000Z', my: { role: 'manager', mayRead: true, mayPost: false, mayManage: true } });
    await desk({ spaces: [group('sp1', 'فروش پاییز'), closed], bookmarks: [inGroup(message('m8', { body: 'غرفه را تحویل دادیم' }), 'sp3')] });
    const sheet = await openSheet();
    expect(items(sheet)[0].textContent).toContain('نمایشگاه تابستان');
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    expect(await within(screen.getByRole('region', { name: 'گروه نمایشگاه تابستان' })).findByText('غرفه را تحویل دادیم')).toBeTruthy();
  });

  it.each([
    [0, 'فروش پاییز', 'نشانی انبار تازه'],
    [1, 'رضا', 'قیمت فردا عوض می‌شود'],
    [2, 'فروشگاه امید', 'چک برگشت خورد'],
  ])('opens it in its own sheet on a phone (%i)', async (at, name, text) => {
    await desk({ bookmarks: [inGroup(message('m1', { body: 'نشانی انبار تازه' })), withReza(message('m2', { body: 'قیمت فردا عوض می‌شود' })), aboutParty(message('m3', { body: 'چک برگشت خورد' }))] }, false);
    fireEvent.click(within(items(await openSheet())[at]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    expect(await within(await screen.findByRole('dialog', { name })).findByText(text)).toBeTruthy();
  });
});
