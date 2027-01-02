import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConversationMessage, TalkPlace } from '../../src/types/conversations.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * Moving a message through the real server. The two doors ask who is calling and nothing else: the
 * service decides who may move what where, and somebody who may not read a message is told "not
 * found", whatever their role.
 */
let srv: LiveServer;
const NOW = '2026-12-22T08:00:00.000Z';

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_keeper', role: 'warehouse' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_hr', role: 'hr' },
  ]);
  // Another business in the same database, with a conversation and a message of its own.
  srv.db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  srv.db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  srv.db.prepare("INSERT INTO conversations (id, business_id, kind, last_seq, created_at_iso) VALUES ('dm_other', 'biz_x', 'direct', 1, ?)").run(NOW);
  srv.db.prepare("INSERT INTO conversation_members (conversation_id, business_id, user_id, added_at_iso) VALUES ('dm_other', 'biz_x', 'u_x', ?)").run(NOW);
  srv.db
    .prepare("INSERT INTO conversation_messages (id, business_id, conversation_id, seq, kind, author_user_id, body, created_at_iso) VALUES ('msg_other', 'biz_x', 'dm_other', 1, 'text', 'u_x', 'راز دیگران', ?)")
    .run(NOW);
}, 60_000);
afterAll(() => srv?.stop());

const as = async (who: string, method: string, url: string, body?: unknown) => srv.call(await srv.login(who), method, url, body);
const dmOf = async (who: string, withWhom: string): Promise<string> =>
  (await as(who, 'POST', '/api/conversations/direct', { userIds: [withWhom] })).body.conversation.id as string;
const say = async (who: string, where: string, body: string): Promise<ConversationMessage> =>
  (await as(who, 'POST', `/api/conversations/${where}/messages`, { body })).body.message as ConversationMessage;
const move = (who: string, id: string, to: unknown) => as(who, 'POST', `/api/conversations/messages/${id}/move`, { toConversationId: to });
const places = (who: string, id: string) => as(who, 'GET', `/api/conversations/messages/${id}/move-places`);
const page = async (who: string, where: string): Promise<ConversationMessage[]> =>
  (await as(who, 'GET', `/api/conversations/${where}/messages`)).body.messages as ConversationMessage[];

let withBuyer = '';
let withKeeper = '';
let message: ConversationMessage;
beforeEach(async () => {
  srv.db.exec('UPDATE user_policies SET active = 1');
  withBuyer = await dmOf('u_sales', 'u_buyer');
  withKeeper = await dmOf('u_sales', 'u_keeper');
  message = await say('u_sales', withBuyer, 'قیمت تازه را دیدی؟');
});

