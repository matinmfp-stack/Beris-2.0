import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, runMigrations } from '../migrations.ts';
import { addPodPinnedNoteTx, createPodHandoffTx, createWorkPodTx, handoffOcrReviewToPodTx } from '../services/osOperationsService.ts';
import {
  archiveSpaceTx,
  createSpaceTx,
  listSpaces,
  removeSpaceMemberTx,
  restoreSpaceTx,
  setSpaceMemberTx,
  spaceAccess,
  updateSpaceTx,
} from '../services/spaceService.ts';
import { addMember, BIZ, makeTeamDb, NOW, seedTeamBusiness, statusOf, type TeamActor } from './helpers/teamFixture.ts';

/**
 * A work group ("space") is people who work together. Being in one says who talks to whom; it never says
 * which invoices, customers or prices a person may see. Those stay with the person's own role.
 */
let db: DatabaseSync;
let owner: TeamActor, sales: TeamActor, buyer: TeamActor, keeper: TeamActor, acc: TeamActor, stranger: TeamActor;

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  keeper = addMember(db, { id: 'u_keeper', role: 'warehouse' });
  acc = addMember(db, { id: 'u_acc', role: 'accountant' });
  // Somebody of another business, in the same database.
  db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  stranger = { userId: 'u_x', businessId: 'biz_x', name: 'بیگانه', role: 'owner' };
});

const deactivate = (userId: string) => db.prepare('UPDATE user_policies SET active = 0 WHERE user_id = ?').run(userId);
const legacyMembers = (id: string): string[] =>
  JSON.parse((db.prepare('SELECT member_user_ids_json AS j FROM work_pods WHERE id = ?').get(id) as { j: string }).j);
const audits = (): string[] => (db.prepare('SELECT summary FROM audit_logs ORDER BY rowid').all() as Array<{ summary: string }>).map((a) => a.summary);
const roles = (id: string, asker: TeamActor = owner): Record<string, string> =>
  Object.fromEntries(listSpaces(db, asker).find((s) => s.id === id)!.members.map((m) => [m.userId, m.role]));
const project = (by: TeamActor, memberUserIds: string[] = [], name = 'نمایشگاه پاییز') =>
  createSpaceTx(db, by, { name, kind: 'project', memberUserIds });

