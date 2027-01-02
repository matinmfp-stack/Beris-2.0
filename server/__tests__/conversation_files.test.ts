import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { conversationIdOfSpace, FILE_CHUNK_BYTES, FILE_MAX_BYTES, type MessageFile } from '../../src/types/conversations.ts';
import {
  completeUploadTx,
  discardUploadTx,
  openFile,
  putChunkTx,
  sniffFile,
  startUploadTx,
  uploadTicket,
} from '../services/conversationFiles.ts';
import { postMessageTx, readConversation, removeMessageTx } from '../services/conversationService.ts';
import { DATA_CLASS } from '../services/dataClasses.ts';
import { archiveSpaceTx, createSpaceTx, removeSpaceMemberTx, setSpaceMemberTx } from '../services/spaceService.ts';
import { addMember, makeTeamDb, NOW, statusOf, type TeamActor } from './helpers/teamFixture.ts';

/**
 * Files of a group conversation. They travel in pieces, are accepted by what their bytes are, belong to
 * one message, and are handed only to somebody who may read that message at the moment of asking.
 */
let db: DatabaseSync;
let owner: TeamActor, sales: TeamActor, buyer: TeamActor, keeper: TeamActor, stranger: TeamActor;
let spaceId: string;
let cv: string;

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  keeper = addMember(db, { id: 'u_keeper', role: 'warehouse' });
  db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  stranger = { userId: 'u_x', businessId: 'biz_x', name: 'بیگانه', role: 'owner' };
  spaceId = createSpaceTx(db, sales, { name: 'نمایشگاه پاییز', kind: 'project', memberUserIds: ['u_buyer'] }).id;
  cv = conversationIdOfSpace(spaceId);
});

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37];
const EXE = [0x4d, 0x5a, 0x90, 0x00];
/** Bytes that begin as the named kind of file and go on with a pattern, so every piece differs. */
const bytesOf = (head: number[], size: number): Uint8Array => {
  const all = new Uint8Array(size);
  for (let i = 0; i < size; i++) all[i] = i < head.length ? head[i] : (i * 31 + 7) % 251;
  return all;
};
const pieces = (all: Uint8Array): Uint8Array[] => {
  const out: Uint8Array[] = [];
  for (let at = 0; at < all.length; at += FILE_CHUNK_BYTES) out.push(all.subarray(at, at + FILE_CHUNK_BYTES));
  return out;
};
/** A whole file sent and accepted, as the screen would do it. */
const upload = (by: TeamActor, name: string, all: Uint8Array, more: Record<string, unknown> = {}): MessageFile => {
  const ticket = startUploadTx(db, by, cv, { name, size: all.length, ...more });
  pieces(all).forEach((piece, i) => putChunkTx(db, by, ticket.id, i, piece));
  return completeUploadTx(db, by, ticket.id);
};
const fetched = (asker: TeamActor, fileId: string): Uint8Array => {
  const open = openFile(db, asker, fileId);
  const parts = [...open.bytes()];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
};
const storedFiles = (): number => (db.prepare('SELECT COUNT(*) AS n FROM collab_files').get() as { n: number }).n;
const storedPieces = (): number => (db.prepare('SELECT COUNT(*) AS n FROM collab_file_chunks').get() as { n: number }).n;

