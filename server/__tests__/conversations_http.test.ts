import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConversationMessage, ConversationSummary } from '../../src/types/conversations.ts';
import { NOW } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * Group conversations through the real server. Every door asks who is calling and answers only about
 * the groups that person reads; what is said moves the mark of the group's people and of nobody else.
 */
let srv: LiveServer;
let spaceId = '';
let cv = '';

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_keeper', role: 'warehouse' },
    { id: 'u_acc', role: 'accountant' },
  ]);
  // A group of another business, with something said in it, in the same database.
  srv.db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  srv.db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  srv.db.prepare(
    `INSERT INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, auto_draft_for_target_role, pinned_notes_json, created_at, updated_at)
     VALUES ('sp_other', 'biz_x', 'گروه دیگران', '["u_x"]', '[]', 1, '[]', ?, ?)`
  ).run(NOW, NOW);
  srv.db.prepare("INSERT INTO work_space_members (space_id, business_id, user_id, role, added_at_iso) VALUES ('sp_other', 'biz_x', 'u_x', 'manager', ?)").run(NOW);
  srv.db.prepare("INSERT INTO conversations (id, business_id, kind, space_id, last_seq, created_at_iso) VALUES ('cv_sp_other', 'biz_x', 'space', 'sp_other', 1, ?)").run(NOW);
  srv.db.prepare(
    "INSERT INTO conversation_messages (id, business_id, conversation_id, seq, kind, author_user_id, body, created_at_iso) VALUES ('msg_other', 'biz_x', 'cv_sp_other', 1, 'text', 'u_x', 'راز دیگران', ?)"
  ).run(NOW);
}, 60_000);
afterAll(() => srv?.stop());

const as = async (who: string, method: string, url: string, body?: unknown) => srv.call(await srv.login(who), method, url, body);
const say = async (who: string, body: string, more: Record<string, unknown> = {}) => as(who, 'POST', `/api/conversations/${cv}/messages`, { body, ...more });
const texts = async (who: string): Promise<string[]> =>
  ((await as(who, 'GET', `/api/conversations/${cv}/messages`)).body.messages as ConversationMessage[]).filter((m) => m.kind === 'text').map((m) => m.body);
const mine = async (who: string): Promise<ConversationSummary[]> => (await as(who, 'GET', '/api/conversations')).body.conversations as ConversationSummary[];
const marks = async (who: string): Promise<{ mark: string; talk: string }> => (await as(who, 'GET', '/api/workspace/pulse')).body;

beforeEach(async () => {
  srv.db.exec('UPDATE user_policies SET active = 1;');
  const made = await as('u_sales', 'POST', '/api/spaces', { name: `نمایشگاه ${Math.random().toString(36).slice(2, 8)}`, kind: 'project', memberUserIds: ['u_buyer'] });
  expect(made.status).toBe(201);
  spaceId = made.body.space.id;
  cv = `cv_${spaceId}`;
});