describe('making a work group', () => {
  it('makes its maker the manager and lists it only for the people in it', () => {
    const space = project(sales, ['u_buyer']);
    expect(space).toMatchObject({ name: 'نمایشگاه پاییز', kind: 'project', archivedAtIso: null, my: { role: 'manager', mayRead: true, mayPost: true, mayManage: true } });
    expect(roles(space.id, sales)).toEqual({ u_sales: 'manager', u_buyer: 'member' });
    expect(listSpaces(db, buyer).map((s) => s.id)).toEqual([space.id]);
    expect(listSpaces(db, keeper)).toEqual([]);
    expect(listSpaces(db, acc)).toEqual([]);
    // The older screens read the members from the group's own row; it is kept in step.
    expect(legacyMembers(space.id).sort()).toEqual(['u_buyer', 'u_sales']);
  });

  it('leaves the standing groups of the business (team, unit, branch, warehouse) to whoever runs the business', () => {
    for (const kind of ['team', 'department', 'branch', 'warehouse'] as const) {
      expect(statusOf(() => createSpaceTx(db, sales, { name: `گروه ${kind}`, kind }))).toBe(403);
      expect(statusOf(() => createSpaceTx(db, acc, { name: `گروه ${kind}`, kind }))).toBe(403);
    }
    expect(createSpaceTx(db, owner, { name: 'تیم فروش', kind: 'team', memberUserIds: ['u_sales'] }).kind).toBe('team');
    expect(statusOf(() => createSpaceTx(db, sales, { name: 'x', kind: 'project' }))).toBe(400);
    expect(statusOf(() => createSpaceTx(db, sales, { name: 'گروه بد', kind: 'secret' as never }))).toBe(400);
  });

  it('takes only working colleagues of the same business, and makes nothing when one name is wrong', () => {
    deactivate('u_keeper');
    for (const bad of ['u_x', 'u_keeper', 'u_nobody']) {
      expect(statusOf(() => project(sales, ['u_buyer', bad]))).toBe(400);
    }
    expect(db.prepare('SELECT COUNT(*) AS c FROM work_pods').get()).toEqual({ c: 0 });
    expect(db.prepare('SELECT COUNT(*) AS c FROM work_space_members').get()).toEqual({ c: 0 });
  });

  it('does not make a second live group with a name the maker can already see', () => {
    const first = project(sales, ['u_buyer']);
    expect(statusOf(() => project(buyer))).toBe(409);
    expect(statusOf(() => project(owner))).toBe(409);
    // Nor is another group of theirs renamed into it.
    const second = project(sales, [], 'نمایشگاه بهار');
    expect(statusOf(() => updateSpaceTx(db, sales, second.id, { name: ' نمایشگاه   پاییز ' }))).toBe(409);
    expect(updateSpaceTx(db, sales, second.id, { name: 'نمایشگاه بهار', purpose: 'غرفهٔ بهار' }).purpose).toBe('غرفهٔ بهار');
    // Someone who is not in it is not told that it exists: their own group of the same name is made.
    expect(project(keeper).my.role).toBe('manager');
    archiveSpaceTx(db, sales, first.id);
    expect(project(buyer, ['u_sales']).name).toBe('نمایشگاه پاییز');
    // Bringing the old one back would give its manager two live groups with one name.
    expect(statusOf(() => restoreSpaceTx(db, sales, first.id))).toBe(409);
  });

  it('ties a group to a warehouse of this business only, and only one group to each', () => {
    expect(statusOf(() => createSpaceTx(db, owner, { name: 'انبار نیست', kind: 'warehouse', linked: { type: 'warehouse', id: 'wh_nobody' } }))).toBe(400);
    const space = createSpaceTx(db, owner, { name: 'انبار الف', kind: 'warehouse', linked: { type: 'warehouse', id: 'wh_a' }, memberUserIds: ['u_keeper'] });
    expect(space.linked).toEqual({ type: 'warehouse', id: 'wh_a', name: 'انبار الف' });
    // A team is tied to no place, and a warehouse group to nothing but a warehouse.
    expect(statusOf(() => createSpaceTx(db, owner, { name: 'تیم با انبار', kind: 'team', linked: { type: 'warehouse', id: 'wh_b' } }))).toBe(400);
    expect(statusOf(() => createSpaceTx(db, owner, { name: 'انبار الف دوم', kind: 'warehouse', linked: { type: 'warehouse', id: 'wh_a' } }))).toBe(409);
  });

  it('is refused to someone whose account is off, and to someone who is not in the business at all', () => {
    deactivate('u_sales');
    expect(statusOf(() => project(sales))).toBe(403);
    expect(statusOf(() => createSpaceTx(db, { ...stranger, businessId: BIZ }, { name: 'نفوذ', kind: 'project' }))).toBe(403);
  });
});

