// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationMessage } from '../../types/conversations.ts';
import { GroupConversation } from '../spaces/GroupConversation.tsx';

const CV = 'cv_sp1';
const PEOPLE = [{ userId: 'me', name: 'من' }, { userId: 'u2', name: 'سارا' }];
const message = (seq: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${seq}`, seq, kind: 'text', authorUserId: 'u2', authorName: 'سارا', body: `پیام ${seq}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: false,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const own = (seq: number, over: Partial<ConversationMessage> = {}) => message(seq, { authorUserId: 'me', authorName: 'من', mine: true, ...over });
const many = (count: number) => Array.from({ length: count }, (_, i) => message(i + 1));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Talk {
  messages: ConversationMessage[];
  /** Ids of the pinned messages. */
  pins: string[];
  lastReadSeq: number;
  /** Answers given instead of the usual one, once each: `METHOD url` to what is refused. */
  refuse: Record<string, { status: number; error: string }>;
}

/** A small stand-in for the server's conversation routes, paging as the real one does: the newest, before a place, after a place. */
function serverWith(start: Partial<Talk> = {}) {
  const talk: Talk = { messages: [], pins: [], lastReadSeq: 0, refuse: {}, ...start };
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init: RequestInit = {}) => {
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
      const query = new URLSearchParams(url.split('?')[1] ?? '');
      const limit = Number(query.get('limit') ?? 50);
      const messages = query.get('after')
        ? talk.messages.filter((m) => m.seq > Number(query.get('after'))).slice(0, limit)
        : talk.messages.filter((m) => !query.get('before') || m.seq < Number(query.get('before'))).slice(-limit);
      return Promise.resolve(json({ conversationId: CV, messages, lastSeq, lastReadSeq: talk.lastReadSeq, hasEarlier: messages.length > 0 && messages[0].seq > 1, mayPost: true }));
    }
    if (method === 'POST' && url === `/api/conversations/${CV}/messages`) {
      const made = own(lastSeq + 1, { body: String(body?.body) });
      talk.messages.push(made);
      return Promise.resolve(json({ message: made }, 201));
    }
    if (method === 'GET' && url === `/api/conversations/${CV}/pins`) {
      const pins = talk.pins.map((id) => ({ message: talk.messages.find((m) => m.id === id)!, pinnedByUserId: 'u2', pinnedByName: 'سارا', pinnedAtIso: '2026-12-22T09:00:00.000Z' }));
      return Promise.resolve(json({ pins }));
    }
    if (method === 'POST' && url === `/api/conversations/${CV}/read`) {
      talk.lastReadSeq = Math.max(talk.lastReadSeq, Number(body?.seq));
      return Promise.resolve(json({ lastReadSeq: talk.lastReadSeq }));
    }
    return Promise.resolve(json({ error: 'پیدا نشد.' }, 404));
  }));
  const pages = () => calls.filter((c) => c.method === 'GET' && c.url.startsWith(`/api/conversations/${CV}/messages`)).map((c) => c.url.slice(`/api/conversations/${CV}/messages`.length));
  return { talk, calls, pages, sent: () => calls.filter((c) => c.method !== 'GET') };
}

