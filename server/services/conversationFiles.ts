import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import { toPersianDigits } from '../../src/engine/persian.ts';
import {
  FILE_CHUNK_BYTES,
  FILE_MAX_BYTES,
  MESSAGE_MAX_FILES,
  type MessageFile,
  type MessageFileKind,
  type NewUpload,
  type UploadTicket,
} from '../../src/types/conversations.ts';
import { resolveEffectiveAuthContext } from './authorizationService.ts';
import { knownConversation, mustWriteIn } from './conversationAccess.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

/**
 * Files that go with what is said in a group.
 *
 *  - A file arrives in pieces. A piece that did not arrive is sent again; the rest is not.
 *  - What a file is, is read from its bytes, and its name must agree: a picture is never kept under a
 *    name that a computer would run or open as a page. Programs, pages and packed folders are refused.
 *  - A file belongs to one message of its sender. Until it is sent with one, nobody is handed it.
 *  - It is handed only to somebody who may read that message now: the group is asked again at every
 *    call. A message that was taken back hands out nothing.
 *  - The bytes stay in the database, beside the row. No name chosen by a sender becomes a path.
 */
const WAITING_MAX = 20;
const WAITING_FOR_MS = 24 * 60 * 60 * 1000;
const NAME_MAX = 120;
const DURATION_MAX_MS = 4 * 60 * 60 * 1000;
const quotaBytes = (): number => {
  const mb = Number(process.env.BERIS_FILES_QUOTA_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 2048) * 1024 * 1024;
};

const gone = (): HttpServiceError => new HttpServiceError(404, 'فایل پیدا نشد.');
const notSent = (): HttpServiceError =>
  new HttpServiceError(415, 'این نوع فایل فرستاده نمی‌شود. عکس، صدا، فیلم، PDF، Word، Excel، PowerPoint و متن ساده پذیرفته است.');

interface Sniffed {
  mime: string;
  kind: MessageFileKind;
}
/** Which endings a kind of file may carry. A file is accepted only under one of the endings of what its bytes are. */
const ENDINGS: Record<string, readonly string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/heic': ['heic', 'heif'],
  'audio/wav': ['wav'],
  'audio/ogg': ['ogg', 'oga', 'opus'],
  'audio/mpeg': ['mp3'],
  'audio/webm': ['webm', 'weba'],
  'audio/mp4': ['m4a', 'mp4'],
  'video/webm': ['webm'],
  'video/mp4': ['mp4', 'm4v'],
  'video/quicktime': ['mov'],
  'application/pdf': ['pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
  'application/msword': ['doc'],
  'application/vnd.ms-excel': ['xls'],
  'application/vnd.ms-powerpoint': ['ppt'],
  'text/plain': ['txt'],
  'text/csv': ['csv'],
};
const KNOWN_ENDINGS = new Set(Object.values(ENDINGS).flat());
const NEW_OFFICE: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const OLD_OFFICE: Record<string, string> = { doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint' };

const endingOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
};
const begins = (head: Uint8Array, bytes: readonly number[], at = 0): boolean => bytes.every((b, i) => head[at + i] === b);
const letters = (head: Uint8Array, at: number, length: number): string => String.fromCharCode(...head.subarray(at, at + length));
/**
 * Plain text in any of the ways it is saved here (UTF-8, the old Windows Persian page, or UTF-16 with
 * its mark). What keeps a text file harmless is how it is handed out, not what is in it.
 */
function readsAsText(head: Uint8Array): boolean {
  if (head.length === 0) return false;
  if (begins(head, [0xff, 0xfe]) || begins(head, [0xfe, 0xff])) return true;
  return !head.includes(0);
}

