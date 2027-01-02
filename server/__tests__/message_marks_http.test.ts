import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { REACTIONS, type BookmarkedMessage, type ConversationMessage, type PinnedMessage } from '../../src/types/conversations.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * Reactions, pins and bookmarks through the real server. Each door asks who is calling and nothing
 * else: a person who may not read the message gets "not found", whatever their role, and a bookmark
 * is told to nobody but the person who made it.
 */
let srv: LiveServer;
const NOW = '2026-12-22T08:00:00.000Z';
const [LIKE, DONE] = REACTIONS;

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_keeper', role: 'warehouse' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_hr', role: 'hr' },
  ]);
  // Another business in the same database, with a message of its own.
  srv.db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  srv.db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  srv.db.prepare("INSERT INTO conversations (id, business_id, kind, last_seq, created_at_iso) VALUES ('dm_other', 'biz_x', 'direct', 1, ?)").run(NOW);
  srv.db.prepare("INSERT INTO conversation_members (conversation_id, business_id, user_id, added_at_iso) VALUES ('dm_other', 'biz_x', 'u_x', ?)").run(NOW);
  srv.db
    .prepare("INSERT INTO conversation_messages (id, business_id, conversation_id, seq, kind, author_user_id, body, created_at_iso) VALUES ('msg_other', 'biz_x', 'dm_other', 1, 'text', 'u_x', 'راز دیگران', ?)")
    .run(NOW);
}, 60_000);
afterAll(() => srv?.stop());

let dm = '';
let messageId = '';
beforeEach(async () => {
  srv.db.exec('UPDATE user_policies SET active = 1; DELETE FROM conversation_reactions; DELETE FROM conversation_pins; DELETE FROM conversation_bookmarks;');
  dm = (await as('u_sales', 'POST', '/api/conversations/direct', { userIds: ['u_buyer'] })).body.conversation.id as string;
  messageId = (await as('u_sales', 'POST', `/api/conversations/${dm}/messages`, { body: 'قیمت تازه را دیدی؟' })).body.message.id as string;
});

const as = async (who: string, method: string, url: string, body?: unknown) => srv.call(await srv.login(who), method, url, body);
const react = (who: string, id: string, emoji: unknown, on: unknown = true) => as(who, 'PUT', `/api/conversations/messages/${id}/reaction`, { emoji, on });
const pin = (who: string, id: string, on: unknown = true) => as(who, 'PUT', `/api/conversations/messages/${id}/pin`, { on });
const keep = (who: string, id: string, on: unknown = true) => as(who, 'PUT', `/api/conversations/messages/${id}/bookmark`, { on });
const pins = async (who: string, id = dm) => as(who, 'GET', `/api/conversations/${id}/pins`);
const kept = async (who: string) => as(who, 'GET', '/api/conversations/bookmarks');
const talk = async (who: string): Promise<string> => (await as(who, 'GET', '/api/workspace/pulse')).body.talk as string;
const last = async (who: string): Promise<ConversationMessage> => {
  const messages = (await as(who, 'GET', `/api/conversations/${dm}/messages`)).body.messages as ConversationMessage[];
  return messages[messages.length - 1];
};
const OUTSIDERS = ['u_owner', 'u_acc', 'u_keeper'];

describe('the doors for reactions, pins and bookmarks', () => {
  it('need a sign-in', async () => {
    expect((await srv.call(null, 'PUT', `/api/conversations/messages/${messageId}/reaction`, { emoji: LIKE, on: true })).status).toBe(401);
    expect((await srv.call(null, 'PUT', `/api/conversations/messages/${messageId}/pin`, { on: true })).status).toBe(401);
    expect((await srv.call(null, 'PUT', `/api/conversations/messages/${messageId}/bookmark`, { on: true })).status).toBe(401);
    expect((await srv.call(null, 'GET', `/api/conversations/${dm}/pins`)).status).toBe(401);
    expect((await srv.call(null, 'GET', '/api/conversations/bookmarks')).status).toBe(401);
  });

  it('answer "not found" to everybody who is not one of the people, whoever runs the business included', async () => {
    for (const other of OUTSIDERS) {
      expect((await react(other, messageId, LIKE)).status).toBe(404);
      expect((await pin(other, messageId)).status).toBe(404);
      expect((await keep(other, messageId)).status).toBe(404);
      expect((await pins(other)).status).toBe(404);
    }
    expect((await last('u_buyer'))).toMatchObject({ reactions: [], pinned: false, bookmarked: false });
  });

  it('reach nothing of another business', async () => {
    for (const who of ['u_owner', 'u_sales']) {
      expect((await react(who, 'msg_other', LIKE)).status).toBe(404);
      expect((await pin(who, 'msg_other')).status).toBe(404);
      expect((await keep(who, 'msg_other')).status).toBe(404);
      expect((await pins(who, 'dm_other')).status).toBe(404);
    }
    expect((srv.db.prepare("SELECT COUNT(*) AS n FROM conversation_bookmarks WHERE message_id = 'msg_other'").get() as { n: number }).n).toBe(0);
  });
});

