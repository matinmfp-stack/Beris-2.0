import type { DatabaseSync } from 'node:sqlite';
import { searchKey } from '../../src/lib/messageSearch.ts';

/**
 * What a message is found by: its own words and the names of the files it carries, under one key.
 * A recording made in the program has no name a person gave it, so it adds nothing.
 * Only the lowest layer is here; who may search what is the conversation service's question.
 */
export const messageSearchText = (body: string, fileNames: readonly string[]): string => searchKey([body, ...fileNames].join(' '));

/** The names of the files that went with a message, in the order they were picked. */
export const fileNamesOf = (db: DatabaseSync, businessId: string, messageId: string): string[] =>
  (
    db
      .prepare("SELECT name FROM collab_files WHERE business_id = ? AND message_id = ? AND status = 'ready' AND voice = 0 ORDER BY position, rowid")
      .all(businessId, messageId) as Array<{ name: string }>
  ).map((file) => file.name);

/** Writes the key of one message again, from what it says now. */
export function keyMessage(db: DatabaseSync, businessId: string, messageId: string, body: string): void {
  db.prepare('UPDATE conversation_messages SET search_text = ? WHERE id = ? AND business_id = ?').run(
    messageSearchText(body, fileNamesOf(db, businessId, messageId)), messageId, businessId
  );
}

/** Gives every message that stands its key: for messages written before searching was there. */
export function keyAllMessages(db: DatabaseSync): void {
  const names = new Map<string, string[]>();
  const files = db
    .prepare("SELECT message_id, name FROM collab_files WHERE message_id IS NOT NULL AND status = 'ready' AND voice = 0 ORDER BY message_id, position, rowid")
    .all() as Array<{ message_id: string; name: string }>;
  for (const file of files) names.set(file.message_id, [...(names.get(file.message_id) ?? []), file.name]);
  const write = db.prepare('UPDATE conversation_messages SET search_text = ? WHERE id = ?');
  const rows = db.prepare("SELECT id, body FROM conversation_messages WHERE kind = 'text' AND removed_at_iso IS NULL").all() as Array<{ id: string; body: string }>;
  for (const row of rows) write.run(messageSearchText(row.body, names.get(row.id) ?? []), row.id);
}
