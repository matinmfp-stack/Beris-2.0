import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import { toPersianDigits } from '../../src/engine/persian.ts';
import {
  SPACE_KIND_LINK,
  SPACE_KINDS,
  SPACE_LINK_TYPES,
  SPACE_ROLE_FA,
  SPACE_ROLES,
  STANDING_SPACE_KINDS,
  type Space,
  type SpaceColleague,
  type SpaceKind,
  type SpaceLinkType,
  type SpaceMember,
  type SpacePlace,
  type SpaceRights,
  type SpaceRole,
  type SpaceSetup,
  type SpaceSuggestion,
} from '../../src/types/spaces.ts';
import { insertAuditLogRow } from '../db.ts';
import { resolveEffectiveAuthContext } from './authorizationService.ts';
import { sayInSpace, startReadingFromNow } from './conversationLog.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

/**
 * Work groups and who is in them. This is the one place that answers "what may this person do in this
 * group", and the one place that changes who is in a group.
 *
 * Three rules hold everywhere here:
 *  - Being in a group gives no right to any invoice, customer, price or other record of the business.
 *  - Whoever runs the business may arrange any group (who is in it, its name, closing it) without being
 *    one of its readers. To read, they join like anyone else, and joining is written down.
 *  - Anything unknown is refused: a person whose account is off, a group of another business, a name
 *    that is not a working colleague.
 */
export interface SpaceAccess extends SpaceRights {
  /** False for a group that is not there, or that this person has nothing to do with. */
  found: boolean;
  archived: boolean;
}

const NOTHING: SpaceAccess = { found: false, role: null, mayRead: false, mayPost: false, mayManage: false, archived: false };
const MAX_MEMBERS = 200;
const LEGACY_HANDOFF_KINDS = ['purchase_invoice', 'warehouse_receipt', 'check_notice', 'price_alert', 'task'];
const LINK_TABLE: Record<SpaceLinkType, string> = { warehouse: 'warehouses', office: 'offices', department: 'org_departments' };

interface SpaceRow {
  id: string;
  name_fa: string;
  kind: string;
  purpose: string;
  linked_type: string | null;
  linked_id: string | null;
  created_by_user_id: string | null;
  archived_at_iso: string | null;
}
const SPACE_COLUMNS = 'id, name_fa, kind, purpose, linked_type, linked_id, created_by_user_id, archived_at_iso';

const runsBusiness = (ctx: EffectivePermissionContext): boolean => ctx.active && ctx.permissions.includes('system.org.manage');
const spaceRow = (db: DatabaseSync, businessId: string, spaceId: string): SpaceRow | undefined =>
  db.prepare(`SELECT ${SPACE_COLUMNS} FROM work_pods WHERE id = ? AND business_id = ?`).get(spaceId, businessId) as SpaceRow | undefined;
const roleIn = (db: DatabaseSync, businessId: string, spaceId: string, userId: string): SpaceRole | null => {
  const row = db
    .prepare('SELECT role FROM work_space_members WHERE space_id = ? AND business_id = ? AND user_id = ? AND removed_at_iso IS NULL')
    .get(spaceId, businessId, userId) as { role: SpaceRole } | undefined;
  return row && SPACE_ROLES.includes(row.role) ? row.role : null;
};

function rightsOf(ctx: EffectivePermissionContext, row: SpaceRow, role: SpaceRole | null): SpaceAccess {
  const archived = row.archived_at_iso !== null;
  const mayManage = role === 'manager' || runsBusiness(ctx);
  return {
    found: role !== null || mayManage,
    role,
    mayRead: role !== null,
    mayPost: !archived && (role === 'manager' || role === 'member'),
    mayManage,
    archived,
  };
}

/** For callers that already hold the person's verified rights. */
export function spaceAccessFor(db: DatabaseSync, ctx: EffectivePermissionContext, spaceId: string): SpaceAccess {
  if (!ctx.active) return NOTHING;
  const row = spaceRow(db, ctx.businessId, spaceId);
  if (!row) return NOTHING;
  const access = rightsOf(ctx, row, roleIn(db, ctx.businessId, spaceId, ctx.userId));
  return access.found ? access : NOTHING;
}

