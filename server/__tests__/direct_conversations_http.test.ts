import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConversationMessage, ConversationSummary, MessageFile } from '../../src/types/conversations.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * Direct conversations through the real server: the doors are the same as a group's, and every one of
 * them answers "not found" to anybody who is not one of the conversation's people, whatever their role.
 */
let srv: LiveServer;

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_keeper', role: 'warehouse' },
    { id: 'u_acc', role: 'accountant' },
  ]);
}, 60_000);
afterAll(() => srv?.stop());

beforeEach(() => {
  srv.db.exec('UPDATE user_policies SET active = 1;');
});

const as = async (who: string, method: string, url: string, body?: unknown) => srv.call(await srv.login(who), method, url, body);
const open = (who: string, userIds: unknown) => as(who, 'POST', '/api/conversations/direct', { userIds });
const mine = async (who: string): Promise<ConversationSummary[]> => (await as(who, 'GET', '/api/conversations')).body.conversations as ConversationSummary[];
const marks = async (who: string): Promise<{ mark: string; talk: string }> => (await as(who, 'GET', '/api/workspace/pulse')).body;
const raw = async (who: string, method: string, url: string, bytes?: Uint8Array) =>
  fetch(srv.base + url, {
    method,
    headers: { ...(bytes ? { 'Content-Type': 'application/octet-stream' } : {}), Authorization: `Bearer ${await srv.login(who)}` },
    body: bytes as unknown as BodyInit | undefined,
  });

describe('the door for a direct conversation', () => {
  it('needs a sign-in', async () => {
    expect((await srv.call(null, 'POST', '/api/conversations/direct', { userIds: ['u_buyer'] })).status).toBe(401);
  });

  it('gives the same conversation to both sides, and lists it for them only', async () => {
    const made = await open('u_sales', ['u_buyer']);
    expect(made.status).toBe(200);
    const id = made.body.conversation.id as string;
    expect(id).toMatch(/^dm_/);
    expect(made.body.conversation).toMatchObject({ kind: 'direct', spaceId: null, mayPost: true });
    expect((await open('u_buyer', ['u_sales'])).body.conversation.id).toBe(id);
    expect((await mine('u_sales')).some((c) => c.id === id)).toBe(true);
    expect((await mine('u_buyer')).some((c) => c.id === id)).toBe(true);
    for (const other of ['u_owner', 'u_acc', 'u_keeper']) expect((await mine(other)).some((c) => c.id === id)).toBe(false);
  });

  it('refuses what is not a list of working colleagues', async () => {
    expect((await open('u_sales', [])).status).toBe(400);
    expect((await open('u_sales', ['u_nobody'])).status).toBe(400);
    expect((await as('u_sales', 'POST', '/api/conversations/direct', {})).status).toBe(400);
  });
});

describe('a direct conversation through the ordinary doors', () => {
  let dm = '';
  beforeEach(async () => {
    dm = (await open('u_sales', ['u_buyer'])).body.conversation.id as string;
  });

  it('is written and read by its people, and is not there for the owner or anybody else', async () => {
    const sent = await as('u_sales', 'POST', `/api/conversations/${dm}/messages`, { body: 'قیمت تازه را دیدی؟' });
    expect(sent.status).toBe(201);
    const read = await as('u_buyer', 'GET', `/api/conversations/${dm}/messages`);
    expect((read.body.messages as ConversationMessage[]).map((m) => m.body)).toContain('قیمت تازه را دیدی؟');
    const messageId = sent.body.message.id as string;
    for (const other of ['u_owner', 'u_acc', 'u_keeper']) {
      expect((await as(other, 'GET', `/api/conversations/${dm}/messages`)).status).toBe(404);
      expect((await as(other, 'POST', `/api/conversations/${dm}/messages`, { body: 'سلام' })).status).toBe(404);
      expect((await as(other, 'POST', `/api/conversations/${dm}/read`, { seq: 1 })).status).toBe(404);
      expect((await as(other, 'GET', `/api/conversations/messages/${messageId}/revisions`)).status).toBe(404);
      expect((await as(other, 'PATCH', `/api/conversations/messages/${messageId}`, { body: 'x' })).status).toBe(404);
      expect((await as(other, 'DELETE', `/api/conversations/messages/${messageId}`)).status).toBe(404);
      expect((await as(other, 'POST', `/api/conversations/${dm}/files`, { name: 'a.png', size: 10 })).status).toBe(404);
    }
  });

  it('moves the mark of its people and of nobody else', async () => {
    const before = { buyer: await marks('u_buyer'), owner: await marks('u_owner') };
    await as('u_sales', 'POST', `/api/conversations/${dm}/messages`, { body: 'یک خبر' });
    const after = { buyer: await marks('u_buyer'), owner: await marks('u_owner') };
    expect(after.buyer.talk).not.toBe(before.buyer.talk);
    expect(after.owner.talk).toBe(before.owner.talk);
    // Nothing of the business's records changed.
    expect(after.buyer.mark).toBe(before.buyer.mark);
  });

  it('hands a file to its people only', async () => {
    const all = new Uint8Array(400);
    all.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const begun = await as('u_sales', 'POST', `/api/conversations/${dm}/files`, { name: 'price.png', size: all.length });
    expect(begun.status).toBe(201);
    const fileId = begun.body.upload.id as string;
    expect((await raw('u_sales', 'PUT', `/api/conversations/files/${fileId}/chunks/0`, all)).status).toBe(200);
    const file = (await as('u_sales', 'POST', `/api/conversations/files/${fileId}/complete`)).body.file as MessageFile;
    expect((await as('u_sales', 'POST', `/api/conversations/${dm}/messages`, { body: '', fileIds: [file.id] })).status).toBe(201);
    const got = await raw('u_buyer', 'GET', `/api/conversations/files/${file.id}`);
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(all);
    for (const other of ['u_owner', 'u_acc', 'u_keeper']) {
      expect((await raw(other, 'GET', `/api/conversations/files/${file.id}`)).status).toBe(404);
    }
  });

  it('is closed to a person from the moment their account is turned off', async () => {
    await as('u_sales', 'POST', `/api/conversations/${dm}/messages`, { body: 'پیش از خاموشی' });
    const token = await srv.login('u_buyer');
    expect((await srv.call(token, 'GET', `/api/conversations/${dm}/messages`)).status).toBe(200);
    srv.db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'").run();
    expect([401, 403, 404]).toContain((await srv.call(token, 'GET', `/api/conversations/${dm}/messages`)).status);
    expect([401, 403, 404]).toContain((await srv.call(token, 'POST', `/api/conversations/${dm}/messages`, { body: 'هنوز هستم' })).status);
    // The other side keeps it and can still write.
    expect((await as('u_sales', 'POST', `/api/conversations/${dm}/messages`, { body: 'هر وقت برگشتی' })).status).toBe(201);
  });
});

describe('asking for many conversations in a row', () => {
  it('is slowed down', async () => {
    const answers: number[] = [];
    for (let i = 0; i < 24; i++) answers.push((await open('u_keeper', ['u_acc'])).status);
    expect(answers.slice(0, 20).every((status) => status === 200)).toBe(true);
    expect(answers.slice(20)).toEqual([429, 429, 429, 429]);
  });
});
