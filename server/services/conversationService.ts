import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import {
  CONVERSATION_EVENT_TYPES,
  conversationIdOfRecord,
  conversationIdOfSpace,
  MESSAGE_MAX_CHARS,
  PINS_MAX,
  REACTIONS,
  RECORD_TYPES,
  type BookmarkedMessage,
  type ConversationEvent,
  type ConversationEventType,
  type ConversationMessage,
  type ConversationPage,
  type ConversationSummary,
  type MessageFile,
  type MessageRevision,
  type MessageSearchPage,
  type MovedHere,
  type NewMessage,
  type PinnedMessage,
  type PlacedMessage,
  type RecordTalkInfo,
  SEARCH_MAX,
  SEARCH_MIN,
  type TalkPlace,
} from '../../src/types/conversations.ts';
import { searchKey } from '../../src/lib/messageSearch.ts';
import { resolveEffectiveAuthContext } from './authorizationService.ts';
import {
  conversationReaderIds,
  knownConversation as known,
  mustWriteIn as mustWrite,
  readableConversations,
  readPlaceOf,
  type ConversationRow,
  type KnownConversation as Known,
  type ReadPlace,
} from './conversationAccess.ts';
import { attachFiles, filesByMessage, wantedFileIds } from './conversationFiles.ts';
import { ensureRecordConversation, ensureSpaceConversation, nextSeq } from './conversationLog.ts';
import { markConversationChanged, markPersonRead, talkMarkOf } from './conversationMark.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { directConversationIds, directPeople, findOrMakeDirect } from './directConversations.ts';
import {
  bookmarkRows,
  carryMarksTo,
  dropMarksOf,
  isPinned,
  marksByMessage,
  pinCount,
  pinRows,
  putBookmark,
  putPin,
  putReaction,
  type MarkPlace,
  type MessageMarks,
} from './messageMarks.ts';
import { keyMessage } from './messageSearchText.ts';
import { followedRecordConversations, followRecordConversation, recordReaders } from './recordConversations.ts';
import { readableSpaces, spaceAccessFor, spaceNameOf } from './spaceService.ts';
import { runInTransaction } from './transaction.ts';

/**
 * What is said in a work group. Who may read and write is never decided here: it is the group's own
 * answer (`spaceAccessFor`), asked again at every call, so a person taken out of a group, or whose
 * account is turned off, loses the conversation at once.
 *
 *  - Only the people of the group read it. Whoever runs the business is told to join first.
 *  - What a few colleagues write to each other is read by them alone; what is said about a record is
 *    read by whoever may see the record. Both answers come from `knownConversation`.
 *  - A follower reads and does not write. A closed group takes nothing new and nothing in it changes.
 *  - A message is changed or taken back by its writer only. The earlier text is kept beside it.
 *  - A message is taken to another conversation by its writer, or by whoever arranges the group it
 *    was written in, and only to a place its writer reads. A line stays where it was. What one
 *    place is called, and what the message said there before, is told to the people of that place only.
 *  - A reaction and a pin are made by whoever may write there and seen by every reader. A bookmark is
 *    made by any reader and shown to that person alone.
 *  - Nothing here reads or changes an invoice, a customer, stock or money.
 */
const NOT_A_READER: Record<Known['kind'], string> = {
  space: 'کسی که نام برده‌اید در این گروه نیست.',
  direct: 'کسی که نام برده‌اید در این گفت‌وگو نیست.',
  record: 'کسی که نام برده‌اید به این مورد دسترسی ندارد.',
};
const PAGE_DEFAULT = 50;
const PAGE_MAX = 100;
const MENTIONS_MAX = 20;
/** How many of a person's bookmarks are shown: the newest. */
const BOOKMARKS_SHOWN = 200;
/** How many found messages come at a time, and the most that may be asked for. */
const SEARCH_PAGE = 20;
const SEARCH_PAGE_MAX = 50;
/** Where a page of found messages stopped: the moment and the id of its last message. */
const SEARCH_PLACE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\|(msg_[A-Za-z0-9_-]{1,80})$/;

interface MessageRow {
  id: string;
  conversation_id: string;
  seq: number;
  kind: string;
  author_user_id: string | null;
  body: string;
  reply_to_seq: number | null;
  mentions_json: string;
  event_json: string | null;
  created_at_iso: string;
  edited_at_iso: string | null;
  removed_at_iso: string | null;
  moved_json: string | null;
}
const MESSAGE_COLUMNS =
  'id, conversation_id, seq, kind, author_user_id, body, reply_to_seq, mentions_json, event_json, created_at_iso, edited_at_iso, removed_at_iso, moved_json';

/** What a moved message keeps beside itself: when it was written, and each place it was taken from. */
interface MoveStep {
  from: string;
  fromSeq: number;
  byUserId: string;
  atIso: string;
}
interface MovedRecord {
  writtenAtIso: string;
  steps: MoveStep[];
}
function movedOf(row: MessageRow): MovedRecord | null {
  if (!row.moved_json) return null;
  try {
    const raw = JSON.parse(row.moved_json) as Partial<MovedRecord>;
    return typeof raw.writtenAtIso === 'string' && Array.isArray(raw.steps) && raw.steps.length > 0 ? { writtenAtIso: raw.writtenAtIso, steps: raw.steps } : null;
  } catch {
    return null;
  }
}

/** The text of a message. It may be empty only when the message carries a file. */
function cleanBody(value: unknown, mayBeEmpty = false): string {
  if (typeof value !== 'string' && !(mayBeEmpty && (value === undefined || value === null))) throw new HttpServiceError(400, 'متن پیام را بنویسید.');
  const body = typeof value === 'string' ? value.trim() : '';
  if (!body && !mayBeEmpty) throw new HttpServiceError(400, 'متن پیام را بنویسید.');
  if (body.length > MESSAGE_MAX_CHARS) throw new HttpServiceError(400, 'این پیام بیش از اندازه بلند است.');
  return body;
}