describe('what each person may do in a group', () => {
  let id: string;
  beforeEach(() => {
    id = project(sales, ['u_buyer']).id;
    setSpaceMemberTx(db, sales, id, 'u_keeper', 'follower');
  });
  const may = (who: TeamActor) => {
    const a = spaceAccess(db, who, id);
    return [a.role, a.mayRead, a.mayPost, a.mayManage];
  };

  it('lets a manager run it, a member take part and a follower only read', () => {
    expect(may(sales)).toEqual(['manager', true, true, true]);
    expect(may(buyer)).toEqual(['member', true, true, false]);
    expect(may(keeper)).toEqual(['follower', true, false, false]);
    // A follower only reads, so the older screens, where a member acts, do not count them in.
    expect(legacyMembers(id).sort()).toEqual(['u_buyer', 'u_sales']);
  });

  it('gives nothing to an outsider, who is not even told the group exists', () => {
    expect(may(acc)).toEqual([null, false, false, false]);
    expect(statusOf(() => setSpaceMemberTx(db, acc, id, 'u_acc', 'member'))).toBe(404);
    expect(statusOf(() => updateSpaceTx(db, acc, id, { name: 'مال من' }))).toBe(404);
    expect(statusOf(() => archiveSpaceTx(db, acc, id))).toBe(404);
  });

  it('lets whoever runs the business arrange the group without reading what is said in it', () => {
    expect(may(owner)).toEqual([null, false, false, true]);
    const seen = listSpaces(db, owner).find((s) => s.id === id)!;
    expect(seen.my).toEqual({ role: null, mayRead: false, mayPost: false, mayManage: true });
    // To read, they join like anyone else, and that is written down where the others can see it.
    setSpaceMemberTx(db, owner, id, 'u_owner', 'member');
    expect(may(owner)).toEqual(['member', true, true, true]);
    expect(audits().at(-1)).toContain('خودش را به گروه «نمایشگاه پاییز» افزود');
  });

  it('answers a person of another business as if the group were not there', () => {
    expect(may(stranger)).toEqual([null, false, false, false]);
    expect(listSpaces(db, stranger)).toEqual([]);
    expect(statusOf(() => setSpaceMemberTx(db, stranger, id, 'u_x', 'member'))).toBe(404);
    expect(statusOf(() => removeSpaceMemberTx(db, stranger, id, 'u_buyer'))).toBe(404);
    expect(statusOf(() => archiveSpaceTx(db, stranger, id))).toBe(404);
  });

  it('stops at once for a member whose account is turned off', () => {
    deactivate('u_buyer');
    expect(may(buyer)).toEqual([null, false, false, false]);
    expect(listSpaces(db, buyer)).toEqual([]);
    // The others still see them in the list, marked as no longer working.
    expect(listSpaces(db, sales)[0].members.find((m) => m.userId === 'u_buyer')).toMatchObject({ role: 'member', active: false });
    expect(legacyMembers(id)).toContain('u_buyer');
  });

  it('never shows more of a colleague than a name and a place in the group', () => {
    const text = JSON.stringify(listSpaces(db, sales));
    expect(text).not.toMatch(/@t|password|phone|hash/i);
    expect(Object.keys(listSpaces(db, sales)[0].members[0]).sort()).toEqual(['active', 'name', 'role', 'userId']);
  });
});