function byBytes(head: Uint8Array, ending: string, voice: boolean): Sniffed | null {
  const as = (mime: string, kind: MessageFileKind): Sniffed => ({ mime, kind });
  if (begins(head, [0xff, 0xd8, 0xff])) return as('image/jpeg', 'image');
  if (begins(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return as('image/png', 'image');
  if (letters(head, 0, 6) === 'GIF87a' || letters(head, 0, 6) === 'GIF89a') return as('image/gif', 'image');
  if (letters(head, 0, 4) === 'RIFF' && letters(head, 8, 4) === 'WEBP') return as('image/webp', 'image');
  if (letters(head, 0, 4) === 'RIFF' && letters(head, 8, 4) === 'WAVE') return as('audio/wav', 'audio');
  if (letters(head, 0, 4) === 'OggS') return as('audio/ogg', 'audio');
  if (begins(head, [0x1a, 0x45, 0xdf, 0xa3])) return voice || ending === 'weba' ? as('audio/webm', 'audio') : as('video/webm', 'video');
  if (letters(head, 4, 4) === 'ftyp') {
    const brand = letters(head, 8, 4);
    // A phone's own picture format: kept and handed out, not shown in place.
    if (['heic', 'heix', 'heif', 'mif1'].includes(brand)) return as('image/heic', 'file');
    if (voice || brand === 'M4A ' || ending === 'm4a') return as('audio/mp4', 'audio');
    if (brand === 'qt  ') return as('video/quicktime', 'video');
    return as('video/mp4', 'video');
  }
  if (letters(head, 0, 3) === 'ID3' || (ending === 'mp3' && head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return as('audio/mpeg', 'audio');
  if (letters(head, 0, 5) === '%PDF-') return as('application/pdf', 'file');
  if (begins(head, [0x50, 0x4b, 0x03, 0x04])) return NEW_OFFICE[ending] ? as(NEW_OFFICE[ending], 'file') : null;
  if (begins(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return OLD_OFFICE[ending] ? as(OLD_OFFICE[ending], 'file') : null;
  if ((ending === 'txt' || ending === 'csv') && readsAsText(head)) return as(ending === 'csv' ? 'text/csv' : 'text/plain', 'file');
  return null;
}

/** What a file is, from its first bytes. Nothing when it is not a kind that is sent, or its name says something else. */
export function sniffFile(head: Uint8Array, name: string, voice: boolean): Sniffed | null {
  const ending = endingOf(name);
  const found = byBytes(head, ending, voice);
  return found && ENDINGS[found.mime]?.includes(ending) ? found : null;
}

/** The last part of a name, without what cannot be seen, and short enough to show. */
function cleanName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const last = value.split(/[\\/]/).pop() ?? '';
  // Control characters and the marks that turn the direction of text around.
  const plain = last.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  if (plain.length <= NAME_MAX) return plain;
  const ending = endingOf(plain);
  return ending ? `${plain.slice(0, NAME_MAX - ending.length - 1)}.${ending}` : plain.slice(0, NAME_MAX);
}

interface FileRow {
  id: string;
  business_id: string;
  conversation_id: string;
  message_id: string | null;
  uploader_user_id: string;
  name: string;
  size: number;
  mime: string;
  kind: string;
  voice: number;
  duration_ms: number | null;
  chunk_count: number;
  status: string;
}
const FILE_COLUMNS = 'id, business_id, conversation_id, message_id, uploader_user_id, name, size, mime, kind, voice, duration_ms, chunk_count, status';

const toFile = (row: FileRow): MessageFile => ({
  id: row.id,
  name: row.name,
  size: row.size,
  mime: row.mime,
  kind: (['image', 'audio', 'video'] as const).find((k) => k === row.kind) ?? 'file',
  durationMs: row.duration_ms,
});

const fileRow = (db: DatabaseSync, businessId: string, fileId: unknown): FileRow | undefined =>
  db.prepare(`SELECT ${FILE_COLUMNS} FROM collab_files WHERE id = ? AND business_id = ?`).get(String(fileId ?? ''), businessId) as FileRow | undefined;

const piecesHeld = (db: DatabaseSync, row: FileRow): number[] =>
  (db.prepare('SELECT idx FROM collab_file_chunks WHERE file_id = ? AND business_id = ? ORDER BY idx').all(row.id, row.business_id) as Array<{ idx: number }>).map(
    (c) => c.idx
  );

const ticketOf = (db: DatabaseSync, row: FileRow): UploadTicket => ({
  id: row.id,
  chunkBytes: FILE_CHUNK_BYTES,
  chunkCount: row.chunk_count,
  have: piecesHeld(db, row),
  ready: row.status === 'ready',
});

function forget(db: DatabaseSync, row: Pick<FileRow, 'id' | 'business_id'>): void {
  db.prepare('DELETE FROM collab_file_chunks WHERE file_id = ? AND business_id = ?').run(row.id, row.business_id);
  db.prepare('DELETE FROM collab_files WHERE id = ? AND business_id = ?').run(row.id, row.business_id);
}

/** A file of this person that is on its way, in a conversation they may still write in. Anything else is "not found". */
function ownUpload(db: DatabaseSync, ctx: EffectivePermissionContext, fileId: unknown): FileRow {
  const row = ctx.active ? fileRow(db, ctx.businessId, fileId) : undefined;
  if (!row || row.uploader_user_id !== ctx.userId) throw gone();
  try {
    knownConversation(db, ctx, row.conversation_id);
  } catch {
    throw gone();
  }
  return row;
}

/** Begins a file. The same start asked again (a weak connection) is the same file, with what has arrived of it. */
export function startUploadTx(db: DatabaseSync, actor: LifecycleActor, conversationId: string, input: NewUpload): UploadTicket {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const conv = knownConversation(db, ctx, conversationId);
    mustWriteIn(conv);

    const name = cleanName(input.name);
    if (!name || !KNOWN_ENDINGS.has(endingOf(name))) throw notSent();
    const size = input.size;
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) throw new HttpServiceError(400, 'این فایل خالی است.');
    if (size > FILE_MAX_BYTES) {
      throw new HttpServiceError(413, `این فایل از ${toPersianDigits(String(FILE_MAX_BYTES / (1024 * 1024)))} مگابایت بزرگ‌تر است.`);
    }
    const clientKey = typeof input.clientKey === 'string' && input.clientKey.trim() ? input.clientKey.trim().slice(0, 80) : null;
    if (clientKey) {
      const begun = db
        .prepare(`SELECT ${FILE_COLUMNS} FROM collab_files WHERE conversation_id = ? AND business_id = ? AND uploader_user_id = ? AND client_key = ?`)
        .get(conv.id, ctx.businessId, ctx.userId, clientKey) as FileRow | undefined;
      if (begun) return ticketOf(db, begun);
    }

    const nowIso = new Date().toISOString();
    // What was begun and never sent is forgotten after a day.
    const stale = db
      .prepare('SELECT id, business_id FROM collab_files WHERE business_id = ? AND message_id IS NULL AND created_at_iso < ?')
      .all(ctx.businessId, new Date(Date.parse(nowIso) - WAITING_FOR_MS).toISOString()) as Array<{ id: string; business_id: string }>;
    for (const old of stale) forget(db, old);

    const waiting = db
      .prepare('SELECT COUNT(*) AS n FROM collab_files WHERE business_id = ? AND uploader_user_id = ? AND message_id IS NULL')
      .get(ctx.businessId, ctx.userId) as { n: number };
    if (waiting.n >= WAITING_MAX) throw new HttpServiceError(429, 'چند فایلِ فرستاده‌نشده دارید. اول آن‌ها را بفرستید یا بردارید.');
    const held = db.prepare('SELECT COALESCE(SUM(size), 0) AS bytes FROM collab_files WHERE business_id = ?').get(ctx.businessId) as { bytes: number };
    if (held.bytes + size > quotaBytes()) throw new HttpServiceError(507, 'جای فایل‌های این کسب‌وکار پر شده است.');

    const duration = input.durationMs;
    const id = `f_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO collab_files (id, business_id, conversation_id, uploader_user_id, name, size, voice, duration_ms, chunk_count, client_key, created_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id, ctx.businessId, conv.id, ctx.userId, name, size, input.voice === true ? 1 : 0,
      typeof duration === 'number' && Number.isInteger(duration) && duration > 0 && duration <= DURATION_MAX_MS ? duration : null,
      Math.ceil(size / FILE_CHUNK_BYTES), clientKey, nowIso
    );
    return ticketOf(db, fileRow(db, ctx.businessId, id)!);
  });
}

/** Where a file on its way stands, so sending goes on from the piece that is missing. */
export function uploadTicket(db: DatabaseSync, actor: LifecycleActor, fileId: string): UploadTicket {
  const ctx = resolveEffectiveAuthContext(db, actor);
  return ticketOf(db, ownUpload(db, ctx, fileId));
}

/** One piece of a file. Sending the same piece again replaces it. */
export function putChunkTx(db: DatabaseSync, actor: LifecycleActor, fileId: string, index: unknown, bytes: unknown): UploadTicket {
  const done = runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const row = ownUpload(db, ctx, fileId);
    if (row.status !== 'pending') return ticketOf(db, row);
    mustWriteIn(knownConversation(db, ctx, row.conversation_id));
    const wrong = new HttpServiceError(400, 'این تکه از فایل درست نرسید.');
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= row.chunk_count || !(bytes instanceof Uint8Array)) throw wrong;
    const expected = index < row.chunk_count - 1 ? FILE_CHUNK_BYTES : row.size - FILE_CHUNK_BYTES * (row.chunk_count - 1);
    if (bytes.length !== expected) throw wrong;
    // The beginning of the file says what it is. If that is not what its name says, none of it is kept.
    if (index === 0 && !sniffFile(bytes.subarray(0, 64), row.name, row.voice === 1)) {
      forget(db, row);
      return null;
    }
    db.prepare('INSERT OR REPLACE INTO collab_file_chunks (file_id, business_id, idx, bytes) VALUES (?, ?, ?, ?)').run(row.id, row.business_id, index, bytes);
    return ticketOf(db, row);
  });
  if (!done) throw new HttpServiceError(415, 'این فایل آن چیزی نیست که نامش می‌گوید و فرستاده نشد.');
  return done;
}

const piece = (db: DatabaseSync, row: FileRow, index: number): Uint8Array | undefined =>
  (db.prepare('SELECT bytes FROM collab_file_chunks WHERE file_id = ? AND business_id = ? AND idx = ?').get(row.id, row.business_id, index) as
    | { bytes: Uint8Array }
    | undefined)?.bytes;

/** All of it arrived: the file is accepted and can go with a message of its sender. */
export function completeUploadTx(db: DatabaseSync, actor: LifecycleActor, fileId: string): MessageFile {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const row = ownUpload(db, ctx, fileId);
    if (row.status === 'ready') return toFile(row);
    mustWriteIn(knownConversation(db, ctx, row.conversation_id));
    if (piecesHeld(db, row).length !== row.chunk_count) throw new HttpServiceError(409, 'فایل هنوز کامل نرسیده است.');
    const hash = crypto.createHash('sha256');
    let what: Sniffed | null = null;
    for (let i = 0; i < row.chunk_count; i++) {
      const bytes = piece(db, row, i)!;
      if (i === 0) what = sniffFile(bytes.subarray(0, 64), row.name, row.voice === 1);
      hash.update(bytes);
    }
    if (!what) throw notSent();
    db.prepare("UPDATE collab_files SET status = 'ready', mime = ?, kind = ?, sha256 = ?, completed_at_iso = ? WHERE id = ? AND business_id = ?").run(
      what.mime, what.kind, hash.digest('hex'), new Date().toISOString(), row.id, row.business_id
    );
    return toFile(fileRow(db, ctx.businessId, row.id)!);
  });
}

/** The sender changes their mind before sending. A file that went with a message stays with it. */
export function discardUploadTx(db: DatabaseSync, actor: LifecycleActor, fileId: string): void {
  runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const row = ctx.active ? fileRow(db, ctx.businessId, fileId) : undefined;
    if (!row || row.uploader_user_id !== ctx.userId) throw gone();
    if (row.message_id !== null) throw new HttpServiceError(409, 'این فایل با یک پیام فرستاده شده است.');
    forget(db, row);
  });
}

/** The files a new message names, as a list of ids. Whether each may go with it is asked in `attachFiles`. */
export function wantedFileIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) throw new HttpServiceError(400, 'فهرست فایل‌ها درست نیست.');
  const ids = Array.from(new Set(value as string[]));
  if (ids.length > MESSAGE_MAX_FILES) {
    throw new HttpServiceError(400, `با هر پیام تا ${toPersianDigits(String(MESSAGE_MAX_FILES))} فایل فرستاده می‌شود.`);
  }
  return ids;
}

/** Ties files to the message they were sent with. Called inside the message's own transaction. */
export function attachFiles(
  db: DatabaseSync,
  at: { businessId: string; conversationId: string; userId: string; messageId: string; nowIso: string },
  fileIds: string[]
): void {
  fileIds.forEach((fileId, position) => {
    // The sender's own file, fully arrived, in this conversation, and not sent with anything yet.
    const tied = db
      .prepare(
        `UPDATE collab_files SET message_id = ?, position = ?, attached_at_iso = ?
         WHERE id = ? AND business_id = ? AND conversation_id = ? AND uploader_user_id = ? AND status = 'ready' AND message_id IS NULL`
      )
      .run(at.messageId, position, at.nowIso, fileId, at.businessId, at.conversationId, at.userId);
    if (Number(tied.changes) !== 1) throw new HttpServiceError(400, 'فایلِ پیوست آماده نیست. دوباره پیوستش کنید.');
  });
}

/** The files of each of these messages, in the order they were picked. */
export function filesByMessage(db: DatabaseSync, businessId: string, messageIds: string[]): Map<string, MessageFile[]> {
  const found = new Map<string, MessageFile[]>();
  if (messageIds.length === 0) return found;
  const rows = db
    .prepare(
      `SELECT ${FILE_COLUMNS} FROM collab_files
       WHERE business_id = ? AND status = 'ready' AND message_id IN (${messageIds.map(() => '?').join(', ')})
       ORDER BY message_id, position, rowid`
    )
    .all(businessId, ...messageIds) as unknown as FileRow[];
  for (const row of rows) found.set(row.message_id!, [...(found.get(row.message_id!) ?? []), toFile(row)]);
  return found;
}

export interface OpenFile {
  file: MessageFile;
  /** The bytes, piece by piece, so a large file is never held whole. */
  bytes: () => Generator<Uint8Array>;
}

/** Hands a file to somebody who may read its message now. For anybody else it is "not found", whoever they are. */
export function openFile(db: DatabaseSync, actor: LifecycleActor, fileId: string): OpenFile {
  const ctx = resolveEffectiveAuthContext(db, actor);
  const row = ctx.active ? fileRow(db, ctx.businessId, fileId) : undefined;
  if (!row || row.status !== 'ready' || row.message_id === null) throw gone();
  const message = db
    .prepare('SELECT removed_at_iso FROM conversation_messages WHERE id = ? AND business_id = ? AND conversation_id = ?')
    .get(row.message_id, ctx.businessId, row.conversation_id) as { removed_at_iso: string | null } | undefined;
  if (!message || message.removed_at_iso !== null) throw gone();
  try {
    knownConversation(db, ctx, row.conversation_id);
  } catch {
    throw gone();
  }
  // A business brought in from a backup has the row and not the bytes.
  if (piecesHeld(db, row).length !== row.chunk_count) throw new HttpServiceError(410, 'این فایل در این نصب نیست.');
  return {
    file: toFile(row),
    bytes: function* () {
      for (let i = 0; i < row.chunk_count; i++) {
        const bytes = piece(db, row, i);
        if (!bytes) return;
        yield bytes;
      }
    },
  };
}