export function spaceAccess(db: DatabaseSync, actor: LifecycleActor, spaceId: string): SpaceAccess {
  return spaceAccessFor(db, resolveEffectiveAuthContext(db, actor), spaceId);
}

/** For the older handoff, note and scan doors: a closed group takes nothing new, whoever asks. */
export function refuseClosedSpace(db: DatabaseSync, businessId: string, spaceId: string): void {
  const row = spaceRow(db, businessId, String(spaceId));
  if (row) open(row);
}

/** The people of a group who take part in it (not followers, not those who left). */
export function activeSpaceMemberIds(db: DatabaseSync, businessId: string, spaceId: string): string[] {
  return (
    db
      .prepare(
        `SELECT user_id FROM work_space_members
         WHERE space_id = ? AND business_id = ? AND removed_at_iso IS NULL AND role IN ('manager', 'member')
         ORDER BY added_at_iso, rowid`
      )
      .all(spaceId, businessId) as Array<{ user_id: string }>
  ).map((m) => m.user_id);
}

/** What a group is called. Whether the asker may be told was asked before. */
export const spaceNameOf = (db: DatabaseSync, businessId: string, spaceId: string): string =>
  (db.prepare('SELECT name_fa FROM work_pods WHERE id = ? AND business_id = ?').get(spaceId, businessId) as { name_fa: string } | undefined)?.name_fa ?? '';

/** Everybody who reads the group now and whose account is on: managers, members and followers. */
export function spaceReaderIds(db: DatabaseSync, businessId: string, spaceId: string): string[] {
  return (
    db
      .prepare(
        `SELECT m.user_id FROM work_space_members m
         JOIN users u ON u.id = m.user_id AND u.business_id = m.business_id
         LEFT JOIN user_policies p ON p.user_id = u.id AND p.business_id = u.business_id
         WHERE m.space_id = ? AND m.business_id = ? AND m.removed_at_iso IS NULL AND COALESCE(p.active, 1) = 1
         ORDER BY m.added_at_iso, m.rowid`
      )
      .all(spaceId, businessId) as Array<{ user_id: string }>
  ).map((m) => m.user_id);
}

/** The groups this person reads, with whether they may write in each. */
export function readableSpaces(db: DatabaseSync, ctx: EffectivePermissionContext): Array<{ id: string; mayPost: boolean }> {
  if (!ctx.active) return [];
  const rows = db
    .prepare(
      `SELECT ${SPACE_COLUMNS.split(', ').map((c) => `p.${c}`).join(', ')}, m.role AS my_role FROM work_space_members m
       JOIN work_pods p ON p.id = m.space_id AND p.business_id = m.business_id
       WHERE m.business_id = ? AND m.user_id = ? AND m.removed_at_iso IS NULL
       ORDER BY p.name_fa`
    )
    .all(ctx.businessId, ctx.userId) as unknown as Array<SpaceRow & { my_role: SpaceRole }>;
  return rows
    .map((row) => ({ id: row.id, access: rightsOf(ctx, row, SPACE_ROLES.includes(row.my_role) ? row.my_role : null) }))
    .filter((s) => s.access.mayRead)
    .map((s) => ({ id: s.id, mayPost: s.access.mayPost }));
}

function workingActor(db: DatabaseSync, actor: LifecycleActor): EffectivePermissionContext {
  const ctx = resolveEffectiveAuthContext(db, actor);
  if (!ctx.active) throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
  return ctx;
}

/** The group and what the person may do in it; a group they have nothing to do with is "not found". */
function known(db: DatabaseSync, ctx: EffectivePermissionContext, spaceId: string): { row: SpaceRow; access: SpaceAccess } {
  const row = spaceRow(db, ctx.businessId, String(spaceId));
  const access = row ? rightsOf(ctx, row, roleIn(db, ctx.businessId, row.id, ctx.userId)) : NOTHING;
  if (!row || !access.found) throw new HttpServiceError(404, 'گروه پیدا نشد.');
  return { row, access };
}

