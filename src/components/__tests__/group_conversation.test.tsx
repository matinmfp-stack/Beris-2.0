// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationMessage } from '../../types/conversations.ts';
import { GroupConversation } from '../spaces/GroupConversation.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;
const CV = 'cv_sp1';
const PEOPLE = [{ userId: 'me', name: 'من' }, { userId: 'u2', name: 'سارا' }, { userId: 'u3', name: 'نیما' }];

const message = (seq: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${seq}`, seq, kind: 'text', authorUserId: 'u2', authorName: 'سارا', body: `پیام ${seq}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: false,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const own = (seq: number, over: Partial<ConversationMessage> = {}) => message(seq, { authorUserId: 'me', authorName: 'من', mine: true, ...over });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Talk {
  messages: ConversationMessage[];
  lastReadSeq: number;
  mayPost: boolean;
  /** How many messages one page holds. */
  page: number;
  /** Answers given instead of the usual one, once each: `METHOD url` to what is refused. */
  refuse: Record<string, { status: number; error: string }>;
}

/** A small stand-in for the server's conversation routes. */
function serverWith(start: Partial<Talk> = {}) {
  const talk: Talk = { messages: [], lastReadSeq: 0, mayPost: true, page: 50, refuse: {}, ...start };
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
      const query = new URLSearchParams(url.split('?')[1] ?? '');
      const before = query.get('before');
      const pool = before ? talk.messages.filter((m) => m.seq < Number(before)) : talk.messages;
      const messages = pool.slice(-talk.page);
      return Promise.resolve(json({ conversationId: CV, messages, lastSeq, lastReadSeq: talk.lastReadSeq, hasEarlier: messages.length > 0 && messages[0].seq > 1, mayPost: talk.mayPost }));
    }
    if (method === 'POST' && url === `/api/conversations/${CV}/messages`) {
      const again = talk.messages.find((m) => m.mine && (m as ConversationMessage & { key?: unknown }).key === body?.clientKey);
      if (again) return Promise.resolve(json({ message: again }, 201));
      const made = { ...own(lastSeq + 1, { body: String(body?.body), replyToSeq: (body?.replyToSeq as number) ?? null, mentionUserIds: (body?.mentionUserIds as string[]) ?? [] }), key: body?.clientKey };
      talk.messages.push(made);
      return Promise.resolve(json({ message: made }, 201));
    }
    if (method === 'GET' && url === `/api/conversations/${CV}/pins`) return Promise.resolve(json({ pins: [] }));
    if (method === 'POST' && url === `/api/conversations/${CV}/read`) {
      talk.lastReadSeq = Math.max(talk.lastReadSeq, Number(body?.seq));
      return Promise.resolve(json({ lastReadSeq: talk.lastReadSeq }));
    }
    const [, id, rest] = /^\/api\/conversations\/messages\/([^/]+)(.*)$/.exec(url) ?? [];
    const found = talk.messages.find((m) => m.id === id);
    if (!found) return Promise.resolve(json({ error: 'پیام پیدا نشد.' }, 404));
    if (method === 'GET' && rest === '/revisions') return Promise.resolve(json({ revisions: [{ body: 'متن پیشین', replacedAtIso: '2026-12-22T08:30:00.000Z' }] }));
    if (method === 'PATCH') Object.assign(found, { body: String(body?.body), edited: true });
    if (method === 'DELETE') Object.assign(found, { body: '', removed: true, edited: false });
    return Promise.resolve(json({ message: found }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { talk, calls, sent: () => calls.filter((c) => c.method !== 'GET') };
}

async function open(start: Partial<Talk> = {}, props: Partial<Parameters<typeof GroupConversation>[0]> = {}) {
  const server = serverWith(start);
  const onRead = vi.fn();
  const view = render(<GroupConversation token="tok" conversationId={CV} myUserId="me" people={PEOPLE} talk="t0" onRead={onRead} {...props} />);
  await waitFor(() => expect(screen.getByRole('log', { name: 'گفت‌وگوی گروه' }).getAttribute('aria-busy')).toBe('false'));
  return { ...server, onRead, ...view };
}
const log = () => screen.getByRole('log', { name: 'گفت‌وگوی گروه' });
const box = () => screen.getByRole('textbox', { name: 'پیام شما' }) as HTMLTextAreaElement;
const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
const send = () => fireEvent.click(screen.getByRole('button', { name: 'فرستادن' }));
const row = (seq: number) => log().querySelector(`[data-seq="${seq}"]`) as HTMLElement;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('reading a group conversation', () => {
  it('shows what was said in order, with the day, the writer and the hour', async () => {
    await open({ messages: [message(1), message(2), own(3, { body: 'باشد' })], lastReadSeq: 3 });
    expect(within(log()).getAllByRole('article').map((a) => a.getAttribute('data-seq'))).toEqual(['1', '2', '3']);
    expect(row(1).textContent).toContain('سارا');
    expect(row(1).textContent).toContain('پیام 1');
    expect(row(1).textContent).toContain('۱۱:۳۰');
    // The same writer right after: the name is not said again.
    expect(row(2).textContent).not.toContain('سارا');
    expect(row(3).getAttribute('aria-label')).toContain('شما');
    expect(log().textContent).toMatch(/دی ۱۴۰۵|امروز|دیروز/);
    expect(log().textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('says in plain words what happened to the group itself', async () => {
    await open({
      messages: [
        message(1, { kind: 'event', authorUserId: 'u3', authorName: 'نیما', body: '', event: { type: 'added', userId: 'u2', userName: 'سارا', byUserId: 'u3', byName: 'نیما' } }),
        message(2),
      ],
      lastReadSeq: 2,
    });
    expect(within(log()).getByText('نیما، سارا را به گروه افزود')).toBeTruthy();
    expect(within(log()).getAllByRole('article')).toHaveLength(1);
  });

  it('measures a bubble against the whole width of the conversation, so a short message is not folded on a phone', async () => {
    // The limit of a bubble is a share of its row. A row only as wide as its bubble makes that share of
    // the message itself, and every short message folds into two lines where nothing stands beside it.
    await open({ messages: [message(1, { body: 'بگو.' }), own(2, { body: 'باشد.' })] });
    for (const seq of [1, 2]) {
      const line = row(seq).querySelector('.rounded-\\[18px\\]')?.parentElement as HTMLElement;
      expect(line.className.split(' ')).toContain('w-full');
      expect(line.className.split(' ')).not.toContain('max-w-full');
    }
  });

  it('says so when nothing has been said yet', async () => {
    await open();
    expect(within(log()).getByText('هنوز چیزی در این گروه گفته نشده است.')).toBeTruthy();
  });

  it('marks what is new, and tells the server the person has seen it', async () => {
    const { sent, onRead } = await open({ messages: [message(1), message(2), message(3)], lastReadSeq: 1 });
    const mark = within(log()).getByText('پیام‌های تازه');
    expect(mark.compareDocumentPosition(row(2)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mark.compareDocumentPosition(row(1)) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    await waitFor(() => expect(sent()).toEqual([{ method: 'POST', url: `/api/conversations/${CV}/read`, body: { seq: 3 } }]));
    await waitFor(() => expect(onRead).toHaveBeenCalled());
  });

  it('asks the server nothing when there is nothing new', async () => {
    const { sent } = await open({ messages: [message(1)], lastReadSeq: 1 });
    expect(sent()).toEqual([]);
    expect(within(log()).queryByText('پیام‌های تازه')).toBeNull();
  });

  it('loads what was said when the person\'s mark moves', async () => {
    const { talk, rerender } = await open({ messages: [message(1)], lastReadSeq: 1 });
    talk.messages.push(message(2, { body: 'تازه رسید' }));
    rerender(<GroupConversation token="tok" conversationId={CV} myUserId="me" people={PEOPLE} talk="t1" />);
    expect(await within(log()).findByText('تازه رسید')).toBeTruthy();
  });

  it('does not call a message read in a window nobody is looking at, until they come back to it', async () => {
    let state = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    try {
      const { sent } = await open({ messages: [message(1), message(2)], lastReadSeq: 0 });
      expect(within(log()).getByText('پیام 2')).toBeTruthy();
      expect(sent()).toEqual([]);
      state = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() => expect(sent()).toEqual([{ method: 'POST', url: `/api/conversations/${CV}/read`, body: { seq: 2 } }]));
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  describe('while the reader has gone up to older messages', () => {
    /** The log as a real screen would have it: taller than its window, and the reader at its top. */
    const goneUp = () => {
      const el = log();
      Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1000 });
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 });
      el.scrollTop = 0;
      return el;
    };
    const moved = (mark: string) => <GroupConversation token="tok" conversationId={CV} myUserId="me" people={PEOPLE} talk={mark} />;

    it('does not call what arrives below read, and offers a way down to it', async () => {
      const { talk, rerender, sent } = await open({ messages: [message(1), message(2)], lastReadSeq: 2 });
      const el = goneUp();
      talk.messages.push(message(3), message(4));
      rerender(moved('t1'));
      const down = await screen.findByRole('button', { name: '۲ پیام تازه' });
      expect(sent()).toEqual([]);
      expect(el.scrollTop).toBe(0);

      fireEvent.click(down);
      await waitFor(() => expect(sent()).toEqual([{ method: 'POST', url: `/api/conversations/${CV}/read`, body: { seq: 4 } }]));
      expect(el.scrollTop).toBe(1000);
      expect(screen.queryByRole('button', { name: /پیام تازه$/ })).toBeNull();
    });

    it('keeps counting while more arrives, and counts only what others wrote', async () => {
      const { talk, rerender } = await open({ messages: [message(1), message(2)], lastReadSeq: 2 });
      goneUp();
      talk.messages.push(message(3));
      rerender(moved('t1'));
      expect(await screen.findByRole('button', { name: '۱ پیام تازه' })).toBeTruthy();
      talk.messages.push(own(4), message(5));
      rerender(moved('t2'));
      expect(await screen.findByRole('button', { name: '۲ پیام تازه' })).toBeTruthy();
    });

    it('calls them read once the reader comes down to them by hand', async () => {
      const { talk, rerender, sent } = await open({ messages: [message(1), message(2)], lastReadSeq: 2 });
      const el = goneUp();
      talk.messages.push(message(3));
      rerender(moved('t1'));
      await screen.findByRole('button', { name: '۱ پیام تازه' });
      el.scrollTop = 700;
      fireEvent.scroll(el);
      await waitFor(() => expect(sent()).toEqual([{ method: 'POST', url: `/api/conversations/${CV}/read`, body: { seq: 3 } }]));
      expect(screen.queryByRole('button', { name: /پیام تازه$/ })).toBeNull();
    });
  });

  it('shows the newest page alone when too much was said to join it to what is on screen', async () => {
    const { talk, rerender } = await open({ messages: [message(1), message(2)], lastReadSeq: 2, page: 2 });
    talk.messages.push(message(3), message(4), message(5), message(6));
    rerender(<GroupConversation token="tok" conversationId={CV} myUserId="me" people={PEOPLE} talk="t1" />);
    await waitFor(() => expect(within(log()).getAllByRole('article').map((a) => a.getAttribute('data-seq'))).toEqual(['5', '6']));
    // What is between is still one press away.
    expect(screen.getByRole('button', { name: 'پیام‌های پیش‌تر' })).toBeTruthy();
  });

  it('brings earlier messages when asked, above the ones on screen', async () => {
    const { calls } = await open({ messages: [1, 2, 3, 4, 5].map((n) => message(n)), lastReadSeq: 5, page: 2 });
    expect(within(log()).getAllByRole('article').map((a) => a.getAttribute('data-seq'))).toEqual(['4', '5']);
    fireEvent.click(screen.getByRole('button', { name: 'پیام‌های پیش‌تر' }));
    await waitFor(() => expect(within(log()).getAllByRole('article').map((a) => a.getAttribute('data-seq'))).toEqual(['2', '3', '4', '5']));
    expect(calls.some((c) => c.url === `/api/conversations/${CV}/messages?before=4`)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'پیام‌های پیش‌تر' }));
    await waitFor(() => expect(within(log()).getAllByRole('article')).toHaveLength(5));
    expect(screen.queryByRole('button', { name: 'پیام‌های پیش‌تر' })).toBeNull();
  });

  it('says why when the conversation cannot be loaded, and tries again on request', async () => {
    const server = serverWith({ messages: [message(1)], lastReadSeq: 1, refuse: { [`GET /api/conversations/${CV}/messages`]: { status: 500, error: 'کار انجام نشد. دوباره تلاش کن.' } } });
    render(<GroupConversation token="tok" conversationId={CV} myUserId="me" people={PEOPLE} talk="t0" />);
    expect((await screen.findByRole('alert')).textContent).toContain('کار انجام نشد');
    fireEvent.click(screen.getByRole('button', { name: 'تلاش دوباره' }));
    expect(await within(log()).findByText('پیام 1')).toBeTruthy();
    // The messages were asked for twice; the pins, asked beside them, are another door.
    expect(server.calls.filter((c) => c.method === 'GET' && c.url.endsWith('/messages'))).toHaveLength(2);
  });
});

describe('writing in a group conversation', () => {
  it('sends what is typed, shows it, and empties the box', async () => {
    const { sent } = await open({ messages: [message(1)], lastReadSeq: 1 });
    expect((screen.getByRole('button', { name: 'فرستادن' }) as HTMLButtonElement).disabled).toBe(true);
    write('  فردا می‌آیم  ');
    send();
    expect(await within(log()).findByText('فردا می‌آیم')).toBeTruthy();
    expect(box().value).toBe('');
    const post = sent().find((c) => c.url.endsWith('/messages'))!;
    expect(post.body).toMatchObject({ body: 'فردا می‌آیم' });
    expect(typeof post.body?.clientKey).toBe('string');
    expect(post.body?.replyToSeq).toBeUndefined();
  });

  it('sends with Enter, and breaks the line with Shift and Enter', async () => {
    const { sent } = await open();
    write('سلام');
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
    expect(sent()).toEqual([]);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(await within(log()).findByText('سلام')).toBeTruthy();
  });

  it('keeps the text when sending fails, and sends the same message again without making a second one', async () => {
    const { sent, talk } = await open({ refuse: { [`POST /api/conversations/${CV}/messages`]: { status: 500, error: 'کار انجام نشد. دوباره تلاش کن.' } } });
    write('مهم است');
    send();
    expect((await screen.findByRole('alert')).textContent).toContain('کار انجام نشد');
    expect(box().value).toBe('مهم است');
    send();
    expect(await within(log()).findByText('مهم است')).toBeTruthy();
    const posts = sent().filter((c) => c.url.endsWith('/messages'));
    expect(posts).toHaveLength(2);
    expect(posts[1].body?.clientKey).toBe(posts[0].body?.clientKey);
    expect(talk.messages).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('brings what others wrote meanwhile when my message is not the next one', async () => {
    const { talk } = await open({ messages: [message(1)], lastReadSeq: 1 });
    talk.messages.push(message(2, { body: 'در این میان' }));
    write('پاسخ من');
    send();
    expect(await within(log()).findByText('در این میان')).toBeTruthy();
    expect(within(log()).getAllByRole('article').map((a) => a.getAttribute('data-seq'))).toEqual(['1', '2', '3']);
  });

  it('makes a new line with Enter on a phone, where the round button sends', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const { sent } = await open();
    write('سلام');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(sent()).toEqual([]);
    send();
    expect(await within(log()).findByText('سلام')).toBeTruthy();
  });

  it('says how much room is left only near the end of it', async () => {
    await open();
    write('ا'.repeat(3000));
    expect(screen.queryByText(/نویسهٔ دیگر جا دارد/)).toBeNull();
    write('ا'.repeat(3900));
    expect(screen.getByText('۱۰۰ نویسهٔ دیگر جا دارد')).toBeTruthy();
  });

  it('answers a message and shows which one is answered', async () => {
    const { sent } = await open({ messages: [message(1, { body: 'کی می‌رسد؟' })], lastReadSeq: 1 });
    fireEvent.click(within(row(1)).getByRole('button', { name: 'پاسخ' }));
    expect(screen.getByRole('status', { name: 'پاسخ به پیام' }).textContent).toContain('سارا');
    write('فردا');
    send();
    await waitFor(() => expect(row(2)).toBeTruthy());
    expect(sent().find((c) => c.url.endsWith('/messages'))?.body).toMatchObject({ body: 'فردا', replyToSeq: 1 });
    expect(row(2).textContent).toContain('کی می‌رسد؟');
    expect(screen.queryByRole('status', { name: 'پاسخ به پیام' })).toBeNull();
  });

  it('gives up an answer with its own button, or with Escape', async () => {
    const { sent } = await open({ messages: [message(1)], lastReadSeq: 1 });
    fireEvent.click(within(row(1)).getByRole('button', { name: 'پاسخ' }));
    fireEvent.click(screen.getByRole('button', { name: 'انصراف از پاسخ' }));
    expect(screen.queryByRole('status', { name: 'پاسخ به پیام' })).toBeNull();
    fireEvent.click(within(row(1)).getByRole('button', { name: 'پاسخ' }));
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByRole('status', { name: 'پاسخ به پیام' })).toBeNull();
    write('بی‌پاسخ');
    send();
    await waitFor(() => expect(sent().find((c) => c.url.endsWith('/messages'))).toBeTruthy());
    expect(sent().find((c) => c.url.endsWith('/messages'))?.body?.replyToSeq).toBeUndefined();
  });

  it('opens the list of names when a lone @ is typed, and does not double it', async () => {
    await open();
    write('ببین @');
    fireEvent.click(within(screen.getByRole('listbox', { name: 'همکاران گروه' })).getByRole('option', { name: 'نیما' }));
    expect(box().value).toBe('ببین @نیما ');
    expect(screen.queryByRole('listbox', { name: 'همکاران گروه' })).toBeNull();
  });

  it('names a colleague of the group, and only while the name is in the text', async () => {
    const { sent } = await open();
    fireEvent.click(screen.getByRole('button', { name: 'نام بردن از همکار' }));
    const names = within(screen.getByRole('listbox', { name: 'همکاران گروه' })).getAllByRole('option').map((o) => o.textContent);
    expect(names).toEqual(['سارا', 'نیما']);
    fireEvent.click(screen.getByRole('option', { name: 'سارا' }));
    expect(box().value).toBe('@سارا ');
    write('@سارا این را ببین');
    send();
    await waitFor(() => expect(sent().find((c) => c.url.endsWith('/messages'))?.body).toMatchObject({ mentionUserIds: ['u2'] }));

    fireEvent.click(screen.getByRole('button', { name: 'نام بردن از همکار' }));
    fireEvent.click(screen.getByRole('option', { name: 'نیما' }));
    write('بی‌نام');
    send();
    await waitFor(() => expect(sent().filter((c) => c.url.endsWith('/messages'))).toHaveLength(2));
    expect(sent().filter((c) => c.url.endsWith('/messages'))[1].body?.mentionUserIds).toBeUndefined();
  });

  it('shows a message that names the person apart from the others', async () => {
    await open({ messages: [message(1, { mentionUserIds: ['me'] }), message(2)], lastReadSeq: 2 });
    expect(within(row(1)).getByText('از شما نام برده شد')).toBeTruthy();
    expect(within(row(2)).queryByText('از شما نام برده شد')).toBeNull();
  });

  it('offers no box to somebody who only reads, and says why', async () => {
    await open({ messages: [message(1)], lastReadSeq: 1, mayPost: false }, { readOnlyWhy: 'شما دنبال‌کنندهٔ این گروه هستید و فقط می‌خوانید.' });
    expect(screen.queryByRole('textbox', { name: 'پیام شما' })).toBeNull();
    expect(screen.getByText('شما دنبال‌کنندهٔ این گروه هستید و فقط می‌خوانید.')).toBeTruthy();
    expect(within(row(1)).queryByRole('button', { name: 'پاسخ' })).toBeNull();
  });
});

describe('changing and taking back', () => {
  it('lets the writer change their own message, and nobody else\'s', async () => {
    const { sent } = await open({ messages: [message(1), own(2, { body: 'بار پنجشنبه می‌رسد' })], lastReadSeq: 2 });
    expect(within(row(1)).queryByRole('button', { name: 'تغییر' })).toBeNull();
    expect(within(row(1)).queryByRole('button', { name: 'برداشتن پیام' })).toBeNull();

    fireEvent.click(within(row(2)).getByRole('button', { name: 'تغییر' }));
    expect(box().value).toBe('بار پنجشنبه می‌رسد');
    expect(screen.getByRole('status', { name: 'تغییر پیام' })).toBeTruthy();
    write('بار شنبه می‌رسد');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت تغییر' }));
    expect(await within(row(2)).findByText('بار شنبه می‌رسد')).toBeTruthy();
    expect(sent()).toEqual([{ method: 'PATCH', url: '/api/conversations/messages/m2', body: { body: 'بار شنبه می‌رسد' } }]);
    expect(box().value).toBe('');
    expect(screen.queryByRole('status', { name: 'تغییر پیام' })).toBeNull();
  });

  it('leaves the message as it was when the change is given up', async () => {
    const { sent } = await open({ messages: [own(1, { body: 'همین' })], lastReadSeq: 1 });
    fireEvent.click(within(row(1)).getByRole('button', { name: 'تغییر' }));
    write('چیز دیگر');
    fireEvent.click(screen.getByRole('button', { name: 'انصراف از تغییر' }));
    expect(box().value).toBe('');
    expect(sent()).toEqual([]);
    expect(row(1).textContent).toContain('همین');
  });

  it('gives back what was being typed before the change began, also with Escape', async () => {
    const { sent } = await open({ messages: [own(1, { body: 'همین' })], lastReadSeq: 1 });
    write('نیمه‌کاره');
    fireEvent.click(within(row(1)).getByRole('button', { name: 'تغییر' }));
    expect(box().value).toBe('همین');
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByRole('status', { name: 'تغییر پیام' })).toBeNull();
    expect(box().value).toBe('نیمه‌کاره');
    expect(sent()).toEqual([]);
  });

  it('asks the server nothing when the text was not changed', async () => {
    const { sent } = await open({ messages: [own(1, { body: 'همین' })], lastReadSeq: 1 });
    fireEvent.click(within(row(1)).getByRole('button', { name: 'تغییر' }));
    write(' همین ');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت تغییر' }));
    await waitFor(() => expect(screen.queryByRole('status', { name: 'تغییر پیام' })).toBeNull());
    expect(sent()).toEqual([]);
  });

  it('shows what a changed message said before', async () => {
    await open({ messages: [message(1, { edited: true })], lastReadSeq: 1 });
    const more = within(row(1)).getByRole('button', { name: 'تغییر کرده؛ دیدن متن پیشین' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(await within(row(1)).findByText('متن پیشین')).toBeTruthy();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(more);
    expect(within(row(1)).queryByText('متن پیشین')).toBeNull();
  });

  it('takes a message back after asking, and leaves its place', async () => {
    const { sent } = await open({ messages: [own(1, { body: 'اشتباه فرستادم' })], lastReadSeq: 1 });
    fireEvent.click(within(row(1)).getByRole('button', { name: 'برداشتن پیام' }));
    expect(sent()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'بله، برداشته شود' }));
    expect(await within(row(1)).findByText('این پیام برداشته شد')).toBeTruthy();
    expect(row(1).textContent).not.toContain('اشتباه فرستادم');
    expect(sent()).toEqual([{ method: 'DELETE', url: '/api/conversations/messages/m1', body: undefined }]);
    expect(within(row(1)).queryByRole('button', { name: 'تغییر' })).toBeNull();
  });

  it('says why when a change is refused, and keeps what was typed', async () => {
    await open({ messages: [own(1, { body: 'همین' })], lastReadSeq: 1, refuse: { 'PATCH /api/conversations/messages/m1': { status: 409, error: 'این گروه بسته شده است و چیز تازه‌ای در آن نوشته نمی‌شود.' } } });
    fireEvent.click(within(row(1)).getByRole('button', { name: 'تغییر' }));
    write('دیگر');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت تغییر' }));
    expect((await screen.findByRole('alert')).textContent).toContain('این گروه بسته شده است');
    expect(box().value).toBe('دیگر');
  });
});