describe('/api/conversations', () => {
  it('answers nobody who has not signed in', async () => {
    for (const [method, url] of [
      ['GET', '/api/conversations'], ['GET', `/api/conversations/${cv}/messages`], ['POST', `/api/conversations/${cv}/messages`],
      ['POST', `/api/conversations/${cv}/read`], ['PATCH', '/api/conversations/messages/m1'], ['DELETE', '/api/conversations/messages/m1'],
      ['GET', '/api/conversations/messages/m1/revisions'],
    ]) {
      expect((await srv.call(null, method, url, method === 'GET' ? undefined : {})).status, `${method} ${url}`).toBe(401);
    }
  });

  it('carries a message to the people of the group and to nobody else', async () => {
    const sent = await say('u_sales', 'بار نمایشگاه فردا می‌رسد');
    expect(sent.status).toBe(201);
    expect(sent.body.message).toMatchObject({ seq: 1, body: 'بار نمایشگاه فردا می‌رسد', authorUserId: 'u_sales', mine: true });
    expect(await texts('u_buyer')).toEqual(['بار نمایشگاه فردا می‌رسد']);
    expect((await mine('u_buyer')).map((c) => c.id)).toContain(cv);

    // A colleague outside the group is told nothing, not even that it is there.
    expect((await as('u_keeper', 'GET', `/api/conversations/${cv}/messages`)).status).toBe(404);
    expect((await as('u_keeper', 'POST', `/api/conversations/${cv}/messages`, { body: 'من هم' })).status).toBe(404);
    expect((await mine('u_keeper')).map((c) => c.id)).not.toContain(cv);
    // Whoever runs the business joins before reading.
    expect((await as('u_owner', 'GET', `/api/conversations/${cv}/messages`)).status).toBe(403);
    expect((await mine('u_owner')).map((c) => c.id)).not.toContain(cv);
    expect(await texts('u_sales')).toEqual(['بار نمایشگاه فردا می‌رسد']);
  });

  it('gives nothing of another business, whoever asks', async () => {
    for (const who of ['u_owner', 'u_sales']) {
      expect((await as(who, 'GET', '/api/conversations/cv_sp_other/messages')).status, who).toBe(404);
      expect((await as(who, 'POST', '/api/conversations/cv_sp_other/messages', { body: 'سلام' })).status, who).toBe(404);
      expect((await as(who, 'POST', '/api/conversations/cv_sp_other/read', { seq: 1 })).status, who).toBe(404);
      expect((await as(who, 'PATCH', '/api/conversations/messages/msg_other', { body: 'x' })).status, who).toBe(404);
      expect((await as(who, 'DELETE', '/api/conversations/messages/msg_other')).status, who).toBe(404);
      expect((await as(who, 'GET', '/api/conversations/messages/msg_other/revisions')).status, who).toBe(404);
      expect(JSON.stringify(await mine(who))).not.toContain('sp_other');
    }
    expect(srv.db.prepare("SELECT body FROM conversation_messages WHERE id = 'msg_other'").get()).toEqual({ body: 'راز دیگران' });
  });

  it('makes one message when the same one is sent twice', async () => {
    const first = await say('u_sales', 'فقط یک بار', { clientKey: 'k-1' });
    const again = await say('u_sales', 'فقط یک بار', { clientKey: 'k-1' });
    expect(again.status).toBe(201);
    expect(again.body.message.id).toBe(first.body.message.id);
    expect(await texts('u_buyer')).toEqual(['فقط یک بار']);
  });

  it('refuses what is not a message', async () => {
    expect((await as('u_sales', 'POST', `/api/conversations/${cv}/messages`, {})).status).toBe(400);
    expect((await say('u_sales', 'ا'.repeat(4001))).status).toBe(400);
    expect((await say('u_sales', 'به هیچ', { replyToSeq: 7 })).status).toBe(400);
    expect((await say('u_sales', 'تو ببین', { mentionUserIds: ['u_keeper'] })).status).toBe(400);
    expect(await texts('u_sales')).toEqual([]);
  });

  it('lets the writer change and take back a message, and gives the earlier text to the group only', async () => {
    const id = (await say('u_sales', 'بار پنجشنبه می‌رسد')).body.message.id as string;
    expect((await as('u_buyer', 'PATCH', `/api/conversations/messages/${id}`, { body: 'نمی‌رسد' })).status).toBe(403);
    expect((await as('u_keeper', 'PATCH', `/api/conversations/messages/${id}`, { body: 'نمی‌رسد' })).status).toBe(404);

    const changed = await as('u_sales', 'PATCH', `/api/conversations/messages/${id}`, { body: 'بار شنبه می‌رسد' });
    expect(changed.status).toBe(200);
    expect(changed.body.message).toMatchObject({ body: 'بار شنبه می‌رسد', edited: true });
    const earlier = await as('u_buyer', 'GET', `/api/conversations/messages/${id}/revisions`);
    expect(earlier.body.revisions.map((r: { body: string }) => r.body)).toEqual(['بار پنجشنبه می‌رسد']);
    expect((await as('u_keeper', 'GET', `/api/conversations/messages/${id}/revisions`)).status).toBe(404);

    expect((await as('u_buyer', 'DELETE', `/api/conversations/messages/${id}`)).status).toBe(403);
    const gone = await as('u_sales', 'DELETE', `/api/conversations/messages/${id}`);
    expect(gone.body.message).toMatchObject({ removed: true, body: '' });
    expect(await texts('u_buyer')).toEqual(['']);
  });

  it('counts what is new for a person and forgets it once they have read', async () => {
    await say('u_sales', 'یک');
    await say('u_sales', 'دو', { mentionUserIds: ['u_buyer'] });
    const before = (await mine('u_buyer')).find((c) => c.id === cv);
    expect(before).toMatchObject({ unread: 2, mentions: 1, lastSeq: 2 });
    const read = await as('u_buyer', 'POST', `/api/conversations/${cv}/read`, { seq: 2 });
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ lastReadSeq: 2 });
    expect((await mine('u_buyer')).find((c) => c.id === cv)).toMatchObject({ unread: 0, mentions: 0 });
    expect((await mine('u_sales')).find((c) => c.id === cv)).toMatchObject({ unread: 0 });
  });

  it('gives a page of a long conversation, and what came after a message', async () => {
    for (const n of [1, 2, 3]) await say('u_sales', `پیام ${n}`);
    const newest = await as('u_buyer', 'GET', `/api/conversations/${cv}/messages?limit=2`);
    expect(newest.body.messages.map((m: ConversationMessage) => m.seq)).toEqual([2, 3]);
    expect(newest.body.hasEarlier).toBe(true);
    const earlier = await as('u_buyer', 'GET', `/api/conversations/${cv}/messages?before=2`);
    expect(earlier.body.messages.map((m: ConversationMessage) => m.seq)).toEqual([1]);
    const since = await as('u_buyer', 'GET', `/api/conversations/${cv}/messages?after=1`);
    expect(since.body.messages.map((m: ConversationMessage) => m.seq)).toEqual([2, 3]);
  });

  it('stops the moment an account is turned off', async () => {
    await say('u_sales', 'سلام');
    const token = await srv.login('u_buyer');
    expect((await srv.call(token, 'GET', `/api/conversations/${cv}/messages`)).status).toBe(200);
    srv.db.exec("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'");
    expect([401, 403, 404]).toContain((await srv.call(token, 'GET', `/api/conversations/${cv}/messages`)).status);
    expect([401, 403, 404]).toContain((await srv.call(token, 'POST', `/api/conversations/${cv}/messages`, { body: 'هنوز هستم' })).status);
    expect([401, 403, 404]).toContain((await srv.call(token, 'GET', '/api/conversations')).status);
    expect(await texts('u_sales')).toEqual(['سلام']);
  });
});

