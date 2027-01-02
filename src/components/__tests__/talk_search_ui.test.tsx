// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchKey } from '../../lib/messageSearch.ts';
import type { ConversationMessage, ConversationSummary, MessageFile, PlacedMessage } from '../../types/conversations.ts';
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
const SETUP: SpaceSetup = {
  colleagues: [{ userId: 'me', name: 'من', role: 'owner' }, { userId: 'u2', name: 'رضا', role: 'salesperson' }, { userId: 'u3', name: 'سارا', role: 'warehouse' }],
  kinds: ['project'], places: [], suggestions: [],
};
const message = (id: string, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id, seq: 1, kind: 'text', authorUserId: 'u2', authorName: 'رضا', body: `متن ${id}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: false,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const file = (name: string): MessageFile => ({ id: `f_${name}`, name, size: 1200, mime: 'application/pdf', kind: 'file', durationMs: null });
const summary = (id: string, over: Partial<ConversationSummary>): ConversationSummary => ({
  id, kind: 'direct', spaceId: null, people: [], lastSeq: 1, lastReadSeq: 1, unread: 0, mentions: 0, lastMessageAtIso: null, mayPost: true, ...over,
});
const PARTY = { type: 'party' as const, id: 'p1', label: 'فروشگاه امید', what: 'مشتری' };
const OTHER_PARTY = { type: 'party' as const, id: 'p2', label: 'فروشگاه نوید', what: 'مشتری' };
const TWO = [person('me', 'من'), person('u2', 'رضا')];
const WITH_SARA = [person('me', 'من'), person('u3', 'سارا')];
const inGroup = (m: ConversationMessage, spaceId = 'sp1'): PlacedMessage => ({ conversationId: `cv_${spaceId}`, kind: 'space', spaceId, people: [], message: m });
const withReza = (m: ConversationMessage): PlacedMessage => ({ conversationId: 'dm_1', kind: 'direct', spaceId: null, people: TWO, message: m });
const aboutParty = (m: ConversationMessage): PlacedMessage => ({ conversationId: 'rc_party_p1', kind: 'record', spaceId: null, record: PARTY, people: [], message: m });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface World {
  spaces: Space[];
  /** Everything that was said and that this reader may find, newest first. */
  said: PlacedMessage[];
  talks: ConversationSummary[];
  pageSize: number;
  /** How long the answer to a search for these words takes. */
  slow: Record<string, number>;
  refuse: Array<{ status: number; error: string }>;
  /** The request cannot be stopped any more: its answer arrives though nobody waits for it. */
  deaf: boolean;
}
interface Asked {
  q: string;
  in: string | null;
  before: string | null;
}

/** A small stand-in for the server: it finds as the real one does, by the same key, in what the test says was said. */
function serverWith(start: Partial<World> = {}) {
  const world: World = { spaces: [group('sp1', 'فروش پاییز')], said: [], talks: [], pageSize: 20, slow: {}, refuse: [], deaf: false, ...start };
  const searches: Asked[] = [];
  /** Every address that was asked for, in order. */
  const asked: string[] = [];
  /** A conversation's messages, paged as the real server pages them: the newest, before a place, after a place. */
  const page = (conversationId: string, query: string) => {
    const all = world.said.filter((s) => s.conversationId === conversationId).map((s) => s.message).sort((a, b) => a.seq - b.seq);
    const q = new URLSearchParams(query);
    const limit = Number(q.get('limit') ?? 50);
    const messages = q.get('after') ? all.filter((m) => m.seq > Number(q.get('after'))).slice(0, limit) : all.filter((m) => !q.get('before') || m.seq < Number(q.get('before'))).slice(-limit);
    const lastSeq = all.reduce((n, m) => Math.max(n, m.seq), 1);
    return { conversationId, messages, lastSeq, lastReadSeq: lastSeq, hasEarlier: messages.length > 0 && messages[0].seq > 1, mayPost: true };
  };
  vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init: RequestInit = {}) => {
    asked.push(url);
    const answer = (body: unknown, status = 200, afterMs = 0) =>
      new Promise<Response>((resolve, reject) => {
        const go = () => (init.signal?.aborted && !world.deaf ? reject(new DOMException('Aborted', 'AbortError')) : resolve(json(body, status)));
        if (afterMs > 0) setTimeout(go, afterMs);
        else go();
      });
    if (url.startsWith('/api/conversations/search?')) {
      const asked = new URLSearchParams(url.slice(url.indexOf('?') + 1));
      const q = asked.get('q') ?? '';
      searches.push({ q, in: asked.get('in'), before: asked.get('before') });
      const no = world.refuse.shift();
      if (no) return answer({ error: no.error }, no.status);
      const key = searchKey(q);
      const all = world.said.filter(
        (s) => (!asked.get('in') || s.conversationId === asked.get('in')) && searchKey([s.message.body, ...s.message.files.map((f) => f.name)].join(' ')).includes(key)
      );
      const from = asked.get('before') ? Number(asked.get('before')) : 0;
      const hits = all.slice(from, from + world.pageSize);
      return answer({ hits, next: from + world.pageSize < all.length ? String(from + world.pageSize) : null }, 200, world.slow[q] ?? 0);
    }
    if (url === '/api/spaces') return answer({ spaces: world.spaces });
    if (url === '/api/spaces/setup') return answer(SETUP);
    if (url === '/api/conversations') return answer({ conversations: world.talks });
    const about = /^\/api\/conversations\/record\/party\/(p1|p2)$/.exec(url);
    if (about) {
      const party = about[1] === 'p1' ? PARTY : OTHER_PARTY;
      return answer({ conversationId: `rc_party_${party.id}`, label: party.label, what: party.what, lastSeq: 1, unread: 0, mentions: 0, people: TWO });
    }
    if (init.method === 'POST' && url === '/api/conversations/direct') {
      // The conversation these colleagues already have: the one with Reza is dm_1, the one with Sara dm_2.
      const withSara = (JSON.parse(String(init.body)) as { userIds: string[] }).userIds.includes('u3');
      return answer({ conversation: summary(withSara ? 'dm_2' : 'dm_1', { people: withSara ? WITH_SARA : TWO }) });
    }
    const talk = /^\/api\/conversations\/([^/]+)\/(messages|pins|read)(?:\?(.*))?$/.exec(url);
    if (talk) return answer(talk[2] === 'messages' ? page(talk[1], talk[3] ?? '') : talk[2] === 'pins' ? { pins: [] } : { lastReadSeq: 1 });
    return answer({ error: 'پیدا نشد.' }, 404);
  }));
  /** The pages of one conversation that were asked for: '' for the newest, or what was asked after the question mark. */
  const pagesOf = (conversationId: string) => asked.filter((u) => u.startsWith(`/api/conversations/${conversationId}/messages`)).map((u) => u.split('?')[1] ?? '');
  return { world, searches, pagesOf };
}

async function desk(start: Partial<World> = {}, wide = true) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  const server = serverWith(start);
  render(<GroupsDesk token="tok" myUserId="me" stamp={1} onSaved={vi.fn()} talk="t0" />);
  await screen.findByRole('button', { name: 'گروه تازه' });
  return server;
}
const SHEET = 'جست‌وجو در گفت‌وگوها';
const openSheet = async () => {
  fireEvent.click(screen.getByRole('button', { name: SHEET }));
  return screen.findByRole('dialog', { name: SHEET });
};
const box = (sheet: HTMLElement) => within(sheet).getByRole('searchbox', { name: 'واژه‌ای که دنبالش هستید' }) as HTMLInputElement;
const type = (sheet: HTMLElement, text: string) => fireEvent.change(box(sheet), { target: { value: text } });
const list = (sheet: HTMLElement) => within(sheet).getByRole('list', { name: 'پیام‌های پیداشده' });
const items = (sheet: HTMLElement) => within(list(sheet)).getAllByRole('listitem');
const found = async (sheet: HTMLElement, count: number) => waitFor(() => expect(within(sheet).queryAllByRole('listitem')).toHaveLength(count), { timeout: 2500 });
const marked = (item: HTMLElement) => Array.from(item.querySelectorAll('mark')).map((m) => m.textContent);
const sheetGone = () => waitFor(() => expect(screen.queryByRole('dialog', { name: SHEET })).toBeNull());
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const HINT = 'دست‌کم دو حرف بنویسید. متن پیام‌ها و نام فایل‌ها گشته می‌شود.';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('searching what was said, on the groups page', () => {
  it('asks the server nothing until two letters are typed, and says what it looks in', async () => {
    const { searches } = await desk({ said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' }))] });
    expect(searches).toHaveLength(0);
    const sheet = await openSheet();
    expect(sheet.textContent).toContain('فقط در گفت‌وگوهایی می‌گردد که خودتان می‌خوانید.');
    expect(sheet.textContent).toContain(HINT);
    type(sheet, 'غ');
    type(sheet, ' غ \u200c');
    await pause(500);
    expect(searches).toHaveLength(0);
    expect(sheet.textContent).toContain(HINT);
    type(sheet, 'غر');
    await found(sheet, 1);
    expect(searches).toEqual([{ q: 'غر', in: null, before: null }]);
    expect(sheet.textContent).not.toContain(HINT);
  });

  it('waits until the typing stops, and asks once', async () => {
    const { searches } = await desk({ said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' }))] });
    const sheet = await openSheet();
    for (const typed of ['غر', 'غرف', 'غرفه']) {
      type(sheet, typed);
      await pause(80);
    }
    await found(sheet, 1);
    await pause(450);
    expect(searches.map((s) => s.q)).toEqual(['غرفه']);
  });

  it('shows each found message with where it was said, who said it and when, and the found words marked', async () => {
    await desk({
      said: [
        inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' })),
        withReza(message('m2', { body: 'کلید غرفه پیش من است', mine: true, authorUserId: 'me', authorName: 'من' })),
        aboutParty(message('m3', { body: 'برای غرفهٔ امید تخفیف دادیم' })),
      ],
      talks: [summary('dm_1', { people: TWO })],
    });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 3);
    const [first, second, third] = items(sheet);
    expect(first.textContent).toContain('فروش پاییز');
    expect(first.textContent).toContain('گروه');
    expect(first.textContent).toContain('رضا، ');
    expect(first.textContent).toContain('ساعت ۱۱:۳۰');
    expect(first.textContent).toContain('بار غرفه فردا می‌رسد');
    expect(marked(first)).toEqual(['غرفه']);
    expect(second.textContent).toContain('گفت‌وگوی دو نفره');
    expect(second.textContent).toContain('شما، ');
    expect(marked(second)).toEqual(['غرفه']);
    expect(third.textContent).toContain('فروشگاه امید');
    expect(third.textContent).toContain('مشتری');
    expect(marked(third)).toEqual(['غرفه']);
    expect(sheet.textContent).not.toContain('چیزی پیدا نشد.');
    expect(sheet.textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('marks the words as they were written, however they were typed', async () => {
    await desk({ said: [inGroup(message('m1', { body: 'کتاب‌های علی، فاکتور ۱۲۳۴' }))] });
    const sheet = await openSheet();
    type(sheet, 'كتابهاي');
    await found(sheet, 1);
    expect(marked(items(sheet)[0])).toEqual(['کتاب‌های']);
    type(sheet, '1234');
    await waitFor(() => expect(marked(items(sheet)[0])).toEqual(['۱۲۳۴']), { timeout: 2500 });
  });

  it('shows the name of the file when that is where the words are', async () => {
    await desk({
      said: [
        inGroup(message('m1', { body: '', files: [file('عکس.png'), file('نقشهٔ غرفه.pdf')] })),
        inGroup(message('m2', { body: 'این را ببینید', files: [file('فهرست غرفه‌ها.pdf')] })),
        inGroup(message('m3', { body: 'فهرست غرفه را فرستادم', files: [file('غرفه.pdf')] })),
      ],
    });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 3);
    const [onlyFile, withWords, inBoth] = items(sheet);
    expect(onlyFile.textContent).toContain('فایل: نقشهٔ غرفه.pdf');
    expect(onlyFile.textContent).not.toContain('عکس.png');
    expect(marked(onlyFile)).toEqual(['غرفه']);
    expect(withWords.textContent).toContain('این را ببینید');
    expect(withWords.textContent).toContain('فایل: فهرست غرفه‌ها.pdf');
    expect(marked(withWords)).toEqual(['غرفه']);
    // The words stand in the text itself: that is what is shown, once.
    expect(inBoth.textContent).toContain('فهرست غرفه را فرستادم');
    expect(inBoth.textContent).not.toContain('فایل:');
    expect(marked(inBoth)).toEqual(['غرفه']);
  });

  it('says so when nothing is found, and how to look again', async () => {
    const { searches } = await desk({ said: [inGroup(message('m1', { body: 'بار فردا می‌رسد' }))] });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await waitFor(() => expect(sheet.textContent).toContain('چیزی پیدا نشد.'), { timeout: 2500 });
    expect(sheet.textContent).toContain('واژهٔ دیگری یا کوتاه‌تری بنویسید.');
    expect(within(sheet).queryByRole('list', { name: 'پیام‌های پیداشده' })).toBeNull();
    expect(searches).toHaveLength(1);
  });

  it('says it is looking while the answer is on its way, and shows nothing old under new words', async () => {
    await desk({ said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' })), inGroup(message('m2', { body: 'چک برگشت خورد' }))], slow: { چک: 400 } });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 1);
    type(sheet, 'چک');
    await waitFor(() => expect(sheet.textContent).toContain('در حال جست‌وجو…'), { timeout: 2500 });
    expect(within(sheet).queryAllByRole('listitem')).toHaveLength(0);
    await waitFor(() => expect(sheet.textContent).toContain('چک برگشت خورد'), { timeout: 2500 });
    expect(sheet.textContent).not.toContain('در حال جست‌وجو…');
  });

  it('shows the answer to the words that stand in the box, not a late answer to earlier ones', async () => {
    await desk({ said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' })), inGroup(message('m2', { body: 'چک برگشت خورد' }))], slow: { غرفه: 700 } });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await pause(450);
    type(sheet, 'چک');
    await waitFor(() => expect(sheet.textContent).toContain('چک برگشت خورد'), { timeout: 2500 });
    await pause(600);
    expect(items(sheet)).toHaveLength(1);
    expect(sheet.textContent).not.toContain('بار غرفه فردا می‌رسد');
    // Typing over a search is not a failure: nothing is said about the one that was dropped.
    expect(within(sheet).queryByRole('alert')).toBeNull();
  });

  it('does not show a late answer either when the request could no longer be stopped', async () => {
    await desk({ said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' })), inGroup(message('m2', { body: 'چک برگشت خورد' }))], slow: { غرفه: 700 }, deaf: true });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await pause(450);
    type(sheet, 'چک');
    await waitFor(() => expect(sheet.textContent).toContain('چک برگشت خورد'), { timeout: 2500 });
    await pause(700);
    expect(items(sheet)).toHaveLength(1);
    expect(sheet.textContent).not.toContain('بار غرفه فردا می‌رسد');
  });

  it('brings more when asked, and stops offering when there is no more', async () => {
    const said = Array.from({ length: 25 }, (_, i) => inGroup(message(`m${i}`, { body: `غرفهٔ شمارهٔ ${i}`, seq: 100 - i })));
    const { searches } = await desk({ said });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 20);
    fireEvent.click(within(sheet).getByRole('button', { name: 'نتیجه‌های بیشتر' }));
    await found(sheet, 25);
    expect(within(sheet).queryByRole('button', { name: 'نتیجه‌های بیشتر' })).toBeNull();
    expect(searches).toEqual([{ q: 'غرفه', in: null, before: null }, { q: 'غرفه', in: null, before: '20' }]);
    expect(items(sheet)[20].textContent).toContain('غرفهٔ شمارهٔ 20');
  });

  it('says what the server said when it refuses, and looks again when asked', async () => {
    const { searches } = await desk({ said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' }))], refuse: [{ status: 429, error: 'جست‌وجوها پشت سر هم شد. چند لحظه صبر کنید.' }] });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    const alert = await within(sheet).findByRole('alert', {}, { timeout: 2500 });
    expect(alert.textContent).toBe('جست‌وجوها پشت سر هم شد. چند لحظه صبر کنید.');
    expect(sheet.textContent).not.toContain('چیزی پیدا نشد.');
    expect(sheet.textContent).not.toContain('در حال جست‌وجو…');
    fireEvent.click(within(sheet).getByRole('button', { name: 'تلاش دوباره' }));
    await found(sheet, 1);
    expect(within(sheet).queryByRole('alert')).toBeNull();
    expect(searches).toHaveLength(2);
  });

  it('keeps the results when bringing more fails, and says so', async () => {
    const said = Array.from({ length: 25 }, (_, i) => inGroup(message(`m${i}`, { body: `غرفهٔ شمارهٔ ${i}` })));
    const { world } = await desk({ said });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 20);
    world.refuse.push({ status: 500, error: 'سرور پاسخ نداد.' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'نتیجه‌های بیشتر' }));
    const alert = await within(sheet).findByRole('alert');
    expect(alert.textContent).toBe('سرور پاسخ نداد.');
    expect(items(sheet)).toHaveLength(20);
    fireEvent.click(within(sheet).getByRole('button', { name: 'نتیجه‌های بیشتر' }));
    await found(sheet, 25);
    expect(within(sheet).queryByRole('alert')).toBeNull();
  });

  it('goes back to the hint when the box is emptied', async () => {
    await desk({ said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' }))] });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 1);
    type(sheet, '');
    await found(sheet, 0);
    expect(sheet.textContent).toContain(HINT);
    expect(sheet.textContent).not.toContain('چیزی پیدا نشد.');
  });

  it('keeps the words when it is closed and opened again, and asks the server again', async () => {
    const { searches, world } = await desk({ said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' }))] });
    let sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 1);
    fireEvent.click(within(sheet).getByRole('button', { name: 'بستن' }));
    await sheetGone();
    // A search that is shut asks nothing.
    await pause(450);
    expect(searches).toHaveLength(1);
    // Meanwhile the reader was taken out of that group: the server no longer finds it for them.
    world.said = [];
    sheet = await openSheet();
    expect(box(sheet).value).toBe('غرفه');
    await waitFor(() => expect(sheet.textContent).toContain('چیزی پیدا نشد.'), { timeout: 2500 });
    expect(searches).toHaveLength(2);
  });
});

describe('opening what was found', () => {
  it('opens the group of a found message on its conversation, and closes the search', async () => {
    const { pagesOf } = await desk({
      spaces: [group('sp1', 'فروش پاییز'), group('sp2', 'انبار مرکزی')],
      said: [inGroup(message('m1', { seq: 7, body: 'بار غرفه فردا می‌رسد' }), 'sp1')],
    });
    // The page opens on the first group of its list, which is the other one.
    await screen.findByRole('region', { name: 'گروه انبار مرکزی' });
    expect(screen.queryByRole('region', { name: 'گروه فروش پاییز' })).toBeNull();
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 1);
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    const pane = await screen.findByRole('region', { name: 'گروه فروش پاییز' });
    await waitFor(() => expect(pane.textContent).toContain('بار غرفه فردا می‌رسد'));
    // The reader is put on the message itself: the part around it is asked for, not the newest page.
    expect(pagesOf('cv_sp1').sort()).toEqual(['after=7&limit=25', 'before=8&limit=25']);
    await waitFor(() => expect(document.activeElement?.getAttribute('data-seq')).toBe('7'));
  });

  it('opens a conversation at its newest messages again when it is picked by hand afterwards', async () => {
    const { pagesOf } = await desk({
      spaces: [group('sp1', 'فروش پاییز'), group('sp2', 'انبار مرکزی')],
      said: [inGroup(message('m1', { seq: 7, body: 'بار غرفه فردا می‌رسد' }), 'sp1')],
    });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 1);
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    await screen.findByRole('region', { name: 'گروه فروش پاییز' });
    await waitFor(() => expect(pagesOf('cv_sp1')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'انبار مرکزی' }));
    await screen.findByRole('region', { name: 'گروه انبار مرکزی' });
    fireEvent.click(screen.getByRole('button', { name: 'فروش پاییز' }));
    await screen.findByRole('region', { name: 'گروه فروش پاییز' });
    await waitFor(() => expect(pagesOf('cv_sp1')).toEqual(expect.arrayContaining([''])));
    expect(pagesOf('cv_sp1')).toHaveLength(3);
  });

  it('opens the conversation of a customer that the list does not hold', async () => {
    const { pagesOf } = await desk({ said: [aboutParty(message('m3', { seq: 4, body: 'برای غرفهٔ امید تخفیف دادیم' }))] });
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 1);
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    const pane = await screen.findByRole('region', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' });
    await waitFor(() => expect(pane.textContent).toContain('برای غرفهٔ امید تخفیف دادیم'));
    expect(pagesOf('rc_party_p1').sort()).toEqual(['after=4&limit=25', 'before=5&limit=25']);
  });

  it('opens the conversation with a colleague in its own sheet on a phone', async () => {
    const { pagesOf } = await desk({ said: [withReza(message('m2', { seq: 3, body: 'کلید غرفه پیش من است' }))], talks: [summary('dm_1', { people: TWO })] }, false);
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 1);
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
    expect(await within(await screen.findByRole('dialog', { name: 'رضا' })).findByText('کلید غرفه پیش من است')).toBeTruthy();
    expect(pagesOf('dm_1').sort()).toEqual(['after=3&limit=25', 'before=4&limit=25']);
  });
});

describe('after going to a found message', () => {
  const goToFound = async () => {
    const sheet = await openSheet();
    type(sheet, 'غرفه');
    await found(sheet, 1);
    fireEvent.click(within(items(sheet)[0]).getByRole('button', { name: 'رفتن به پیام' }));
    await sheetGone();
  };
  /** The conversation was asked for a third time, and that time for its newest messages. */
  const newestAskedThird = (pages: () => string[]) => waitFor(() => expect(pages()).toEqual([expect.stringContaining('limit=25'), expect.stringContaining('limit=25'), '']));

  it('a conversation with a colleague that is picked by hand later opens at its newest messages', async () => {
    const { pagesOf } = await desk({
      said: [withReza(message('m2', { seq: 7, body: 'کلید غرفه پیش من است' }))],
      talks: [summary('dm_1', { people: TWO }), summary('dm_2', { people: WITH_SARA })],
    });
    await goToFound();
    await screen.findByRole('region', { name: 'گفت‌وگو با رضا' });
    await waitFor(() => expect(pagesOf('dm_1')).toHaveLength(2));
    const mine = within(screen.getByRole('region', { name: 'گفت‌وگو با همکاران' }));
    fireEvent.click(mine.getByRole('button', { name: 'سارا' }));
    await screen.findByRole('region', { name: 'گفت‌وگو با سارا' });
    fireEvent.click(mine.getByRole('button', { name: 'رضا' }));
    await screen.findByRole('region', { name: 'گفت‌وگو با رضا' });
    await newestAskedThird(() => pagesOf('dm_1'));
  });

  it('the conversation of a customer that is picked by hand later opens at its newest messages', async () => {
    const { pagesOf } = await desk({
      said: [aboutParty(message('m3', { seq: 4, body: 'برای غرفهٔ امید تخفیف دادیم' }))],
      talks: [summary('rc_party_p1', { kind: 'record', record: PARTY }), summary('rc_party_p2', { kind: 'record', record: OTHER_PARTY })],
    });
    await goToFound();
    await screen.findByRole('region', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' });
    await waitFor(() => expect(pagesOf('rc_party_p1')).toHaveLength(2));
    const records = within(screen.getByRole('region', { name: 'گفت‌وگوهای مشتری، فاکتور، کالا و وظیفه' }));
    fireEvent.click(records.getByRole('button', { name: 'فروشگاه نوید' }));
    await screen.findByRole('region', { name: 'گفت‌وگو دربارهٔ فروشگاه نوید' });
    fireEvent.click(records.getByRole('button', { name: 'فروشگاه امید' }));
    await screen.findByRole('region', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' });
    await newestAskedThird(() => pagesOf('rc_party_p1'));
  });

  it('a conversation that is started again with the same colleague opens at its newest messages', async () => {
    const { pagesOf } = await desk({ said: [withReza(message('m2', { seq: 7, body: 'کلید غرفه پیش من است' }))], talks: [summary('dm_1', { people: TWO })] });
    await goToFound();
    await screen.findByRole('region', { name: 'گفت‌وگو با رضا' });
    await waitFor(() => expect(pagesOf('dm_1')).toHaveLength(2));
    const startWith = async (name: RegExp) => {
      fireEvent.click(within(screen.getByRole('region', { name: 'گفت‌وگو با همکاران' })).getByRole('button', { name: 'گفت‌وگو با همکار' }));
      const who = await screen.findByRole('dialog', { name: 'گفت‌وگو با همکار' });
      fireEvent.click(within(who).getByRole('checkbox', { name }));
      fireEvent.click(within(who).getByRole('button', { name: 'شروع گفت‌وگو' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'گفت‌وگو با همکار' })).toBeNull());
    };
    await startWith(/^سارا/);
    await screen.findByRole('region', { name: 'گفت‌وگو با سارا' });
    await startWith(/^رضا/);
    await screen.findByRole('region', { name: 'گفت‌وگو با رضا' });
    await newestAskedThird(() => pagesOf('dm_1'));
  });

  it('a second message found in the same conversation is gone to as well', async () => {
    await desk({ said: [inGroup(message('m5', { seq: 5, body: 'غرفه را تحویل دادیم' })), inGroup(message('m3', { seq: 3, body: 'بار غرفه فردا می‌رسد' }))] });
    const go = async (at: number) => {
      const sheet = await openSheet();
      type(sheet, 'غرفه');
      await found(sheet, 2);
      fireEvent.click(within(items(sheet)[at]).getByRole('button', { name: 'رفتن به پیام' }));
      await sheetGone();
    };
    await go(0);
    await waitFor(() => expect(document.activeElement?.getAttribute('data-seq')).toBe('5'));
    await go(1);
    await waitFor(() => expect(document.activeElement?.getAttribute('data-seq')).toBe('3'));
  });

  it('a message of a group the page cannot open does not move the conversation that is open', async () => {
    const { pagesOf } = await desk({ said: [inGroup(message('m9', { seq: 7, body: 'کلید غرفه پیش نگهبان است' }), 'sp9')] });
    await screen.findByRole('region', { name: 'گروه فروش پاییز' });
    await goToFound();
    await pause(200);
    // The open group is asked for nothing but its newest messages: no part around a message of another group.
    expect(pagesOf('cv_sp1').filter((asked) => asked !== '')).toEqual([]);
    expect(pagesOf('cv_sp9')).toEqual([]);
  });
});

describe('searching only the conversation that is open', () => {
  it('is offered beside "everywhere" on a wide screen, and asks the server for that conversation alone', async () => {
    const { searches } = await desk({
      said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' })), withReza(message('m2', { body: 'کلید غرفه پیش من است' }))],
      talks: [summary('dm_1', { people: TWO })],
    });
    await screen.findByRole('region', { name: 'گروه فروش پاییز' });
    const sheet = await openSheet();
    const where = within(sheet).getByRole('radiogroup', { name: 'کجا بگردد' });
    const [everywhere, here] = within(where).getAllByRole('radio') as HTMLInputElement[];
    expect(everywhere.checked).toBe(true);
    expect(where.textContent).toContain('همهٔ گفت‌وگوها');
    expect(where.textContent).toContain('فقط «فروش پاییز»');
    type(sheet, 'غرفه');
    await found(sheet, 2);
    fireEvent.click(here);
    await found(sheet, 1);
    expect(items(sheet)[0].textContent).toContain('بار غرفه فردا می‌رسد');
    expect(searches[searches.length - 1]).toEqual({ q: 'غرفه', in: 'cv_sp1', before: null });
    fireEvent.click(everywhere);
    await found(sheet, 2);
    expect(searches[searches.length - 1]).toEqual({ q: 'غرفه', in: null, before: null });
  });

  it('is not offered on a phone, where no conversation is open behind the search', async () => {
    const { searches } = await desk({ said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' }))] }, false);
    const sheet = await openSheet();
    expect(within(sheet).queryByRole('radiogroup')).toBeNull();
    type(sheet, 'غرفه');
    await found(sheet, 1);
    expect(searches).toEqual([{ q: 'غرفه', in: null, before: null }]);
  });

  it('is not offered on a phone for a group that was opened and shut again', async () => {
    await desk({ said: [inGroup(message('m1', { body: 'بار غرفه فردا می‌رسد' }))] }, false);
    fireEvent.click(screen.getByRole('button', { name: 'فروش پاییز' }));
    const talk = await screen.findByRole('dialog', { name: 'فروش پاییز' });
    fireEvent.click(within(talk).getByRole('button', { name: 'بستن' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'فروش پاییز' })).toBeNull());
    const sheet = await openSheet();
    expect(within(sheet).queryByRole('radiogroup')).toBeNull();
  });
});