function managed(db: DatabaseSync, ctx: EffectivePermissionContext, spaceId: string): { row: SpaceRow; access: SpaceAccess } {
  const found = known(db, ctx, spaceId);
  if (!found.access.mayManage) throw new HttpServiceError(403, 'این کار با مدیر گروه است.');
  return found;
}

function open(row: SpaceRow): void {
  if (row.archived_at_iso !== null) throw new HttpServiceError(409, 'این گروه بسته شده است؛ اول آن را باز کن.');
}

function colleague(db: DatabaseSync, businessId: string, userId: string): { id: string; name: string } {
  const row = db
    .prepare(
      `SELECT u.id, u.name, COALESCE(p.active, 1) AS active FROM users u
       LEFT JOIN user_policies p ON p.user_id = u.id AND p.business_id = u.business_id
       WHERE u.id = ? AND u.business_id = ?`
    )
    .get(String(userId), businessId) as { id: string; name: string; active: number } | undefined;
  // One answer for "not of this business" and "no longer working", so nothing is told about other businesses.
  if (!row || !row.active) throw new HttpServiceError(400, 'این همکار در کسب‌وکار شما نیست یا حسابش غیرفعال است.');
  return { id: row.id, name: row.name };
}

function cleanName(name: unknown): string {
  const clean = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (clean.length < 2) throw new HttpServiceError(400, 'نام گروه دست‌کم دو حرف می‌خواهد.');
  return clean.slice(0, 80);
}

/** A second live group with the same name, among the groups this person can see. Hidden groups are not given away. */
function refuseSameName(db: DatabaseSync, ctx: EffectivePermissionContext, name: string, exceptId?: string): void {
  const same = db
    .prepare(`SELECT ${SPACE_COLUMNS} FROM work_pods WHERE business_id = ? AND name_fa = ? AND archived_at_iso IS NULL`)
    .all(ctx.businessId, name) as unknown as SpaceRow[];
  if (same.some((row) => row.id !== exceptId && rightsOf(ctx, row, roleIn(db, ctx.businessId, row.id, ctx.userId)).found)) {
    throw new HttpServiceError(409, `گروهی به نام «${name}» هست؛ همان را باز کن یا نام دیگری بده.`);
  }
}

function syncLegacyMembers(db: DatabaseSync, businessId: string, spaceId: string): void {
  db.prepare('UPDATE work_pods SET member_user_ids_json = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
    JSON.stringify(activeSpaceMemberIds(db, businessId, spaceId)),
    new Date().toISOString(),
    spaceId,
    businessId
  );
}

function record(db: DatabaseSync, actor: LifecycleActor, spaceId: string, action: string, summary: string): void {
  insertAuditLogRow(db, {
    businessId: actor.businessId,
    userId: actor.userId,
    userName: actor.name,
    userRole: actor.role,
    action,
    targetType: 'work_space',
    targetId: spaceId,
    summary,
  });
}

const placeName = (db: DatabaseSync, businessId: string, type: SpaceLinkType, id: string): string =>
  (db.prepare(`SELECT name FROM ${LINK_TABLE[type]} WHERE id = ? AND business_id = ?`).get(id, businessId) as { name: string } | undefined)?.name ?? '';

function membersOf(db: DatabaseSync, businessId: string, spaceId: string): SpaceMember[] {
  const rows = db
    .prepare(
      `SELECT m.user_id, m.role, u.name, COALESCE(p.active, 1) AS active
       FROM work_space_members m
       JOIN users u ON u.id = m.user_id AND u.business_id = m.business_id
       LEFT JOIN user_policies p ON p.user_id = m.user_id AND p.business_id = m.business_id
       WHERE m.space_id = ? AND m.business_id = ? AND m.removed_at_iso IS NULL
       ORDER BY CASE m.role WHEN 'manager' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, m.added_at_iso, m.rowid`
    )
    .all(spaceId, businessId) as Array<{ user_id: string; role: SpaceRole; name: string; active: number }>;
  return rows.map((m) => ({ userId: m.user_id, name: m.name, role: m.role, active: Boolean(m.active) }));
}

