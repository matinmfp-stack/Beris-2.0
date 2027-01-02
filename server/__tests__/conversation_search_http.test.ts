import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MessageSearchPage } from '../../src/types/conversations.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * Searching what was said, through the real server. The door asks who is calling and nothing else:
 * a person finds only what they read now, and the words of anybody else's conversation are not told,
 * not even by a count.
 */
let srv: LiveServer;
const NOW = '2026-12-22T08:00:00.000Z';
let dm = '';
let spaceCv = '';

const as = async (who: string, method: string, url: string, body?: unknown) => srv.call(await srv.login(who), method, url, body);
const search = async (who: string, q: string, more = '') => as(who, 'GET', `/api/conversations/search?q=${encodeURIComponent(q)}${more}`);
const found = async (who: string, q: string, more = ''): Promise<MessageSearchPage> => (await search(who, q, more)).body as MessageSearchPage;

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_keeper', role: 'warehouse' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_hr', role: 'hr' },
  ]);
  // Another business in the same database, with the same words in a message of its own.
  srv.db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  srv.db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  srv.db.prepare("INSERT INTO conversations (id, business_id, kind, last_seq, created_at_iso) VALUES ('dm_other', 'biz_x', 'direct', 1, ?)").run(NOW);
  srv.db.prepare("INSERT INTO conversation_members (conversation_id, business_id, user_id, added_at_iso) VALUES ('dm_other', 'biz_x', 'u_x', ?)").run(NOW);
  srv.db
    .prepare(
      `INSERT INTO conversation_messages (id, business_id, conversation_id, seq, kind, author_user_id, body, search_text, created_at_iso)
       VALUES ('msg_other', 'biz_x', 'dm_other', 1, 'text', 'u_x', 'قیمت تازهٔ دیگران', 'قیمتتازهدیگران', ?)`
    )
    .run(NOW);

  dm = (await as('u_sales', 'POST', '/api/conversations/direct', { userIds: ['u_buyer'] })).body.conversation.id as string;
  await as('u_sales', 'POST', `/api/conversations/${dm}/messages`, { body: 'قیمت تازه را دیدی؟' });
  const space = (await as('u_sales', 'POST', '/api/spaces', { name: 'نمایشگاه پاییز', kind: 'project', memberUserIds: ['u_buyer'] })).body;
  spaceCv = `cv_${(space.space ?? space).id as string}`;
  for (let n = 0; n < 5; n += 1) await as('u_buyer', 'POST', `/api/conversations/${spaceCv}/messages`, { body: `قیمت تازهٔ غرفهٔ ${n}` });
}, 60_000);
afterAll(() => srv?.stop());

describe('the door for searching what was said', () => {
  it('needs a sign-in', async () => {
    expect((await srv.call(null, 'GET', `/api/conversations/search?q=${encodeURIComponent('قیمت تازه')}`)).status).toBe(401);
  });

  it('gives a person what they read, each with where it was said', async () => {
    const page = await found('u_buyer', 'قیمت تازه');
    expect(page.next).toBeNull();
    expect(page.hits).toHaveLength(6);
    expect(page.hits.map((hit) => hit.conversationId).sort()).toEqual([spaceCv, spaceCv, spaceCv, spaceCv, spaceCv, dm].sort());
    const direct = page.hits.find((hit) => hit.conversationId === dm)!;
    expect(direct).toMatchObject({ kind: 'direct', spaceId: null, message: { body: 'قیمت تازه را دیدی؟', mine: false } });
    expect(direct.people.map((p) => p.userId).sort()).toEqual(['u_buyer', 'u_sales']);
  });

  it('gives nothing, and no count of it, to the ones who do not read there, whoever runs the business included', async () => {
    for (const other of ['u_owner', 'u_acc', 'u_keeper', 'u_hr']) {
      const answer = await search(other, 'قیمت تازه');
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({ hits: [], next: null });
      expect((await search(other, 'قیمت تازه', `&in=${dm}`)).status).toBe(404);
      expect(JSON.stringify((await search(other, 'قیمت تازه', `&in=${spaceCv}`)).body)).not.toContain('غرفه');
    }
  });

  it('never reaches another business', async () => {
    const page = await found('u_sales', 'قیمت تازه');
    expect(page.hits.some((hit) => hit.message.body.includes('دیگران'))).toBe(false);
    expect(JSON.stringify(page)).not.toContain('dm_other');
    expect((await search('u_sales', 'قیمت تازه', '&in=dm_other')).status).toBe(404);
    expect((await search('u_owner', 'دیگران')).body).toEqual({ hits: [], next: null });
  });

  it('looks in one conversation when asked to', async () => {
    const page = await found('u_sales', 'قیمت تازه', `&in=${dm}`);
    expect(page.hits.map((hit) => hit.conversationId)).toEqual([dm]);
  });

  it('goes on from where a page stopped', async () => {
    const first = await found('u_buyer', 'قیمت تازه', '&limit=4');
    expect(first.hits).toHaveLength(4);
    expect(first.next).not.toBeNull();
    const second = await found('u_buyer', 'قیمت تازه', `&limit=4&before=${encodeURIComponent(first.next!)}`);
    expect(second.hits).toHaveLength(2);
    expect(second.next).toBeNull();
    expect(new Set([...first.hits, ...second.hits].map((hit) => hit.message.id)).size).toBe(6);
  });

  it('says in plain words what is wrong with a search it cannot make', async () => {
    const short = await search('u_sales', 'ق');
    expect(short.status).toBe(400);
    expect(short.body.error).toBe('برای جست‌وجو دست‌کم دو حرف بنویسید.');
    expect((await as('u_sales', 'GET', '/api/conversations/search')).status).toBe(400);
    const lost = await search('u_sales', 'قیمت تازه', '&before=nothing');
    expect(lost.status).toBe(400);
    expect(lost.body.error).toBe('ادامهٔ این جست‌وجو پیدا نشد. دوباره جست‌وجو کنید.');
  });

  it('moves nobody\'s screen', async () => {
    const talk = async (): Promise<string> => (await as('u_buyer', 'GET', '/api/workspace/pulse')).body.talk as string;
    const before = await talk();
    await search('u_buyer', 'قیمت تازه');
    await search('u_sales', 'قیمت تازه');
    expect(await talk()).toBe(before);
  });
});

describe('too many searches at once', () => {
  it('asks one person to wait, and leaves the others alone', async () => {
    // Somebody who has searched less than the others here, so the count is nearly theirs from the start.
    const token = await srv.login('u_hr');
    const answers: number[] = [];
    for (let n = 0; n < 34; n += 1) answers.push((await srv.call(token, 'GET', `/api/conversations/search?q=${encodeURIComponent('قیمت تازه')}`)).status);
    const refused = answers.filter((s) => s === 429).length;
    expect(answers.filter((s) => s === 200).length).toBe(30 - 3);
    expect(refused).toBe(34 - 27);
    expect(answers.slice(-1)).toEqual([429]);
    const again = await srv.call(token, 'GET', `/api/conversations/search?q=${encodeURIComponent('قیمت تازه')}`);
    expect(again.body.error).toBe('جست‌وجوها پشت سر هم شد. چند لحظه صبر کنید.');
    expect((await search('u_keeper', 'قیمت تازه')).status).toBe(200);
  });
});