const parseIds = (json: string): string[] => {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
};

function namesOf(db: DatabaseSync, businessId: string): Map<string, string> {
  const rows = db.prepare('SELECT id, name FROM users WHERE business_id = ?').all(businessId) as Array<{ id: string; name: string }>;
  return new Map(rows.map((u) => [u.id, u.name]));
}

/** Names a conversation for one reader, or gives nothing when they do not read it now. Asked once for each conversation. */
type PlaceTeller = (conversationId: string) => TalkPlace | null;
function placeTeller(db: DatabaseSync, ctx: EffectivePermissionContext): PlaceTeller {
  const told = new Map<string, TalkPlace | null>();
  return (conversationId) => {
    if (!told.has(conversationId)) {
      let place: TalkPlace | null = null;
      try {
        const conv = known(db, ctx, conversationId);
        const people = conv.kind === 'direct' ? directPeople(db, ctx.businessId, conv.id) : [];
        const name = conv.record
          ? conv.record.label
          : conv.spaceId !== null
            ? spaceNameOf(db, ctx.businessId, conv.spaceId)
            : people.filter((p) => p.userId !== ctx.userId).map((p) => p.name).join('، ');
        const { id, ...rest } = readPlaceOf(conv);
        place = { conversationId: id, ...rest, people, name };
      } catch {
        place = null;
      }
      told.set(conversationId, place);
    }
    return told.get(conversationId)!;
  };
}

/** What one reader is told beside a row: where a moved message is now or came from, and whether its last change is theirs to know. */
interface ForReader {
  db: DatabaseSync;
  businessId: string;
  tell: PlaceTeller;
}

function eventOf(row: MessageRow, names: Map<string, string>, reader: ForReader): ConversationEvent | undefined {
  if (row.kind !== 'event' || !row.event_json) return undefined;
  try {
    const raw = JSON.parse(row.event_json) as { type?: unknown; userId?: unknown; messageId?: unknown; byUserId?: unknown };
    if (!CONVERSATION_EVENT_TYPES.includes(raw.type as ConversationEventType)) return undefined;
    if (raw.type === 'moved') {
      // The line stands where a message was: the row's own person is the writer, and who moved it is kept in the line.
      const byUserId = typeof raw.byUserId === 'string' ? raw.byUserId : null;
      const now = messageRow(reader.db, reader.businessId, raw.messageId);
      const place = now ? reader.tell(now.conversation_id) : null;
      return {
        type: 'moved',
        userId: row.author_user_id,
        userName: row.author_user_id ? (names.get(row.author_user_id) ?? '') : '',
        byUserId,
        byName: byUserId ? (names.get(byUserId) ?? '') : '',
        movedTo: now && place ? { ...place, seq: now.seq } : null,
      };
    }
    const userId = typeof raw.userId === 'string' ? raw.userId : null;
    return {
      type: raw.type as ConversationEventType,
      userId,
      userName: userId ? (names.get(userId) ?? '') : '',
      byUserId: row.author_user_id,
      byName: row.author_user_id ? (names.get(row.author_user_id) ?? '') : '',
    };
  } catch {
    return undefined;
  }
}

/** Where the text of a message was last changed: the conversation kept with its newest earlier text. */
const lastChangedIn = (db: DatabaseSync, businessId: string, row: MessageRow): string =>
  (
    db
      .prepare(
        `SELECT conversation_id FROM conversation_message_revisions
         WHERE message_id = ? AND business_id = ? AND reason = 'edit' ORDER BY replaced_at_iso DESC, rowid DESC LIMIT 1`
      )
      .get(row.id, businessId) as { conversation_id: string | null } | undefined
  )?.conversation_id ?? row.conversation_id;

function toMessage(
  row: MessageRow,
  names: Map<string, string>,
  myUserId: string,
  files: MessageFile[] = [],
  marks: MessageMarks,
  reader: ForReader
): ConversationMessage {
  const removed = row.removed_at_iso !== null;
  const event = eventOf(row, names, reader);
  const record = row.kind === 'text' ? movedOf(row) : null;
  const step = record ? record.steps[record.steps.length - 1] : null;
  const cameFrom = step ? reader.tell(step.from) : null;
  const moved: MovedHere | undefined =
    record && step
      ? {
          from: cameFrom ? { ...cameFrom, seq: step.fromSeq } : null,
          byUserId: step.byUserId,
          byName: names.get(step.byUserId) ?? '',
          movedAtIso: step.atIso,
          writtenAtIso: record.writtenAtIso,
        }
      : undefined;
  // That a message was changed in another place is told to the people of that place only.
  const changedHere = (): boolean => {
    if (!record) return true;
    const where = lastChangedIn(reader.db, reader.businessId, row);
    return where === row.conversation_id || reader.tell(where) !== null;
  };
  return {
    id: row.id,
    seq: row.seq,
    kind: row.kind === 'event' ? 'event' : 'text',
    authorUserId: row.author_user_id,
    authorName: row.author_user_id ? (names.get(row.author_user_id) ?? '') : '',
    // What was taken back is given to nobody, whatever the row still holds.
    body: removed ? '' : row.body,
    removed,
    edited: !removed && row.edited_at_iso !== null && changedHere(),
    replyToSeq: row.reply_to_seq,
    mentionUserIds: removed ? [] : parseIds(row.mentions_json),
    ...(event ? { event } : {}),
    // Nor is what it carried.
    files: removed ? [] : files,
    ...marks,
    ...(moved ? { moved } : {}),
    createdAtIso: row.created_at_iso,
    mine: row.author_user_id === myUserId,
  };
}

