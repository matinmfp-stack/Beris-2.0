import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FILE_CHUNK_BYTES, type ConversationMessage, type MessageFile, type UploadTicket } from '../../src/types/conversations.ts';
import { NOW } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * Files of a group conversation through the real server: every door asks who is calling, a file is
 * handed only to somebody who reads its message at that moment, and it leaves the server as something
 * to keep, never as a page to run.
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
  ]);
  // Another business in the same database, with a file sent in a group of its own.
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
  srv.db.prepare(
    `INSERT INTO collab_files (id, business_id, conversation_id, message_id, uploader_user_id, name, size, mime, kind, chunk_count, status, created_at_iso)
     VALUES ('f_other', 'biz_x', 'cv_sp_other', 'msg_other', 'u_x', 'secret.pdf', 5, 'application/pdf', 'file', 1, 'ready', ?)`
  ).run(NOW);
  srv.db.prepare("INSERT INTO collab_file_chunks (file_id, business_id, idx, bytes) VALUES ('f_other', 'biz_x', 0, ?)").run(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]));
}, 60_000);
afterAll(() => srv?.stop());

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const bytesOf = (head: number[], size: number): Uint8Array => {
  const all = new Uint8Array(size);
  for (let i = 0; i < size; i++) all[i] = i < head.length ? head[i] : (i * 31 + 7) % 251;
  return all;
};
const as = async (who: string, method: string, url: string, body?: unknown) => srv.call(await srv.login(who), method, url, body);
const raw = async (who: string | null, method: string, url: string, bytes?: Uint8Array, type = 'application/octet-stream') => {
  const res = await fetch(srv.base + url, {
    method,
    headers: { ...(bytes ? { 'Content-Type': type } : {}), ...(who ? { Authorization: `Bearer ${await srv.login(who)}` } : {}) },
    body: bytes as unknown as BodyInit | undefined,
  });
  const got = new Uint8Array(await res.arrayBuffer());
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(new TextDecoder().decode(got)) as Record<string, unknown>; } catch { /* bytes of a file */ }
  return { status: res.status, headers: res.headers, bytes: got, body: json };
};
/** A whole file sent as the screen sends it: begun, piece by piece, finished. */
const upload = async (who: string, name: string, all: Uint8Array): Promise<MessageFile> => {
  const begun = await as(who, 'POST', `/api/conversations/${cv}/files`, { name, size: all.length });
  expect(begun.status).toBe(201);
  const ticket = begun.body.upload as UploadTicket;
  for (let i = 0; i < ticket.chunkCount; i++) {
    const put = await raw(who, 'PUT', `/api/conversations/files/${ticket.id}/chunks/${i}`, all.subarray(i * FILE_CHUNK_BYTES, (i + 1) * FILE_CHUNK_BYTES));
    expect(put.status, `piece ${i}`).toBe(200);
  }
  const done = await as(who, 'POST', `/api/conversations/files/${ticket.id}/complete`, {});
  expect(done.status).toBe(200);
  return done.body.file as MessageFile;
};
const sendWith = async (who: string, body: string, files: MessageFile[]) =>
  as(who, 'POST', `/api/conversations/${cv}/messages`, { body, fileIds: files.map((f) => f.id) });
const marks = async (who: string): Promise<{ mark: string; talk: string }> => (await as(who, 'GET', '/api/workspace/pulse')).body;

beforeEach(async () => {
  const made = await as('u_sales', 'POST', '/api/spaces', { name: `نمایشگاه ${Math.random().toString(36).slice(2, 8)}`, kind: 'project', memberUserIds: ['u_buyer'] });
  expect(made.status).toBe(201);
  spaceId = made.body.space.id;
  cv = `cv_${spaceId}`;
});