describe('changing who is in a group', () => {
  let id: string;
  beforeEach(() => {
    id = project(sales, ['u_buyer']).id;
  });

  it('is the manager’s to do: add, change the place of, and take out', () => {
    setSpaceMemberTx(db, sales, id, 'u_keeper', 'member');
    expect(roles(id)).toEqual({ u_sales: 'manager', u_buyer: 'member', u_keeper: 'member' });
    setSpaceMemberTx(db, sales, id, 'u_keeper', 'follower');
    expect(roles(id).u_keeper).toBe('follower');
    removeSpaceMemberTx(db, sales, id, 'u_keeper');
    expect(roles(id)).toEqual({ u_sales: 'manager', u_buyer: 'member' });
    expect(spaceAccess(db, keeper, id).mayRead).toBe(false);
    // Coming back is the same row again, not a second one.
    setSpaceMemberTx(db, sales, id, 'u_keeper', 'member');
    expect(db.prepare("SELECT COUNT(*) AS c FROM work_space_members WHERE user_id = 'u_keeper'").get()).toEqual({ c: 1 });
    expect(legacyMembers(id).sort()).toEqual(['u_buyer', 'u_keeper', 'u_sales']);
  });

  it('is not a member’s to do, except to leave', () => {
    expect(statusOf(() => setSpaceMemberTx(db, buyer, id, 'u_keeper', 'member'))).toBe(403);
    expect(statusOf(() => setSpaceMemberTx(db, buyer, id, 'u_buyer', 'manager'))).toBe(403);
    expect(statusOf(() => removeSpaceMemberTx(db, buyer, id, 'u_sales'))).toBe(403);
    expect(statusOf(() => updateSpaceTx(db, buyer, id, { name: 'نام تازه' }))).toBe(403);
    expect(statusOf(() => archiveSpaceTx(db, buyer, id))).toBe(403);
    removeSpaceMemberTx(db, buyer, id, 'u_buyer');
    expect(roles(id)).toEqual({ u_sales: 'manager' });
    expect(legacyMembers(id)).toEqual(['u_sales']);
  });

  it('takes only working colleagues of the same business and a place that exists', () => {
    deactivate('u_keeper');
    for (const bad of ['u_x', 'u_keeper', 'u_nobody']) {
      expect(statusOf(() => setSpaceMemberTx(db, sales, id, bad, 'member'))).toBe(400);
    }
    expect(statusOf(() => setSpaceMemberTx(db, sales, id, 'u_acc', 'boss' as never))).toBe(400);
    expect(statusOf(() => removeSpaceMemberTx(db, sales, id, 'u_acc'))).toBe(404);
  });

  it('keeps a manager in the group: the last one cannot step down or leave', () => {
    expect(statusOf(() => setSpaceMemberTx(db, sales, id, 'u_sales', 'member'))).toBe(409);
    expect(statusOf(() => removeSpaceMemberTx(db, sales, id, 'u_sales'))).toBe(409);
    setSpaceMemberTx(db, sales, id, 'u_buyer', 'manager');
    removeSpaceMemberTx(db, sales, id, 'u_sales');
    expect(roles(id)).toEqual({ u_buyer: 'manager' });
    // Whoever runs the business can still take the last manager out, and then runs the group until another is named.
    removeSpaceMemberTx(db, owner, id, 'u_buyer');
    expect(roles(id)).toEqual({});
    expect(spaceAccess(db, owner, id).mayManage).toBe(true);
  });

  it('writes down every change with who made it', () => {
    setSpaceMemberTx(db, sales, id, 'u_keeper', 'follower');
    removeSpaceMemberTx(db, sales, id, 'u_keeper');
    updateSpaceTx(db, sales, id, { name: 'نمایشگاه زمستان', purpose: 'هماهنگی غرفه' });
    expect(audits().slice(-3)).toEqual([
      'کاربر u_keeper به گروه «نمایشگاه پاییز» افزوده شد (دنبال‌کننده)',
      'کاربر u_keeper از گروه «نمایشگاه پاییز» برداشته شد',
      'گروه «نمایشگاه پاییز» به «نمایشگاه زمستان» تغییر نام داد',
    ]);
    expect(listSpaces(db, sales)[0]).toMatchObject({ name: 'نمایشگاه زمستان', purpose: 'هماهنگی غرفه' });
  });
});

