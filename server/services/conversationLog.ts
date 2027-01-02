import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { conversationIdOfSpace, type ConversationEventType } from '../../src/types/conversations.ts';
import { markConversationChanged } from './conversationMark.ts';

/**
 * The lowest layer of a group's conversation: its row, its running number, and the notes the system
 * itself writes in it. Nothing here asks who is calling; the callers (the group service and the
 * conversation service) have already decided that, and call this inside their own transaction.
 */

/** Makes sure the group's conversation is there, and gives its id. */
export function ensureSpaceConversation(db: DatabaseSync, businessId: string, spaceId: string, nowIso: string): string {
  const id = conversationIdOfSpace(spaceId);
  db.prepare(`INSERT OR IGNORE INTO conversations (id, business_id, kind, space_id, created_at_iso) VALUES (?, ?, 'space', ?, ?)`).run(
    id, businessId, spaceId, nowIso
  );
  return id;
}

/** Makes sure the conversation of a record is there. Whether the record may be seen was asked before. */
export function ensureRecordConversation(db: DatabaseSync, businessId: string, conversationId: string, userId: string, nowIso: string): void {
  db.prepare(`INSERT OR IGNORE INTO conversations (id, business_id, kind, created_by_user_id, created_at_iso) VALUES (?, ?, 'record', ?, ?)`).run(
    conversationId, businessId, userId, nowIso
  );
}

/** Takes the next running number of a conversation. */
export function nextSeq(db: DatabaseSync, businessId: string, conversationId: string, nowIso: string): number {
  const row = db
    .prepare('UPDATE conversations SET last_seq = last_seq + 1, last_message_at_iso = ? WHERE id = ? AND business_id = ? RETURNING last_seq')
    .get(nowIso, conversationId, businessId) as { last_seq: number } | undefined;
  if (!row) throw new Error('conversation row is missing');
  // Open screens of the group's people are told; if the writer's transaction is undone they only look once for nothing.
  markConversationChanged(conversationId);
  return row.last_seq;
}

export interface SpaceEvent {
  type: ConversationEventType;
  /** Whom it is about; nobody for closing and opening again. */
  userId: string | null;
  byUserId: string;
}

/** Writes in the group's conversation that something happened to the group itself. */
export function sayInSpace(db: DatabaseSync, businessId: string, spaceId: string, event: SpaceEvent, nowIso = new Date().toISOString()): void {
  const conversationId = ensureSpaceConversation(db, businessId, spaceId, nowIso);
  const seq = nextSeq(db, businessId, conversationId, nowIso);
  db.prepare(
    `INSERT INTO conversation_messages (id, business_id, conversation_id, seq, kind, author_user_id, body, event_json, created_at_iso)
     VALUES (?, ?, ?, ?, 'event', ?, '', ?, ?)`
  ).run(`msg_${crypto.randomUUID()}`, businessId, conversationId, seq, event.byUserId, JSON.stringify({ type: event.type, userId: event.userId }), nowIso);
}

/** A person who has just come into a group starts with nothing marked as new. */
export function startReadingFromNow(db: DatabaseSync, businessId: string, spaceId: string, userId: string, nowIso: string): void {
  const conversationId = ensureSpaceConversation(db, businessId, spaceId, nowIso);
  db.prepare(
    `INSERT INTO conversation_reads (conversation_id, business_id, user_id, last_read_seq, updated_at_iso)
     VALUES (?, ?, ?, (SELECT last_seq FROM conversations WHERE id = ? AND business_id = ?), ?)
     ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_seq = excluded.last_read_seq, updated_at_iso = excluded.updated_at_iso`
  ).run(conversationId, businessId, userId, conversationId, businessId, nowIso);
}