describe('the doors for moving a message', () => {
  it('need a sign-in', async () => {
    expect((await srv.call(null, 'POST', `/api/conversations/messages/${message.id}/move`, { toConversationId: withKeeper })).status).toBe(401);
    expect((await srv.call(null, 'GET', `/api/conversations/messages/${message.id}/move-places`)).status).toBe(401);
    expect((await page('u_buyer', withBuyer)).some((m) => m.id === message.id)).toBe(true);
  });

  it('take the message to the place asked for and answer with it as it is there', async () => {
    const answer = await move('u_sales', message.id, withKeeper);
    expect(answer.status).toBe(200);
    expect(answer.body.message).toMatchObject({ id: message.id, body: 'قیمت تازه را دیدی؟', mine: true });
    expect(answer.body.message.moved).toMatchObject({ from: { conversationId: withBuyer, kind: 'direct', name: 'کاربر u_buyer' }, byUserId: 'u_sales' });
    const there = await page('u_keeper', withKeeper);
    expect(there[there.length - 1]).toMatchObject({ id: message.id, body: 'قیمت تازه را دیدی؟' });
    // The keeper is not one of the people of the first conversation, and is not told of it.
    expect(there[there.length - 1].moved?.from).toBeNull();
    const line = (await page('u_buyer', withBuyer)).find((m) => m.seq === message.seq)!;
    expect(line).toMatchObject({ kind: 'event', body: '', event: { type: 'moved', userId: 'u_sales', byUserId: 'u_sales', movedTo: null } });
  });

  it('list where the message may go, for the one who may move it', async () => {
    const answer = await places('u_sales', message.id);
    expect(answer.status).toBe(200);
    const offered = answer.body.places as TalkPlace[];
    expect(offered.map((p) => p.conversationId)).toContain(withKeeper);
    expect(offered.map((p) => p.conversationId)).not.toContain(withBuyer);
    expect(offered.find((p) => p.conversationId === withKeeper)).toMatchObject({ kind: 'direct', name: 'کاربر u_keeper' });
  });

  it('say why in plain words when the move is refused', async () => {
    const notTheirs = await move('u_buyer', message.id, withBuyer);
    expect(notTheirs.status).toBe(403);
    expect(notTheirs.body.error).toBe('پیام را نویسنده‌اش یا مدیر گروه به جای دیگر می‌برد.');
    expect((await places('u_buyer', message.id)).status).toBe(403);
    const nowhere = await move('u_sales', message.id, 'dm_other');
    expect(nowhere.status).toBe(404);
    expect(nowhere.body.error).toBe('گفت‌وگو پیدا نشد.');
    expect((await srv.call(await srv.login('u_sales'), 'POST', `/api/conversations/messages/${message.id}/move`)).status).toBe(404);
    expect((await page('u_buyer', withBuyer)).some((m) => m.id === message.id)).toBe(true);
  });

  it('are "not found" for whoever does not read the message, whatever their role, and for another business\'s message', async () => {
    // The accountant is left out here: the count of moves in the last test must be theirs from the start.
    for (const who of ['u_owner', 'u_keeper', 'u_hr']) {
      const refused = await move(who, message.id, withKeeper);
      expect(refused.status).toBe(404);
      expect(refused.body.error).toBe('پیام پیدا نشد.');
      expect((await places(who, message.id)).status).toBe(404);
    }
    expect((await move('u_sales', 'msg_other', withKeeper)).status).toBe(404);
    expect((await places('u_sales', 'msg_other')).status).toBe(404);
    expect(JSON.stringify((await move('u_owner', 'msg_other', withKeeper)).body)).not.toContain('راز');
  });

  it('shut at once for somebody whose account is turned off', async () => {
    const token = await srv.login('u_sales');
    srv.db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_sales'").run();
    const refused = await srv.call(token, 'POST', `/api/conversations/messages/${message.id}/move`, { toConversationId: withKeeper });
    expect([401, 403, 404]).toContain(refused.status);
    expect((await page('u_buyer', withBuyer)).some((m) => m.id === message.id)).toBe(true);
  });
});

describe('too many moves at once', () => {
  it('asks one person to wait, and leaves the others and the reading alone', async () => {
    // Somebody who has moved nothing yet, so the count is theirs from the start.
    const theirs = await dmOf('u_acc', 'u_hr');
    const other = await dmOf('u_acc', 'u_owner');
    const own = await say('u_acc', theirs, 'فهرست حقوق آماده است');
    const token = await srv.login('u_acc');
    const answers: number[] = [];
    for (let n = 0; n < 23; n += 1) {
      answers.push((await srv.call(token, 'POST', `/api/conversations/messages/${own.id}/move`, { toConversationId: n % 2 === 0 ? other : theirs })).status);
    }
    expect(answers.slice(0, 20)).toEqual(Array(20).fill(200));
    expect(answers.slice(20)).toEqual([429, 429, 429]);
    expect((await move('u_sales', message.id, withKeeper)).status).toBe(200);
    expect((await srv.call(token, 'GET', `/api/conversations/messages/${own.id}/move-places`)).status).toBe(200);
    // Writing is counted by itself.
    expect((await srv.call(token, 'POST', `/api/conversations/${theirs}/messages`, { body: 'یک' })).status).toBe(201);
  });
});