function spaceOf(db: DatabaseSync, ctx: EffectivePermissionContext, row: SpaceRow): Space {
  const { role, mayRead, mayPost, mayManage } = rightsOf(ctx, row, roleIn(db, ctx.businessId, row.id, ctx.userId));
  const kind = SPACE_KINDS.includes(row.kind as SpaceKind) ? (row.kind as SpaceKind) : 'team';
  const linked =
    row.linked_type && row.linked_id && SPACE_LINK_TYPES.includes(row.linked_type as SpaceLinkType)
      ? { linked: { type: row.linked_type as SpaceLinkType, id: row.linked_id, name: placeName(db, ctx.businessId, row.linked_type as SpaceLinkType, row.linked_id) } }
      : {};
  return {
    id: row.id,
    name: row.name_fa,
    kind,
    purpose: row.purpose,
    ...linked,
    archivedAtIso: row.archived_at_iso,
    createdByUserId: row.created_by_user_id,
    members: membersOf(db, ctx.businessId, row.id),
    my: { role, mayRead, mayPost, mayManage },
  };
}

/** The groups a person is in. Whoever runs the business also gets the others, to arrange them, marked as not theirs to read. */
export function listSpaces(db: DatabaseSync, actor: LifecycleActor): Space[] {
  const ctx = resolveEffectiveAuthContext(db, actor);
  if (!ctx.active) return [];
  const rows = db
    .prepare(`SELECT ${SPACE_COLUMNS} FROM work_pods WHERE business_id = ? ORDER BY archived_at_iso IS NOT NULL, name_fa`)
    .all(ctx.businessId) as unknown as SpaceRow[];
  return rows.map((row) => spaceOf(db, ctx, row)).filter((space) => space.my.mayRead || space.my.mayManage);
}

export interface NewSpace {
  name: string;
  kind: SpaceKind;
  purpose?: string;
  memberUserIds?: string[];
  linked?: { type: SpaceLinkType; id: string };
  /** The suggestion this group is made from, if any. */
  originKey?: string;
  /** What the older "pod" screen sets; new callers leave it out. */
  legacy?: { allowedKinds: string[]; autoDraftForTargetRole: boolean };
}

