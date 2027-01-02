// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TalkContext, type TalkSession } from '../../contexts/TalkContext.tsx';
import type { ConversationMessage, ConversationSummary, RecordTalkInfo } from '../../types/conversations.ts';
import type { Space, SpaceSetup } from '../../types/spaces.ts';
import { GroupsDesk } from '../spaces/GroupsDesk.tsx';
import { RecordTalkButton, RecordTalkInline } from '../spaces/RecordTalks.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const message = (seq: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${seq}`, seq, kind: 'text', authorUserId: 'u2', authorName: 'رضا', body: `پیام ${seq}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: false,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const followed = (type: 'party' | 'invoice' | 'product' | 'task', id: string, label: string, what: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: `rc_${type}_${id}`, kind: 'record', spaceId: null, people: [], record: { type, id, label, what }, lastSeq: 0, lastReadSeq: 0, unread: 0, mentions: 0,
  lastMessageAtIso: null, mayPost: true, ...over,
});
const INFO: RecordTalkInfo = {
  conversationId: 'rc_party_p1', label: 'فروشگاه امید', what: 'مشتری', lastSeq: 0, unread: 0, mentions: 0,
  people: [{ userId: 'me', name: 'من', active: true }, { userId: 'u2', name: 'رضا', active: true }, { userId: 'u3', name: 'سارا', active: true }],
};
const GROUP: Space = {
  id: 'sp1', name: 'فروش پاییز', kind: 'project', purpose: '', archivedAtIso: null, createdByUserId: 'me',
  members: [{ userId: 'me', name: 'من', role: 'manager', active: true }, { userId: 'u2', name: 'رضا', role: 'member', active: true }],
  my: { role: 'manager', mayRead: true, mayPost: true, mayManage: true },
};
const SETUP: SpaceSetup = {
  colleagues: [{ userId: 'me', name: 'من', role: 'owner' }, { userId: 'u2', name: 'رضا', role: 'salesperson' }],
  kinds: ['project', 'temporary'], places: [], suggestions: [],
};

interface World {
  info?: Record<string, RecordTalkInfo>;
  list?: ConversationSummary[];
  messages?: Record<string, ConversationMessage[]>;
  /** Answers given instead of the usual one, once each: `METHOD url` to what is refused. */
  refuse?: Record<string, { status: number; error: string }>;
}

/** A small stand-in for the server: the door of a record's conversation and the ordinary conversation doors. */
function serverWith(world: World = {}) {
  const info = world.info ?? { 'party/p1': INFO };
  const list = world.list ?? [];
  const messages = world.messages ?? {};
  const refuse = { ...(world.refuse ?? {}) };
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const fetchMock = vi.fn().mockImplementation((url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ method, url, body });
    const no = refuse[`${method} ${url}`];
    if (no) {
      delete refuse[`${method} ${url}`];
      return Promise.resolve(json({ error: no.error }, no.status));
    }
    if (method === 'GET' && url === '/api/spaces') return Promise.resolve(json({ spaces: [GROUP] }));
    if (method === 'GET' && url === '/api/spaces/setup') return Promise.resolve(json(SETUP));
    if (method === 'GET' && url === '/api/conversations') {
      const group: ConversationSummary = { ...followed('party', 'x', '', ''), id: 'cv_sp1', kind: 'space', spaceId: 'sp1', record: undefined };
      return Promise.resolve(json({ conversations: [group, ...list] }));
    }
    const door = /^\/api\/conversations\/record\/([^/]+)\/([^/]+)$/.exec(url);
    if (method === 'GET' && door) {
      const found = info[`${door[1]}/${door[2]}`];
      return Promise.resolve(found ? json(found) : json({ error: 'گفت‌وگو پیدا نشد.' }, 404));
    }
    const talk = /^\/api\/conversations\/((?:cv|rc)_[^/]+)\/(messages|read)$/.exec(url.split('?')[0]);
    if (talk) {
      const id = talk[1];
      const said = (messages[id] ??= []);
      const mine = list.find((c) => c.id === id);
      if (talk[2] === 'read') {
        if (mine) Object.assign(mine, { unread: 0, mentions: 0, lastReadSeq: said.length });
        return Promise.resolve(json({ lastReadSeq: said.length }));
      }
      if (method === 'POST') {
        const made = message(said.length + 1, { authorUserId: 'me', authorName: 'من', body: String(body?.body), mine: true, mentionUserIds: (body?.mentionUserIds as string[]) ?? [] });
        said.push(made);
        return Promise.resolve(json({ message: made }, 201));
      }
      return Promise.resolve(json({ conversationId: id, messages: said, lastSeq: said.length, lastReadSeq: mine ? mine.lastReadSeq : said.length, hasEarlier: false, mayPost: true }));
    }
    return Promise.resolve(json({ error: 'پیدا نشد.' }, 404));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, list, asked: (url: string) => calls.filter((c) => c.url === url).length };
}

