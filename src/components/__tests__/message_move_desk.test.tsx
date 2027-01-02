// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationMessage, ConversationSummary, MovedHere, TalkPlace } from '../../types/conversations.ts';
import type { Space, SpaceSetup } from '../../types/spaces.ts';
import { GroupsDesk } from '../spaces/GroupsDesk.tsx';

const MOVE = 'بردن به جای دیگر';
const person = (userId: string, name: string, active = true) => ({ userId, name, active });
const group = (id: string, name: string, manage = true): Space => ({
  id, name, kind: 'project', purpose: '', archivedAtIso: null, createdByUserId: manage ? 'me' : 'u2',
  members: [{ ...person('me', 'من'), role: manage ? 'manager' : 'member' }, { ...person('u2', 'رضا'), role: manage ? 'member' : 'manager' }],
  my: { role: manage ? 'manager' : 'member', mayRead: true, mayPost: true, mayManage: manage },
});
const SETUP: SpaceSetup = {
  colleagues: [{ userId: 'me', name: 'من', role: 'owner' }, { userId: 'u2', name: 'رضا', role: 'salesperson' }],
  kinds: ['project'], places: [], suggestions: [],
};
const message = (seq: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${seq}`, seq, kind: 'text', authorUserId: 'u2', authorName: 'رضا', body: `پیام ${seq}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: false,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const TWO = [person('me', 'من'), person('u2', 'رضا')];
const SALES: TalkPlace = { conversationId: 'cv_sp1', kind: 'space', spaceId: 'sp1', people: [], name: 'فروش پاییز' };
const STORE: TalkPlace = { conversationId: 'cv_sp2', kind: 'space', spaceId: 'sp2', people: [], name: 'انبار مرکزی' };
const REZA: TalkPlace = { conversationId: 'dm_1', kind: 'direct', spaceId: null, people: TWO, name: 'رضا' };
const SHOP: TalkPlace = {
  conversationId: 'rc_party_p1', kind: 'record', spaceId: null, record: { type: 'party', id: 'p1', label: 'فروشگاه امید', what: 'مشتری' }, people: [], name: 'فروشگاه امید',
};
/** The line left where a message was, leading to where it is now. */
const lineTo = (seq: number, to: TalkPlace, toSeq: number): ConversationMessage =>
  message(seq, { id: `line${seq}`, kind: 'event', body: '', event: { type: 'moved', userId: 'u2', userName: 'رضا', byUserId: 'u2', byName: 'رضا', movedTo: { ...to, seq: toSeq } } });
const broughtFrom = (from: TalkPlace, seq: number): MovedHere => ({
  from: { ...from, seq }, byUserId: 'u2', byName: 'رضا', movedAtIso: '2026-12-22T08:00:00.000Z', writtenAtIso: '2026-12-21T06:50:00.000Z',
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface World {
  spaces: Space[];
  /** What was said, by conversation. */
  said: Record<string, ConversationMessage[]>;
  talks: ConversationSummary[];
}

/** A small stand-in for the server, with the pages of each conversation as the real one gives them. */
function serverWith(start: Partial<World> = {}) {
  const world: World = { spaces: [group('sp1', 'فروش پاییز'), group('sp2', 'انبار مرکزی')], said: {}, talks: [], ...start };
  const asked: string[] = [];
  const page = (conversationId: string, query: string) => {
    const all = [...(world.said[conversationId] ?? [])].sort((a, b) => a.seq - b.seq);
    const q = new URLSearchParams(query);
    const limit = Number(q.get('limit') ?? 50);
    const messages = q.get('after') ? all.filter((m) => m.seq > Number(q.get('after'))).slice(0, limit) : all.filter((m) => !q.get('before') || m.seq < Number(q.get('before'))).slice(-limit);
    const lastSeq = all.reduce((n, m) => Math.max(n, m.seq), 1);
    return { conversationId, messages, lastSeq, lastReadSeq: lastSeq, hasEarlier: messages.length > 0 && messages[0].seq > 1, mayPost: true };
  };
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
    asked.push(url);
    if (url === '/api/spaces') return json({ spaces: world.spaces });
    if (url === '/api/spaces/setup') return json(SETUP);
    if (url === '/api/conversations') return json({ conversations: world.talks });
    if (url === '/api/conversations/record/party/p1') return json({ conversationId: 'rc_party_p1', label: 'فروشگاه امید', what: 'مشتری', lastSeq: 1, unread: 0, mentions: 0, people: TWO });
    const talk = /^\/api\/conversations\/([^/]+)\/(messages|pins|read)(?:\?(.*))?$/.exec(url);
    if (talk) return json(talk[2] === 'messages' ? page(talk[1], talk[3] ?? '') : talk[2] === 'pins' ? { pins: [] } : { lastReadSeq: 1 });
    return json({ error: 'پیدا نشد.' }, 404);
  }));
  /** The pages of one conversation that were asked for: '' for the newest, or what was asked after the question mark. */
  const pagesOf = (conversationId: string) => asked.filter((u) => u.startsWith(`/api/conversations/${conversationId}/messages`)).map((u) => u.split('?')[1] ?? '');
  return { world, pagesOf };
}

