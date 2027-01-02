import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import { DIRECT_MAX_PEOPLE, DIRECT_PREFIX, type ConversationPerson } from '../../src/types/conversations.ts';
import { HttpServiceError } from './invoiceLifecycleService.ts';

/**
 * The conversation of two or a few colleagues. It belongs to no group: its readers are the people
 * listed for it and nobody else. Running the business, or being somebody's manager, gives no way in.
 * The same people always have the same conversation, whoever asks for it and in whatever order.
 *
 * Nothing here decides who is calling; the conversation service has resolved that and calls this
 * inside its own transaction.
 */
export { DIRECT_MAX_PEOPLE };

const PEOPLE_SQL = `SELECT u.id AS userId, u.name AS name, COALESCE(p.active, 1) AS active
   FROM conversation_members m
   JOIN users u ON u.id = m.user_id AND u.business_id = m.business_id
   LEFT JOIN user_policies p ON p.user_id = u.id AND p.business_id = u.business_id
   WHERE m.conversation_id = ? AND m.business_id = ?
   ORDER BY m.rowid`;

/** The people of one direct conversation, in the order they were listed. */
export function directPeople(db: DatabaseSync, businessId: string, conversationId: string): ConversationPerson[] {
  return (db.prepare(PEOPLE_SQL).all(conversationId, businessId) as Array<{ userId: string; name: string; active: number }>).map((p) => ({
    userId: p.userId,
    name: p.name,
    active: p.active === 1,
  }));
}

/** Those of its people whose account is on: the ones who can be named in it. */
export const directReaderIds = (db: DatabaseSync, businessId: string, conversationId: string): string[] =>
  directPeople(db, businessId, conversationId).filter((p) => p.active).map((p) => p.userId);

/** The direct conversations this person is in, newest first. */
export function directConversationIds(db: DatabaseSync, ctx: EffectivePermissionContext): string[] {
  if (!ctx.active) return [];
  return (
    db
      .prepare(
        `SELECT c.id FROM conversations c
         JOIN conversation_members m ON m.conversation_id = c.id AND m.business_id = c.business_id
         WHERE c.business_id = ? AND c.kind = 'direct' AND m.user_id = ?
         ORDER BY COALESCE(c.last_message_at_iso, c.created_at_iso) DESC, c.rowid DESC`
      )
      .all(ctx.businessId, ctx.userId) as Array<{ id: string }>
  ).map((row) => row.id);
}

/** The conversation of this person with these colleagues: the one they already have, or a new one. */
export function findOrMakeDirect(db: DatabaseSync, ctx: EffectivePermissionContext, userIds: unknown, nowIso: string): string {
  if (!ctx.active) throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
  if (!Array.isArray(userIds)) throw new HttpServiceError(400, 'همکاری را برای گفت‌وگو انتخاب کنید.');
  const others = Array.from(new Set(userIds.map(String))).filter((id) => id !== ctx.userId);
  if (others.length === 0) throw new HttpServiceError(400, 'همکاری را برای گفت‌وگو انتخاب کنید.');
  if (others.length + 1 > DIRECT_MAX_PEOPLE) throw new HttpServiceError(400, 'این تعداد برای گفت‌وگوی مستقیم زیاد است. برایشان یک گروه بسازید.');

  const working = db.prepare(
    `SELECT 1 FROM users u LEFT JOIN user_policies p ON p.user_id = u.id AND p.business_id = u.business_id
     WHERE u.id = ? AND u.business_id = ? AND COALESCE(p.active, 1) = 1`
  );
  // One answer for "not of this business" and "no longer working", so nothing is told about other businesses.
  if (others.some((id) => !working.get(id, ctx.businessId))) {
    throw new HttpServiceError(400, 'این همکار در کسب‌وکار شما نیست یا حسابش غیرفعال است.');
  }

  const people = [ctx.userId, ...others];
  const memberKey = [...people].sort().join('\n');
  const have = db.prepare(`SELECT id FROM conversations WHERE business_id = ? AND kind = 'direct' AND member_key = ?`).get(ctx.businessId, memberKey) as
    | { id: string }
    | undefined;
  if (have) return have.id;

  const id = `${DIRECT_PREFIX}${crypto.randomUUID()}`;
  db.prepare(`INSERT INTO conversations (id, business_id, kind, member_key, created_by_user_id, created_at_iso) VALUES (?, ?, 'direct', ?, ?, ?)`).run(
    id, ctx.businessId, memberKey, ctx.userId, nowIso
  );
  const add = db.prepare('INSERT INTO conversation_members (conversation_id, business_id, user_id, added_at_iso) VALUES (?, ?, ?, ?)');
  for (const userId of people) add.run(id, ctx.businessId, userId, nowIso);
  return id;
}