const screenIs = (wide: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));

const session = (list: ConversationSummary[] = []): TalkSession => ({ token: 'tok', myUserId: 'me', talk: 't0', list });
function button(world: World = {}, with_: TalkSession | null = session(world.list)) {
  screenIs(true);
  const server = serverWith(world);
  render(
    <TalkContext.Provider value={with_}>
      <RecordTalkButton type="party" id="p1" label="فروشگاه امید" />
    </TalkContext.Provider>
  );
  return server;
}
const theButton = () => screen.getByRole('button', { name: /^گفت‌وگو/ });
const sheet = () => screen.getByRole('dialog', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' });
const log = () => within(sheet()).getByRole('log', { name: 'گفت‌وگوی این مشتری' });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the conversation button on a record', () => {
  it('is not there when nobody is signed in to talk', () => {
    button({}, null);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says «گفت‌وگو» and asks the server nothing until it is pressed', () => {
    const server = button();
    expect(theButton().textContent).toBe('گفت‌وگو');
    expect(screen.queryByRole('img')).toBeNull();
    expect(server.calls).toEqual([]);
  });

  it('shows what is new about this record, and not what is new about another', () => {
    button({ list: [followed('party', 'p1', 'فروشگاه امید', 'مشتری', { unread: 3, mentions: 1 }), followed('party', 'p2', 'دیگری', 'مشتری', { unread: 7 })] });
    expect(within(theButton()).getByRole('img', { name: '۳ پیام تازه، از شما نام برده‌اند' })).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('opens the conversation of the record, and says who reads it', async () => {
    const server = button({ messages: { rc_party_p1: [message(1, { body: 'مشتری تخفیف خواست.' })] } });
    fireEvent.click(theButton());
    expect(await within(sheet()).findByText('مشتری تخفیف خواست.')).toBeTruthy();
    expect(within(sheet()).getByText('هر همکاری که این مشتری را می‌بیند، این گفت‌وگو را هم می‌خواند.')).toBeTruthy();
    expect(log()).toBeTruthy();
    expect(server.asked('/api/conversations/record/party/p1')).toBe(1);
  });

  it('draws its sheet at the end of the page, outside the card its button is on', async () => {
    button();
    fireEvent.click(theButton());
    const opened = await screen.findByRole('dialog', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' });
    // A card that sticks while the list scrolls would keep a sheet drawn inside it under the bar at the top.
    expect(theButton().parentElement?.contains(opened)).toBe(false);
  });

  it('says so when nobody has written about the record yet', async () => {
    button();
    fireEvent.click(theButton());
    expect(await within(sheet()).findByText('هنوز کسی دربارهٔ این مشتری چیزی ننوشته است.')).toBeTruthy();
  });

  it('writes through the ordinary door of the conversation', async () => {
    const server = button();
    fireEvent.click(theButton());
    const box = (await within(sheet()).findByRole('textbox', { name: 'پیام شما' })) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'قرار شد شنبه تسویه کند.' } });
    fireEvent.click(within(sheet()).getByRole('button', { name: 'فرستادن' }));
    expect(await within(sheet()).findByText('قرار شد شنبه تسویه کند.')).toBeTruthy();
    const sent = server.calls.find((c) => c.method === 'POST' && c.url === '/api/conversations/rc_party_p1/messages');
    expect(sent?.body).toMatchObject({ body: 'قرار شد شنبه تسویه کند.' });
  });

  it('offers for naming the colleagues who see the record, and not the person themselves', async () => {
    button();
    fireEvent.click(theButton());
    await within(sheet()).findByRole('textbox', { name: 'پیام شما' });
    fireEvent.click(within(sheet()).getByRole('button', { name: 'نام بردن از همکار' }));
    const names = within(within(sheet()).getByRole('listbox', { name: 'همکارانی که این مشتری را می‌بینند' })).getAllByRole('option').map((o) => o.textContent);
    expect(names).toEqual(['رضا', 'سارا']);
  });

  it('says plainly when the conversation is not open to this person, with no box to write in', async () => {
    button({ info: {} });
    fireEvent.click(theButton());
    expect((await within(sheet()).findByRole('alert')).textContent).toBe('این گفت‌وگو برای شما باز نیست.');
    expect(within(sheet()).queryByRole('textbox')).toBeNull();
    expect(within(sheet()).queryByRole('button', { name: 'تلاش دوباره' })).toBeNull();
  });

  it('offers to try again when the conversation did not come', async () => {
    const server = button({ refuse: { 'GET /api/conversations/record/party/p1': { status: 500, error: 'کار انجام نشد.' } } });
    fireEvent.click(theButton());
    expect((await within(sheet()).findByRole('alert')).textContent).toBe('گفت‌وگو نیامد.');
    fireEvent.click(within(sheet()).getByRole('button', { name: 'تلاش دوباره' }));
    expect(await within(sheet()).findByRole('textbox', { name: 'پیام شما' })).toBeTruthy();
    expect(server.asked('/api/conversations/record/party/p1')).toBe(2);
  });

  it('closes, and asks again the next time it is opened', async () => {
    const server = button();
    fireEvent.click(theButton());
    await within(sheet()).findByRole('textbox', { name: 'پیام شما' });
    fireEvent.click(within(sheet()).getByRole('button', { name: 'بستن' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(theButton());
    await within(sheet()).findByRole('textbox', { name: 'پیام شما' });
    expect(server.asked('/api/conversations/record/party/p1')).toBe(2);
  });
});

async function desk(world: World, wide = true) {
  screenIs(wide);
  const server = serverWith(world);
  const onNews = vi.fn();
  render(<GroupsDesk token="tok" myUserId="me" stamp={1} onSaved={vi.fn()} talk="t0" onNews={onNews} />);
  await screen.findByRole('button', { name: 'گروه تازه' });
  await waitFor(() => expect(onNews).toHaveBeenCalled());
  return server;
}
const PART = 'گفت‌وگوهای مشتری، فاکتور، کالا و وظیفه';
const partRows = () => within(within(screen.getByRole('region', { name: PART })).getByRole('list')).getAllByRole('listitem');
const TWO = () => [
  followed('party', 'p1', 'فروشگاه امید', 'مشتری', { unread: 2 }),
  followed('invoice', 'i1', 'فاکتور فروش ۱۲، فروشگاه امید', 'فاکتور'),
];

describe('record conversations on the groups page', () => {
  it('are listed in a part of their own, each by the name of the record and the kind of thing', async () => {
    await desk({ list: TWO() });
    const [first, second] = partRows();
    expect(within(first).getByRole('button', { name: 'فروشگاه امید' })).toBeTruthy();
    expect(within(first).getByText('مشتری')).toBeTruthy();
    expect(within(first).getByRole('img', { name: '۲ پیام تازه' })).toBeTruthy();
    expect(within(second).getByRole('button', { name: 'فاکتور فروش ۱۲، فروشگاه امید' })).toBeTruthy();
    expect(within(second).getByText('فاکتور')).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('has no part when the person is told about no record', async () => {
    await desk({});
    expect(screen.queryByRole('region', { name: PART })).toBeNull();
  });

  it('opens beside the list in place of the group, with the people the server names', async () => {
    const server = await desk({ list: TWO(), messages: { rc_party_p1: [message(1, { body: 'مشتری تخفیف خواست.' })] } });
    expect(screen.getByRole('region', { name: 'گروه فروش پاییز' })).toBeTruthy();
    fireEvent.click(within(partRows()[0]).getByRole('button', { name: 'فروشگاه امید' }));
    const pane = await screen.findByRole('region', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' });
    expect(await within(pane).findByText('مشتری تخفیف خواست.')).toBeTruthy();
    expect(within(pane).getByRole('log', { name: 'گفت‌وگوی این مشتری' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'گروه فروش پاییز' })).toBeNull();
    expect(partRows()[0].getAttribute('aria-current')).toBe('true');
    expect(server.asked('/api/conversations/record/party/p1')).toBe(1);
  });

  it('drops its count once the conversation has been read', async () => {
    await desk({ list: TWO(), messages: { rc_party_p1: [message(1), message(2)] } });
    fireEvent.click(within(partRows()[0]).getByRole('button', { name: 'فروشگاه امید' }));
    await screen.findByRole('region', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' });
    await waitFor(() => expect(within(partRows()[0]).queryByRole('img')).toBeNull());
  });

  it('is found by the search of the page, with the groups', async () => {
    const many = [...TWO(), followed('product', 'g1', 'روغن موتور', 'کالا'), followed('task', 't1', 'شمارش قفسهٔ سه', 'وظیفه'), followed('party', 'p3', 'آهن‌فروشی رضا', 'تأمین‌کننده')];
    await desk({ list: many });
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجو در گروه‌ها و گفت‌وگوها' }), { target: { value: 'روغن' } });
    await waitFor(() => expect(partRows()).toHaveLength(1));
    expect(within(partRows()[0]).getByRole('button', { name: 'روغن موتور' })).toBeTruthy();
  });

  it('opens in a sheet on a phone', async () => {
    await desk({ list: TWO() }, false);
    fireEvent.click(within(partRows()[0]).getByRole('button', { name: 'فروشگاه امید' }));
    const dialog = await screen.findByRole('dialog', { name: 'فروشگاه امید' });
    expect(within(dialog).getByText('مشتری')).toBeTruthy();
    expect(await within(dialog).findByRole('log', { name: 'گفت‌وگوی این مشتری' })).toBeTruthy();
    expect(partRows()[0].getAttribute('aria-current')).toBeNull();
  });
});

describe('the conversation of a record shown in a side panel', () => {
  const inPlace = (world: World = {}, list: ConversationSummary[] = []) => {
    screenIs(true);
    const server = serverWith({ info: { 'task/t1': { ...INFO, conversationId: 'rc_task_t1', label: 'شمارش قفسهٔ سه', what: 'وظیفه' } }, ...world });
    render(
      <TalkContext.Provider value={session(list)}>
        <RecordTalkInline type="task" id="t1" />
      </TalkContext.Provider>
    );
    return server;
  };

  it('opens in place under its button, not in a sheet over the panel', async () => {
    const server = inPlace({ messages: { rc_task_t1: [message(1, { body: 'قفسهٔ سه را شمردم.' })] } });
    expect(theButton().getAttribute('aria-expanded')).toBe('false');
    expect(server.calls).toEqual([]);
    fireEvent.click(theButton());
    expect(await screen.findByText('قفسهٔ سه را شمردم.')).toBeTruthy();
    expect(screen.getByRole('log', { name: 'گفت‌وگوی این وظیفه' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(theButton().getAttribute('aria-expanded')).toBe('true');
  });

  it('closes again with the same button', async () => {
    inPlace();
    fireEvent.click(theButton());
    await screen.findByRole('textbox', { name: 'پیام شما' });
    fireEvent.click(theButton());
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(theButton().getAttribute('aria-expanded')).toBe('false');
  });

  it('shows what is new about the record on its button', () => {
    inPlace({}, [followed('task', 't1', 'شمارش قفسهٔ سه', 'وظیفه', { unread: 4 })]);
    expect(within(theButton()).getByRole('img', { name: '۴ پیام تازه' })).toBeTruthy();
  });

  it('is not there when nobody is signed in to talk', () => {
    render(<RecordTalkInline type="task" id="t1" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