describe('closing a group', () => {
  it('keeps it readable, stops new words and freezes who is in it, until it is opened again', () => {
    const id = project(sales, ['u_buyer']).id;
    archiveSpaceTx(db, sales, id);
    expect(spaceAccess(db, buyer, id)).toMatchObject({ role: 'member', mayRead: true, mayPost: false, archived: true });
    expect(statusOf(() => setSpaceMemberTx(db, sales, id, 'u_keeper', 'member'))).toBe(409);
    expect(statusOf(() => removeSpaceMemberTx(db, buyer, id, 'u_buyer'))).toBe(409);
    expect(statusOf(() => archiveSpaceTx(db, sales, id))).toBe(409);
    expect(listSpaces(db, buyer)[0].archivedAtIso).not.toBeNull();
    restoreSpaceTx(db, sales, id);
    expect(spaceAccess(db, buyer, id)).toMatchObject({ mayPost: true, archived: false });
    expect(statusOf(() => restoreSpaceTx(db, sales, id))).toBe(409);
  });

  it('takes no new handoff, note or scanned document while it is closed, whoever asks', () => {
    const id = project(sales, ['u_buyer']).id;
    db.prepare(
      `INSERT INTO review_queue (id, business_id, kind, title, image_data_url, data_json, status, created_at, provider_name)
       VALUES ('rev_1', ?, 'invoice_photo', 'فاکتور خرید', NULL, ?, 'pending', ?, 'test')`
    ).run(BIZ, JSON.stringify({ id: 'rev_1', businessId: BIZ, kind: 'invoice_photo', title: 'فاکتور خرید', invoiceType: 'purchase', partyName: 'تأمین‌کننده', lines: [], fields: [], status: 'pending', createdAt: NOW, providerName: 'test' }), NOW);
    archiveSpaceTx(db, sales, id);
    for (const who of [sales, buyer, owner]) {
      expect(statusOf(() => createPodHandoffTx(db, who, { podId: id, kind: 'task', titleFa: 'کار تازه' })), who.userId).toBe(409);
      expect(statusOf(() => addPodPinnedNoteTx(db, who, { podId: id, noteFa: 'یادداشت تازه' })), who.userId).toBe(409);
    }
    expect(statusOf(() => handoffOcrReviewToPodTx(db, owner, { reviewId: 'rev_1', podId: id }))).toBe(409);
    expect((db.prepare('SELECT COUNT(*) AS c FROM pod_handoff_items WHERE pod_id = ?').get(id) as { c: number }).c).toBe(0);

    restoreSpaceTx(db, sales, id);
    expect(statusOf(() => createPodHandoffTx(db, buyer, { podId: id, kind: 'task', titleFa: 'کار تازه' }))).toBe('ok');
    expect(statusOf(() => addPodPinnedNoteTx(db, buyer, { podId: id, noteFa: 'یادداشت تازه' }))).toBe('ok');
  });
});

describe('groups made before this', () => {
  it('get their members from the old row, leaving out anyone who is not of the business', () => {
    const old = new DatabaseSync(':memory:');
    runMigrations(old, MIGRATIONS.filter((m) => m.id <= 62));
    seedTeamBusiness(old);
    for (const u of ['u_sales', 'u_buyer']) {
      old.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'h', 'salesperson', ?)").run(u, BIZ, u, `${u}@t`, NOW);
    }
    old.prepare(
      `INSERT INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, auto_draft_for_target_role, pinned_notes_json, created_at, updated_at)
       VALUES ('pod_old', ?, 'غرفه قدیمی', '["u_sales","u_buyer","u_ghost","u_sales"]', '[]', 1, '[]', ?, ?)`
    ).run(BIZ, NOW, NOW);
    expect(runMigrations(old)).toContain('063_work_spaces');
    expect(old.prepare("SELECT user_id, role, removed_at_iso FROM work_space_members WHERE space_id = 'pod_old' ORDER BY user_id").all()).toEqual([
      { user_id: 'u_buyer', role: 'member', removed_at_iso: null },
      { user_id: 'u_sales', role: 'member', removed_at_iso: null },
    ]);
    expect(old.prepare("SELECT kind, archived_at_iso FROM work_pods WHERE id = 'pod_old'").get()).toEqual({ kind: 'team', archived_at_iso: null });
  });

  it('are made through the same door by the older screen: wrong names are refused there too', () => {
    expect(statusOf(() => createWorkPodTx(db, sales, { nameFa: 'غرفه خرید', memberUserIds: ['u_sales', 'u_x'] }))).toBe(400);
    const { pod } = createWorkPodTx(db, sales, { nameFa: 'غرفه خرید', memberUserIds: ['u_sales', 'u_buyer'] });
    expect(pod.memberUserIds.sort()).toEqual(['u_buyer', 'u_sales']);
    expect(roles(pod.id)).toEqual({ u_sales: 'manager', u_buyer: 'member' });
    // Made by someone who does not run the business, it is a group for a piece of work, not a standing team.
    expect(listSpaces(db, sales).find((s) => s.id === pod.id)!.kind).toBe('project');
    const byOwner = createWorkPodTx(db, owner, { nameFa: 'تیم انبار' }).pod;
    expect(listSpaces(db, owner).find((s) => s.id === byOwner.id)!.kind).toBe('team');
  });
});
