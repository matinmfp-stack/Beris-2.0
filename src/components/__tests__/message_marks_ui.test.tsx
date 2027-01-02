// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REACTIONS, type ConversationMessage, type MessageReaction } from '../../types/conversations.ts';
import { GroupConversation } from '../spaces/GroupConversation.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;
const CV = 'cv_sp1';
const PEOPLE = [{ userId: 'me', name: 'من' }, { userId: 'u2', name: 'سارا' }, { userId: 'u3', name: 'نیما' }];
const [LIKE, DONE] = REACTIONS;

const message = (seq: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${seq}`, seq, kind: 'text', authorUserId: 'u2', authorName: 'سارا', body: `پیام ${seq}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: false,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const own = (seq: number, over: Partial<ConversationMessage> = {}) => message(seq, { authorUserId: 'me', authorName: 'من', mine: true, ...over });
const reaction = (emoji: string, names: string[], mine = false): MessageReaction => ({ emoji, count: names.length, mine, names });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Talk {
  messages: ConversationMessage[];
  /** Ids of the pinned messages, the newest pin first. */
  pins: string[];
  lastReadSeq: number;
  mayPost: boolean;
  /** How many messages one page holds. */
  page: number;
  /** Answers given instead of the usual one, once each: `METHOD url` to what is refused. */
  refuse: Record<string, { status: number; error: string }>;
}

/** A small stand-in for the server's conversation routes, with the doors for reactions, pins and bookmarks. */
function serverWith(start: Partial<Talk> = {}) {
  const talk: Talk = { messages: [], pins: [], lastReadSeq: 0, mayPost: true, page: 50, refuse: {}, ...start };
  /** Who pinned what in this run; what was pinned before it is somebody else's. */
  const pinnedByMe = new Set<string>();
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const fetchMock = vi.fn().mockImplementation((url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ method, url, body });
    const no = talk.refuse[`${method} ${url}`];
    if (no) {
      delete talk.refuse[`${method} ${url}`];
      return Promise.resolve(json({ error: no.error }, no.status));
    }
    const lastSeq = talk.messages.reduce((n, m) => Math.max(n, m.seq), 0);
    if (method === 'GET' && url.startsWith(`/api/conversations/${CV}/messages`)) {
      return Promise.resolve(json({ conversationId: CV, messages: talk.messages.slice(-talk.page), lastSeq, lastReadSeq: talk.lastReadSeq, hasEarlier: talk.messages.length > talk.page, mayPost: talk.mayPost }));
    }
    if (method === 'GET' && url === `/api/conversations/${CV}/pins`) {
      const pins = talk.pins.map((id) => ({
        message: talk.messages.find((m) => m.id === id) ?? message(900, { id, body: 'پیامی از هفتهٔ پیش', pinned: true }),
        ...(pinnedByMe.has(id) ? { pinnedByUserId: 'me', pinnedByName: 'من' } : { pinnedByUserId: 'u3', pinnedByName: 'نیما' }),
        pinnedAtIso: '2026-12-22T09:00:00.000Z',
      }));
      return Promise.resolve(json({ pins }));
    }
    if (method === 'POST' && url === `/api/conversations/${CV}/read`) return Promise.resolve(json({ lastReadSeq: Number(body?.seq) }));
    const [, id, what] = /^\/api\/conversations\/messages\/([^/]+)\/(reaction|pin|bookmark)$/.exec(url) ?? [];
    const at = talk.messages.findIndex((m) => m.id === id);
    if (method !== 'PUT' || at < 0) return Promise.resolve(json({ error: 'پیام پیدا نشد.' }, 404));
    const found = talk.messages[at];
    const on = body?.on === true;
    if (what === 'pin') {
      talk.pins = [...(on ? [found.id] : []), ...talk.pins.filter((p) => p !== found.id)];
      if (on) pinnedByMe.add(found.id);
      talk.messages[at] = { ...found, pinned: on };
    } else if (what === 'bookmark') {
      talk.messages[at] = { ...found, bookmarked: on };
    } else {
      const others = (r: MessageReaction) => r.names.filter((n) => n !== 'من');
      const had = found.reactions.find((r) => r.emoji === body?.emoji);
      const names = [...(had ? others(had) : []), ...(on ? ['من'] : [])];
      const rest = found.reactions.filter((r) => r.emoji !== body?.emoji);
      const all = names.length > 0 ? [...rest, reaction(String(body?.emoji), names, on)] : rest;
      talk.messages[at] = { ...found, reactions: REACTIONS.flatMap((e) => all.filter((r) => r.emoji === e)) };
    }
    return Promise.resolve(json({ message: talk.messages[at] }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { talk, calls, sent: () => calls.filter((c) => c.method === 'PUT') };
}

async function open(start: Partial<Talk> = {}, props: Partial<Parameters<typeof GroupConversation>[0]> = {}) {
  const server = serverWith(start);
  const view = render(<GroupConversation token="tok" conversationId={CV} myUserId="me" people={PEOPLE} talk="t0" {...props} />);
  await waitFor(() => expect(screen.getByRole('log', { name: 'گفت‌وگوی گروه' }).getAttribute('aria-busy')).toBe('false'));
  return { ...server, ...view };
}
const log = () => screen.getByRole('log', { name: 'گفت‌وگوی گروه' });
const row = (seq: number) => log().querySelector(`[data-seq="${seq}"]`) as HTMLElement;
const inRow = (seq: number) => within(row(seq));
const press = (seq: number, name: string) => fireEvent.click(inRow(seq).getByRole('button', { name }));
const names = (seq: number) => inRow(seq).queryAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('reactions under a message', () => {
  it('show what readers answered, how many, and who', async () => {
    await open({ messages: [message(1, { reactions: [reaction(LIKE, ['نیما', 'رضا']), reaction(DONE, ['من'], true)] })], lastReadSeq: 1 });
    const like = inRow(1).getByRole('button', { name: 'پسندیدم، ۲ نفر: نیما، رضا' });
    expect(like.textContent).toBe(`${LIKE}۲`);
    expect(like.getAttribute('aria-pressed')).toBe('false');
    const done = inRow(1).getByRole('button', { name: 'انجام شد، ۱ نفر: من' });
    expect(done.getAttribute('aria-pressed')).toBe('true');
    expect(within(inRow(1).getByRole('group', { name: 'واکنش‌های این پیام' })).getAllByRole('button')).toHaveLength(2);
    expect(row(1).textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('leave nothing under a message nobody answered', async () => {
    await open({ messages: [message(1)], lastReadSeq: 1 });
    expect(inRow(1).queryByRole('group', { name: 'واکنش‌های این پیام' })).toBeNull();
  });

  it('offer the six reactions of the app behind one button, and put the chosen one on the message', async () => {
    const { sent } = await open({ messages: [message(1)], lastReadSeq: 1 });
    expect(inRow(1).queryByRole('group', { name: 'واکنش‌ها' })).toBeNull();
    const opener = inRow(1).getByRole('button', { name: 'واکنش' });
    expect(opener.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(opener);
    expect(opener.getAttribute('aria-expanded')).toBe('true');
    const offered = within(inRow(1).getByRole('group', { name: 'واکنش‌ها' })).getAllByRole('button');
    expect(offered.map((b) => b.textContent)).toEqual([...REACTIONS]);
    expect(offered.map((b) => b.getAttribute('aria-label'))).toEqual(['پسندیدم', 'انجام شد', 'سپاس', 'دوست داشتم', 'خنده‌دار بود', 'دیدم']);
    fireEvent.click(offered[0]);
    await waitFor(() => expect(inRow(1).getByRole('button', { name: 'پسندیدم، ۱ نفر: من' }).getAttribute('aria-pressed')).toBe('true'));
    expect(sent()).toEqual([{ method: 'PUT', url: '/api/conversations/messages/m1/reaction', body: { emoji: LIKE, on: true } }]);
    // The six go away once one is chosen.
    expect(inRow(1).queryByRole('group', { name: 'واکنش‌ها' })).toBeNull();
  });

  it('put the six away when the button is pressed again, when the message is touched, and on Escape', async () => {
    await open({ messages: [message(1)], lastReadSeq: 1 });
    const six = () => inRow(1).queryByRole('group', { name: 'واکنش‌ها' });
    press(1, 'واکنش');
    expect(six()).not.toBeNull();
    press(1, 'واکنش');
    expect(six()).toBeNull();
    press(1, 'واکنش');
    fireEvent.click(inRow(1).getByText('پیام 1'));
    expect(six()).toBeNull();
    press(1, 'واکنش');
    fireEvent.keyDown(within(six() as HTMLElement).getByRole('button', { name: 'سپاس' }), { key: 'Escape' });
    expect(six()).toBeNull();
  });

  it('show in the six which ones are already the person\'s, and take one back from there', async () => {
    const { sent } = await open({ messages: [message(1, { reactions: [reaction(DONE, ['من'], true)] })], lastReadSeq: 1 });
    press(1, 'واکنش');
    const six = within(inRow(1).getByRole('group', { name: 'واکنش‌ها' }));
    expect(six.getByRole('button', { name: 'انجام شد' }).getAttribute('aria-pressed')).toBe('true');
    expect(six.getByRole('button', { name: 'پسندیدم' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(six.getByRole('button', { name: 'انجام شد' }));
    await waitFor(() => expect(sent()).toEqual([{ method: 'PUT', url: '/api/conversations/messages/m1/reaction', body: { emoji: DONE, on: false } }]));
    await waitFor(() => expect(inRow(1).queryByRole('button', { name: /^انجام شد،/ })).toBeNull());
  });

  it('join a reaction somebody made, and take the person\'s own back, by pressing it', async () => {
    const { sent } = await open({ messages: [message(1, { reactions: [reaction(LIKE, ['نیما'])] })], lastReadSeq: 1 });
    press(1, 'پسندیدم، ۱ نفر: نیما');
    const joined = await inRow(1).findByRole('button', { name: 'پسندیدم، ۲ نفر: نیما، من' });
    expect(joined.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(joined);
    await inRow(1).findByRole('button', { name: 'پسندیدم، ۱ نفر: نیما' });
    expect(sent().map((c) => c.body)).toEqual([{ emoji: LIKE, on: true }, { emoji: LIKE, on: false }]);
  });

  it('are read, and not pressed, by somebody who does not write here', async () => {
    await open({ messages: [message(1, { reactions: [reaction(LIKE, ['نیما', 'رضا'])] })], lastReadSeq: 1, mayPost: false });
    expect(inRow(1).queryByRole('button', { name: /پسندیدم/ })).toBeNull();
    expect(inRow(1).queryByRole('button', { name: 'واکنش' })).toBeNull();
    const shown = inRow(1).getByLabelText('پسندیدم، ۲ نفر: نیما، رضا');
    expect(shown.textContent).toBe(`${LIKE}۲`);
  });

  it('are not offered on a message that was taken back', async () => {
    await open({ messages: [message(1, { removed: true, body: '' })], lastReadSeq: 1 });
    expect(names(1)).toEqual([]);
  });

  it('say why when the server refuses, in its own words', async () => {
    await open({
      messages: [message(1)], lastReadSeq: 1,
      refuse: { 'PUT /api/conversations/messages/m1/reaction': { status: 409, error: 'این گروه بسته شده است و چیز تازه‌ای در آن نوشته نمی‌شود.' } },
    });
    press(1, 'واکنش');
    fireEvent.click(within(inRow(1).getByRole('group', { name: 'واکنش‌ها' })).getByRole('button', { name: 'پسندیدم' }));
    expect((await screen.findByRole('alert')).textContent).toBe('این گروه بسته شده است و چیز تازه‌ای در آن نوشته نمی‌شود.');
    expect(inRow(1).queryByRole('button', { name: /^پسندیدم،/ })).toBeNull();
  });
});

describe('pinned messages', () => {
  it('are not mentioned when there are none', async () => {
    await open({ messages: [message(1)], lastReadSeq: 1 });
    expect(screen.queryByRole('button', { name: /سنجاق‌شده/ })).toBeNull();
    expect(inRow(1).queryByRole('img', { name: 'سنجاق‌شده' })).toBeNull();
  });

  it('stand above the conversation in one line, and open into a list, the newest pin first', async () => {
    await open({ messages: [message(1, { pinned: true, body: 'نشانی غرفه: سالن ۳۸' }), message(2, { pinned: true, body: 'شمارهٔ راننده' })], pins: ['m2', 'm1'], lastReadSeq: 2 });
    const bar = await screen.findByRole('button', { name: '۲ پیام سنجاق‌شده' });
    expect(bar.getAttribute('aria-expanded')).toBe('false');
    // Closed, it shows the newest one and how many there are.
    expect(bar.textContent).toContain('شمارهٔ راننده');
    expect(bar.textContent).not.toContain('نشانی غرفه');
    expect(bar.textContent).toContain('۲');
    expect(screen.queryByRole('list', { name: 'پیام‌های سنجاق‌شده' })).toBeNull();
    fireEvent.click(bar);
    expect(bar.getAttribute('aria-expanded')).toBe('true');
    const items = within(screen.getByRole('list', { name: 'پیام‌های سنجاق‌شده' })).getAllByRole('listitem');
    expect(items.map((li) => li.textContent?.includes('شمارهٔ راننده'))).toEqual([true, false]);
    expect(items[1].textContent).toContain('نشانی غرفه: سالن ۳۸');
    expect(items[1].textContent).toContain('سارا');
    expect(items[1].textContent).toContain('سنجاق از نیما');
    expect(items[1].textContent).not.toMatch(DOT_BESIDE_DIGIT);
    expect(inRow(1).getByRole('img', { name: 'سنجاق‌شده' })).toBeTruthy();
    // Pressed again, the list closes.
    fireEvent.click(bar);
    expect(bar.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: 'پیام‌های سنجاق‌شده' })).toBeNull();
  });

  it('say «یک پیام» for one, with no number beside it', async () => {
    await open({ messages: [message(1, { pinned: true, body: 'نشانی غرفه' })], pins: ['m1'], lastReadSeq: 1 });
    const bar = await screen.findByRole('button', { name: 'یک پیام سنجاق‌شده' });
    expect(bar.textContent).toBe('نشانی غرفه');
  });

  it('say «شما» for the reader\'s own message and the reader\'s own pin', async () => {
    await open({ messages: [own(1, { body: 'نشانی غرفه' })], lastReadSeq: 1 });
    press(1, 'سنجاق');
    fireEvent.click(await screen.findByRole('button', { name: 'یک پیام سنجاق‌شده' }));
    const [item] = within(screen.getByRole('list', { name: 'پیام‌های سنجاق‌شده' })).getAllByRole('listitem');
    expect(item.textContent).toContain('شما، ');
    expect(item.textContent).toContain('سنجاق از شما');
    expect(item.textContent).not.toContain('من');
  });

  it('name a pinned message that is only a file by what it carries', async () => {
    const photo = { id: 'f1', name: 'IMG_1.jpg', size: 2048, mime: 'image/jpeg', kind: 'image' as const, durationMs: null };
    await open({ messages: [message(1, { pinned: true, body: '', files: [photo] })], pins: ['m1'], lastReadSeq: 1 });
    const bar = await screen.findByRole('button', { name: 'یک پیام سنجاق‌شده' });
    expect(bar.textContent).toBe('عکس');
    fireEvent.click(bar);
    expect(within(screen.getByRole('list', { name: 'پیام‌های سنجاق‌شده' })).getByRole('listitem').textContent).toContain('عکس');
  });

  it('take a message from its own buttons, and the bar shows it at once', async () => {
    const { sent, calls } = await open({ messages: [message(1, { body: 'نشانی غرفه' })], lastReadSeq: 1 });
    press(1, 'سنجاق');
    const bar = await screen.findByRole('button', { name: 'یک پیام سنجاق‌شده' });
    expect(bar.textContent).toContain('نشانی غرفه');
    expect(sent()).toEqual([{ method: 'PUT', url: '/api/conversations/messages/m1/pin', body: { on: true } }]);
    expect(inRow(1).getByRole('img', { name: 'سنجاق‌شده' })).toBeTruthy();
    // The button on the message now takes the pin off.
    expect(inRow(1).queryByRole('button', { name: 'سنجاق' })).toBeNull();
    press(1, 'برداشتن سنجاق');
    await waitFor(() => expect(screen.queryByRole('button', { name: /پیام سنجاق‌شده/ })).toBeNull());
    expect(sent()[1]).toEqual({ method: 'PUT', url: '/api/conversations/messages/m1/pin', body: { on: false } });
    expect(calls.filter((c) => c.url.endsWith('/pins')).length).toBeGreaterThanOrEqual(3);
  });

  it('are unpinned from the list too', async () => {
    const { sent } = await open({ messages: [message(1, { pinned: true }), message(2, { pinned: true })], pins: ['m2', 'm1'], lastReadSeq: 2 });
    fireEvent.click(await screen.findByRole('button', { name: '۲ پیام سنجاق‌شده' }));
    const items = within(screen.getByRole('list', { name: 'پیام‌های سنجاق‌شده' })).getAllByRole('listitem');
    fireEvent.click(within(items[0]).getByRole('button', { name: 'برداشتن سنجاق' }));
    await screen.findByRole('button', { name: 'یک پیام سنجاق‌شده' });
    expect(sent()).toEqual([{ method: 'PUT', url: '/api/conversations/messages/m2/pin', body: { on: false } }]);
    expect(inRow(2).queryByRole('img', { name: 'سنجاق‌شده' })).toBeNull();
  });

  it('take the reader to the message when it is on the screen, and show its text in full when it is not', async () => {
    await open({ messages: [message(1, { pinned: true }), message(2)], pins: ['m1', 'm_old'], lastReadSeq: 2 });
    fireEvent.click(await screen.findByRole('button', { name: '۲ پیام سنجاق‌شده' }));
    const items = within(screen.getByRole('list', { name: 'پیام‌های سنجاق‌شده' })).getAllByRole('listitem');
    expect(items[1].textContent).toContain('پیامی از هفتهٔ پیش');
    expect(within(items[1]).queryByRole('button', { name: 'رفتن به پیام' })).toBeNull();
    fireEvent.click(within(items[0]).getByRole('button', { name: 'رفتن به پیام' }));
    expect(document.activeElement).toBe(row(1));
    // The message is ringed for a moment, so the eye finds it.
    expect(row(1).querySelector('.ring-2')).not.toBeNull();
    expect(row(2).querySelector('.ring-2')).toBeNull();
    // The list gets out of the way.
    expect(screen.queryByRole('list', { name: 'پیام‌های سنجاق‌شده' })).toBeNull();
  });

  it('do not bring an old message into what is on screen when its pin is taken off', async () => {
    const { sent } = await open({ messages: [message(1, { pinned: true, body: 'پیام قدیمی' }), message(2)], pins: ['m1'], page: 1, lastReadSeq: 2 });
    expect(row(1)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'یک پیام سنجاق‌شده' }));
    const item = within(screen.getByRole('list', { name: 'پیام‌های سنجاق‌شده' })).getByRole('listitem');
    expect(within(item).queryByRole('button', { name: 'رفتن به پیام' })).toBeNull();
    fireEvent.click(within(item).getByRole('button', { name: 'برداشتن سنجاق' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /پیام سنجاق‌شده/ })).toBeNull());
    expect(sent()).toEqual([{ method: 'PUT', url: '/api/conversations/messages/m1/pin', body: { on: false } }]);
    expect(row(1)).toBeNull();
    expect(within(log()).getAllByRole('article').map((a) => a.getAttribute('data-seq'))).toEqual(['2']);
  });

  it('are not carried into another conversation', async () => {
    const { rerender } = await open({ messages: [message(1, { pinned: true })], pins: ['m1'], lastReadSeq: 1 });
    await screen.findByRole('button', { name: 'یک پیام سنجاق‌شده' });
    // The other conversation does not answer at all.
    rerender(<GroupConversation token="tok" conversationId="cv_other" myUserId="me" people={PEOPLE} talk="t0" />);
    await waitFor(() => expect(screen.queryByRole('button', { name: /پیام سنجاق‌شده/ })).toBeNull());
  });

  it('are read, and not changed, by somebody who does not write here', async () => {
    await open({ messages: [message(1, { pinned: true })], pins: ['m1'], lastReadSeq: 1, mayPost: false });
    fireEvent.click(await screen.findByRole('button', { name: 'یک پیام سنجاق‌شده' }));
    const list = within(screen.getByRole('list', { name: 'پیام‌های سنجاق‌شده' }));
    expect(list.queryByRole('button', { name: 'برداشتن سنجاق' })).toBeNull();
    expect(list.getByRole('button', { name: 'رفتن به پیام' })).toBeTruthy();
    expect(inRow(1).queryByRole('button', { name: 'برداشتن سنجاق' })).toBeNull();
  });

  it('are asked again when something changes in the conversation', async () => {
    const { talk, rerender } = await open({ messages: [message(1)], lastReadSeq: 1 });
    expect(screen.queryByRole('button', { name: /پیام سنجاق‌شده/ })).toBeNull();
    // Somebody else pinned it.
    talk.messages[0] = { ...talk.messages[0], pinned: true };
    talk.pins = ['m1'];
    rerender(<GroupConversation token="tok" conversationId={CV} myUserId="me" people={PEOPLE} talk="t1" />);
    expect(await screen.findByRole('button', { name: 'یک پیام سنجاق‌شده' })).toBeTruthy();
    await waitFor(() => expect(inRow(1).getByRole('img', { name: 'سنجاق‌شده' })).toBeTruthy());
  });

  it('leave the conversation readable when the list of pins does not come', async () => {
    await open({ messages: [message(1)], lastReadSeq: 1, refuse: { [`GET /api/conversations/${CV}/pins`]: { status: 500, error: 'کار انجام نشد.' } } });
    expect(row(1).textContent).toContain('پیام 1');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a bookmark', () => {
  it('is put on a message by its reader, shows on it, and is let go the same way', async () => {
    const { sent } = await open({ messages: [message(1)], lastReadSeq: 1 });
    expect(inRow(1).queryByRole('img', { name: 'نشانک شما' })).toBeNull();
    press(1, 'نشانک');
    expect(await inRow(1).findByRole('img', { name: 'نشانک شما' })).toBeTruthy();
    expect(sent()).toEqual([{ method: 'PUT', url: '/api/conversations/messages/m1/bookmark', body: { on: true } }]);
    expect(inRow(1).queryByRole('button', { name: 'نشانک' })).toBeNull();
    press(1, 'برداشتن نشانک');
    await waitFor(() => expect(inRow(1).queryByRole('img', { name: 'نشانک شما' })).toBeNull());
    expect(sent()[1].body).toEqual({ on: false });
  });

  it('says on its button that it is for the person alone', async () => {
    await open({ messages: [message(1)], lastReadSeq: 1 });
    expect(inRow(1).getByRole('button', { name: 'نشانک' }).getAttribute('title')).toBe('نشانک، فقط برای خودتان');
  });

  it('is the one thing a reader who does not write can do with a message', async () => {
    const { sent } = await open({ messages: [message(1), own(2)], lastReadSeq: 2, mayPost: false });
    expect(names(1)).toEqual(['نشانک']);
    expect(names(2)).toEqual(['نشانک']);
    press(1, 'نشانک');
    await inRow(1).findByRole('img', { name: 'نشانک شما' });
    expect(sent()).toHaveLength(1);
  });

  it('asks for the pins again only for a pin', async () => {
    const { calls } = await open({ messages: [message(1)], lastReadSeq: 1 });
    const before = calls.filter((c) => c.url.endsWith('/pins')).length;
    press(1, 'نشانک');
    await inRow(1).findByRole('img', { name: 'نشانک شما' });
    expect(calls.filter((c) => c.url.endsWith('/pins')).length).toBe(before);
  });
});

describe('the buttons of a message', () => {
  it('come in one order for somebody else\'s message and for the person\'s own', async () => {
    await open({ messages: [message(1), own(2)], lastReadSeq: 2 });
    expect(names(1)).toEqual(['پاسخ', 'واکنش', 'سنجاق', 'نشانک']);
    expect(names(2)).toEqual(['پاسخ', 'واکنش', 'سنجاق', 'نشانک', 'تغییر', 'برداشتن پیام']);
  });

  it('say what each «برداشتن» takes away: the pin, the bookmark, or the message itself', async () => {
    await open({ messages: [own(1, { pinned: true, bookmarked: true })], pins: ['m1'], lastReadSeq: 1 });
    expect(names(1)).toEqual(['پاسخ', 'واکنش', 'برداشتن سنجاق', 'برداشتن نشانک', 'تغییر', 'برداشتن پیام']);
  });
});