/** These rows as one person reads them: each with what it carried and what readers put on it. */
function toMessages(db: DatabaseSync, ctx: EffectivePermissionContext, rows: MessageRow[], names: Map<string, string>): ConversationMessage[] {
  const ids = rows.map((row) => row.id);
  const files = filesByMessage(db, ctx.businessId, ids);
  const marks = marksByMessage(db, ctx.businessId, ctx.userId, ids, names);
  const reader: ForReader = { db, businessId: ctx.businessId, tell: placeTeller(db, ctx) };
  return rows.map((row) => toMessage(row, names, ctx.userId, files.get(row.id), marks.get(row.id)!, reader));
}

const lastReadOf = (db: DatabaseSync, businessId: string, conversationId: string, userId: string): number =>
  (
    db.prepare('SELECT last_read_seq FROM conversation_reads WHERE conversation_id = ? AND business_id = ? AND user_id = ?').get(
      conversationId, businessId, userId
    ) as { last_read_seq: number } | undefined
  )?.last_read_seq ?? 0;

const wholeNumber = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : null;
};

type SummaryOf = (id: string, what: Pick<ConversationSummary, 'kind' | 'spaceId' | 'people' | 'mayPost' | 'record'>) => ConversationSummary;

/** Counts what is new for this person in a conversation. Whether they may read it was asked before. */
function summarizer(db: DatabaseSync, ctx: EffectivePermissionContext): SummaryOf {
  const rowOf = db.prepare('SELECT id, last_seq, last_message_at_iso FROM conversations WHERE id = ? AND business_id = ?');
  const newFor = db.prepare(
    `SELECT COUNT(*) AS unread,
            COALESCE(SUM(CASE WHEN EXISTS (SELECT 1 FROM json_each(m.mentions_json) WHERE value = ?) THEN 1 ELSE 0 END), 0) AS mentions
     FROM conversation_messages m
     WHERE m.conversation_id = ? AND m.business_id = ? AND m.seq > ? AND m.kind = 'text' AND m.removed_at_iso IS NULL
       AND (m.author_user_id IS NULL OR m.author_user_id <> ?)`
  );
  return (id, what) => {
    const row = rowOf.get(id, ctx.businessId) as ConversationRow | undefined;
    const lastReadSeq = row ? lastReadOf(db, ctx.businessId, id, ctx.userId) : 0;
    const counts = row
      ? (newFor.get(ctx.userId, id, ctx.businessId, lastReadSeq, ctx.userId) as { unread: number; mentions: number })
      : { unread: 0, mentions: 0 };
    return {
      id,
      ...what,
      lastSeq: row?.last_seq ?? 0,
      lastReadSeq,
      unread: counts.unread,
      mentions: counts.mentions,
      lastMessageAtIso: row?.last_message_at_iso ?? null,
    };
  };
}

/** The conversations this person may read, with what is new in each for them. */
export function listConversations(db: DatabaseSync, actor: LifecycleActor): ConversationSummary[] {
  const ctx = resolveEffectiveAuthContext(db, actor);
  const summaryOf = summarizer(db, ctx);
  return [
    ...readableSpaces(db, ctx).map((space) =>
      summaryOf(conversationIdOfSpace(space.id), { kind: 'space', spaceId: space.id, people: [], mayPost: space.mayPost })
    ),
    // What a few colleagues write to each other: listed for its own people only.
    ...directConversationIds(db, ctx).map((id) =>
      summaryOf(id, { kind: 'direct', spaceId: null, people: directPeople(db, ctx.businessId, id), mayPost: true })
    ),
    // What is said about a record: listed for the ones who are told of it, while they may see the record.
    ...followedRecordConversations(db, ctx).map(({ id, record }) => summaryOf(id, { kind: 'record', spaceId: null, people: [], mayPost: true, record })),
  ];
}

/** The conversation of one record, for the screen that is about to open it: its name, what is new, who can be named. */
export function recordTalkInfo(db: DatabaseSync, actor: LifecycleActor, type: unknown, id: unknown): RecordTalkInfo {
  const ctx = resolveEffectiveAuthContext(db, actor);
  const recordType = RECORD_TYPES.find((t) => t === type);
  // An unknown kind of record, or no id, is the same "not found" as a record that is not this person's to see.
  const conv = known(db, ctx, recordType && typeof id === 'string' ? conversationIdOfRecord(recordType, id) : '');
  const summary = summarizer(db, ctx)(conv.id, { kind: 'record', spaceId: null, people: [], mayPost: true });
  return {
    conversationId: conv.id,
    label: conv.record?.label ?? '',
    what: conv.record?.what ?? '',
    lastSeq: summary.lastSeq,
    unread: summary.unread,
    mentions: summary.mentions,
    people: conv.record ? recordReaders(db, ctx.businessId, conv.record) : [],
  };
}

/** The conversation of this person with these colleagues: the one they already have, or a new one. */
export function openDirectConversationTx(db: DatabaseSync, actor: LifecycleActor, input: { userIds: unknown }): ConversationSummary {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const id = findOrMakeDirect(db, ctx, input.userIds, new Date().toISOString());
    return listConversations(db, actor).find((c) => c.id === id)!;
  });
}

/** The mark an open screen of this person watches: it moves when there is something to load in their conversations. */
export function talkMark(db: DatabaseSync, actor: LifecycleActor): string {
  const ctx = resolveEffectiveAuthContext(db, actor);
  return talkMarkOf(ctx.businessId, ctx.userId, [
    ...readableSpaces(db, ctx).map((space) => conversationIdOfSpace(space.id)),
    ...directConversationIds(db, ctx),
    ...followedRecordConversations(db, ctx).map((c) => c.id),
  ]);
}