type Props = Partial<Parameters<typeof GroupConversation>[0]>;
const view = (props: Props = {}) => <GroupConversation token="tok" conversationId={CV} myUserId="me" people={PEOPLE} talk="t0" {...props} />;
async function open(start: Partial<Talk> = {}, props: Props = {}) {
  const server = serverWith(start);
  const shown = render(view(props));
  await waitFor(() => expect(log().getAttribute('aria-busy')).toBe('false'));
  return { ...server, ...shown };
}
const log = () => screen.getByRole('log', { name: 'گفت‌وگوی گروه' });
const row = (seq: number) => log().querySelector(`[data-seq="${seq}"]`) as HTMLElement | null;
/** The first and the last message in front of the reader. */
const span = () => {
  const all = Array.from(log().querySelectorAll('[data-seq]')).map((el) => Number(el.getAttribute('data-seq')));
  return [all[0], all[all.length - 1]];
};
const ringed = (seq: number) => row(seq)?.querySelector('.ring-2') != null;
const READ = `/api/conversations/${CV}/read`;
const LATER = 'پیام‌های بعدی';
const NEWEST = 'رفتن به تازه‌ترین پیام‌ها';
const button = (name: string | RegExp) => screen.queryByRole('button', { name });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('opening a conversation on one message', () => {
  it('brings the part around that message, not the newest page, and puts the reader on it', async () => {
    const { pages, sent } = await open({ messages: many(120), lastReadSeq: 100 }, { goTo: { seq: 60, stamp: 1 } });
    expect(pages().sort()).toEqual(['?after=60&limit=25', '?before=61&limit=25']);
    expect(span()).toEqual([36, 85]);
    expect(document.activeElement).toBe(row(60));
    expect(ringed(60)).toBe(true);
    expect(ringed(59)).toBe(false);
    // The newest messages were not in front of the reader: nothing is called read.
    expect(sent()).toEqual([]);
    expect(button('پیام‌های پیش‌تر')).not.toBeNull();
    expect(button(LATER)).not.toBeNull();
    expect(button(NEWEST)).not.toBeNull();
  });

  it('offers nothing earlier when the part begins at the first message', async () => {
    await open({ messages: many(120), lastReadSeq: 120 }, { goTo: { seq: 10, stamp: 1 } });
    expect(span()).toEqual([1, 35]);
    expect(button('پیام‌های پیش‌تر')).toBeNull();
    expect(button(LATER)).not.toBeNull();
  });

  it('reads as usual when the part reaches the newest message', async () => {
    const { sent } = await open({ messages: many(120), lastReadSeq: 110 }, { goTo: { seq: 115, stamp: 1 } });
    expect(span()).toEqual([91, 120]);
    expect(document.activeElement).toBe(row(115));
    expect(button(LATER)).toBeNull();
    expect(button(NEWEST)).toBeNull();
    // The end of the conversation is in front of the reader.
    await waitFor(() => expect(sent()).toEqual([{ method: 'POST', url: READ, body: { seq: 120 } }]));
  });

  it('says so when the part does not come, and opens the newest messages when asked again', async () => {
    await open(
      { messages: many(120), lastReadSeq: 120, refuse: { [`GET /api/conversations/${CV}/messages?before=11&limit=25`]: { status: 500, error: 'سرور پاسخ نداد.' } } },
      { goTo: { seq: 10, stamp: 1 } }
    );
    expect(screen.getByRole('alert').textContent).toContain('سرور پاسخ نداد.');
    expect(span()).toEqual([undefined, undefined]);
    fireEvent.click(screen.getByRole('button', { name: 'تلاش دوباره' }));
    await waitFor(() => expect(span()).toEqual([71, 120]));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a conversation in which nothing was said yet as that, without a complaint', async () => {
    const { pages, sent } = await open({}, { goTo: { seq: 5, stamp: 1 } });
    expect(pages().sort()).toEqual(['?after=5&limit=25', '?before=6&limit=25']);
    expect(log().textContent).toContain('هنوز چیزی در این گروه گفته نشده است.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button(LATER)).toBeNull();
    expect(button(NEWEST)).toBeNull();
    expect(sent()).toEqual([]);
  });
});

describe('going to a message in the conversation that is open', () => {
  it('asks the server nothing when the message is in front of the reader', async () => {
    const { pages, rerender } = await open({ messages: many(120), lastReadSeq: 120 });
    const asked = pages().length;
    rerender(view({ goTo: { seq: 100, stamp: 1 } }));
    await waitFor(() => expect(document.activeElement).toBe(row(100)));
    expect(ringed(100)).toBe(true);
    expect(pages()).toHaveLength(asked);
    expect(span()).toEqual([71, 120]);
  });

  it('brings the part around a message that is not in front of the reader', async () => {
    const { pages, rerender } = await open({ messages: many(120), lastReadSeq: 120 });
    rerender(view({ goTo: { seq: 10, stamp: 1 } }));
    await waitFor(() => expect(row(10)).not.toBeNull());
    expect(pages().slice(1).sort()).toEqual(['?after=10&limit=25', '?before=11&limit=25']);
    expect(span()).toEqual([1, 35]);
    expect(document.activeElement).toBe(row(10));
    expect(ringed(10)).toBe(true);
  });

  it('leaves the conversation as it was when the part does not come, and says so', async () => {
    const { rerender } = await open({
      messages: many(120), lastReadSeq: 120, refuse: { [`GET /api/conversations/${CV}/messages?after=10&limit=25`]: { status: 500, error: 'سرور پاسخ نداد.' } },
    });
    rerender(view({ goTo: { seq: 10, stamp: 1 } }));
    expect((await screen.findByRole('alert')).textContent).toContain('سرور پاسخ نداد.');
    expect(span()).toEqual([71, 120]);
    expect(button(NEWEST)).toBeNull();
    // Nothing is missing from the screen, so there is nothing to ask for again.
    expect(button('تلاش دوباره')).toBeNull();
  });

  it('shows no mark of what was new in a part the reader went to', async () => {
    const { rerender } = await open({ messages: many(120), lastReadSeq: 100 });
    expect(log().textContent).toContain('پیام‌های تازه');
    rerender(view({ goTo: { seq: 80, stamp: 1 } }));
    await waitFor(() => expect(document.activeElement).toBe(row(80)));
    // Still the page that was opened: its mark stays where it was.
    expect(log().textContent).toContain('پیام‌های تازه');
    rerender(view({ goTo: { seq: 30, stamp: 2 } }));
    await waitFor(() => expect(span()).toEqual([6, 55]));
    fireEvent.click(screen.getByRole('button', { name: LATER }));
    await waitFor(() => expect(span()).toEqual([6, 105]));
    expect(row(101)).not.toBeNull();
    expect(log().textContent).not.toContain('پیام‌های تازه');
  });

  it('takes the reader to a pinned message that is not in front of them', async () => {
    const { talk } = await open({ messages: many(120), pins: ['m10'], lastReadSeq: 120 });
    expect(talk.pins).toEqual(['m10']);
    fireEvent.click(await screen.findByRole('button', { name: 'یک پیام سنجاق‌شده' }));
    fireEvent.click(within(screen.getByRole('list', { name: 'پیام‌های سنجاق‌شده' })).getByRole('button', { name: 'رفتن به پیام' }));
    await waitFor(() => expect(row(10)).not.toBeNull());
    expect(span()).toEqual([1, 35]);
    expect(document.activeElement).toBe(row(10));
    // The list gets out of the way.
    expect(screen.queryByRole('list', { name: 'پیام‌های سنجاق‌شده' })).toBeNull();
  });
});

describe('while an older part of the conversation is in front of the reader', () => {
  const there = { seq: 10, stamp: 1 };

  it('stays there when something is said, counts it, and calls nothing read', async () => {
    const { talk, rerender, sent } = await open({ messages: many(120), lastReadSeq: 120 }, { goTo: there });
    talk.messages.push(message(121), own(122), message(123));
    rerender(view({ goTo: there, talk: 't1' }));
    expect(await screen.findByRole('button', { name: '۲ پیام تازه' })).toBeTruthy();
    expect(span()).toEqual([1, 35]);
    expect(button(NEWEST)).toBeNull();
    expect(sent()).toEqual([]);
    // Coming down to the end of this part is not coming down to the newest message.
    fireEvent.scroll(log());
    await new Promise((done) => setTimeout(done, 30));
    expect(sent()).toEqual([]);
    expect(button('۲ پیام تازه')).not.toBeNull();
  });

  it('keeps the count of what was said below when the reader goes to another old message', async () => {
    const { talk, rerender } = await open({ messages: many(120), lastReadSeq: 120 }, { goTo: there });
    talk.messages.push(message(121), own(122), message(123));
    rerender(view({ goTo: there, talk: 't1' }));
    expect(await screen.findByRole('button', { name: '۲ پیام تازه' })).toBeTruthy();
    rerender(view({ goTo: { seq: 60, stamp: 2 }, talk: 't1' }));
    await waitFor(() => expect(span()).toEqual([36, 85]));
    expect(button('۲ پیام تازه')).not.toBeNull();
    expect(button(NEWEST)).toBeNull();
  });

  it('stays there when a look for what is new fails and is asked for again', async () => {
    const { talk, rerender } = await open({ messages: many(120), lastReadSeq: 120 }, { goTo: there });
    talk.refuse[`GET /api/conversations/${CV}/messages`] = { status: 500, error: 'سرور پاسخ نداد.' };
    rerender(view({ goTo: there, talk: 't1' }));
    expect((await screen.findByRole('alert')).textContent).toContain('سرور پاسخ نداد.');
    talk.messages.push(message(121));
    fireEvent.click(screen.getByRole('button', { name: 'تلاش دوباره' }));
    expect(await screen.findByRole('button', { name: '۱ پیام تازه' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(span()).toEqual([1, 35]);
  });

  it('calls nothing read when the reader comes back to the window', async () => {
    let state = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    try {
      const { sent } = await open({ messages: many(120), lastReadSeq: 100 }, { goTo: there });
      expect(span()).toEqual([1, 35]);
      state = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise((done) => setTimeout(done, 30));
      expect(sent()).toEqual([]);
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  it('brings what was said next, page by page, and reads as usual once the newest is reached', async () => {
    const { talk, pages, rerender, sent } = await open({ messages: many(120), lastReadSeq: 120 }, { goTo: there });
    fireEvent.click(screen.getByRole('button', { name: LATER }));
    await waitFor(() => expect(span()).toEqual([1, 85]));
    expect(pages()[pages().length - 1]).toBe('?after=35');
    expect(button(LATER)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: LATER }));
    await waitFor(() => expect(span()).toEqual([1, 120]));
    expect(button(LATER)).toBeNull();
    expect(button(NEWEST)).toBeNull();
    expect(sent()).toEqual([]);
    // From here on it is the conversation as always: what is said joins it and is read.
    talk.messages.push(message(121));
    rerender(view({ goTo: there, talk: 't1' }));
    await waitFor(() => expect(row(121)).not.toBeNull());
    await waitFor(() => expect(sent()).toEqual([{ method: 'POST', url: READ, body: { seq: 121 } }]));
  });

  it('says so when what was said next does not come, and keeps the part', async () => {
    await open({ messages: many(120), lastReadSeq: 120, refuse: { [`GET /api/conversations/${CV}/messages?after=35`]: { status: 500, error: 'سرور پاسخ نداد.' } } }, { goTo: there });
    fireEvent.click(screen.getByRole('button', { name: LATER }));
    expect((await screen.findByRole('alert')).textContent).toContain('سرور پاسخ نداد.');
    expect(span()).toEqual([1, 35]);
    fireEvent.click(screen.getByRole('button', { name: LATER }));
    await waitFor(() => expect(span()).toEqual([1, 85]));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('goes back to the newest messages when asked, where what is unread begins', async () => {
    const { pages, rerender, sent } = await open({ messages: many(120), lastReadSeq: 118 }, { goTo: there });
    fireEvent.click(screen.getByRole('button', { name: NEWEST }));
    await waitFor(() => expect(span()).toEqual([71, 120]));
    expect(pages()[pages().length - 1]).toBe('');
    expect(log().textContent).toContain('پیام‌های تازه');
    expect(button(NEWEST)).toBeNull();
    expect(button(LATER)).toBeNull();
    await waitFor(() => expect(sent()).toEqual([{ method: 'POST', url: READ, body: { seq: 120 } }]));
    // The same wish is not carried out twice: the reader stays where they went.
    rerender(view({ goTo: there, talk: 't1' }));
    await new Promise((done) => setTimeout(done, 30));
    expect(span()).toEqual([71, 120]);
    // A new wish for the same message is.
    rerender(view({ goTo: { seq: 10, stamp: 2 }, talk: 't1' }));
    await waitFor(() => expect(span()).toEqual([1, 35]));
  });

  it('shows what the reader sends at the end of the conversation, not in the middle of the older part', async () => {
    const { sent } = await open({ messages: many(120), lastReadSeq: 120 }, { goTo: there });
    fireEvent.change(screen.getByRole('textbox', { name: 'پیام شما' }), { target: { value: 'رسید' } });
    fireEvent.click(screen.getByRole('button', { name: 'فرستادن' }));
    await waitFor(() => expect(span()).toEqual([72, 121]));
    expect(row(121)?.textContent).toContain('رسید');
    expect(sent()[0]).toMatchObject({ method: 'POST', url: `/api/conversations/${CV}/messages` });
    expect(button(NEWEST)).toBeNull();
    expect(button(LATER)).toBeNull();
  });

  it('leaves the reader at their own message after sending, with the mark of what they had not read above it', async () => {
    await open({ messages: many(120), lastReadSeq: 100 }, { goTo: there });
    // The log as a real screen would have it: taller than its window.
    const el = log();
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 });
    el.scrollTop = 0;
    fireEvent.change(screen.getByRole('textbox', { name: 'پیام شما' }), { target: { value: 'رسید' } });
    fireEvent.click(screen.getByRole('button', { name: 'فرستادن' }));
    await waitFor(() => expect(span()).toEqual([72, 121]));
    expect(log().textContent).toContain('پیام‌های تازه');
    expect(log().scrollTop).toBe(1000);
  });

  it('does not put what was sent under the older part when the newest messages do not come', async () => {
    const { sent } = await open(
      { messages: many(120), lastReadSeq: 120, refuse: { [`GET /api/conversations/${CV}/messages`]: { status: 500, error: 'سرور پاسخ نداد.' } } },
      { goTo: there }
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'پیام شما' }), { target: { value: 'رسید' } });
    fireEvent.click(screen.getByRole('button', { name: 'فرستادن' }));
    expect((await screen.findByRole('alert')).textContent).toContain('سرور پاسخ نداد.');
    expect(sent()[0]).toMatchObject({ method: 'POST', url: `/api/conversations/${CV}/messages` });
    expect(span()).toEqual([1, 35]);
    // Asking again brings the end, with what was sent.
    fireEvent.click(screen.getByRole('button', { name: 'تلاش دوباره' }));
    await waitFor(() => expect(span()).toEqual([72, 121]));
    expect(row(121)?.textContent).toContain('رسید');
  });
});