describe('what tells an open screen that something was said', () => {
  it('moves the mark of the people of the group, and not the mark of the whole business', async () => {
    const before = { sales: await marks('u_sales'), buyer: await marks('u_buyer'), keeper: await marks('u_keeper') };
    expect(typeof before.buyer.talk).toBe('string');
    await say('u_sales', 'سلام');
    const after = { sales: await marks('u_sales'), buyer: await marks('u_buyer'), keeper: await marks('u_keeper') };
    expect(after.buyer.talk).not.toBe(before.buyer.talk);
    expect(after.sales.talk).not.toBe(before.sales.talk);
    expect(after.keeper.talk).toBe(before.keeper.talk);
    // A message is not a change of the business's records: nobody's whole workspace is loaded again for it.
    expect(after.buyer.mark).toBe(before.buyer.mark);
    expect(after.keeper.mark).toBe(before.keeper.mark);
  });

  it('moves it again when a message is changed or taken back', async () => {
    const id = (await say('u_sales', 'یک')).body.message.id as string;
    const first = await marks('u_buyer');
    await as('u_sales', 'PATCH', `/api/conversations/messages/${id}`, { body: 'دو' });
    const second = await marks('u_buyer');
    expect(second.talk).not.toBe(first.talk);
    await as('u_sales', 'DELETE', `/api/conversations/messages/${id}`);
    const third = await marks('u_buyer');
    expect(third.talk).not.toBe(second.talk);
    expect(third.mark).toBe(first.mark);
  });

  it('moves only the reader\'s own mark when they have read', async () => {
    await say('u_sales', 'یک');
    const before = { sales: await marks('u_sales'), buyer: await marks('u_buyer') };
    await as('u_buyer', 'POST', `/api/conversations/${cv}/read`, { seq: 1 });
    const after = { sales: await marks('u_sales'), buyer: await marks('u_buyer') };
    expect(after.buyer.talk).not.toBe(before.buyer.talk);
    expect(after.sales.talk).toBe(before.sales.talk);
    expect(after.buyer.mark).toBe(before.buyer.mark);
  });

  it('moves the mark of a person who is put in a group or taken out of it', async () => {
    const before = await marks('u_keeper');
    await as('u_sales', 'PUT', `/api/spaces/${spaceId}/members/u_keeper`, { role: 'member' });
    const inside = await marks('u_keeper');
    expect(inside.talk).not.toBe(before.talk);
    await as('u_sales', 'DELETE', `/api/spaces/${spaceId}/members/u_keeper`);
    expect((await marks('u_keeper')).talk).not.toBe(inside.talk);
  });
});

describe('too many messages at once', () => {
  it('asks one person to wait, and leaves the others alone', async () => {
    await as('u_sales', 'PUT', `/api/spaces/${spaceId}/members/u_acc`, { role: 'member' });
    const token = await srv.login('u_acc');
    const answers: number[] = [];
    for (let n = 0; n < 45; n += 1) answers.push((await srv.call(token, 'POST', `/api/conversations/${cv}/messages`, { body: `پیام ${n}` })).status);
    expect(answers.slice(0, 40).every((s) => s === 201)).toBe(true);
    expect(answers.slice(40)).toEqual([429, 429, 429, 429, 429]);
    expect((await say('u_sales', 'من آرام می‌نویسم')).status).toBe(201);
  });
});