describe('a reaction through the door', () => {
  it('is seen by the other side at once, and taken back by its maker', async () => {
    const made = await react('u_buyer', messageId, LIKE);
    expect(made.status).toBe(200);
    expect(made.body.message.reactions).toEqual([{ emoji: LIKE, count: 1, mine: true, names: ['کاربر u_buyer'] }]);
    expect((await last('u_sales')).reactions).toEqual([{ emoji: LIKE, count: 1, mine: false, names: ['کاربر u_buyer'] }]);
    expect((await react('u_buyer', messageId, LIKE, false)).body.message.reactions).toEqual([]);
  });

  it('refuses what the app does not offer', async () => {
    expect((await react('u_buyer', messageId, '💣')).status).toBe(400);
    expect((await react('u_buyer', messageId, LIKE, 'yes')).status).toBe(400);
    expect((await as('u_buyer', 'PUT', `/api/conversations/messages/${messageId}/reaction`)).status).toBe(400);
  });

  it('moves the mark the other side watches', async () => {
    const before = await talk('u_sales');
    const outside = await talk('u_owner');
    await react('u_buyer', messageId, DONE);
    expect(await talk('u_sales')).not.toBe(before);
    expect(await talk('u_owner')).toBe(outside);
  });
});

describe('a pin through the door', () => {
  it('is listed for both sides with who pinned it, and unpinned for both', async () => {
    const made = await pin('u_buyer', messageId);
    expect(made.status).toBe(200);
    expect(made.body.message.pinned).toBe(true);
    const listed = await pins('u_sales');
    expect(listed.status).toBe(200);
    expect((listed.body.pins as PinnedMessage[]).map((p) => [p.message.body, p.pinnedByUserId, p.pinnedByName])).toEqual([
      ['قیمت تازه را دیدی؟', 'u_buyer', 'کاربر u_buyer'],
    ]);
    expect((await pin('u_sales', messageId, false)).body.message.pinned).toBe(false);
    expect((await pins('u_buyer')).body.pins).toEqual([]);
    expect((await pin('u_sales', messageId, 1)).status).toBe(400);
  });

  it('moves the mark the other side watches', async () => {
    const before = await talk('u_sales');
    await pin('u_buyer', messageId);
    expect(await talk('u_sales')).not.toBe(before);
  });
});

describe('a bookmark through the door', () => {
  it('is the maker\'s own: not in the other side\'s list, not in the owner\'s, and no mark moves', async () => {
    const before = { sales: await talk('u_sales'), buyer: await talk('u_buyer') };
    const made = await keep('u_buyer', messageId);
    expect(made.status).toBe(200);
    expect(made.body.message.bookmarked).toBe(true);
    const mine = (await kept('u_buyer')).body.bookmarks as BookmarkedMessage[];
    expect(mine.map((b) => [b.conversationId, b.kind, b.message.body])).toEqual([[dm, 'direct', 'قیمت تازه را دیدی؟']]);
    expect(mine[0].people.map((p) => p.userId).sort()).toEqual(['u_buyer', 'u_sales']);
    expect((await kept('u_sales')).body.bookmarks).toEqual([]);
    expect((await kept('u_owner')).body.bookmarks).toEqual([]);
    expect((await last('u_sales')).bookmarked).toBe(false);
    expect(await talk('u_sales')).toBe(before.sales);
    expect(await talk('u_buyer')).toBe(before.buyer);
    expect((await keep('u_buyer', messageId, false)).body.message.bookmarked).toBe(false);
    expect((await kept('u_buyer')).body.bookmarks).toEqual([]);
  });

  it('is not handed to a person whose account was turned off after they signed in', async () => {
    await keep('u_buyer', messageId);
    const token = await srv.login('u_buyer');
    srv.db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'").run();
    const answer = await srv.call(token, 'GET', '/api/conversations/bookmarks');
    expect(JSON.stringify(answer.body)).not.toContain('قیمت تازه');
    expect(answer.status === 200 ? answer.body.bookmarks : []).toEqual([]);
  });
});

describe('too many marks at once', () => {
  it('asks one person to wait, and leaves the others alone', async () => {
    // Somebody who has done nothing else here, so the count is theirs from the start.
    const theirs = (await as('u_acc', 'POST', '/api/conversations/direct', { userIds: ['u_hr'] })).body.conversation.id as string;
    const id = (await as('u_acc', 'POST', `/api/conversations/${theirs}/messages`, { body: 'فهرست حقوق آماده است' })).body.message.id as string;
    const token = await srv.login('u_hr');
    const answers: number[] = [];
    for (let n = 0; n < 64; n += 1) {
      answers.push((await srv.call(token, 'PUT', `/api/conversations/messages/${id}/bookmark`, { on: n % 2 === 0 })).status);
    }
    expect(answers.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(answers.slice(60)).toEqual([429, 429, 429, 429]);
    expect((await srv.call(token, 'PUT', `/api/conversations/messages/${id}/reaction`, { emoji: LIKE, on: true })).status).toBe(429);
    expect((await srv.call(token, 'PUT', `/api/conversations/messages/${id}/pin`, { on: true })).status).toBe(429);
    expect((await react('u_sales', messageId, LIKE)).status).toBe(200);
    // Reading is never held back.
    expect((await srv.call(token, 'GET', '/api/conversations/bookmarks')).status).toBe(200);
    expect((await srv.call(token, 'GET', `/api/conversations/${theirs}/pins`)).status).toBe(200);
  });
});