describe('what a file is, by its bytes', () => {
  const kindOf = (head: number[] | string, name: string, voice = false) => {
    const bytes = typeof head === 'string' ? new TextEncoder().encode(head) : new Uint8Array([...head, ...new Array(24).fill(0)]);
    return sniffFile(bytes, name, voice);
  };

  it('knows pictures, recordings, films and office papers', () => {
    expect(kindOf([0xff, 0xd8, 0xff, 0xe0], 'عکس بار.JPG')).toEqual({ mime: 'image/jpeg', kind: 'image' });
    expect(kindOf(PNG, 'a.png')).toEqual({ mime: 'image/png', kind: 'image' });
    expect(kindOf('GIF89a......', 'a.gif')).toEqual({ mime: 'image/gif', kind: 'image' });
    expect(kindOf('RIFF\0\0\0\0WEBPVP8 ', 'a.webp')).toEqual({ mime: 'image/webp', kind: 'image' });
    expect(kindOf('RIFF\0\0\0\0WAVEfmt ', 'a.wav')).toEqual({ mime: 'audio/wav', kind: 'audio' });
    expect(kindOf('OggS\0\0\0\0', 'a.ogg')).toEqual({ mime: 'audio/ogg', kind: 'audio' });
    expect(kindOf('ID3\u0003\0\0\0', 'a.mp3')).toEqual({ mime: 'audio/mpeg', kind: 'audio' });
    expect(kindOf([0x1a, 0x45, 0xdf, 0xa3], 'voice.webm', true)).toEqual({ mime: 'audio/webm', kind: 'audio' });
    expect(kindOf([0x1a, 0x45, 0xdf, 0xa3], 'film.webm')).toEqual({ mime: 'video/webm', kind: 'video' });
    expect(kindOf('\0\0\0\u0018ftypM4A \0\0', 'voice.m4a', true)).toEqual({ mime: 'audio/mp4', kind: 'audio' });
    expect(kindOf('\0\0\0\u0018ftypisom\0\0', 'film.mp4')).toEqual({ mime: 'video/mp4', kind: 'video' });
    expect(kindOf(PDF, 'پیش‌فاکتور.pdf')).toEqual({ mime: 'application/pdf', kind: 'file' });
    expect(kindOf([0x50, 0x4b, 0x03, 0x04], 'list.xlsx')).toEqual({ mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'file' });
    expect(kindOf([0x50, 0x4b, 0x03, 0x04], 'letter.docx')).toEqual({ mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'file' });
    expect(kindOf('نام,مبلغ\nالف,۱۰\n', 'list.csv')).toEqual({ mime: 'text/csv', kind: 'file' });
    expect(kindOf('یادداشت ساده', 'note.txt')).toEqual({ mime: 'text/plain', kind: 'file' });
    // A list saved by an old Excel in the Windows Persian page, and a note saved as UTF-16.
    expect(sniffFile(new Uint8Array([0xe4, 0xc7, 0xe3, 0x2c, 0xe3, 0xc8, 0xe1, 0xdb]), 'old.csv', false)).toEqual({ mime: 'text/csv', kind: 'file' });
    expect(sniffFile(new Uint8Array([0xff, 0xfe, 0x33, 0x06, 0x00, 0x00]), 'note.txt', false)).toEqual({ mime: 'text/plain', kind: 'file' });
  });

  it('refuses a program, a page, and anything whose name says one thing and whose bytes another', () => {
    expect(kindOf(EXE, 'setup.exe')).toBeNull();
    expect(kindOf(EXE, 'invoice.pdf')).toBeNull();
    expect(kindOf('<html><script>alert(1)</script>', 'page.html')).toBeNull();
    expect(kindOf('<svg xmlns="http://www.w3.org/2000/svg">', 'logo.svg')).toBeNull();
    // A picture that would be saved under a name a computer runs or opens as a page.
    expect(kindOf(PNG, 'photo.html')).toBeNull();
    expect(kindOf(PDF, 'invoice.pdf.exe')).toBeNull();
    expect(kindOf(PNG, 'no-extension')).toBeNull();
    // A packed folder can hold anything.
    expect(kindOf([0x50, 0x4b, 0x03, 0x04], 'all.zip')).toBeNull();
    // Text that is not text.
    expect(kindOf([0x00, 0x01, 0x02, 0x03], 'note.txt')).toBeNull();
  });
});

