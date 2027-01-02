import type { DatabaseSync } from 'node:sqlite';
import { REACTIONS, type MessageReaction } from '../../src/types/conversations.ts';

/**
 * What readers put on a message: a reaction and a pin, seen by everybody who reads the conversation,
 * and a bookmark, seen by the person who made it and by nobody else. Nothing here decides who may
 * do any of it: every caller has asked `knownConversation` first.
 */
export interface MessageMarks {
  reactions: MessageReaction[];
  pinned: boolean;
  bookmarked: boolean;
}

/** Where a mark goes: which message of which conversation, and who makes it. */
export interface MarkPlace {
  businessId: string;
  conversationId: string;
  messageId: string;
  userId: string;
  nowIso: string;
}

const changed = (result: { changes: number | bigint }): boolean => Number(result.changes) > 0;

/** The marks of these messages as one person sees them: everybody's reactions and pins, their own bookmarks. */
export function marksByMessage(
  db: DatabaseSync,
  businessId: string,
  myUserId: string,
  messageIds: string[],
  names: Map<string, string>
): Map<string, MessageMarks> {
  const found = new Map<string, MessageMarks>(messageIds.map((id) => [id, { reactions: [], pinned: false, bookmarked: false }]));
  if (messageIds.length === 0) return found;
  const these = messageIds.map(() => '?').join(', ');
  const reacted = db
    .prepare(`SELECT message_id, user_id, emoji FROM conversation_reactions WHERE business_id = ? AND message_id IN (${these}) ORDER BY created_at_iso, rowid`)
    .all(businessId, ...messageIds) as Array<{ message_id: string; user_id: string; emoji: string }>;
  for (const [messageId, marks] of found) {
    const mine = reacted.filter((r) => r.message_id === messageId);
    marks.reactions = REACTIONS.flatMap((emoji) => {
      const people = mine.filter((r) => r.emoji === emoji);
      return people.length === 0
        ? []
        : [{ emoji, count: people.length, mine: people.some((r) => r.user_id === myUserId), names: people.map((r) => names.get(r.user_id) ?? '') }];
    });
  }
  const pinned = db
    .prepare(`SELECT message_id FROM conversation_pins WHERE business_id = ? AND message_id IN (${these})`)
    .all(businessId, ...messageIds) as Array<{ message_id: string }>;
  for (const row of pinned) found.get(row.message_id)!.pinned = true;
  const kept = db
    .prepare(`SELECT message_id FROM conversation_bookmarks WHERE business_id = ? AND user_id = ? AND message_id IN (${these})`)
    .all(businessId, myUserId, ...messageIds) as Array<{ message_id: string }>;
  for (const row of kept) found.get(row.message_id)!.bookmarked = true;
  return found;
}

/** Puts a reaction of one person on a message, or takes it off. True when something changed. */
export function putReaction(db: DatabaseSync, at: MarkPlace, emoji: string, on: boolean): boolean {
  return changed(
    on
      ? db
          .prepare('INSERT OR IGNORE INTO conversation_reactions (message_id, business_id, conversation_id, user_id, emoji, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)')
          .run(at.messageId, at.businessId, at.conversationId, at.userId, emoji, at.nowIso)
      : db
          .prepare('DELETE FROM conversation_reactions WHERE message_id = ? AND business_id = ? AND user_id = ? AND emoji = ?')
          .run(at.messageId, at.businessId, at.userId, emoji)
  );
}

export const isPinned = (db: DatabaseSync, businessId: string, messageId: string): boolean =>
  db.prepare('SELECT 1 FROM conversation_pins WHERE message_id = ? AND business_id = ?').get(messageId, businessId) !== undefined;

export const pinCount = (db: DatabaseSync, businessId: string, conversationId: string): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM conversation_pins WHERE conversation_id = ? AND business_id = ?').get(conversationId, businessId) as { n: number }).n;

/** Pins a message for every reader, or unpins it. Whoever pinned first stays the one who pinned. True when something changed. */
export function putPin(db: DatabaseSync, at: MarkPlace, on: boolean): boolean {
  return changed(
    on
      ? db
          .prepare('INSERT OR IGNORE INTO conversation_pins (message_id, business_id, conversation_id, pinned_by_user_id, pinned_at_iso) VALUES (?, ?, ?, ?, ?)')
          .run(at.messageId, at.businessId, at.conversationId, at.userId, at.nowIso)
      : db.prepare('DELETE FROM conversation_pins WHERE message_id = ? AND business_id = ?').run(at.messageId, at.businessId)
  );
}

export interface PinRow {
  message_id: string;
  pinned_by_user_id: string;
  pinned_at_iso: string;
}
/** The pins of one conversation, the newest first. */
export const pinRows = (db: DatabaseSync, businessId: string, conversationId: string): PinRow[] =>
  db
    .prepare(
      `SELECT message_id, pinned_by_user_id, pinned_at_iso FROM conversation_pins
       WHERE conversation_id = ? AND business_id = ? ORDER BY pinned_at_iso DESC, rowid DESC`
    )
    .all(conversationId, businessId) as unknown as PinRow[];

/** Keeps a message for one person, or lets it go. Only their own row is ever touched. */
export function putBookmark(db: DatabaseSync, at: MarkPlace, on: boolean): void {
  if (on) {
    db.prepare('INSERT OR IGNORE INTO conversation_bookmarks (user_id, message_id, business_id, conversation_id, created_at_iso) VALUES (?, ?, ?, ?, ?)').run(
      at.userId, at.messageId, at.businessId, at.conversationId, at.nowIso
    );
  } else {
    db.prepare('DELETE FROM conversation_bookmarks WHERE user_id = ? AND message_id = ? AND business_id = ?').run(at.userId, at.messageId, at.businessId);
  }
}

export interface BookmarkRow {
  message_id: string;
  created_at_iso: string;
}
/** What one person kept, the newest first. */
export const bookmarkRows = (db: DatabaseSync, businessId: string, userId: string, limit: number): BookmarkRow[] =>
  db
    .prepare(
      `SELECT message_id, created_at_iso FROM conversation_bookmarks
       WHERE business_id = ? AND user_id = ? ORDER BY created_at_iso DESC, rowid DESC LIMIT ?`
    )
    .all(businessId, userId, limit) as unknown as BookmarkRow[];

/**
 * A message that is taken to another conversation leaves behind what the people of the old place put
 * on it for each other (reactions, its pin). A bookmark is its maker's own and goes with the message;
 * it shows again only to somebody who reads the new place.
 */
export function carryMarksTo(db: DatabaseSync, businessId: string, messageId: string, conversationId: string): void {
  for (const table of ['conversation_reactions', 'conversation_pins']) {
    db.prepare(`DELETE FROM ${table} WHERE message_id = ? AND business_id = ?`).run(messageId, businessId);
  }
  db.prepare('UPDATE conversation_bookmarks SET conversation_id = ? WHERE message_id = ? AND business_id = ?').run(conversationId, messageId, businessId);
}

/** A message its writer took back carries nothing any more: no reaction, no pin, and it is nobody's bookmark. */
export function dropMarksOf(db: DatabaseSync, businessId: string, messageId: string): void {
  for (const table of ['conversation_reactions', 'conversation_pins', 'conversation_bookmarks']) {
    db.prepare(`DELETE FROM ${table} WHERE message_id = ? AND business_id = ?`).run(messageId, businessId);
  }
}