describe('the doors of a conversation\'s files', () => {
  it('answer nobody who has not signed in, and read nothing they send', async () => {
    for (const [method, url] of [
      ['POST', `/api/conversations/${cv}/files`], ['GET', '/api/conversations/files/f1/upload'], ['PUT', '/api/conversations/files/f1/chunks/0'],
      ['POST', '/api/conversations/files/f1/complete'], ['DELETE', '/api/conversations/files/f1'], ['GET', '/api/conversations/files/f1'],
    ]) {
      const sent = method === 'PUT' ? await raw(null, method, url, bytesOf(PNG, 100)) : await srv.call(null, method, url, method === 'GET' ? undefined : {});
      expect(sent.status, `${method} ${url}`).toBe(401);
    }
    expect((srv.db.prepare("SELECT COUNT(*) AS n FROM collab_file_chunks WHERE file_id = 'f1'").get() as { n: number }).n).toBe(0);
  });

  it('carry a file from one person of the group to another, unchanged, as something to keep', async () => {
    const all = bytesOf(PNG, FILE_CHUNK_BYTES + 777);
    const file = await upload('u_sales', 'عکس بار (۱).png', all);
    expect(file).toMatchObject({ name: 'عکس بار (۱).png', size: all.length, mime: 'image/png', kind: 'image' });
    const sent = await sendWith('u_sales', '', [file]);
    expect(sent.status).toBe(201);
    expect((sent.body.message as ConversationMessage).files).toEqual([file]);
    const page = await as('u_buyer', 'GET', `/api/conversations/${cv}/messages`);
    expect((page.body.messages as ConversationMessage[]).at(-1)?.files).toEqual([file]);

    const got = await raw('u_buyer', 'GET', `/api/conversations/files/${file.id}`);
    expect(got.status).toBe(200);
    expect(Buffer.from(got.bytes).equals(Buffer.from(all))).toBe(true);
    expect(got.headers.get('content-type')).toBe('image/png');
    expect(got.headers.get('content-length')).toBe(String(all.length));
    expect(got.headers.get('content-disposition')).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('عکس بار (۱).png').replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`);
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect(got.headers.get('cache-control')).toBe('private, no-store');
    expect(got.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
  });

  it('hand a file to nobody outside the group: a colleague, whoever runs the business, another business', async () => {
    const file = await upload('u_sales', 'a.png', bytesOf(PNG, 300));
    await sendWith('u_sales', 'عکس', [file]);
    for (const outsider of ['u_keeper', 'u_owner']) {
      const got = await raw(outsider, 'GET', `/api/conversations/files/${file.id}`);
      expect(got.status, outsider).toBe(404);
      expect(got.bytes.length).toBeLessThan(200);
    }
    // And nobody of this business reaches a file of another one, by its id.
    for (const who of ['u_sales', 'u_owner']) {
      expect((await raw(who, 'GET', '/api/conversations/files/f_other')).status).toBe(404);
      expect((await as(who, 'GET', '/api/conversations/files/f_other/upload')).status).toBe(404);
      expect((await as(who, 'DELETE', '/api/conversations/files/f_other')).status).toBe(404);
      // Whoever runs the business is not of this group and writes nothing in it at all.
      expect((await as(who, 'POST', `/api/conversations/${cv}/messages`, { body: 'مال دیگران', fileIds: ['f_other'] })).status).toBe(who === 'u_sales' ? 400 : 403);
      expect((await as(who, 'POST', '/api/conversations/cv_sp_other/files', { name: 'a.png', size: 10 })).status).toBe(404);
    }
  });

  it('stop handing a file to somebody the moment they are taken out of the group', async () => {
    const file = await upload('u_sales', 'a.png', bytesOf(PNG, 300));
    await sendWith('u_sales', 'عکس', [file]);
    expect((await raw('u_buyer', 'GET', `/api/conversations/files/${file.id}`)).status).toBe(200);
    expect((await as('u_sales', 'DELETE', `/api/spaces/${spaceId}/members/u_buyer`)).status).toBe(200);
    expect((await raw('u_buyer', 'GET', `/api/conversations/files/${file.id}`)).status).toBe(404);
  });

  it('take a piece only as bytes, only of the right size, and only from the one who began the file', async () => {
    const all = bytesOf(PNG, 500);
    const ticket = (await as('u_sales', 'POST', `/api/conversations/${cv}/files`, { name: 'a.png', size: all.length })).body.upload as UploadTicket;
    const at = `/api/conversations/files/${ticket.id}/chunks/0`;
    expect((await raw('u_sales', 'PUT', at, all, 'text/plain')).status).toBe(400);
    expect((await as('u_sales', 'PUT', at, { bytes: 'متن' })).status).toBe(400);
    // More than one piece is not read to its end, and the answer is still one the screen can show.
    const tooMuch = await raw('u_sales', 'PUT', at, bytesOf(PNG, FILE_CHUNK_BYTES + 5000));
    expect(tooMuch.status).toBe(413);
    expect(String(tooMuch.body.error)).toContain('تکه');
    expect((await raw('u_sales', 'PUT', `/api/conversations/files/${ticket.id}/chunks/x`, all)).status).toBe(400);
    expect((await raw('u_buyer', 'PUT', at, all)).status).toBe(404);
    expect((await as('u_sales', 'GET', `/api/conversations/files/${ticket.id}/upload`)).body.upload).toMatchObject({ have: [], ready: false });
    const put = await raw('u_sales', 'PUT', at, all);
    expect(put.status).toBe(200);
    expect(put.body.upload).toMatchObject({ have: [0], ready: false });

    // Words of exactly the length of the missing piece are still not a piece.
    const words = { a: 'x' };
    const two = bytesOf(PNG, FILE_CHUNK_BYTES + JSON.stringify(words).length);
    const second = (await as('u_sales', 'POST', `/api/conversations/${cv}/files`, { name: 'b.png', size: two.length })).body.upload as UploadTicket;
    expect((await as('u_sales', 'PUT', `/api/conversations/files/${second.id}/chunks/1`, words)).status).toBe(400);
    expect((await as('u_sales', 'GET', `/api/conversations/files/${second.id}/upload`)).body.upload.have).toEqual([]);
  });

  it('refuse a program under a paper\'s name, and keep nothing of it', async () => {
    const all = bytesOf([0x4d, 0x5a, 0x90, 0x00], 400);
    const ticket = (await as('u_sales', 'POST', `/api/conversations/${cv}/files`, { name: 'invoice.pdf', size: all.length })).body.upload as UploadTicket;
    const put = await raw('u_sales', 'PUT', `/api/conversations/files/${ticket.id}/chunks/0`, all);
    expect(put.status).toBe(415);
    expect(String(put.body.error)).toContain('فرستاده نشد');
    expect((await as('u_sales', 'GET', `/api/conversations/files/${ticket.id}/upload`)).status).toBe(404);
    expect((await as('u_sales', 'POST', `/api/conversations/${cv}/files`, { name: 'setup.exe', size: 10 })).status).toBe(415);
  });

  it('let the sender throw a file away before sending it', async () => {
    const file = await upload('u_sales', 'a.png', bytesOf(PNG, 300));
    expect((await as('u_buyer', 'DELETE', `/api/conversations/files/${file.id}`)).status).toBe(404);
    expect((await as('u_sales', 'DELETE', `/api/conversations/files/${file.id}`)).status).toBe(200);
    expect((await sendWith('u_sales', 'دیگر نیست', [file])).status).toBe(400);
  });

  it('move nothing while a file travels; the message that carries it moves the mark of the group\'s people only', async () => {
    const before = { sales: await marks('u_sales'), buyer: await marks('u_buyer'), keeper: await marks('u_keeper') };
    const file = await upload('u_sales', 'a.png', bytesOf(PNG, 300));
    expect(await marks('u_buyer')).toEqual(before.buyer);
    expect(await marks('u_keeper')).toEqual(before.keeper);
    await sendWith('u_sales', 'عکس', [file]);
    const after = { buyer: await marks('u_buyer'), keeper: await marks('u_keeper') };
    expect(after.buyer.talk).not.toBe(before.buyer.talk);
    expect(after.buyer.mark).toBe(before.buyer.mark);
    expect(after.keeper).toEqual(before.keeper);
  });
});