async function desk(start: Partial<World> = {}, wide = true) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  const server = serverWith(start);
  render(<GroupsDesk token="tok" myUserId="me" stamp={1} onSaved={vi.fn()} talk="t0" />);
  await screen.findByRole('button', { name: 'گروه تازه' });
  return server;
}
const rowIn = (pane: HTMLElement, seq: number) => pane.querySelector(`[data-seq="${seq}"]`) as HTMLElement;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a moved message, on the groups page', () => {
  it('is followed from the line it left to the group it went to, onto the message itself', async () => {
    const { pagesOf } = await desk({
      said: {
        cv_sp2: [lineTo(3, SALES, 7), message(4)],
        cv_sp1: [message(6), message(7, { body: 'بار غرفه فردا می‌رسد', moved: broughtFrom(STORE, 3) })],
      },
    });
    // The page opens on the first group of its list.
    const first = await screen.findByRole('region', { name: 'گروه انبار مرکزی' });
    await waitFor(() => expect(first.textContent).toContain('رضا پیام خود را به «فروش پاییز» برد'));
    fireEvent.click(within(rowIn(first, 3)).getByRole('button', { name: 'رفتن به پیام' }));
    const pane = await screen.findByRole('region', { name: 'گروه فروش پاییز' });
    await waitFor(() => expect(pane.textContent).toContain('بار غرفه فردا می‌رسد'));
    expect(pagesOf('cv_sp1').sort()).toEqual(['after=7&limit=25', 'before=8&limit=25']);
    await waitFor(() => expect(document.activeElement?.getAttribute('data-seq')).toBe('7'));
    // And back again, to the line where it stood.
    fireEvent.click(within(rowIn(pane, 7)).getByRole('button', { name: 'رفتن به جای قبلی' }));
    const back = await screen.findByRole('region', { name: 'گروه انبار مرکزی' });
    await waitFor(() => expect(back.textContent).toContain('رضا پیام خود را به «فروش پاییز» برد'));
    expect(pagesOf('cv_sp2').slice(-2).sort()).toEqual(['after=3&limit=25', 'before=4&limit=25']);
  });

  it('is followed to the conversation of a customer that the list does not hold', async () => {
    const { pagesOf } = await desk({
      spaces: [group('sp2', 'انبار مرکزی')],
      said: { cv_sp2: [lineTo(3, SHOP, 5)], rc_party_p1: [message(5, { body: 'برای فروشگاه امید تخفیف دادیم', moved: broughtFrom(STORE, 3) })] },
    });
    const first = await screen.findByRole('region', { name: 'گروه انبار مرکزی' });
    fireEvent.click(await within(first).findByRole('button', { name: 'رفتن به پیام' }));
    const pane = await screen.findByRole('region', { name: 'گفت‌وگو دربارهٔ فروشگاه امید' });
    await waitFor(() => expect(pane.textContent).toContain('برای فروشگاه امید تخفیف دادیم'));
    expect(pagesOf('rc_party_p1').sort()).toEqual(['after=5&limit=25', 'before=6&limit=25']);
    // The customer's conversation leads back to the line in the group.
    fireEvent.click(await within(pane).findByRole('button', { name: 'رفتن به جای قبلی' }));
    await screen.findByRole('region', { name: 'گروه انبار مرکزی' });
    await waitFor(() => expect(pagesOf('cv_sp2').slice(-2).sort()).toEqual(['after=3&limit=25', 'before=4&limit=25']));
  });

  it('is followed to the conversation with a colleague, in its own sheet on a phone', async () => {
    const { pagesOf } = await desk(
      { spaces: [group('sp2', 'انبار مرکزی')], said: { cv_sp2: [lineTo(3, REZA, 2)], dm_1: [message(2, { body: 'کلید انبار پیش من است', moved: broughtFrom(STORE, 3) })] }, talks: [{
        id: 'dm_1', kind: 'direct', spaceId: null, people: TWO, lastSeq: 2, lastReadSeq: 2, unread: 0, mentions: 0, lastMessageAtIso: null, mayPost: true,
      }] },
      false
    );
    fireEvent.click(await screen.findByRole('button', { name: /انبار مرکزی/ }));
    const sheet = await screen.findByRole('dialog', { name: 'انبار مرکزی' });
    fireEvent.click(await within(sheet).findByRole('button', { name: 'رفتن به پیام' }));
    const withReza = await screen.findByRole('dialog', { name: 'رضا' });
    expect(await within(withReza).findByText('کلید انبار پیش من است')).toBeTruthy();
    expect(pagesOf('dm_1').sort()).toEqual(['after=2&limit=25', 'before=3&limit=25']);
    // The conversation with a colleague leads back to the line in the group.
    fireEvent.click(within(withReza).getByRole('button', { name: 'رفتن به جای قبلی' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'رضا' })).toBeNull());
    // The group was open underneath with the line on screen: the reader is put on it, and nothing is asked again.
    const under = await screen.findByRole('dialog', { name: 'انبار مرکزی' });
    await waitFor(() => expect(rowIn(under, 3).contains(document.activeElement)).toBe(true));
    expect(pagesOf('cv_sp2')).toEqual(['']);
  });

  it('is offered for other people\'s messages to whoever manages the group, and to a member for their own only', async () => {
    await desk({
      spaces: [group('sp1', 'فروش پاییز', false), group('sp2', 'انبار مرکزی')],
      said: { cv_sp2: [message(1), message(2, { authorUserId: 'me', authorName: 'من', mine: true })], cv_sp1: [message(1), message(2, { authorUserId: 'me', authorName: 'من', mine: true })] },
    });
    const managed = await screen.findByRole('region', { name: 'گروه انبار مرکزی' });
    await waitFor(() => expect(rowIn(managed, 1)).toBeTruthy());
    expect(within(rowIn(managed, 1)).queryByRole('button', { name: MOVE })).toBeTruthy();
    expect(within(rowIn(managed, 2)).queryByRole('button', { name: MOVE })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /فروش پاییز/ }));
    const joined = await screen.findByRole('region', { name: 'گروه فروش پاییز' });
    await waitFor(() => expect(rowIn(joined, 1)).toBeTruthy());
    expect(within(rowIn(joined, 1)).queryByRole('button', { name: MOVE })).toBeNull();
    expect(within(rowIn(joined, 2)).queryByRole('button', { name: MOVE })).toBeTruthy();
  });

  it('is offered to its writer in a conversation with a colleague and in a customer\'s', async () => {
    await desk({
      spaces: [],
      said: { dm_1: [message(1), message(2, { authorUserId: 'me', authorName: 'من', mine: true })] },
      talks: [{ id: 'dm_1', kind: 'direct', spaceId: null, people: TWO, lastSeq: 2, lastReadSeq: 2, unread: 0, mentions: 0, lastMessageAtIso: null, mayPost: true }],
    });
    fireEvent.click(await screen.findByRole('button', { name: /رضا/ }));
    const pane = await screen.findByRole('region', { name: /رضا/ });
    await waitFor(() => expect(rowIn(pane, 2)).toBeTruthy());
    expect(within(rowIn(pane, 1)).queryByRole('button', { name: MOVE })).toBeNull();
    expect(within(rowIn(pane, 2)).queryByRole('button', { name: MOVE })).toBeTruthy();
  });
});
