import type { DatabaseSync } from 'node:sqlite';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';

/**
 * Who a person may hand a task to.
 *
 * A task put on somebody is a call on their time, so it needs a tie between the two:
 *  - oneself;
 *  - whoever runs the business, to anybody;
 *  - the head of a department, to the people who hold a place in it;
 *  - two people who both work (not only read) in an open group.
 * Nobody hands a task to an account that is off. The receiver still answers for themself: a tie lets
 * a task be offered, not forced. Nothing here gives anybody a right to a record.
 */
export type GivingTie = 'self' | 'runs' | 'heads' | 'group';

export interface Colleague {
  userId: string;
  name: string;
  role: string;
}

const WORKING = `SELECT u.id AS userId, u.name, u.role FROM users u
   LEFT JOIN user_policies p ON p.user_id = u.id AND p.business_id = u.business_id
   WHERE u.business_id = ? AND COALESCE(p.active, 1) = 1`;

const runsBusiness = (ctx: EffectivePermissionContext): boolean => ctx.active && ctx.permissions.includes('system.org.manage');

/** A person of this business whose account is on, or nothing. */
export function workingColleague(db: DatabaseSync, businessId: string, userId: string): Colleague | null {
  return (db.prepare(`${WORKING} AND u.id = ?`).get(businessId, userId) as Colleague | undefined) ?? null;
}

/** The people who work, and do not only read, in an open group this person works in too. */
function groupMates(db: DatabaseSync, ctx: EffectivePermissionContext): Set<string> {
  const rows = db
    .prepare(
      `SELECT DISTINCT b.user_id AS id FROM work_space_members a
       JOIN work_space_members b ON b.space_id = a.space_id AND b.business_id = a.business_id
       JOIN work_pods g ON g.id = a.space_id AND g.business_id = a.business_id
       WHERE a.business_id = ? AND a.user_id = ? AND a.removed_at_iso IS NULL AND b.removed_at_iso IS NULL
         AND a.role IN ('manager', 'member') AND b.role IN ('manager', 'member') AND g.archived_at_iso IS NULL`
    )
    .all(ctx.businessId, ctx.userId) as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

/** The people who hold a place in a department this person heads. */
function departmentPeople(db: DatabaseSync, ctx: EffectivePermissionContext): Set<string> {
  const rows = db
    .prepare(
      `SELECT DISTINCT pa.user_id AS id FROM org_departments d
       JOIN org_positions p ON p.department_id = d.id AND p.business_id = d.business_id AND p.active = 1
       JOIN position_assignments pa ON pa.position_id = p.id AND pa.business_id = d.business_id AND pa.active = 1
       WHERE d.business_id = ? AND d.active = 1 AND d.manager_user_id = ?`
    )
    .all(ctx.businessId, ctx.userId) as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

/** The tie that lets this person hand a task to that one, or nothing. Says nothing about the receiver's account. */
export function givingTie(db: DatabaseSync, ctx: EffectivePermissionContext, receiverId: string): GivingTie | null {
  if (!ctx.active) return null;
  if (receiverId === ctx.userId) return 'self';
  if (runsBusiness(ctx)) return 'runs';
  if (departmentPeople(db, ctx).has(receiverId)) return 'heads';
  return groupMates(db, ctx).has(receiverId) ? 'group' : null;
}

/** Everybody this person may hand a task to: themself first, then the rest by name. */
export function taskReceivers(db: DatabaseSync, ctx: EffectivePermissionContext): Colleague[] {
  if (!ctx.active) return [];
  const all = db.prepare(`${WORKING} ORDER BY u.name, u.id`).all(ctx.businessId) as unknown as Colleague[];
  const everybody = runsBusiness(ctx);
  const tied = everybody ? null : new Set([...departmentPeople(db, ctx), ...groupMates(db, ctx)]);
  const me = all.filter((p) => p.userId === ctx.userId);
  const others = all.filter((p) => p.userId !== ctx.userId && (tied === null || tied.has(p.userId)));
  return [...me, ...others].map(({ userId, name, role }) => ({ userId, name, role }));
}
