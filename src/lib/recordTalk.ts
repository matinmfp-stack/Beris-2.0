import { createPersianMatcher } from '../engine/persian.ts';
import { conversationIdOfRecord, type ConversationSummary, type RecordRef, type RecordType } from '../types/conversations.ts';

/** The conversation of one record (a customer, an invoice, goods, a task), as the list shows it. */
export interface RecordRow {
  id: string;
  /** The record by its own name. */
  title: string;
  /** What kind of thing it is. */
  about: string;
  unread: number;
  mentions: number;
  record: RecordRef;
}

/**
 * The record conversations out of everything a person is told about, in the server's order, cut down
 * by a word of the name or of the kind. One the server did not name is left out: nothing is made up for it.
 */
export function recordRows(list: readonly ConversationSummary[], typed = ''): RecordRow[] {
  const word = typed.trim();
  const matches = word ? createPersianMatcher(word) : () => true;
  return list
    .flatMap((c) =>
      c.record
        ? [{ id: c.id, title: c.record.label, about: c.record.what, unread: c.unread, mentions: c.mentions, record: { type: c.record.type, id: c.record.id } }]
        : []
    )
    .filter((row) => matches(row.title) || matches(row.about));
}

/** What is new about one record, for the button on the record's own screen. */
export function recordNews(list: readonly ConversationSummary[], type: RecordType, id: string): { unread: number; mentions: number } {
  const found = list.find((c) => c.kind === 'record' && c.id === conversationIdOfRecord(type, id));
  return { unread: found?.unread ?? 0, mentions: found?.mentions ?? 0 };
}