export interface PageRequest {
  /** Messages before this number (going back). */
  beforeSeq?: unknown;
  /** Messages after this number (what came since). */
  afterSeq?: unknown;
  limit?: unknown;
}

/** A page of one conversation, oldest first. With no request: the newest messages. */
export function readConversation(db: DatabaseSync, actor: LifecycleActor, conversationId: string, request: PageRequest = {}): ConversationPage {
  const ctx = resolveEffectiveAuthContext(db, actor);
  const conv = known(db, ctx, conversationId);
  const limit = Math.min(Math.max(wholeNumber(request.limit) ?? PAGE_DEFAULT, 1), PAGE_MAX);
  const after = wholeNumber(request.afterSeq);
  const before = wholeNumber(request.beforeSeq);
  let rows: MessageRow[] = [];
  if (conv.row) {
    if (after !== null) {
      rows = db
        .prepare(`SELECT ${MESSAGE_COLUMNS} FROM conversation_messages WHERE conversation_id = ? AND business_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`)
        .all(conv.id, ctx.businessId, after, limit) as unknown as MessageRow[];
    } else {
      rows = (
        db
          .prepare(`SELECT ${MESSAGE_COLUMNS} FROM conversation_messages WHERE conversation_id = ? AND business_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?`)
          .all(conv.id, ctx.businessId, before ?? Number.MAX_SAFE_INTEGER, limit) as unknown as MessageRow[]
      ).reverse();
    }
  }
  return {
    conversationId: conv.id,
    messages: toMessages(db, ctx, rows, namesOf(db, ctx.businessId)),
    lastSeq: conv.row?.last_seq ?? 0,
    lastReadSeq: conv.row ? lastReadOf(db, ctx.businessId, conv.id, ctx.userId) : 0,
    hasEarlier: rows.length > 0 && rows[0].seq > 1,
    mayPost: conv.access.mayPost,
  };
}

export function postMessageTx(db: DatabaseSync, actor: LifecycleActor, conversationId: string, input: NewMessage): ConversationMessage {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const conv = known(db, ctx, conversationId);
    mustWrite(conv);
    const fileIds = wantedFileIds(input.fileIds);
    const body = cleanBody(input.body, fileIds.length > 0);
    const clientKey = typeof input.clientKey === 'string' && input.clientKey.trim() ? input.clientKey.trim().slice(0, 80) : null;
    const names = namesOf(db, ctx.businessId);

    // Sent again from a weak connection: the message that is already there is the answer.
    if (clientKey && conv.row) {
      const sent = db
        .prepare(`SELECT ${MESSAGE_COLUMNS} FROM conversation_messages WHERE conversation_id = ? AND business_id = ? AND author_user_id = ? AND client_key = ?`)
        .get(conv.id, ctx.businessId, ctx.userId, clientKey) as MessageRow | undefined;
      // For a message that was moved since, that is the line left in its place.
      if (sent) return toMessages(db, ctx, [sent], names)[0];
    }

    let replyToSeq: number | null = null;
    if (input.replyToSeq !== undefined && input.replyToSeq !== null) {
      replyToSeq = wholeNumber(input.replyToSeq);
      const there =
        replyToSeq !== null &&
        db
          .prepare(`SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND business_id = ? AND seq = ? AND kind = 'text'`)
          .get(conv.id, ctx.businessId, replyToSeq);
      if (!there) throw new HttpServiceError(400, 'پیامی که به آن پاسخ می‌دهید پیدا نشد.');
    }

    let mentions: string[] = [];
    if (input.mentionUserIds !== undefined && input.mentionUserIds !== null) {
      if (!Array.isArray(input.mentionUserIds) || input.mentionUserIds.length > MENTIONS_MAX) {
        throw new HttpServiceError(400, 'فهرست کسانی که نام برده‌اید درست نیست.');
      }
      mentions = Array.from(new Set(input.mentionUserIds.map(String)));
      const readers = new Set(conversationReaderIds(db, ctx.businessId, conv));
      if (mentions.some((id) => !readers.has(id))) {
        throw new HttpServiceError(400, NOT_A_READER[conv.kind]);
      }
    }

    const nowIso = new Date().toISOString();
    if (conv.spaceId !== null) ensureSpaceConversation(db, ctx.businessId, conv.spaceId, nowIso);
    if (conv.record) ensureRecordConversation(db, ctx.businessId, conv.id, ctx.userId, nowIso);
    const seq = nextSeq(db, ctx.businessId, conv.id, nowIso);
    const id = `msg_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO conversation_messages (id, business_id, conversation_id, seq, kind, author_user_id, body, reply_to_seq, mentions_json, client_key, created_at_iso)
       VALUES (?, ?, ?, ?, 'text', ?, ?, ?, ?, ?, ?)`
    ).run(id, ctx.businessId, conv.id, seq, ctx.userId, body, replyToSeq, JSON.stringify(mentions), clientKey, nowIso);
    attachFiles(db, { businessId: ctx.businessId, conversationId: conv.id, userId: ctx.userId, messageId: id, nowIso }, fileIds);
    keyMessage(db, ctx.businessId, id, body);
    if (conv.record) followRecordConversation(db, ctx, { id: conv.id, record: conv.record }, { seq, mentions, nowIso });
    return oneMessage(db, ctx, id, names);
  });
}

