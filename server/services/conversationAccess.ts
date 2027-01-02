import type { DatabaseSync } from 'node:sqlite';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import { conversationIdOfSpace } from '../../src/types/conversations.ts';
import { HttpServiceError } from './invoiceLifecycleService.ts';
import { spaceAccessFor, type SpaceAccess } from './spaceService.ts';

/**
 * Who reads and who writes a conversation. It is never decided here: it is the group's own answer
 * (`spaceAccessFor`), asked again at every call, so a person taken out of a group, or whose account is
 * turned off, loses the conversation and its files at once.
 */
export interface ConversationRow {
  id: string;
  last_seq: number;
  last_message_at_iso: string | null;
}

export interface KnownConversation {
  id: string;
  spaceId: string;
  access: SpaceAccess;
  /** Not there until the first thing is written in the conversation. */
  row: ConversationRow | undefined;
}

const notFound = (): HttpServiceError => new HttpServiceError(404, 'گفت‌وگو پیدا نشد.');

/** The conversation, if this person reads it. Anything else is "not found", or "join first" for whoever arranges the group. */
export function knownConversation(db: DatabaseSync, ctx: EffectivePermissionContext, conversationId: unknown): KnownConversation {
  const id = typeof conversationId === 'string' ? conversationId : '';
  if (!ctx.active || !id.startsWith('cv_')) throw notFound();
  const spaceId = id.slice(3);
  const access = spaceAccessFor(db, ctx, spaceId);
  if (!access.found || conversationIdOfSpace(spaceId) !== id) throw notFound();
  if (!access.mayRead) throw new HttpServiceError(403, 'برای خواندن گفت‌وگوی این گروه، اول عضو آن شوید.');
  const row = db.prepare('SELECT id, last_seq, last_message_at_iso FROM conversations WHERE id = ? AND business_id = ?').get(id, ctx.businessId) as
    | ConversationRow
    | undefined;
  return { id, spaceId, access, row };
}

/** A follower reads and does not write. A closed group takes nothing new and nothing in it changes. */
export function mustWriteIn(conv: KnownConversation): void {
  if (conv.access.archived) throw new HttpServiceError(409, 'این گروه بسته شده است و چیز تازه‌ای در آن نوشته نمی‌شود.');
  if (!conv.access.mayPost) throw new HttpServiceError(403, 'دنبال‌کنندهٔ گروه فقط می‌خواند.');
}