describe('sending a file in pieces', () => {
  it('takes it piece by piece, in any order, and hands back exactly what was sent', () => {
    const all = bytesOf(PNG, FILE_CHUNK_BYTES * 2 + 1234);
    const ticket = startUploadTx(db, sales, cv, { name: 'بار.png', size: all.length });
    expect(ticket).toMatchObject({ chunkBytes: FILE_CHUNK_BYTES, chunkCount: 3, have: [], ready: false });
    const parts = pieces(all);
    expect(putChunkTx(db, sales, ticket.id, 2, parts[2]).have).toEqual([2]);
    expect(putChunkTx(db, sales, ticket.id, 0, parts[0]).have).toEqual([0, 2]);
    // The connection broke here: the screen asks where it was and goes on from there.
    expect(uploadTicket(db, sales, ticket.id)).toMatchObject({ have: [0, 2], ready: false });
    expect(statusOf(() => completeUploadTx(db, sales, ticket.id))).toBe(409);
    putChunkTx(db, sales, ticket.id, 1, parts[1]);
    const file = completeUploadTx(db, sales, ticket.id);
    expect(file).toEqual({ id: ticket.id, name: 'بار.png', size: all.length, mime: 'image/png', kind: 'image', durationMs: null });
    expect(uploadTicket(db, sales, ticket.id)).toMatchObject({ have: [0, 1, 2], ready: true });

    const sent = postMessageTx(db, sales, cv, { body: 'این هم عکس بار', fileIds: [file.id] });
    expect(sent.files).toEqual([file]);
    expect(Buffer.from(fetched(buyer, file.id)).equals(Buffer.from(all))).toBe(true);
  });

  it('takes a piece sent twice once, and the same start asked twice starts one file', () => {
    const all = bytesOf(PDF, FILE_CHUNK_BYTES + 10);
    const first = startUploadTx(db, sales, cv, { name: 'a.pdf', size: all.length, clientKey: 'k1' });
    const parts = pieces(all);
    putChunkTx(db, sales, first.id, 0, parts[0]);
    putChunkTx(db, sales, first.id, 0, parts[0]);
    const again = startUploadTx(db, sales, cv, { name: 'a.pdf', size: all.length, clientKey: 'k1' });
    expect(again).toMatchObject({ id: first.id, have: [0] });
    expect(storedFiles()).toBe(1);
    expect(storedPieces()).toBe(1);
    // Another person's same key is another file.
    expect(startUploadTx(db, buyer, cv, { name: 'a.pdf', size: all.length, clientKey: 'k1' }).id).not.toBe(first.id);
  });

  it('refuses a piece of the wrong size or number, and keeps nothing of it', () => {
    const all = bytesOf(PNG, FILE_CHUNK_BYTES + 100);
    const ticket = startUploadTx(db, sales, cv, { name: 'a.png', size: all.length });
    const parts = pieces(all);
    expect(statusOf(() => putChunkTx(db, sales, ticket.id, 0, parts[0].subarray(0, 50)))).toBe(400);
    expect(statusOf(() => putChunkTx(db, sales, ticket.id, 1, parts[0]))).toBe(400);
    expect(statusOf(() => putChunkTx(db, sales, ticket.id, 2, parts[1]))).toBe(400);
    expect(statusOf(() => putChunkTx(db, sales, ticket.id, -1, parts[0]))).toBe(400);
    expect(statusOf(() => putChunkTx(db, sales, ticket.id, 0, 'متن' as unknown as Uint8Array))).toBe(400);
    expect(storedPieces()).toBe(0);
  });

  it('refuses a file that is empty, too large, or of a kind that is not sent, before a byte arrives', () => {
    expect(statusOf(() => startUploadTx(db, sales, cv, { name: 'a.png', size: 0 }))).toBe(400);
    expect(statusOf(() => startUploadTx(db, sales, cv, { name: 'a.png', size: 1.5 }))).toBe(400);
    expect(statusOf(() => startUploadTx(db, sales, cv, { name: 'a.png', size: FILE_MAX_BYTES + 1 }))).toBe(413);
    expect(statusOf(() => startUploadTx(db, sales, cv, { name: 'setup.exe', size: 100 }))).toBe(415);
    expect(statusOf(() => startUploadTx(db, sales, cv, { name: '', size: 100 }))).toBe(415);
    expect(statusOf(() => startUploadTx(db, sales, cv, { name: 42, size: 100 }))).toBe(415);
    expect(storedFiles()).toBe(0);
    expect(startUploadTx(db, sales, cv, { name: 'a.png', size: FILE_MAX_BYTES }).chunkCount).toBe(FILE_MAX_BYTES / FILE_CHUNK_BYTES);
  });

  it('throws the whole file away when its first bytes are not what its name says', () => {
    const all = bytesOf(EXE, 500);
    const ticket = startUploadTx(db, sales, cv, { name: 'invoice.pdf', size: all.length });
    expect(statusOf(() => putChunkTx(db, sales, ticket.id, 0, all))).toBe(415);
    expect(storedFiles()).toBe(0);
    expect(storedPieces()).toBe(0);
  });

  it('keeps only the last part of a name that came with folders, and no hidden characters', () => {
    const all = bytesOf(PNG, 64);
    const file = upload(sales, '..\\..\\C:/Users/me/\u202eعکس\u0000 بار.png', all);
    expect(file.name).toBe('عکس بار.png');
    expect(upload(sales, `${'ب'.repeat(300)}.png`, all).name).toHaveLength(120);
  });

  it('lets the sender throw away a file that was not sent with a message', () => {
    const all = bytesOf(PNG, 64);
    const ticket = startUploadTx(db, sales, cv, { name: 'a.png', size: all.length });
    putChunkTx(db, sales, ticket.id, 0, all);
    expect(statusOf(() => discardUploadTx(db, buyer, ticket.id))).toBe(404);
    discardUploadTx(db, sales, ticket.id);
    expect(storedFiles()).toBe(0);
    expect(storedPieces()).toBe(0);
    expect(statusOf(() => uploadTicket(db, sales, ticket.id))).toBe(404);
  });

  it('does not let one person fill the store with files that are never sent', () => {
    for (let i = 0; i < 20; i++) startUploadTx(db, sales, cv, { name: `a${i}.png`, size: 100 });
    expect(statusOf(() => startUploadTx(db, sales, cv, { name: 'one-more.png', size: 100 }))).toBe(429);
    // Somebody else is not held back by it.
    expect(startUploadTx(db, buyer, cv, { name: 'mine.png', size: 100 }).ready).toBe(false);
  });

  it('forgets a file that was started long ago and never finished', () => {
    const old = startUploadTx(db, sales, cv, { name: 'old.png', size: 100 });
    putChunkTx(db, sales, old.id, 0, bytesOf(PNG, 100));
    db.prepare("UPDATE collab_files SET created_at_iso = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(old.id);
    startUploadTx(db, sales, cv, { name: 'new.png', size: 100 });
    expect(statusOf(() => uploadTicket(db, sales, old.id))).toBe(404);
    expect(storedPieces()).toBe(0);
  });

  it('stops when the files of the business have filled the room given to them', () => {
    db.prepare(
      `INSERT INTO collab_files (id, business_id, conversation_id, uploader_user_id, name, size, chunk_count, status, created_at_iso)
       VALUES ('f_big', 'biz_team', ?, 'u_buyer', 'big.pdf', ?, 1, 'ready', ?)`
    ).run(cv, 2048 * 1024 * 1024 - 50, new Date().toISOString());
    expect(statusOf(() => startUploadTx(db, sales, cv, { name: 'a.png', size: 100 }))).toBe(507);
    expect(startUploadTx(db, sales, cv, { name: 'a.png', size: 50 }).ready).toBe(false);
  });
});

describe('who may send a file', () => {
  it('is nobody outside the group, and not a follower, and not in a closed group', () => {
    for (const outsider of [keeper, stranger, owner]) {
      expect([403, 404]).toContain(statusOf(() => startUploadTx(db, outsider, cv, { name: 'a.png', size: 100 })));
    }
    setSpaceMemberTx(db, sales, spaceId, 'u_keeper', 'follower');
    expect(statusOf(() => startUploadTx(db, keeper, cv, { name: 'a.png', size: 100 }))).toBe(403);
    archiveSpaceTx(db, sales, spaceId);
    expect(statusOf(() => startUploadTx(db, sales, cv, { name: 'a.png', size: 100 }))).toBe(409);
    expect(storedFiles()).toBe(0);
  });

  it('takes no piece from anybody but the one who started the file', () => {
    const all = bytesOf(PNG, 100);
    const ticket = startUploadTx(db, sales, cv, { name: 'a.png', size: all.length });
    for (const other of [buyer, keeper, stranger, owner]) {
      expect(statusOf(() => putChunkTx(db, other, ticket.id, 0, all))).toBe(404);
      expect(statusOf(() => uploadTicket(db, other, ticket.id))).toBe(404);
      expect(statusOf(() => completeUploadTx(db, other, ticket.id))).toBe(404);
    }
    expect(storedPieces()).toBe(0);
  });

  it('takes no more pieces from somebody who was taken out of the group meanwhile', () => {
    const all = bytesOf(PNG, FILE_CHUNK_BYTES + 5);
    const ticket = startUploadTx(db, buyer, cv, { name: 'a.png', size: all.length });
    putChunkTx(db, buyer, ticket.id, 0, pieces(all)[0]);
    removeSpaceMemberTx(db, sales, spaceId, 'u_buyer');
    expect(statusOf(() => putChunkTx(db, buyer, ticket.id, 1, pieces(all)[1]))).toBe(404);
    expect(statusOf(() => completeUploadTx(db, buyer, ticket.id))).toBe(404);
    expect(statusOf(() => uploadTicket(db, buyer, ticket.id))).toBe(404);
  });

  it('does not finish a file for somebody who may no longer write: a group closed meanwhile, a member made a follower', () => {
    const all = bytesOf(PNG, 100);
    const mine = startUploadTx(db, buyer, cv, { name: 'a.png', size: all.length });
    putChunkTx(db, buyer, mine.id, 0, all);
    setSpaceMemberTx(db, sales, spaceId, 'u_buyer', 'follower');
    expect(statusOf(() => completeUploadTx(db, buyer, mine.id))).toBe(403);

    const theirs = startUploadTx(db, sales, cv, { name: 'b.png', size: all.length });
    putChunkTx(db, sales, theirs.id, 0, all);
    archiveSpaceTx(db, sales, spaceId);
    expect(statusOf(() => completeUploadTx(db, sales, theirs.id))).toBe(409);
    expect(uploadTicket(db, sales, theirs.id).ready).toBe(false);
  });
});

describe('a file and its message', () => {
  const png = () => upload(sales, 'a.png', bytesOf(PNG, 300));

  it('goes with a message that has no text', () => {
    const file = png();
    const sent = postMessageTx(db, sales, cv, { body: '', fileIds: [file.id] });
    expect(sent).toMatchObject({ body: '', files: [file] });
    expect(readConversation(db, buyer, cv).messages.map((m) => m.files.map((f) => f.name))).toEqual([['a.png']]);
    // With nothing to carry, a message still needs its text.
    expect(statusOf(() => postMessageTx(db, sales, cv, { body: '  ', fileIds: [] }))).toBe(400);
  });

  it('keeps the order the files were picked in', () => {
    const a = upload(sales, 'a.png', bytesOf(PNG, 50));
    const b = upload(sales, 'b.pdf', bytesOf(PDF, 50));
    const c = upload(sales, 'c.png', bytesOf(PNG, 50));
    expect(postMessageTx(db, sales, cv, { body: 'سه فایل', fileIds: [c.id, a.id, b.id] }).files.map((f) => f.name)).toEqual(['c.png', 'a.png', 'b.pdf']);
  });

  it('carries a recording with how long it is', () => {
    const voice = upload(sales, 'voice.webm', bytesOf([0x1a, 0x45, 0xdf, 0xa3], 400), { voice: true, durationMs: 7300 });
    expect(voice).toMatchObject({ kind: 'audio', mime: 'audio/webm', durationMs: 7300 });
    expect(upload(sales, 'voice.webm', bytesOf([0x1a, 0x45, 0xdf, 0xa3], 400), { voice: true, durationMs: -5 }).durationMs).toBeNull();
  });

  it('takes a file once: not a second message, not another person\'s message, not another group', () => {
    const file = png();
    postMessageTx(db, sales, cv, { body: 'اول', fileIds: [file.id] });
    expect(statusOf(() => postMessageTx(db, sales, cv, { body: 'دوم', fileIds: [file.id] }))).toBe(400);
    const mine = png();
    expect(statusOf(() => postMessageTx(db, buyer, cv, { body: 'مال من نیست', fileIds: [mine.id] }))).toBe(400);
    const other = createSpaceTx(db, sales, { name: 'گروه دیگر', kind: 'project', memberUserIds: ['u_buyer'] }).id;
    expect(statusOf(() => postMessageTx(db, sales, conversationIdOfSpace(other), { body: 'جای دیگر', fileIds: [mine.id] }))).toBe(400);
    expect(readConversation(db, sales, cv).messages.map((m) => m.body)).toEqual(['اول']);
  });

  it('refuses a message with a file that has not fully arrived, or too many, or a list that is not one', () => {
    const half = startUploadTx(db, sales, cv, { name: 'a.png', size: 100 });
    expect(statusOf(() => postMessageTx(db, sales, cv, { body: 'نیمه', fileIds: [half.id] }))).toBe(400);
    expect(statusOf(() => postMessageTx(db, sales, cv, { body: 'ناشناس', fileIds: ['f_nothing'] }))).toBe(400);
    expect(statusOf(() => postMessageTx(db, sales, cv, { body: 'فهرست', fileIds: 'f_1' }))).toBe(400);
    // Eleven files that are each fine: it is their number that is refused, and none of them is used up.
    const eleven = Array.from({ length: 11 }, (_, i) => upload(sales, `p${i}.png`, bytesOf(PNG, 40)).id);
    expect(statusOf(() => postMessageTx(db, sales, cv, { body: 'زیاد', fileIds: eleven }))).toBe(400);
    expect(readConversation(db, sales, cv).messages).toEqual([]);
    expect(postMessageTx(db, sales, cv, { body: 'ده تا', fileIds: eleven.slice(0, 10) }).files).toHaveLength(10);
  });

  it('answers a message sent again with the one that is there, files and all', () => {
    const file = png();
    const first = postMessageTx(db, sales, cv, { body: 'عکس', fileIds: [file.id], clientKey: 'm1' });
    const again = postMessageTx(db, sales, cv, { body: 'عکس', fileIds: [file.id], clientKey: 'm1' });
    expect(again).toEqual(first);
    expect(again.files).toEqual([file]);
  });

  it('gives no file of a message that was taken back, not even its name', () => {
    const file = png();
    const sent = postMessageTx(db, sales, cv, { body: 'اشتباه', fileIds: [file.id] });
    expect(removeMessageTx(db, sales, sent.id).files).toEqual([]);
    expect(readConversation(db, buyer, cv).messages[0].files).toEqual([]);
    for (const asker of [buyer, sales]) expect(statusOf(() => openFile(db, asker, file.id))).toBe(404);
    expect(statusOf(() => discardUploadTx(db, sales, file.id))).toBe(409);
  });
});

describe('who is handed a file', () => {
  let file: MessageFile;
  beforeEach(() => {
    file = upload(sales, 'a.png', bytesOf(PNG, 300));
    postMessageTx(db, sales, cv, { body: 'عکس', fileIds: [file.id] });
  });

  it('is a person of the group, asked again each time', () => {
    expect(openFile(db, buyer, file.id).file).toEqual(file);
    removeSpaceMemberTx(db, sales, spaceId, 'u_buyer');
    expect(statusOf(() => openFile(db, buyer, file.id))).toBe(404);
  });

  it('is not a colleague outside the group, another business, or whoever runs the business without joining', () => {
    for (const outsider of [keeper, stranger, owner]) expect(statusOf(() => openFile(db, outsider, file.id))).toBe(404);
    expect(statusOf(() => openFile(db, sales, 'f_nothing'))).toBe(404);
  });

  it('is not somebody whose account was turned off', () => {
    db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'").run();
    expect(statusOf(() => openFile(db, buyer, file.id))).toBe(404);
  });

  it('is a follower, who reads, and a closed group still hands out what it has', () => {
    setSpaceMemberTx(db, sales, spaceId, 'u_keeper', 'follower');
    expect(openFile(db, keeper, file.id).file.name).toBe('a.png');
    archiveSpaceTx(db, sales, spaceId);
    expect(openFile(db, buyer, file.id).file.name).toBe('a.png');
  });

  it('gives no file before it is sent with a message, even to the one sending it', () => {
    const waiting = upload(sales, 'b.png', bytesOf(PNG, 50));
    expect(statusOf(() => openFile(db, sales, waiting.id))).toBe(404);
  });

  it('says so when the bytes are not in this installation', () => {
    db.prepare('DELETE FROM collab_file_chunks WHERE file_id = ?').run(file.id);
    expect(statusOf(() => openFile(db, buyer, file.id))).toBe(410);
  });
});

describe('where files are kept', () => {
  it('is with what a group shares', () => {
    expect(DATA_CLASS.collab_files).toBe('shared_team');
    expect(DATA_CLASS.collab_file_chunks).toBe('shared_team');
  });
});