const messageRow = (db: DatabaseSync, businessId: string, messageId: unknown): MessageRow | undefined =>
  db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM conversation_messages WHERE id = ? AND business_id = ?`).get(String(messageId ?? ''), businessId) as
    | MessageRow
    | undefined;

const oneMessage = (db: DatabaseSync, ctx: EffectivePermissionContext, messageId: string, names: Map<string, string>): ConversationMessage =>
  toMessages(db, ctx, [messageRow(db, ctx.businessId, messageId)!], names)[0];

/** A message this person may read, with its conversation. One they may not read is "not found", whoever they are. */
function knownMessage(db: DatabaseSync, ctx: EffectivePermissionContext, messageId: unknown): { message: MessageRow; conv: Known } {
  const gone = new HttpServiceError(404, 'پیام پیدا نشد.');
  const message = ctx.active ? messageRow(db, ctx.businessId, messageId) : undefined;
  if (!message || message.kind !== 'text') throw gone;
  try {
    return { message, conv: known(db, ctx, message.conversation_id) };
  } catch {
    throw gone;
  }
}

function ownMessage(db: DatabaseSync, ctx: EffectivePermissionContext, messageId: unknown, refusal: string): { message: MessageRow; conv: Known } {
  const found = knownMessage(db, ctx, messageId);
  if (found.message.author_user_id !== ctx.userId) throw new HttpServiceError(403, refusal);
  mustWrite(found.conv);
  return found;
}

/** Keeps what a message said until now. It was said where the message is; once the message is moved, the move writes down where that was. */
const keepEarlierText = (db: DatabaseSync, businessId: string, message: MessageRow, reason: 'edit' | 'remove', nowIso: string): void => {
  db.prepare('INSERT INTO conversation_message_revisions (id, business_id, message_id, body, reason, replaced_at_iso) VALUES (?, ?, ?, ?, ?, ?)').run(
    `rev_${crypto.randomUUID()}`, businessId, message.id, message.body, reason, nowIso
  );
};

/** The writer changes their own message. The text it had stays readable for the people of the group. */
export function editMessageTx(db: DatabaseSync, actor: LifecycleActor, messageId: string, input: { body: unknown }): ConversationMessage {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const { message } = ownMessage(db, ctx, messageId, 'پیام را فقط نویسنده‌اش تغییر می‌دهد.');
    if (message.removed_at_iso !== null) throw new HttpServiceError(409, 'این پیام برداشته شده است.');
    const body = cleanBody(input.body);
    if (body !== message.body) {
      const nowIso = new Date().toISOString();
      keepEarlierText(db, ctx.businessId, message, 'edit', nowIso);
      db.prepare('UPDATE conversation_messages SET body = ?, edited_at_iso = ? WHERE id = ? AND business_id = ?').run(body, nowIso, message.id, ctx.businessId);
      keyMessage(db, ctx.businessId, message.id, body);
      markConversationChanged(message.conversation_id);
    }
    return oneMessage(db, ctx, message.id, namesOf(db, ctx.businessId));
  });
}

/** The writer takes their own message back. Its place in the conversation stays; its text is given to nobody. */
export function removeMessageTx(db: DatabaseSync, actor: LifecycleActor, messageId: string): ConversationMessage {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const { message } = ownMessage(db, ctx, messageId, 'پیام را فقط نویسنده‌اش برمی‌دارد.');
    if (message.removed_at_iso === null) {
      const nowIso = new Date().toISOString();
      keepEarlierText(db, ctx.businessId, message, 'remove', nowIso);
      db.prepare("UPDATE conversation_messages SET body = '', search_text = '', removed_at_iso = ? WHERE id = ? AND business_id = ?").run(
        nowIso, message.id, ctx.businessId
      );
      dropMarksOf(db, ctx.businessId, message.id);
      markConversationChanged(message.conversation_id);
    }
    return oneMessage(db, ctx, message.id, namesOf(db, ctx.businessId));
  });
}

/**
 * What a changed message said before, oldest first. Nothing for a message that was taken back. What
 * it said in a conversation it was since moved out of is given only to somebody who reads that one too.
 */
export function messageRevisions(db: DatabaseSync, actor: LifecycleActor, messageId: string): MessageRevision[] {
  const ctx = resolveEffectiveAuthContext(db, actor);
  const { message } = knownMessage(db, ctx, messageId);
  if (message.removed_at_iso !== null) return [];
  const rows = db
    .prepare(
      `SELECT body, replaced_at_iso, conversation_id FROM conversation_message_revisions
       WHERE message_id = ? AND business_id = ? AND reason = 'edit' ORDER BY replaced_at_iso, rowid`
    )
    .all(message.id, ctx.businessId) as Array<{ body: string; replaced_at_iso: string; conversation_id: string | null }>;
  const tell = placeTeller(db, ctx);
  return rows
    .filter((r) => r.conversation_id === null || r.conversation_id === message.conversation_id || tell(r.conversation_id) !== null)
    .map((r) => ({ body: r.body, replacedAtIso: r.replaced_at_iso }));
}

/** A message this person may take to another conversation: their own, or one written in a group they arrange. */
function movable(db: DatabaseSync, ctx: EffectivePermissionContext, messageId: unknown): { message: MessageRow; conv: Known } {
  const found = knownMessage(db, ctx, messageId);
  mustWrite(found.conv);
  const arranges = found.conv.spaceId !== null && spaceAccessFor(db, ctx, found.conv.spaceId).mayManage;
  if (found.message.author_user_id !== ctx.userId && !arranges) throw new HttpServiceError(403, 'پیام را نویسنده‌اش یا مدیر گروه به جای دیگر می‌برد.');
  if (found.message.removed_at_iso !== null) throw new HttpServiceError(409, 'این پیام برداشته شده است.');
  return found;
}

/**
 * The writer of a message somebody else is moving, as the one who must be able to follow it. Nobody
 * when the mover is the writer, or when the writer's account is off: they read nothing anywhere, and
 * their words are the group's to arrange.
 */
function writerToFollow(db: DatabaseSync, ctx: EffectivePermissionContext, message: MessageRow): EffectivePermissionContext | null {
  if (!message.author_user_id || message.author_user_id === ctx.userId) return null;
  const writer = db.prepare('SELECT id, role FROM users WHERE id = ? AND business_id = ?').get(message.author_user_id, ctx.businessId) as
    | { id: string; role: LifecycleActor['role'] }
    | undefined;
  if (!writer) return null;
  const theirs = resolveEffectiveAuthContext(db, { userId: writer.id, businessId: ctx.businessId, role: writer.role });
  return theirs.active ? theirs : null;
}

/**
 * Takes a message to another conversation. The message itself goes, to the end of that conversation:
 * its id, its files, its bookmarks and what it said before go with it. A line stays in its old
 * place, under its old number. Reactions and the pin were the old place's and stay behind.
 *
 * Nobody's words go where they cannot follow them: the writer must read the new place. And the new
 * place is one the mover reads and writes in, asked the same way as for any message written there.
 */
export function moveMessageTx(db: DatabaseSync, actor: LifecycleActor, messageId: string, input: { toConversationId: unknown }): ConversationMessage {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const { message, conv: from } = movable(db, ctx, messageId);
    const to = known(db, ctx, input.toConversationId);
    const names = namesOf(db, ctx.businessId);
    // It is there already: asked twice, or asked for the place it is in.
    if (to.id === from.id) return oneMessage(db, ctx, message.id, names);
    mustWrite(to);
    const writer = writerToFollow(db, ctx, message);
    if (writer) {
      try {
        known(db, writer, to.id);
      } catch {
        throw new HttpServiceError(409, 'نویسندهٔ این پیام آن گفت‌وگو را نمی‌خواند؛ پیامش به آن‌جا برده نمی‌شود.');
      }
    }

    const nowIso = new Date().toISOString();
    if (to.spaceId !== null) ensureSpaceConversation(db, ctx.businessId, to.spaceId, nowIso);
    if (to.record) ensureRecordConversation(db, ctx.businessId, to.id, ctx.userId, nowIso);
    const seq = nextSeq(db, ctx.businessId, to.id, nowIso);
    // Only the people of the new place stay named in it.
    const named = parseIds(message.mentions_json);
    const readers = named.length > 0 ? new Set(conversationReaderIds(db, ctx.businessId, to)) : new Set<string>();
    const mentions = named.filter((id) => readers.has(id));
    const earlier = movedOf(message);
    const record: MovedRecord = {
      writtenAtIso: earlier?.writtenAtIso ?? message.created_at_iso,
      steps: [...(earlier?.steps ?? []), { from: from.id, fromSeq: message.seq, byUserId: ctx.userId, atIso: nowIso }],
    };
    const key = (db.prepare('SELECT client_key FROM conversation_messages WHERE id = ? AND business_id = ?').get(message.id, ctx.businessId) as { client_key: string | null })
      .client_key;

    db.prepare(
      `UPDATE conversation_messages
       SET conversation_id = ?, seq = ?, reply_to_seq = NULL, mentions_json = ?, client_key = NULL, created_at_iso = ?, moved_json = ?
       WHERE id = ? AND business_id = ?`
    ).run(to.id, seq, JSON.stringify(mentions), nowIso, JSON.stringify(record), message.id, ctx.businessId);
    // The line in its old place keeps the number, the moment and the sender's key of the message, so an
    // answer to it still has something to point at and a message sent again is not written twice.
    db.prepare(
      `INSERT INTO conversation_messages (id, business_id, conversation_id, seq, kind, author_user_id, body, event_json, client_key, created_at_iso)
       VALUES (?, ?, ?, ?, 'event', ?, '', ?, ?, ?)`
    ).run(
      `msg_${crypto.randomUUID()}`, ctx.businessId, from.id, message.seq, message.author_user_id,
      JSON.stringify({ type: 'moved', messageId: message.id, byUserId: ctx.userId, atIso: nowIso }), key, message.created_at_iso
    );
    // What it said until now was said in the old place, and stays that place's to read.
    db.prepare('UPDATE conversation_message_revisions SET conversation_id = ? WHERE message_id = ? AND business_id = ? AND conversation_id IS NULL').run(
      from.id, message.id, ctx.businessId
    );
    db.prepare('UPDATE collab_files SET conversation_id = ? WHERE message_id = ? AND business_id = ?').run(to.id, message.id, ctx.businessId);
    carryMarksTo(db, ctx.businessId, message.id, to.id);
    if (to.record) {
      const told = message.author_user_id ? [...mentions, message.author_user_id] : mentions;
      followRecordConversation(db, ctx, { id: to.id, record: to.record }, { seq, mentions: told, nowIso });
    }
    // The mover has seen what they brought, when they had seen all that was there before it.
    const skipped = db
      .prepare(
        `SELECT COUNT(*) AS n FROM conversation_messages
         WHERE conversation_id = ? AND business_id = ? AND seq > ? AND seq < ? AND kind = 'text' AND removed_at_iso IS NULL
           AND (author_user_id IS NULL OR author_user_id <> ?)`
      )
      .get(to.id, ctx.businessId, lastReadOf(db, ctx.businessId, to.id, ctx.userId), seq, ctx.userId) as { n: number };
    if (skipped.n === 0) {
      db.prepare(
        `INSERT INTO conversation_reads (conversation_id, business_id, user_id, last_read_seq, updated_at_iso) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (conversation_id, user_id) DO UPDATE SET
           last_read_seq = MAX(last_read_seq, excluded.last_read_seq), updated_at_iso = excluded.updated_at_iso`
      ).run(to.id, ctx.businessId, ctx.userId, seq, nowIso);
    }
    markConversationChanged(from.id);
    return oneMessage(db, ctx, message.id, names);
  });
}

/**
 * Where this message may be taken by the asker: the groups they write in (by name), what they and a
 * few colleagues write to each other, and the records whose conversation they are told of. Never the
 * place it is in, and, for somebody else's message, only what its writer reads too.
 */
export function movePlaces(db: DatabaseSync, actor: LifecycleActor, messageId: string): TalkPlace[] {
  const ctx = resolveEffectiveAuthContext(db, actor);
  const { message, conv } = movable(db, ctx, messageId);
  const writer = writerToFollow(db, ctx, message);
  const theirs = writer ? readableConversations(db, writer) : null;
  const tell = placeTeller(db, ctx);
  const told = (ids: string[]): TalkPlace[] => ids.filter((id) => id !== conv.id && (!theirs || theirs.has(id))).flatMap((id) => tell(id) ?? []);
  const groups = told(readableSpaces(db, ctx).filter((space) => space.mayPost).map((space) => conversationIdOfSpace(space.id)));
  return [
    ...groups.sort((a, b) => a.name.localeCompare(b.name, 'fa')),
    ...told(directConversationIds(db, ctx)),
    ...told(followedRecordConversations(db, ctx).map((c) => c.id)),
  ];
}

const yesOrNo = (value: unknown): boolean => {
  if (typeof value !== 'boolean') throw new HttpServiceError(400, 'درخواست کامل نیست. دوباره تلاش کنید.');
  return value;
};

/** A message its writer took back carries nothing new. */
const mustStand = (message: MessageRow): void => {
  if (message.removed_at_iso !== null) throw new HttpServiceError(409, 'این پیام برداشته شده است.');
};

const placeOf = (ctx: EffectivePermissionContext, message: MessageRow): MarkPlace => ({
  businessId: ctx.businessId,
  conversationId: message.conversation_id,
  messageId: message.id,
  userId: ctx.userId,
  nowIso: new Date().toISOString(),
});

/** One person answers a message with one of the reactions the app offers, or takes their own back. Every reader sees it. */
export function setReactionTx(db: DatabaseSync, actor: LifecycleActor, messageId: string, input: { emoji: unknown; on: unknown }): ConversationMessage {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const { message, conv } = knownMessage(db, ctx, messageId);
    mustWrite(conv);
    mustStand(message);
    const emoji = REACTIONS.find((offered) => offered === input.emoji);
    if (!emoji) throw new HttpServiceError(400, 'این واکنش در فهرست نیست.');
    if (putReaction(db, placeOf(ctx, message), emoji, yesOrNo(input.on))) markConversationChanged(conv.id);
    return oneMessage(db, ctx, message.id, namesOf(db, ctx.businessId));
  });
}

/** Keeps a message at the top of its conversation for every reader, or lets it go. Whoever may write there may do either. */
export function setPinTx(db: DatabaseSync, actor: LifecycleActor, messageId: string, input: { on: unknown }): ConversationMessage {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const { message, conv } = knownMessage(db, ctx, messageId);
    mustWrite(conv);
    mustStand(message);
    const on = yesOrNo(input.on);
    if (on && !isPinned(db, ctx.businessId, message.id) && pinCount(db, ctx.businessId, conv.id) >= PINS_MAX) {
      throw new HttpServiceError(409, `در هر گفت‌وگو تا ${PINS_MAX.toLocaleString('fa-IR')} پیام سنجاق می‌شود. اول یکی را بردارید.`);
    }
    if (putPin(db, placeOf(ctx, message), on)) markConversationChanged(conv.id);
    return oneMessage(db, ctx, message.id, namesOf(db, ctx.businessId));
  });
}

/** The pinned messages of a conversation, for whoever reads it: the newest pin first. */
export function listPins(db: DatabaseSync, actor: LifecycleActor, conversationId: string): PinnedMessage[] {
  const ctx = resolveEffectiveAuthContext(db, actor);
  const conv = known(db, ctx, conversationId);
  const names = namesOf(db, ctx.businessId);
  const pins = pinRows(db, ctx.businessId, conv.id);
  // A pin always has its message: taking a message back takes its pin with it.
  const messages = toMessages(db, ctx, pins.map((pin) => messageRow(db, ctx.businessId, pin.message_id)!), names);
  return pins.map((pin, i) => ({
    message: messages[i],
    pinnedByUserId: pin.pinned_by_user_id,
    pinnedByName: names.get(pin.pinned_by_user_id) ?? '',
    pinnedAtIso: pin.pinned_at_iso,
  }));
}

/** A reader keeps a message for themselves, or lets it go. Nobody else is told, so it changes nothing for the others. */
export function setBookmarkTx(db: DatabaseSync, actor: LifecycleActor, messageId: string, input: { on: unknown }): ConversationMessage {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const { message } = knownMessage(db, ctx, messageId);
    mustStand(message);
    putBookmark(db, placeOf(ctx, message), yesOrNo(input.on));
    return oneMessage(db, ctx, message.id, namesOf(db, ctx.businessId));
  });
}

/** A message with where it was said, for a list that gathers messages of many conversations. */
const placed = (db: DatabaseSync, businessId: string, place: ReadPlace, message: ConversationMessage): PlacedMessage => ({
  conversationId: place.id,
  kind: place.kind,
  spaceId: place.spaceId,
  ...(place.record ? { record: place.record } : {}),
  people: place.kind === 'direct' ? directPeople(db, businessId, place.id) : [],
  message,
});

/**
 * What this person kept, the newest first, each with where it was said. Whether they still read that
 * conversation is asked now: a bookmark in one they have left shows nothing until they are back in it.
 */
export function listBookmarks(db: DatabaseSync, actor: LifecycleActor): BookmarkedMessage[] {
  const ctx = resolveEffectiveAuthContext(db, actor);
  const names = namesOf(db, ctx.businessId);
  const asked = new Map<string, Known | null>();
  const readable = (conversationId: string): Known | null => {
    if (!asked.has(conversationId)) {
      try {
        asked.set(conversationId, known(db, ctx, conversationId));
      } catch {
        asked.set(conversationId, null);
      }
    }
    return asked.get(conversationId)!;
  };
  const kept = bookmarkRows(db, ctx.businessId, ctx.userId, BOOKMARKS_SHOWN).flatMap((saved) => {
    const row = messageRow(db, ctx.businessId, saved.message_id);
    const conv = row ? readable(row.conversation_id) : null;
    return row && conv ? [{ saved, row, conv }] : [];
  });
  const messages = toMessages(db, ctx, kept.map((k) => k.row), names);
  return kept.map(({ saved, conv }, i) => ({ ...placed(db, ctx.businessId, readPlaceOf(conv), messages[i]), savedAtIso: saved.created_at_iso }));
}

export interface SearchRequest {
  /** The words looked for. */
  q: unknown;
  /** One conversation to look in; with nothing, every conversation the asker reads. */
  conversationId?: unknown;
  /** Where the page before this one stopped (`MessageSearchPage.next`). */
  before?: unknown;
  limit?: unknown;
}

/**
 * The messages that hold these words, newest first, in what the asker reads now.
 *
 * Which conversations are looked in is settled first, by the same answers that open a conversation,
 * and only then is any text compared; so nothing of a conversation the asker does not read is told,
 * not even that the words are there. A message that was taken back is not found, and a changed one
 * is found by what it says now. It is only a way to find: nothing is marked as read.
 */
export function searchConversations(db: DatabaseSync, actor: LifecycleActor, request: SearchRequest): MessageSearchPage {
  const ctx = resolveEffectiveAuthContext(db, actor);
  const key = typeof request.q === 'string' ? searchKey(request.q.slice(0, SEARCH_MAX * 8)) : '';
  const letters = Array.from(key).length;
  if (letters < SEARCH_MIN) throw new HttpServiceError(400, 'برای جست‌وجو دست‌کم دو حرف بنویسید.');
  if (letters > SEARCH_MAX) throw new HttpServiceError(400, 'متن جست‌وجو بلند است. کوتاه‌ترش کنید.');
  const limit = Math.min(Math.max(wholeNumber(request.limit) ?? SEARCH_PAGE, 1), SEARCH_PAGE_MAX);
  let from: { iso: string; id: string } | null = null;
  if (request.before !== undefined && request.before !== null && request.before !== '') {
    const given = typeof request.before === 'string' ? SEARCH_PLACE.exec(request.before) : null;
    if (!given) throw new HttpServiceError(400, 'ادامهٔ این جست‌وجو پیدا نشد. دوباره جست‌وجو کنید.');
    from = { iso: given[1], id: given[2] };
  }

  const one = request.conversationId;
  const places: Map<string, ReadPlace> =
    one === undefined || one === null || one === '' ? readableConversations(db, ctx) : new Map([readPlaceOf(known(db, ctx, one))].map((p) => [p.id, p]));
  if (places.size === 0) return { hits: [], next: null };

  const rows = db
    .prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM conversation_messages
       WHERE business_id = ? AND kind = 'text' AND removed_at_iso IS NULL
         AND conversation_id IN (SELECT value FROM json_each(?))
         AND instr(search_text, ?) > 0
         ${from ? 'AND (created_at_iso < ? OR (created_at_iso = ? AND id < ?))' : ''}
       ORDER BY created_at_iso DESC, id DESC LIMIT ?`
    )
    .all(ctx.businessId, JSON.stringify([...places.keys()]), key, ...(from ? [from.iso, from.iso, from.id] : []), limit + 1) as unknown as MessageRow[];
  const shown = rows.slice(0, limit);
  const messages = toMessages(db, ctx, shown, namesOf(db, ctx.businessId));
  const last = shown[shown.length - 1];
  return {
    hits: shown.map((row, i) => placed(db, ctx.businessId, places.get(row.conversation_id)!, messages[i])),
    next: rows.length > limit && last ? `${last.created_at_iso}|${last.id}` : null,
  };
}

/** Remembers how far this person has read. It only moves forward, and never past the last message. */
export function markConversationReadTx(db: DatabaseSync, actor: LifecycleActor, conversationId: string, seq: unknown): { lastReadSeq: number } {
  return runInTransaction(db, () => {
    const ctx = resolveEffectiveAuthContext(db, actor);
    const conv = known(db, ctx, conversationId);
    if (!conv.row) return { lastReadSeq: 0 };
    const upTo = Math.min(wholeNumber(seq) ?? 0, conv.row.last_seq);
    db.prepare(
      `INSERT INTO conversation_reads (conversation_id, business_id, user_id, last_read_seq, updated_at_iso) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (conversation_id, user_id) DO UPDATE SET
         last_read_seq = MAX(last_read_seq, excluded.last_read_seq), updated_at_iso = excluded.updated_at_iso`
    ).run(conv.id, ctx.businessId, ctx.userId, upTo, new Date().toISOString());
    markPersonRead(ctx.businessId, ctx.userId);
    return { lastReadSeq: lastReadOf(db, ctx.businessId, conv.id, ctx.userId) };
  });
}
