import type { DatabaseSync } from 'node:sqlite';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import { conversationIdOfSpace, isDirectConversation } from '../../src/types/conversations.ts';
import { directReaderIds } from './directConversations.ts';
import { HttpServiceError } from './invoiceLifecycleService.ts';
import { spaceAccessFor, spaceReaderIds } from './spaceService.ts';

/**
 * Who reads and who writes a conversation, asked again at every call, so a person who is taken out,
 * or whose account is turned off, loses the conversation and its files at once.
 *
 * A group's conversation is never decided here: it is the group's own answer (`spaceAccessFor`).
 * A direct conversation is read by the people listed for it and by nobody else, whatever their role.
 */
export interface ConversationRow {
  id: string;
  last_seq: number;
  last_message_at_iso: string | null;
}

export interface KnownConversation {
  id: string;
  kind: 'space' | 'direct';
  /** The group it belongs to; a direct conversation has none. */
  spaceId: string | null;
  access: { mayRead: boolean; mayPost: boolean; archived: boolean };
  /** Not there until the first thing is written in the conversation. */
  row: ConversationRow | undefined;
}

const notFound = (): HttpServiceError => new HttpServiceError(404, 'گفت‌وگو پیدا نشد.');

/** The conversation, if this person reads it. Anything else is "not found", or "join first" for whoever arranges the group. */
export function knownConversation(db: DatabaseSync, ctx: EffectivePermissionContext, conversationId: unknown): KnownConversation {
  const id = typeof conversationId === 'string' ? conversationId : '';
  if (!ctx.active) throw notFound();
  if (isDirectConversation(id)) {
    // One answer for "no such conversation" and "not one of its people".
    const mine = db
      .prepare(
        `SELECT c.id, c.last_seq, c.last_message_at_iso FROM conversations c
         JOIN conversation_members m ON m.conversation_id = c.id AND m.business_id = c.business_id
         WHERE c.id = ? AND c.business_id = ? AND c.kind = 'direct' AND m.user_id = ?`
      )
      .get(id, ctx.businessId, ctx.userId) as ConversationRow | undefined;
    if (!mine) throw notFound();
    return { id, kind: 'direct', spaceId: null, access: { mayRead: true, mayPost: true, archived: false }, row: mine };
  }
  if (!id.startsWith('cv_')) throw notFound();
  const spaceId = id.slice(3);
  const access = spaceAccessFor(db, ctx, spaceId);
  if (!access.found || conversationIdOfSpace(spaceId) !== id) throw notFound();
  if (!access.mayRead) throw new HttpServiceError(403, 'برای خواندن گفت‌وگوی این گروه، اول عضو آن شوید.');
  const row = db.prepare('SELECT id, last_seq, last_message_at_iso FROM conversations WHERE id = ? AND business_id = ?').get(id, ctx.businessId) as
    | ConversationRow
    | undefined;
  return { id, kind: 'space', spaceId, access, row };
}

/** Everybody who reads this conversation now and whose account is on: the ones who can be named in it. */
export const conversationReaderIds = (db: DatabaseSync, businessId: string, conv: KnownConversation): string[] =>
  conv.spaceId !== null ? spaceReaderIds(db, businessId, conv.spaceId) : directReaderIds(db, businessId, conv.id);

/** A follower reads and does not write. A closed group takes nothing new and nothing in it changes. */
export function mustWriteIn(conv: KnownConversation): void {
  if (conv.access.archived) throw new HttpServiceError(409, 'این گروه بسته شده است و چیز تازه‌ای در آن نوشته نمی‌شود.');
  if (!conv.access.mayPost) throw new HttpServiceError(403, 'دنبال‌کنندهٔ گروه فقط می‌خواند.');
}
