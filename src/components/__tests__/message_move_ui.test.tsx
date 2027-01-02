// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationEvent, ConversationMessage, MovedHere, TalkPlace } from '../../types/conversations.ts';
import { GroupConversation } from '../spaces/GroupConversation.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;
const CV = 'cv_sp1';
const PEOPLE = [{ userId: 'me', name: 'من' }, { userId: 'u2', name: 'سارا' }, { userId: 'u3', name: 'نیما' }];
const SHEET = 'بردن پیام به گفت‌وگوی دیگر';
const MOVE = 'بردن به جای دیگر';

const message = (seq: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${seq}`, seq, kind: 'text', authorUserId: 'u2', authorName: 'سارا', body: `پیام ${seq}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: false,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const own = (seq: number, over: Partial<ConversationMessage> = {}) => message(seq, { authorUserId: 'me', authorName: 'من', mine: true, ...over });
const person = (userId: string, name: string) => ({ userId, name, active: true });
const ORDERS: TalkPlace = { conversationId: 'cv_sp2', kind: 'space', spaceId: 'sp2', people: [], name: 'سفارش‌ها' };
const REZA: TalkPlace = { conversationId: 'dm_1', kind: 'direct', spaceId: null, people: [person('me', 'من'), person('u4', 'رضا')], name: 'رضا' };
const SHOP: TalkPlace = {
  conversationId: 'rc_party_p1', kind: 'record', spaceId: null, record: { type: 'party', id: 'p1', label: 'فروشگاه نمونه', what: 'مشتری' }, people: [], name: 'فروشگاه نمونه',
};
/** The line the server leaves where a message was. */
const line = (seq: number, over: Partial<ConversationEvent> = {}, who: Partial<ConversationMessage> = {}): ConversationMessage =>
  message(seq, {
    id: `line${seq}`, kind: 'event', body: '', ...who,
    event: { type: 'moved', userId: who.authorUserId ?? 'u2', userName: who.authorName ?? 'سارا', byUserId: 'u3', byName: 'نیما', movedTo: null, ...over },
  });
const brought = (over: Partial<MovedHere> = {}): MovedHere => ({
  from: { conversationId: 'cv_sp0', kind: 'space', spaceId: 'sp0', people: [], name: 'نمایشگاه پاییز', seq: 4 },
  byUserId: 'u2', byName: 'سارا', movedAtIso: '2026-12-22T08:00:00.000Z', writtenAtIso: '2026-12-21T06:50:00.000Z', ...over,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Talk {
  messages: ConversationMessage[];
  pins: string[];
  lastReadSeq: number;
  mayPost: boolean;
  /** Where the server lets a message go. */
  places: TalkPlace[];
  /** Answers given instead of the usual one, once each: `METHOD url` to what is refused. */
  refuse: Record<string, { status: number; error: string }>;
  /** When set, a move waits here until it is let go. */
  hold?: Promise<void>;
}

/** A small stand-in for the server's conversation routes, with the two doors for moving a message. */
function serverWith(start: Partial<Talk> = {}) {
  const talk: Talk = { messages: [], pins: [], lastReadSeq: 0, mayPost: true, places: [ORDERS, REZA, SHOP], refuse: {}, ...start };
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const fetchMock = vi.fn().mockImplementation(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ method, url, body });
    const no = talk.refuse[`${method} ${url}`];
    if (no) {
      delete talk.refuse[`${method} ${url}`];
      return json({ error: no.error }, no.status);
    }
    const lastSeq = talk.messages.reduce((n, m) => Math.max(n, m.seq), 0);
    if (method === 'GET' && url.startsWith(`/api/conversations/${CV}/messages`)) {
      const query = new URLSearchParams(url.split('?')[1] ?? '');
      const before = Number(query.get('before') ?? Infinity);
      const limit = Number(query.get('limit') ?? 50);
      const part = talk.messages.filter((m) => m.seq < before).slice(-limit);
      return json({ conversationId: CV, messages: part, lastSeq, lastReadSeq: talk.lastReadSeq, hasEarlier: false, mayPost: talk.mayPost });
    }
    if (method === 'GET' && url === `/api/conversations/${CV}/pins`) {
      const pins = talk.pins.flatMap((id) => {
        const found = talk.messages.find((m) => m.id === id && m.kind === 'text');
        return found ? [{ message: found, pinnedByUserId: 'u3', pinnedByName: 'نیما', pinnedAtIso: '2026-12-22T09:00:00.000Z' }] : [];
      });
      return json({ pins });
    }
    if (method === 'POST' && url === `/api/conversations/${CV}/read`) return json({ lastReadSeq: Number(body?.seq) });
    const [, id, what] = /^\/api\/conversations\/messages\/([^/]+)\/(move-places|move)$/.exec(url) ?? [];
    const at = talk.messages.findIndex((m) => m.id === id);
    if (at < 0) return json({ error: 'پیام پیدا نشد.' }, 404);
    if (what === 'move-places' && method === 'GET') return json({ places: talk.places });
    if (what === 'move' && method === 'POST') {
      if (talk.hold) await talk.hold;
      const found = talk.messages[at];
      const to = talk.places.find((p) => p.conversationId === body?.toConversationId);
      if (!to) return json({ error: 'گفت‌وگو پیدا نشد.' }, 404);
      // As the real server does: the message leaves, and a line takes its number.
      talk.messages[at] = line(found.seq, { userId: found.authorUserId, userName: found.authorName, byUserId: 'me', byName: 'من', movedTo: { ...to, seq: 9 } }, {
        authorUserId: found.authorUserId, authorName: found.authorName, createdAtIso: found.createdAtIso,
      });
      return json({ message: { ...found, seq: 9, pinned: false, reactions: [], moved: brought({ byUserId: 'me', byName: 'من' }) } });
    }
    return json({ error: 'پیدا نشد.' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { talk, calls, asked: (method: string, start: string) => calls.filter((c) => c.method === method && c.url.startsWith(start)) };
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
const actions = (seq: number) => inRow(seq).queryAllByRole('button').map((b) => b.textContent);
const sheet = () => screen.findByRole('dialog', { name: SHEET });
const sheetGone = () => waitFor(() => expect(screen.queryByRole('dialog', { name: SHEET })).toBeNull());
const places = (dialog: HTMLElement) => within(within(dialog).getByRole('radiogroup', { name: 'گفت‌وگوی مقصد' })).getAllByRole('radio');
const pick = (dialog: HTMLElement, name: string) => fireEvent.click(within(dialog).getByRole('radio', { name }));
/** Opens the sheet for one message and waits for the places. */
async function sheetFor(seq: number) {
  fireEvent.click(inRow(seq).getByRole('button', { name: MOVE }));
  const dialog = await sheet();
  await waitFor(() => expect(within(dialog).queryByRole('status')).toBeNull());
  return dialog;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('who is offered to move a message', () => {
  it('its writer, on their own messages only', async () => {
    await open({ messages: [own(1), message(2)], lastReadSeq: 2 });
    expect(actions(1)).toContain(MOVE);
    expect(actions(2)).not.toContain(MOVE);
  });

  it('whoever arranges the group, on everybody\'s', async () => {
    await open({ messages: [own(1), message(2)], lastReadSeq: 2 }, { mayMoveOthers: true });
    expect(actions(1)).toContain(MOVE);
    expect(actions(2)).toContain(MOVE);
  });

  it('nobody who only reads, and nobody on a message that was taken back', async () => {
    await open({ messages: [own(1), message(2)], lastReadSeq: 2, mayPost: false }, { mayMoveOthers: true });
    expect(actions(1)).not.toContain(MOVE);
    expect(actions(2)).not.toContain(MOVE);
    cleanup();
    await open({ messages: [own(1, { removed: true, body: '' })], lastReadSeq: 1 });
    expect(actions(1)).not.toContain(MOVE);
  });
});

describe('the sheet for moving a message', () => {
  it('asks the server where this message may go, and lists each place with what it is', async () => {
    const { asked } = await open({ messages: [own(1, { body: 'قیمت تازه را فرستادم' })], lastReadSeq: 1 });
    // Nothing is asked about a message nobody is moving.
    expect(asked('GET', '/api/conversations/messages/')).toHaveLength(0);
    const dialog = await sheetFor(1);
    expect(asked('GET', '/api/conversations/messages/m1/move-places')).toHaveLength(1);
    expect(places(dialog).map((r) => r.getAttribute('aria-label'))).toEqual(['سفارش‌ها، گروه', 'رضا، گفت‌وگو با همکار', 'فروشگاه نمونه، مشتری']);
    expect(places(dialog).every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true);
    // Which message, and what happens to it.
    expect(dialog.textContent).toContain('قیمت تازه را فرستادم');
    expect(dialog.textContent).toContain('خود پیام به آن‌جا می‌رود و این‌جا یک سطر می‌ماند که می‌گوید برده شد.');
    expect(dialog.textContent).not.toMatch(DOT_BESIDE_DIGIT);
    // Nothing is moved until a place is picked.
    expect((within(dialog).getByRole('button', { name: 'بردن پیام' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says of somebody else\'s message that only places its writer reads are listed', async () => {
    await open({ messages: [message(1)], lastReadSeq: 1 }, { mayMoveOthers: true });
    const dialog = await sheetFor(1);
    expect(dialog.textContent).toContain('پیام سارا');
    expect(dialog.textContent).toContain('فقط گفت‌وگوهایی آمده که نویسندهٔ پیام هم می‌خواند.');
    cleanup();
    await open({ messages: [own(1)], lastReadSeq: 1 });
    const mine = await sheetFor(1);
    expect(mine.textContent).toContain('پیام شما');
    expect(mine.textContent).not.toContain('نویسندهٔ پیام هم می‌خواند');
  });

  it('moves the message once a place is picked and confirmed, and leaves the line in its place', async () => {
    const { asked } = await open({ messages: [message(1), own(2, { body: 'بار فردا می‌رسد' }), message(3)], lastReadSeq: 3 });
    const dialog = await sheetFor(2);
    pick(dialog, 'سفارش‌ها، گروه');
    expect(within(dialog).getByRole('radio', { name: 'سفارش‌ها، گروه' }).getAttribute('aria-checked')).toBe('true');
    expect(asked('POST', '/api/conversations/messages/')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'بردن به «سفارش‌ها»' }));
    await sheetGone();
    const sent = asked('POST', '/api/conversations/messages/m2/move');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ toConversationId: 'cv_sp2' });
    // The line is asked from the server by its number; nothing is made up on the screen.
    await waitFor(() => expect(row(2).textContent).toContain('من پیام خود را به «سفارش‌ها» برد'));
    expect(asked('GET', `/api/conversations/${CV}/messages?before=3&limit=1`)).toHaveLength(1);
    expect(log().textContent).not.toContain('بار فردا می‌رسد');
    expect(row(1).textContent).toContain('پیام 1');
    expect(row(3).textContent).toContain('پیام 3');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says it is moving while the server works, and cannot be pressed twice', async () => {
    let letGo = () => {};
    const hold = new Promise<void>((done) => {
      letGo = done;
    });
    const { asked } = await open({ messages: [own(1)], lastReadSeq: 1, hold });
    const dialog = await sheetFor(1);
    pick(dialog, 'رضا، گفت‌وگو با همکار');
    fireEvent.click(within(dialog).getByRole('button', { name: 'بردن به «رضا»' }));
    const busy = await within(dialog).findByRole('button', { name: 'در حال بردن…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(busy);
    letGo();
    await sheetGone();
    expect(asked('POST', '/api/conversations/messages/m1/move')).toHaveLength(1);
  });

  it('says what the server said when it refuses, and stays open with the message where it was', async () => {
    const why = 'نویسندهٔ این پیام آن گفت‌وگو را نمی‌خواند؛ پیامش به آن‌جا برده نمی‌شود.';
    await open(
      { messages: [message(1)], lastReadSeq: 1, refuse: { 'POST /api/conversations/messages/m1/move': { status: 409, error: why } } },
      { mayMoveOthers: true }
    );
    const dialog = await sheetFor(1);
    pick(dialog, 'سفارش‌ها، گروه');
    fireEvent.click(within(dialog).getByRole('button', { name: 'بردن به «سفارش‌ها»' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(why);
    expect(row(1).textContent).toContain('پیام 1');
    // Another place can be tried at once.
    pick(dialog, 'رضا، گفت‌وگو با همکار');
    expect(within(dialog).queryByRole('alert')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'بردن به «رضا»' }));
    await sheetGone();
  });

  it('says so when the places do not come, and asks again', async () => {
    const { asked } = await open({
      messages: [own(1)], lastReadSeq: 1, refuse: { 'GET /api/conversations/messages/m1/move-places': { status: 500, error: 'سرور پاسخ نداد.' } },
    });
    fireEvent.click(inRow(1).getByRole('button', { name: MOVE }));
    const dialog = await sheet();
    expect((await within(dialog).findByRole('alert')).textContent).toContain('سرور پاسخ نداد.');
    expect(within(dialog).queryByRole('radiogroup')).toBeNull();
    // It does not go on saying that the places are coming.
    expect(within(dialog).queryByRole('status')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'تلاش دوباره' }));
    await waitFor(() => expect(places(dialog)).toHaveLength(3));
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(asked('GET', '/api/conversations/messages/m1/move-places')).toHaveLength(2);
  });

  it('says so when there is nowhere to take it', async () => {
    await open({ messages: [own(1), message(2)], lastReadSeq: 2, places: [] }, { mayMoveOthers: true });
    const mine = await sheetFor(1);
    expect(mine.textContent).toContain('گفت‌وگوی دیگری ندارید که در آن بنویسید.');
    expect(within(mine).queryByRole('button', { name: 'بردن پیام' })).toBeNull();
    fireEvent.click(within(mine).getByRole('button', { name: 'بستن' }));
    await sheetGone();
    const theirs = await sheetFor(2);
    expect(theirs.textContent).toContain('گفت‌وگویی نیست که هم شما در آن بنویسید و هم نویسندهٔ پیام آن را بخواند.');
  });

  it('moves nothing when it is closed, and forgets what was picked', async () => {
    const { asked } = await open({ messages: [own(1)], lastReadSeq: 1 });
    const dialog = await sheetFor(1);
    pick(dialog, 'سفارش‌ها، گروه');
    fireEvent.click(within(dialog).getByRole('button', { name: 'بستن' }));
    await sheetGone();
    expect(asked('POST', '/api/conversations/messages/')).toHaveLength(0);
    expect(row(1).textContent).toContain('پیام 1');
    const again = await sheetFor(1);
    expect(places(again).every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(asked('GET', '/api/conversations/messages/m1/move-places')).toHaveLength(2);
  });

  it('offers a box to narrow a long list by name', async () => {
    const many = Array.from({ length: 8 }, (_, n): TalkPlace => ({ conversationId: `cv_g${n}`, kind: 'space', spaceId: `g${n}`, people: [], name: n === 5 ? 'انبار مرکزی' : `گروه ${n}` }));
    await open({ messages: [own(1)], lastReadSeq: 1, places: many });
    const dialog = await sheetFor(1);
    expect(places(dialog)).toHaveLength(8);
    fireEvent.change(within(dialog).getByRole('searchbox', { name: 'نام گفت‌وگو' }), { target: { value: 'انبار' } });
    expect(places(dialog).map((r) => r.getAttribute('aria-label'))).toEqual(['انبار مرکزی، گروه']);
    fireEvent.change(within(dialog).getByRole('searchbox', { name: 'نام گفت‌وگو' }), { target: { value: 'چیزی که نیست' } });
    expect(within(dialog).queryByRole('radio')).toBeNull();
    expect(dialog.textContent).toContain('گفت‌وگویی با این نام پیدا نشد.');
    cleanup();
    // A short list needs no box.
    await open({ messages: [own(1)], lastReadSeq: 1 });
    expect(within(await sheetFor(1)).queryByRole('searchbox')).toBeNull();
  });

  it('asks for the pins again when the moved message was pinned', async () => {
    const { asked } = await open({ messages: [own(1, { pinned: true })], pins: ['m1'], lastReadSeq: 1 });
    await waitFor(() => expect(asked('GET', `/api/conversations/${CV}/pins`)).toHaveLength(1));
    const dialog = await sheetFor(1);
    pick(dialog, 'سفارش‌ها، گروه');
    fireEvent.click(within(dialog).getByRole('button', { name: 'بردن به «سفارش‌ها»' }));
    await sheetGone();
    await waitFor(() => expect(asked('GET', `/api/conversations/${CV}/pins`)).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: /سنجاق‌شده/ })).toBeNull());
  });

  it('takes the message off the screen when the line cannot be brought', async () => {
    await open({
      messages: [message(1), own(2, { body: 'بار فردا می‌رسد' })], lastReadSeq: 2,
      refuse: { [`GET /api/conversations/${CV}/messages?before=3&limit=1`]: { status: 500, error: 'سرور پاسخ نداد.' } },
    });
    const dialog = await sheetFor(2);
    pick(dialog, 'سفارش‌ها، گروه');
    fireEvent.click(within(dialog).getByRole('button', { name: 'بردن به «سفارش‌ها»' }));
    await sheetGone();
    await waitFor(() => expect(log().textContent).not.toContain('بار فردا می‌رسد'));
    expect(row(1).textContent).toContain('پیام 1');
  });

  it('lets go of an answer or a change that was being written to the moved message', async () => {
    await open({ messages: [own(1, { body: 'بار فردا می‌رسد' })], lastReadSeq: 1 });
    fireEvent.click(inRow(1).getByRole('button', { name: 'پاسخ' }));
    expect(screen.getByRole('status', { name: 'پاسخ به پیام' })).toBeTruthy();
    const dialog = await sheetFor(1);
    pick(dialog, 'سفارش‌ها، گروه');
    fireEvent.click(within(dialog).getByRole('button', { name: 'بردن به «سفارش‌ها»' }));
    await sheetGone();
    await waitFor(() => expect(screen.queryByRole('status', { name: 'پاسخ به پیام' })).toBeNull());
  });
});

describe('the line left where a message was', () => {
  it('says who moved whose message, and leads to it when the reader reads that place', async () => {
    const onGoElsewhere = vi.fn();
    await open({ messages: [line(1, { movedTo: { ...ORDERS, seq: 7 } }), message(2)], lastReadSeq: 2 }, { onGoElsewhere });
    expect(row(1).textContent).toContain('نیما پیام سارا را به «سفارش‌ها» برد');
    fireEvent.click(inRow(1).getByRole('button', { name: 'رفتن به پیام' }));
    expect(onGoElsewhere).toHaveBeenCalledTimes(1);
    expect(onGoElsewhere).toHaveBeenCalledWith({ ...ORDERS, seq: 7 });
  });

  it('only says that it was moved when the server named no place', async () => {
    await open({ messages: [line(1), message(2)], lastReadSeq: 2 }, { onGoElsewhere: vi.fn() });
    expect(row(1).textContent).toBe('نیما پیام سارا را به گفت‌وگوی دیگری برد');
    expect(inRow(1).queryByRole('button')).toBeNull();
  });

  it('offers no way out where the page has none', async () => {
    await open({ messages: [line(1, { movedTo: { ...ORDERS, seq: 7 } })], lastReadSeq: 1 });
    expect(row(1).textContent).toContain('نیما پیام سارا را به «سفارش‌ها» برد');
    expect(inRow(1).queryByRole('button')).toBeNull();
  });

  it('goes to the message itself when it came back to this conversation', async () => {
    const onGoElsewhere = vi.fn();
    const here: TalkPlace = { conversationId: CV, kind: 'space', spaceId: 'sp1', people: [], name: 'فروش' };
    await open({ messages: [line(1, { movedTo: { ...here, seq: 3 } }), message(2), message(3, { moved: brought({ from: null }) })], lastReadSeq: 3 }, { onGoElsewhere });
    fireEvent.click(inRow(1).getByRole('button', { name: 'رفتن به پیام' }));
    expect(onGoElsewhere).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(row(3)));
  });

  it('can be gone to like a message', async () => {
    await open({ messages: [line(1), message(2)], lastReadSeq: 2 }, { goTo: { seq: 1, stamp: 1 } });
    await waitFor(() => expect(document.activeElement).toBe(row(1)));
  });

  it('is what an answer to the moved message shows', async () => {
    await open({ messages: [line(1), message(2, { replyToSeq: 1 })], lastReadSeq: 2 });
    expect(row(2).textContent).toContain('پیامی که به گفت‌وگوی دیگری برده شد');
  });
});

describe('a message that was brought here', () => {
  it('says from where and when it was written, and leads back to where it stood', async () => {
    const onGoElsewhere = vi.fn();
    await open({ messages: [message(1, { moved: brought() })], lastReadSeq: 1 }, { onGoElsewhere });
    expect(row(1).textContent).toMatch(/از «نمایشگاه پاییز» آورده شد؛ نوشته‌شده .+ ساعت ۱۰:۲۰/);
    expect(row(1).textContent).not.toMatch(DOT_BESIDE_DIGIT);
    fireEvent.click(inRow(1).getByRole('button', { name: 'رفتن به جای قبلی' }));
    expect(onGoElsewhere).toHaveBeenCalledWith(brought().from);
  });

  it('names no place, and offers no way back, when the server named none', async () => {
    await open({ messages: [message(1, { moved: brought({ from: null, byUserId: 'u3', byName: 'نیما' }) })], lastReadSeq: 1 }, { onGoElsewhere: vi.fn() });
    expect(row(1).textContent).toMatch(/نیما از گفت‌وگوی دیگری آورد؛ نوشته‌شده/);
    expect(inRow(1).queryByRole('button', { name: 'رفتن به جای قبلی' })).toBeNull();
  });

  it('says nothing of the kind on an ordinary message, or on one that was taken back', async () => {
    await open({ messages: [message(1), message(2, { removed: true, body: '', moved: brought() })], lastReadSeq: 2 }, { onGoElsewhere: vi.fn() });
    expect(row(1).textContent).not.toContain('آورده شد');
    expect(row(2).textContent).not.toContain('آورده شد');
  });
});