export function createSpaceTx(db: DatabaseSync, actor: LifecycleActor, params: NewSpace): Space {
  return runInTransaction(db, () => {
    const ctx = workingActor(db, actor);
    const name = cleanName(params.name);
    if (!SPACE_KINDS.includes(params.kind)) throw new HttpServiceError(400, 'نوع گروه درست نیست.');
    if (STANDING_SPACE_KINDS.includes(params.kind) && !runsBusiness(ctx)) {
      throw new HttpServiceError(403, 'تیم، واحد، شعبه و گروه انبار را مدیر کسب‌وکار می‌سازد. برای یک کار مشخص، گروه پروژه بساز.');
    }
    refuseSameName(db, ctx, name);

    const linked = params.linked;
    if (linked) {
      if (SPACE_KIND_LINK[params.kind] !== linked.type) throw new HttpServiceError(400, 'این نوع گروه به چنین جایی وصل نمی‌شود.');
      const table = LINK_TABLE[linked.type];
      if (!table || !db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND business_id = ?`).get(String(linked.id), ctx.businessId)) {
        throw new HttpServiceError(400, 'چیزی که گروه به آن وصل می‌شود در کسب‌وکار شما پیدا نشد.');
      }
      const taken = db
        .prepare('SELECT 1 FROM work_pods WHERE business_id = ? AND linked_type = ? AND linked_id = ? AND archived_at_iso IS NULL')
        .get(ctx.businessId, linked.type, String(linked.id));
      if (taken) throw new HttpServiceError(409, 'برای این مورد از پیش گروهی هست.');
    }

    const others = Array.from(new Set((params.memberUserIds ?? []).map(String).filter((id) => id && id !== ctx.userId)));
    if (others.length >= MAX_MEMBERS) throw new HttpServiceError(400, 'شمار عضوهای یک گروه بیش از اندازه است.');
    const people = others.map((id) => colleague(db, ctx.businessId, id));

    const id = `sp_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO work_pods (
        id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, auto_draft_for_target_role, pinned_notes_json,
        created_at, updated_at, kind, purpose, linked_type, linked_id, created_by_user_id, origin_key
      ) VALUES (?, ?, ?, '[]', ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      ctx.businessId,
      name,
      JSON.stringify(params.legacy?.allowedKinds ?? LEGACY_HANDOFF_KINDS),
      params.legacy?.autoDraftForTargetRole === false ? 0 : 1,
      nowIso,
      nowIso,
      params.kind,
      String(params.purpose ?? '').trim().slice(0, 300),
      linked?.type ?? null,
      linked ? String(linked.id) : null,
      ctx.userId,
      // Only a key the business's own shape gives is kept; anything else typed here is dropped.
      params.originKey && suggestionsFor(db, ctx).some((s) => s.key === params.originKey) ? params.originKey : null
    );
    const add = db.prepare(
      'INSERT INTO work_space_members (space_id, business_id, user_id, role, added_by_user_id, added_at_iso) VALUES (?, ?, ?, ?, ?, ?)'
    );
    add.run(id, ctx.businessId, ctx.userId, 'manager', ctx.userId, nowIso);
    for (const person of people) add.run(id, ctx.businessId, person.id, 'member', ctx.userId, nowIso);
    syncLegacyMembers(db, ctx.businessId, id);
    record(db, actor, id, 'ساخت گروه کاری', `گروه «${name}» ساخته شد`);
    return spaceOf(db, ctx, spaceRow(db, ctx.businessId, id)!);
  });
}

export function updateSpaceTx(db: DatabaseSync, actor: LifecycleActor, spaceId: string, changes: { name?: unknown; purpose?: unknown }): Space {
  return runInTransaction(db, () => {
    const ctx = workingActor(db, actor);
    const { row } = managed(db, ctx, spaceId);
    open(row);
    const name = changes.name === undefined ? row.name_fa : cleanName(changes.name);
    const purpose = changes.purpose === undefined ? row.purpose : String(changes.purpose ?? '').trim().slice(0, 300);
    if (name !== row.name_fa) refuseSameName(db, ctx, name, row.id);
    if (name === row.name_fa && purpose === row.purpose) return spaceOf(db, ctx, row);
    db.prepare('UPDATE work_pods SET name_fa = ?, purpose = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
      name, purpose, new Date().toISOString(), row.id, ctx.businessId
    );
    record(
      db, actor, row.id, 'تغییر گروه کاری',
      name !== row.name_fa ? `گروه «${row.name_fa}» به «${name}» تغییر نام داد` : `توضیح گروه «${name}» عوض شد`
    );
    return spaceOf(db, ctx, spaceRow(db, ctx.businessId, row.id)!);
  });
}

const managerCount = (db: DatabaseSync, businessId: string, spaceId: string): number =>
  (db
    .prepare("SELECT COUNT(*) AS c FROM work_space_members WHERE space_id = ? AND business_id = ? AND removed_at_iso IS NULL AND role = 'manager'")
    .get(spaceId, businessId) as { c: number }).c;

/** A group keeps a manager. Only whoever runs the business may leave it without one, and then runs it. */
function keepAManager(db: DatabaseSync, ctx: EffectivePermissionContext, spaceId: string, current: SpaceRole | null): void {
  if (current === 'manager' && !runsBusiness(ctx) && managerCount(db, ctx.businessId, spaceId) <= 1) {
    throw new HttpServiceError(409, 'گروه بی‌مدیر می‌ماند؛ اول یک نفر دیگر را مدیر گروه کن.');
  }
}

/** Puts a colleague in the group, or changes their place in it. */
export function setSpaceMemberTx(db: DatabaseSync, actor: LifecycleActor, spaceId: string, userId: string, role: SpaceRole): Space {
  return runInTransaction(db, () => {
    const ctx = workingActor(db, actor);
    const { row } = managed(db, ctx, spaceId);
    open(row);
    if (!SPACE_ROLES.includes(role)) throw new HttpServiceError(400, 'جای این همکار در گروه درست نیست.');
    const person = colleague(db, ctx.businessId, userId);
    const current = roleIn(db, ctx.businessId, row.id, person.id);
    if (current === role) return spaceOf(db, ctx, row);
    if (role !== 'manager') keepAManager(db, ctx, row.id, current);

    const nowIso = new Date().toISOString();
    if (current) {
      db.prepare('UPDATE work_space_members SET role = ? WHERE space_id = ? AND business_id = ? AND user_id = ?').run(
        role, row.id, ctx.businessId, person.id
      );
    } else {
      db.prepare(
        `INSERT INTO work_space_members (space_id, business_id, user_id, role, added_by_user_id, added_at_iso) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (space_id, user_id) DO UPDATE SET
           role = excluded.role, added_by_user_id = excluded.added_by_user_id, added_at_iso = excluded.added_at_iso,
           removed_at_iso = NULL, removed_by_user_id = NULL`
      ).run(row.id, ctx.businessId, person.id, role, ctx.userId, nowIso);
      // Nobody comes into a group unseen: it is said in the group, and what was said before is not "new" for them.
      startReadingFromNow(db, ctx.businessId, row.id, person.id, nowIso);
      sayInSpace(db, ctx.businessId, row.id, { type: person.id === ctx.userId ? 'joined' : 'added', userId: person.id, byUserId: ctx.userId }, nowIso);
    }
    syncLegacyMembers(db, ctx.businessId, row.id);
    const place = SPACE_ROLE_FA[role];
    record(
      db, actor, row.id, current ? 'تغییر جای عضو گروه' : 'افزودن به گروه کاری',
      current
        ? `${person.name} در گروه «${row.name_fa}» ${place} شد`
        : person.id === ctx.userId
          ? `${person.name} خودش را به گروه «${row.name_fa}» افزود (${place})`
          : `${person.name} به گروه «${row.name_fa}» افزوده شد (${place})`
    );
    return spaceOf(db, ctx, spaceRow(db, ctx.businessId, row.id)!);
  });
}

/** Takes a colleague out of the group. Anyone may take themselves out. */
export function removeSpaceMemberTx(db: DatabaseSync, actor: LifecycleActor, spaceId: string, userId: string): { ok: true } {
  return runInTransaction(db, () => {
    const ctx = workingActor(db, actor);
    const { row, access } = known(db, ctx, spaceId);
    const self = String(userId) === ctx.userId;
    if (!self && !access.mayManage) throw new HttpServiceError(403, 'این کار با مدیر گروه است.');
    open(row);
    const current = roleIn(db, ctx.businessId, row.id, String(userId));
    if (!current) throw new HttpServiceError(404, 'این همکار عضو گروه نیست.');
    keepAManager(db, ctx, row.id, current);

    const name = (db.prepare('SELECT name FROM users WHERE id = ? AND business_id = ?').get(String(userId), ctx.businessId) as { name: string } | undefined)?.name ?? '';
    db.prepare(
      'UPDATE work_space_members SET removed_at_iso = ?, removed_by_user_id = ? WHERE space_id = ? AND business_id = ? AND user_id = ?'
    ).run(new Date().toISOString(), ctx.userId, row.id, ctx.businessId, String(userId));
    sayInSpace(db, ctx.businessId, row.id, { type: self ? 'left' : 'removed', userId: String(userId), byUserId: ctx.userId });
    syncLegacyMembers(db, ctx.businessId, row.id);
    record(
      db, actor, row.id, 'بیرون رفتن از گروه کاری',
      self ? `${name} از گروه «${row.name_fa}» بیرون رفت` : `${name} از گروه «${row.name_fa}» برداشته شد`
    );
    return { ok: true as const };
  });
}

/** Closes a group: it stays readable for its people, nothing new is said in it, and who is in it is frozen. */
export function archiveSpaceTx(db: DatabaseSync, actor: LifecycleActor, spaceId: string): Space {
  return runInTransaction(db, () => {
    const ctx = workingActor(db, actor);
    const { row } = managed(db, ctx, spaceId);
    open(row);
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE work_pods SET archived_at_iso = ?, archived_by_user_id = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
      nowIso, ctx.userId, nowIso, row.id, ctx.businessId
    );
    sayInSpace(db, ctx.businessId, row.id, { type: 'closed', userId: null, byUserId: ctx.userId }, nowIso);
    record(db, actor, row.id, 'بستن گروه کاری', `گروه «${row.name_fa}» بسته شد`);
    return spaceOf(db, ctx, spaceRow(db, ctx.businessId, row.id)!);
  });
}

export function restoreSpaceTx(db: DatabaseSync, actor: LifecycleActor, spaceId: string): Space {
  return runInTransaction(db, () => {
    const ctx = workingActor(db, actor);
    const { row } = managed(db, ctx, spaceId);
    if (row.archived_at_iso === null) throw new HttpServiceError(409, 'این گروه باز است.');
    refuseSameName(db, ctx, row.name_fa, row.id);
    db.prepare('UPDATE work_pods SET archived_at_iso = NULL, archived_by_user_id = NULL, updated_at = ? WHERE id = ? AND business_id = ?').run(
      new Date().toISOString(), row.id, ctx.businessId
    );
    sayInSpace(db, ctx.businessId, row.id, { type: 'reopened', userId: null, byUserId: ctx.userId });
    record(db, actor, row.id, 'باز کردن گروه کاری', `گروه «${row.name_fa}» دوباره باز شد`);
    return spaceOf(db, ctx, spaceRow(db, ctx.businessId, row.id)!);
  });
}

const JOB_TEAMS: Array<{ role: string; name: string; area: string }> = [
  { role: 'salesperson', name: 'تیم فروش', area: 'فروش' },
  { role: 'buyer', name: 'تیم خرید', area: 'خرید' },
  { role: 'warehouse', name: 'تیم انبار', area: 'انبار' },
  { role: 'accountant', name: 'تیم مالی', area: 'حسابداری' },
  { role: 'hr', name: 'تیم منابع انسانی', area: 'منابع انسانی' },
];
const MAX_SUGGESTIONS = 6;

/** Working people of the business: name and job, and nothing to reach them by. */
function workingColleagues(db: DatabaseSync, businessId: string): Array<SpaceColleague & { warehouseIds: string[] }> {
  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.role, p.allowed_warehouse_ids_json AS warehouses FROM users u
       LEFT JOIN user_policies p ON p.user_id = u.id AND p.business_id = u.business_id
       WHERE u.business_id = ? AND COALESCE(p.active, 1) = 1
       ORDER BY u.name, u.id`
    )
    .all(businessId) as Array<{ id: string; name: string; role: string; warehouses: string | null }>;
  return rows.map((u) => {
    let warehouseIds: string[] = [];
    try {
      const parsed: unknown = JSON.parse(u.warehouses ?? '[]');
      if (Array.isArray(parsed)) warehouseIds = parsed.map(String);
    } catch {
      // A policy that cannot be read names no warehouse.
    }
    return { userId: u.id, name: u.name, role: u.role, warehouseIds };
  });
}

/**
 * The few standing groups the real shape of the business calls for: one for everybody, one for a job held by two
 * or more people, one for each warehouse somebody keeps. Only for whoever runs the business, and never one that
 * was already made, even if it was closed afterwards: closing was a decision.
 */
function suggestionsFor(db: DatabaseSync, ctx: EffectivePermissionContext): SpaceSuggestion[] {
  if (!runsBusiness(ctx)) return [];
  const people = workingColleagues(db, ctx.businessId);
  const others = people.filter((p) => p.userId !== ctx.userId);
  const groups = db
    .prepare('SELECT name_fa, linked_type, linked_id, origin_key, archived_at_iso FROM work_pods WHERE business_id = ?')
    .all(ctx.businessId) as Array<{ name_fa: string; linked_type: string | null; linked_id: string | null; origin_key: string | null; archived_at_iso: string | null }>;
  const usedKeys = new Set(groups.map((g) => g.origin_key).filter(Boolean));
  const liveNames = new Set(groups.filter((g) => g.archived_at_iso === null).map((g) => g.name_fa));
  const linkedPlaces = new Set(groups.filter((g) => g.linked_type && g.linked_id).map((g) => `${g.linked_type}:${g.linked_id}`));

  const all: SpaceSuggestion[] = [];
  if (others.length >= 2) {
    all.push({ key: 'everyone', name: 'همهٔ همکاران', kind: 'team', memberUserIds: others.map((p) => p.userId), why: 'برای خبرهایی که همه باید بدانند' });
  }
  for (const job of JOB_TEAMS) {
    const holders = people.filter((p) => p.role === job.role);
    if (holders.length < 2) continue;
    all.push({
      key: `job:${job.role}`,
      name: job.name,
      kind: 'team',
      memberUserIds: holders.filter((p) => p.userId !== ctx.userId).map((p) => p.userId),
      why: `${toPersianDigits(holders.length)} نفر در ${job.area} کار می‌کنند`,
    });
  }
  const warehouses = db.prepare('SELECT id, name FROM warehouses WHERE business_id = ? ORDER BY name, id').all(ctx.businessId) as Array<{ id: string; name: string }>;
  for (const warehouse of warehouses) {
    const keepers = people.filter((p) => p.role === 'warehouse' && p.warehouseIds.includes(warehouse.id) && p.userId !== ctx.userId);
    if (keepers.length === 0 || linkedPlaces.has(`warehouse:${warehouse.id}`)) continue;
    all.push({
      key: `place:warehouse:${warehouse.id}`,
      name: warehouse.name,
      kind: 'warehouse',
      linked: { type: 'warehouse', id: warehouse.id },
      memberUserIds: keepers.map((p) => p.userId),
      why: 'برای هماهنگی رسید و تحویل در این انبار',
    });
  }
  return all.filter((s) => !usedKeys.has(s.key) && !liveNames.has(s.name)).slice(0, MAX_SUGGESTIONS);
}

function placesFor(db: DatabaseSync, ctx: EffectivePermissionContext): SpacePlace[] {
  if (!runsBusiness(ctx)) return [];
  const taken = new Set(
    (db
      .prepare('SELECT linked_type, linked_id FROM work_pods WHERE business_id = ? AND archived_at_iso IS NULL AND linked_id IS NOT NULL')
      .all(ctx.businessId) as Array<{ linked_type: string; linked_id: string }>).map((g) => `${g.linked_type}:${g.linked_id}`)
  );
  const of = (type: SpaceLinkType, where = ''): SpacePlace[] =>
    (db.prepare(`SELECT id, name FROM ${LINK_TABLE[type]} WHERE business_id = ?${where} ORDER BY name, id`).all(ctx.businessId) as Array<{ id: string; name: string }>)
      .map((row) => ({ type, id: row.id, name: row.name, taken: taken.has(`${type}:${row.id}`) }));
  return [...of('warehouse'), ...of('office'), ...of('department', ' AND active = 1')];
}

/** What the "new group" screen needs before anything is made. A person whose account is off gets nothing. */
export function spaceSetup(db: DatabaseSync, actor: LifecycleActor): SpaceSetup {
  const ctx = resolveEffectiveAuthContext(db, actor);
  if (!ctx.active) return { colleagues: [], kinds: [], places: [], suggestions: [] };
  return {
    colleagues: workingColleagues(db, ctx.businessId).map(({ userId, name, role }) => ({ userId, name, role })),
    kinds: SPACE_KINDS.filter((kind) => runsBusiness(ctx) || !STANDING_SPACE_KINDS.includes(kind)),
    places: placesFor(db, ctx),
    suggestions: suggestionsFor(db, ctx),
  };
}
