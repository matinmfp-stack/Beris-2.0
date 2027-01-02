import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { WorkCenterInboxItem, WorkTask, WorkTaskStatus } from '../../src/types/workCenter.ts';
import { getMyWorkSummary } from '../ai/applicationKnowledge.ts';
import { upsertUserPolicyTx } from '../services/osOperationsService.ts';
import { archiveSpaceTx, createSpaceTx, removeSpaceMemberTx, setSpaceMemberTx } from '../services/spaceService.ts';
import {
  createWorkTaskTx,
  getWorkCenterInbox,
  giveWorkTaskTx,
  listNotifications,
  listWorkTasks,
  taskSetup,
  transitionWorkTaskStatusTx,
  updateWorkTaskTx,
  visibleWorkTasks,
} from '../services/workCenterService.ts';
import { addMember, BIZ, makeTeamDb, NOW, statusOf, type TeamActor } from './helpers/teamFixture.ts';

/**
 * Handing a task to somebody. A task is not put on a person by anybody who likes: the giver must have
 * a tie to the receiver (themself, running the business, heading their department, or a group both
 * work in), the receiver must be able to see what they are given, and the receiver answers: takes
 * it, or says no with a reason, or hands it back later. What a task is about is shown only to a
 * reader who may see that record.
 *
 * The people: sales arranges a group with buyer in it and keeper reading only; the accountant is in
 * no group; whoever runs the business is in none either.
 */
let db: DatabaseSync;
let owner: TeamActor, sales: TeamActor, buyer: TeamActor, keeper: TeamActor, acc: TeamActor, hr: TeamActor, stranger: TeamActor;
let group = '';

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  keeper = addMember(db, { id: 'u_keeper', role: 'warehouse' });
  acc = addMember(db, { id: 'u_acc', role: 'accountant' });
  hr = addMember(db, { id: 'u_hr', role: 'hr', payroll: true });
  db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  stranger = { userId: 'u_x', businessId: 'biz_x', name: 'بیگانه', role: 'owner' };
  group = createSpaceTx(db, sales, { name: 'سفارش‌ها', kind: 'project', memberUserIds: ['u_buyer'] }).id;
  setSpaceMemberTx(db, sales, group, 'u_keeper', 'follower');
});

const make = (by: TeamActor, input: Record<string, unknown> = {}): WorkTask =>
  createWorkTaskTx(db, by, { title: 'تماس با مشتری', ...input } as Parameters<typeof createWorkTaskTx>[2]).task;
const to = (by: TeamActor, task: WorkTask, nextStatus: WorkTaskStatus, more: Record<string, unknown> = {}): WorkTask =>
  transitionWorkTaskStatusTx(db, by, { taskId: task.id, nextStatus, ...more }).task;
const give = (by: TeamActor, task: WorkTask, assigneeId: string, more: Record<string, unknown> = {}): WorkTask =>
  giveWorkTaskTx(db, by, { taskId: task.id, assigneeId, ...more }).task;
const seenBy = (who: TeamActor, id: string): WorkTask | undefined => listWorkTasks(db, who).find((t) => t.id === id);
const told = (who: TeamActor): string[] =>
  listNotifications(db, who)
    .filter((n) => n.category === 'task')
    .map((n) => `${n.title} | ${n.body}`);
const item = (who: TeamActor, id: string): WorkCenterInboxItem | undefined =>
  getWorkCenterInbox(db, who, { pageSize: 100 }).items.find((i) => i.kind === 'task' && i.sourceRecordId === id);
const rows = (sql: string, ...args: string[]): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args) as { n: number }).n;
const turnOff = (userId: string) => upsertUserPolicyTx(db, owner, userId, { active: false });
const lastEvent = (task: WorkTask) => task.history[task.history.length - 1];

describe('who a task may be handed to', () => {
  it('is oneself, for anybody', () => {
    const task = make(acc, { assigneeId: 'u_acc' });
    expect([task.assigneeId, task.status, task.givenById]).toEqual(['u_acc', 'open', 'u_acc']);
  });

  it('is anybody working here, for whoever runs the business', () => {
    const task = make(owner, { assigneeId: 'u_keeper' });
    expect([task.assigneeId, task.assigneeName, task.givenById, task.givenByName]).toEqual(['u_keeper', 'کاربر u_keeper', 'u_owner', 'کاربر u_owner']);
    expect(told(keeper)).toEqual(['وظیفه جدید به شما ارجاع شد | کاربر u_owner: «تماس با مشتری»']);
  });

  it('is a colleague of a group both work in', () => {
    expect(make(sales, { assigneeId: 'u_buyer' }).assigneeId).toBe('u_buyer');
    expect(make(buyer, { assigneeId: 'u_sales' }).assigneeId).toBe('u_sales');
  });

  it('is not somebody the giver has no tie to, and nothing is written or told', () => {
    const before = rows('work_tasks');
    expect(statusOf(() => make(sales, { assigneeId: 'u_acc' }))).toBe(403);
    expect(statusOf(() => make(acc, { assigneeId: 'u_sales' }))).toBe(403);
    expect(statusOf(() => make(buyer, { assigneeId: 'u_owner' }))).toBe(403);
    expect(rows('work_tasks')).toBe(before);
    expect([...told(acc), ...told(owner)]).toEqual([]);
  });

  it('says what to do when there is no tie', () => {
    expect(() => make(sales, { assigneeId: 'u_acc' })).toThrow('با این همکار در هیچ گروهی هم‌کار نیستید. وظیفه را به کسی از گروه خودتان بدهید یا از مدیر بخواهید.');
  });

  it('is not somebody who only reads the group, and a reader gives nothing through it', () => {
    expect(statusOf(() => make(sales, { assigneeId: 'u_keeper' }))).toBe(403);
    expect(statusOf(() => make(keeper, { assigneeId: 'u_sales' }))).toBe(403);
  });

  it('does not count somebody who was taken out of the group', () => {
    removeSpaceMemberTx(db, sales, group, 'u_buyer');
    expect(statusOf(() => make(sales, { assigneeId: 'u_buyer' }))).toBe(403);
    expect(statusOf(() => make(buyer, { assigneeId: 'u_sales' }))).toBe(403);
  });

  it('does not count a group that was closed', () => {
    archiveSpaceTx(db, sales, group);
    expect(statusOf(() => make(sales, { assigneeId: 'u_buyer' }))).toBe(403);
  });

  it('is the people of a department, for the one who heads it, and not the other way round', () => {
    db.prepare("INSERT INTO org_departments (id, business_id, name, code, manager_user_id, active, created_at_iso, updated_at_iso) VALUES ('dep_1', ?, 'مالی', 'FIN', 'u_acc', 1, ?, ?)").run(BIZ, NOW, NOW);
    db.prepare("INSERT INTO org_positions (id, business_id, department_id, title, code, permission_role, active, created_at_iso, updated_at_iso) VALUES ('pos_1', ?, 'dep_1', 'کارمند مالی', 'FIN-1', 'sales', 1, ?, ?)").run(BIZ, NOW, NOW);
    const hold = (id: string, userId: string, active: number) =>
      db
        .prepare("INSERT INTO position_assignments (id, business_id, user_id, position_id, is_primary, active, effective_from_iso, assigned_by_user_id, created_at_iso, updated_at_iso) VALUES (?, ?, ?, 'pos_1', 1, ?, ?, 'u_owner', ?, ?)")
        .run(id, BIZ, userId, active, NOW, NOW, NOW);
    hold('pa_1', 'u_keeper', 1);
    hold('pa_2', 'u_buyer', 0);
    expect(make(acc, { assigneeId: 'u_keeper' }).assigneeId).toBe('u_keeper');
    expect(statusOf(() => make(keeper, { assigneeId: 'u_acc' }))).toBe(403);
    // A place somebody no longer holds is no tie.
    expect(statusOf(() => make(acc, { assigneeId: 'u_buyer' }))).toBe(403);
    // A department that was closed has no head, and a place that was closed holds nobody.
    db.prepare("UPDATE org_departments SET active = 0 WHERE id = 'dep_1'").run();
    expect(statusOf(() => make(acc, { assigneeId: 'u_keeper' }))).toBe(403);
    db.prepare("UPDATE org_departments SET active = 1 WHERE id = 'dep_1'").run();
    expect(make(acc, { assigneeId: 'u_keeper' }).assigneeId).toBe('u_keeper');
    db.prepare("UPDATE org_positions SET active = 0 WHERE id = 'pos_1'").run();
    expect(statusOf(() => make(acc, { assigneeId: 'u_keeper' }))).toBe(403);
  });

  it('is nobody whose account is off, whoever gives', () => {
    db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'").run();
    expect(() => make(owner, { assigneeId: 'u_buyer' })).toThrow('این همکار دیگر این‌جا کار نمی‌کند.');
    expect(statusOf(() => make(sales, { assigneeId: 'u_buyer' }))).toBe(400);
  });

  it('is nobody of another business, and the answer is the one for a name that is not there', () => {
    expect(() => make(owner, { assigneeId: 'u_x' })).toThrow('مسئول انتخاب‌شده در این کسب‌وکار یافت نشد.');
    expect(() => make(owner, { assigneeId: 'u_nobody' })).toThrow('مسئول انتخاب‌شده در این کسب‌وکار یافت نشد.');
  });

  it('is only somebody who will be able to see the task', () => {
    const before = rows('work_tasks');
    // A confidential task, a warehouse the keeper has no part in, and a payroll matter.
    expect(statusOf(() => make(owner, { assigneeId: 'u_keeper', sensitive: true }))).toBe(409);
    expect(statusOf(() => make(owner, { assigneeId: 'u_keeper', scopeWarehouseId: 'wh_b' }))).toBe(409);
    expect(statusOf(() => make(owner, { title: 'بازبینی لیست حقوق', assigneeId: 'u_sales' }))).toBe(409);
    expect(() => make(owner, { assigneeId: 'u_keeper', sensitive: true })).toThrow('کاربر u_keeper این وظیفه را نمی‌بیند. آن را به کسی بدهید که به این بخش دسترسی دارد.');
    expect(rows('work_tasks')).toBe(before);
    expect([...told(keeper), ...told(sales)]).toEqual([]);
    // The same tasks go to people who do see them.
    expect(make(owner, { assigneeId: 'u_keeper', scopeWarehouseId: 'wh_a' }).assigneeId).toBe('u_keeper');
    expect(make(owner, { title: 'بازبینی لیست حقوق', assigneeId: 'u_hr' }).assigneeId).toBe('u_hr');
  });
});

describe('the group a task is put in', () => {
  it('is one the maker writes in, or any open one for whoever runs the business', () => {
    expect(make(buyer, { podId: group }).podId).toBe(group);
    expect(make(owner, { podId: group }).podId).toBe(group);
    expect(seenBy(sales, make(buyer, { podId: group }).id)?.podName).toBe('سفارش‌ها');
  });

  it('is not one the maker only reads, or has no part in, or that is closed, or that is not there', () => {
    const before = rows('work_tasks');
    expect(statusOf(() => make(keeper, { podId: group }))).toBe(403);
    expect(statusOf(() => make(acc, { podId: group }))).toBe(404);
    expect(statusOf(() => make(owner, { podId: 'pod_nothing' }))).toBe(404);
    archiveSpaceTx(db, sales, group);
    expect(statusOf(() => make(sales, { podId: group }))).toBe(403);
    expect(statusOf(() => make(owner, { podId: group }))).toBe(403);
    expect(rows('work_tasks')).toBe(before);
  });
});

describe('what a task is about', () => {
  it('is named by the server, not by the caller', () => {
    const task = make(sales, { relatedEntityType: 'party', relatedEntityId: 'pty_mine', relatedDocLabel: 'هر چه دلم خواست' });
    expect([task.relatedEntityType, task.relatedEntityId, task.relatedDocLabel]).toEqual(['party', 'pty_mine', 'مشتری من']);
    expect((db.prepare('SELECT related_doc_label AS label FROM work_tasks WHERE id = ?').get(task.id) as { label: string | null }).label).toBeNull();
  });

  it('can be goods, named the same way', () => {
    expect(make(keeper, { relatedEntityType: 'product', relatedEntityId: 'prd_x' }).relatedDocLabel).toBe('کالا');
    expect(statusOf(() => make(keeper, { relatedEntityType: 'product', relatedEntityId: 'prd_nothing' }))).toBe(404);
  });

  it('must be a record its maker may see', () => {
    const before = rows('work_tasks');
    expect(() => make(sales, { relatedEntityType: 'party', relatedEntityId: 'pty_other' })).toThrow('سندی که وظیفه درباره‌اش است پیدا نشد.');
    expect(statusOf(() => make(sales, { relatedEntityType: 'party', relatedEntityId: 'pty_other' }))).toBe(404);
    expect(statusOf(() => make(owner, { relatedEntityType: 'party', relatedEntityId: 'pty_nothing' }))).toBe(404);
    expect(statusOf(() => make(owner, { relatedEntityType: 'invoice', relatedEntityId: 'inv_nothing' }))).toBe(404);
    expect(rows('work_tasks')).toBe(before);
  });

  it('is shown only to a reader who may see that record', () => {
    const task = make(owner, { assigneeId: 'u_sales', relatedEntityType: 'party', relatedEntityId: 'pty_other' });
    expect(task.relatedDocLabel).toBe('مشتری دیگری');
    const forSales = seenBy(sales, task.id)!;
    expect([forSales.relatedEntityType, forSales.relatedEntityId, forSales.relatedDocLabel, forSales.relatedHidden]).toEqual([undefined, undefined, undefined, true]);
    expect(JSON.stringify(item(sales, task.id))).not.toContain('مشتری دیگری');
    expect(JSON.stringify(item(sales, task.id))).not.toContain('pty_other');
    const forOwner = seenBy(owner, task.id)!;
    expect([forOwner.relatedDocLabel, forOwner.relatedHidden]).toEqual(['مشتری دیگری', undefined]);
    // The other way of reading a task answers the same.
    expect(visibleWorkTasks(db, sales, [task.id]).get(task.id)).toMatchObject({ relatedHidden: true });
    expect(visibleWorkTasks(db, sales, [task.id]).get(task.id)?.relatedEntityId).toBeUndefined();
    expect(visibleWorkTasks(db, owner, [task.id]).get(task.id)?.relatedDocLabel).toBe('مشتری دیگری');
    // What comes back from a change is for the one who made it.
    const accepted = to(sales, task, 'accepted');
    expect([accepted.relatedDocLabel, accepted.relatedHidden]).toEqual([undefined, true]);
  });

  it('follows the record: a reader who gains it sees the name, one who loses it does not', () => {
    const task = make(owner, { assigneeId: 'u_sales', relatedEntityType: 'party', relatedEntityId: 'pty_other' });
    db.prepare("UPDATE parties SET assigned_salesperson_id = 'u_sales' WHERE id = 'pty_other'").run();
    expect(seenBy(sales, task.id)!.relatedDocLabel).toBe('مشتری دیگری');
    db.prepare("UPDATE parties SET assigned_salesperson_id = 'u_nobody', name = 'نام تازه' WHERE id = 'pty_other'").run();
    expect(seenBy(sales, task.id)!.relatedHidden).toBe(true);
    expect(seenBy(owner, task.id)!.relatedDocLabel).toBe('نام تازه');
  });

  it('hides a name kept on an older task from a reader who may not see the record', () => {
    const task = make(owner, { assigneeId: 'u_sales' });
    db.prepare("UPDATE work_tasks SET related_entity_type = 'party', related_entity_id = 'pty_other', related_doc_label = 'مشتری دیگری، ۵۰ میلیون' WHERE id = ?").run(task.id);
    expect(JSON.stringify(seenBy(sales, task.id))).not.toContain('۵۰ میلیون');
    expect(seenBy(sales, task.id)!.relatedHidden).toBe(true);
    expect(seenBy(owner, task.id)!.relatedDocLabel).toBe('مشتری دیگری');
  });

  it('keeps the words of its maker when it is not a record the program knows', () => {
    const task = make(hr, { title: 'بازبینی لیست حقوق', relatedEntityType: 'payroll_run', relatedEntityId: 'pr_1', relatedDocLabel: 'لیست آذر' });
    expect([task.relatedEntityType, task.relatedDocLabel, task.relatedHidden]).toEqual(['payroll_run', 'لیست آذر', undefined]);
  });
});

describe('answering a task one was given', () => {
  let task: WorkTask;
  beforeEach(() => {
    task = make(sales, { assigneeId: 'u_buyer' });
  });

  it('is taking it, and only the one it was given to can', () => {
    expect(statusOf(() => to(owner, task, 'accepted'))).toBe(403);
    expect(statusOf(() => to(sales, task, 'accepted'))).toBe(403);
    expect(to(buyer, task, 'accepted').status).toBe('accepted');
  });

  it('or saying no with a reason, which gives it back to the giver and tells them', () => {
    expect(statusOf(() => to(buyer, task, 'declined'))).toBe(400);
    expect(statusOf(() => to(buyer, task, 'declined', { reason: ' ' }))).toBe(400);
    const back = to(buyer, task, 'declined', { reason: 'این هفته مرخصی هستم' });
    expect([back.status, back.assigneeId, back.assigneeName]).toEqual(['declined', 'u_sales', 'کاربر u_sales']);
    expect(lastEvent(back)).toMatchObject({ actorId: 'u_buyer', action: 'نپذیرفت', reason: 'این هفته مرخصی هستم', fromState: 'open', toState: 'declined' });
    expect(told(sales)).toEqual(['کاربر u_buyer وظیفه را نپذیرفت | «تماس با مشتری»: این هفته مرخصی هستم']);
    expect(item(sales, task.id)).toMatchObject({ needsAction: true, statusLabelFa: 'نپذیرفته', currentOwnerName: 'کاربر u_sales' });
    expect(item(buyer, task.id)).toBeUndefined();
  });

  it('is not for anybody else to say no, and nobody says no to their own task', () => {
    expect(statusOf(() => to(owner, task, 'declined', { reason: 'به جای او' }))).toBe(403);
    expect(statusOf(() => to(sales, task, 'declined', { reason: 'پشیمان شدم' }))).toBe(403);
    const own = make(sales, { assigneeId: 'u_sales' });
    expect(statusOf(() => to(sales, own, 'declined', { reason: 'نمی‌خواهم' }))).toBe(403);
  });

  it('can be handed back later with a reason, by the one doing it only', () => {
    const doing = to(buyer, to(buyer, task, 'accepted'), 'in_progress');
    expect(statusOf(() => to(buyer, doing, 'returned'))).toBe(400);
    expect(statusOf(() => to(owner, doing, 'returned', { reason: 'به جای او' }))).toBe(403);
    const back = to(buyer, doing, 'returned', { reason: 'تأمین‌کننده جواب نداد' });
    expect([back.status, back.assigneeId]).toEqual(['returned', 'u_sales']);
    expect(lastEvent(back)).toMatchObject({ actorId: 'u_buyer', action: 'برگرداند', reason: 'تأمین‌کننده جواب نداد' });
    expect(told(sales)).toEqual(['کاربر u_buyer وظیفه را برگرداند | «تماس با مشتری»: تأمین‌کننده جواب نداد']);
    // A task that was not taken yet is refused with "no", not handed back.
    expect(statusOf(() => to(buyer, make(sales, { assigneeId: 'u_buyer' }), 'returned', { reason: 'نه' }))).toBe(400);
  });

  it('comes back to the one who gave it last, not to its maker', () => {
    const passed = give(buyer, to(buyer, task, 'accepted'), 'u_sales');
    expect([passed.status, passed.assigneeId, passed.givenById]).toEqual(['open', 'u_sales', 'u_buyer']);
    const back = to(sales, passed, 'declined', { reason: 'خودت بهتر می‌دانی' });
    expect(back.assigneeId).toBe('u_buyer');
    expect(told(buyer)).toContain('کاربر u_sales وظیفه را نپذیرفت | «تماس با مشتری»: خودت بهتر می‌دانی');
  });

  it('keeps the way back: a task handed on and refused can still be handed back to the first giver', () => {
    const fromOwner = to(buyer, make(owner, { assigneeId: 'u_buyer' }), 'accepted');
    const passed = give(buyer, fromOwner, 'u_sales');
    const refused = to(sales, passed, 'declined', { reason: 'کار من نیست' });
    // It is with the buyer again, who answers to the owner as before.
    expect([refused.status, refused.assigneeId, refused.givenById]).toEqual(['declined', 'u_buyer', 'u_owner']);
    const back = to(buyer, to(buyer, refused, 'accepted'), 'returned', { reason: 'کسی نیست انجامش دهد' });
    expect([back.status, back.assigneeId, back.givenById]).toEqual(['returned', 'u_owner', 'u_owner']);
    expect(told(owner)).toContain('کاربر u_buyer وظیفه را برگرداند | «تماس با مشتری»: کسی نیست انجامش دهد');
  });

  it('keeps the whole way back through three hands', () => {
    setSpaceMemberTx(db, sales, group, 'u_acc', 'member');
    const withBuyer = to(buyer, make(owner, { assigneeId: 'u_buyer' }), 'accepted');
    const withSales = to(sales, give(buyer, withBuyer, 'u_sales'), 'accepted');
    const refused = to(acc, give(sales, withSales, 'u_acc'), 'declined', { reason: 'کار مالی نیست' });
    expect([refused.assigneeId, refused.givenById]).toEqual(['u_sales', 'u_buyer']);
    const back = to(sales, to(sales, refused, 'accepted'), 'returned', { reason: 'نشد' });
    expect([back.assigneeId, back.givenById]).toEqual(['u_buyer', 'u_owner']);
    const last = to(buyer, to(buyer, back, 'accepted'), 'returned', { reason: 'نشد' });
    expect([last.assigneeId, last.givenById]).toEqual(['u_owner', 'u_owner']);
  });

  it('never comes back to the one letting go of it, nor to a giver who no longer sees it', () => {
    // The maker got their own task handed back on to them by somebody who then left.
    const round = give(buyer, to(buyer, make(sales, { assigneeId: 'u_buyer' }), 'accepted'), 'u_sales');
    db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'").run();
    const let1 = to(sales, round, 'declined', { reason: 'دیگر لازم نیست' });
    expect([let1.status, let1.assigneeId]).toEqual(['open', undefined]);

    // A task that became confidential after it was given: the giver may not have it back.
    setSpaceMemberTx(db, sales, group, 'u_acc', 'member');
    const secret = make(sales, { title: 'پیگیری', assigneeId: 'u_acc' });
    db.prepare('UPDATE work_tasks SET sensitive = 1 WHERE id = ?').run(secret.id);
    const let2 = to(acc, seenBy(acc, secret.id)!, 'declined', { reason: 'کار من نیست' });
    expect([let2.status, let2.assigneeId]).toEqual(['open', undefined]);
    expect(seenBy(sales, secret.id)).toBeUndefined();
    expect(told(sales).some((note) => note.includes('پیگیری'))).toBe(false);
  });

  it('goes back to its maker when an older task has no giver on record', () => {
    const old = make(sales, { assigneeId: 'u_buyer' });
    db.prepare('UPDATE work_tasks SET given_by_id = NULL, given_by_name = NULL WHERE id = ?').run(old.id);
    expect(seenBy(buyer, old.id)).toMatchObject({ givenById: 'u_sales', givenByName: 'کاربر u_sales' });
    expect(to(buyer, seenBy(buyer, old.id)!, 'declined', { reason: 'نمی‌رسم' }).assigneeId).toBe('u_sales');
  });

  it('tells nobody of a task that is closed to them now', () => {
    db.prepare('UPDATE work_tasks SET sensitive = 1 WHERE id = ?').run(task.id);
    to(owner, seenBy(owner, task.id)!, 'cancelled', { reason: 'محرمانه شد' });
    expect(told(buyer)).toEqual(['وظیفه جدید به شما ارجاع شد | کاربر u_sales: «تماس با مشتری»']);
  });

  it('goes further back when the giver no longer works here, and stays open with nobody when no one is left', () => {
    const passed = give(buyer, to(buyer, make(owner, { assigneeId: 'u_buyer' }), 'accepted'), 'u_sales');
    const lone = make(buyer, { podId: group });
    db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'").run();
    const refused = to(sales, passed, 'declined', { reason: 'کار من نیست' });
    expect([refused.status, refused.assigneeId, refused.givenById]).toEqual(['declined', 'u_owner', 'u_owner']);

    db.prepare("UPDATE work_tasks SET assignee_id = 'u_sales', assignee_name = 'کاربر u_sales' WHERE id = ?").run(lone.id);
    const left = to(sales, seenBy(sales, lone.id)!, 'declined', { reason: 'کار من نیست' });
    expect([left.status, left.assigneeId, left.givenById]).toEqual(['open', undefined, 'u_buyer']);
    expect(lastEvent(left)).toMatchObject({ action: 'نپذیرفت', reason: 'کار من نیست', toState: 'open' });
  });

  it('lets the giver hand a refused task to somebody else, take it, or call it off', () => {
    const refused = to(buyer, task, 'declined', { reason: 'نمی‌رسم' });
    expect(statusOf(() => to(sales, refused, 'in_progress'))).toBe(400);
    const own = to(sales, refused, 'accepted');
    expect([own.status, own.assigneeId]).toEqual(['accepted', 'u_sales']);

    const second = to(buyer, make(sales, { assigneeId: 'u_buyer' }), 'declined', { reason: 'نمی‌رسم' });
    expect(to(sales, second, 'cancelled', { reason: 'دیگر لازم نیست' }).status).toBe('cancelled');

    const third = to(buyer, make(owner, { assigneeId: 'u_buyer' }), 'declined', { reason: 'نمی‌رسم' });
    const again = give(owner, third, 'u_keeper');
    expect([again.status, again.assigneeId, again.givenById]).toEqual(['open', 'u_keeper', 'u_owner']);
    expect(told(keeper)).toEqual(['وظیفه جدید به شما ارجاع شد | کاربر u_owner: «تماس با مشتری»']);
  });

  it('tells the giver when the work is done by somebody else, and not when they did it themself', () => {
    to(buyer, to(buyer, task, 'accepted'), 'completed');
    expect(told(sales)).toEqual(['کاربر u_buyer وظیفه را انجام داد | «تماس با مشتری»']);
    // Its maker hears too when somebody else handed it on.
    const passed = give(owner, make(sales, { title: 'کار دوم', assigneeId: 'u_sales' }), 'u_buyer');
    to(buyer, to(buyer, passed, 'accepted'), 'completed');
    expect(told(sales)).toContain('کاربر u_buyer وظیفه را انجام داد | «کار دوم»');
    expect(told(owner)).toContain('کاربر u_buyer وظیفه را انجام داد | «کار دوم»');
    const own = make(acc, { assigneeId: 'u_acc' });
    to(acc, to(acc, own, 'accepted'), 'completed');
    expect(told(acc)).toEqual([]);
  });

  it('tells the one doing it when the giver calls it off', () => {
    to(sales, to(buyer, task, 'accepted'), 'cancelled', { reason: 'مشتری منصرف شد' });
    expect(told(buyer)).toContain('کاربر u_sales وظیفه را لغو کرد | «تماس با مشتری»: مشتری منصرف شد');
  });
});

describe('what the assistant is told of a person’s work', () => {
  const mine = (who: TeamActor) => getMyWorkSummary(listWorkTasks(db, who), who.userId, '2026-12-22');

  it('counts a task that came back to its giver', () => {
    const task = to(buyer, make(sales, { assigneeId: 'u_buyer' }), 'declined', { reason: 'نمی‌رسم' });
    expect(mine(sales).tasks.map((t) => [t.id, t.status])).toEqual([[task.id, 'declined']]);
    expect(mine(buyer).total).toBe(0);
    const second = to(buyer, to(buyer, make(sales, { title: 'کار دوم', assigneeId: 'u_buyer' }), 'accepted'), 'returned', { reason: 'نشد' });
    expect(mine(sales).tasks.map((t) => t.status).sort()).toEqual(['declined', 'returned']);
    expect(mine(sales).tasks.some((t) => t.id === second.id)).toBe(true);
  });

  it('carries nothing of a record the person may not see', () => {
    make(owner, { assigneeId: 'u_sales', relatedEntityType: 'party', relatedEntityId: 'pty_other' });
    expect(mine(sales).total).toBe(1);
    expect(JSON.stringify(mine(sales))).not.toContain('pty_other');
    expect(JSON.stringify(mine(sales))).not.toContain('مشتری دیگری');
    expect(mine(owner).tasks[0]).toMatchObject({ relatedDocLabel: 'مشتری دیگری', relatedEntityId: 'pty_other' });
  });
});

describe('a task with nobody on it', () => {
  it('becomes the task of whoever takes it', () => {
    const open = make(sales, { podId: group });
    expect(open.assigneeId).toBeUndefined();
    const taken = to(buyer, open, 'accepted');
    expect([taken.status, taken.assigneeId, taken.assigneeName, taken.givenById]).toEqual(['accepted', 'u_buyer', 'کاربر u_buyer', 'u_sales']);
    expect(lastEvent(taken).action).toBe('برداشت');
    // Starting on it is taking it too.
    expect(to(sales, make(buyer, { podId: group }), 'in_progress').assigneeId).toBe('u_sales');
  });

  it('is not taken by somebody who does not see it', () => {
    const open = make(sales, { podId: group });
    expect(statusOf(() => to(acc, open, 'accepted'))).toBe(403);
    expect(statusOf(() => to(keeper, open, 'accepted'))).toBe(403);
    expect(statusOf(() => to(stranger, open, 'accepted'))).toBe(404);
  });
});

describe('the buttons each person is offered', () => {
  const offered = (who: TeamActor, id: string): string[] => [...(item(who, id)?.allowedActions ?? [])].sort();

  it('are the answers for the one it was given to and the calling off for the giver', () => {
    const task = make(sales, { assigneeId: 'u_buyer' });
    expect(offered(buyer, task.id)).toEqual(['accepted', 'blocked', 'declined', 'in_progress', 'waiting']);
    expect(offered(sales, task.id)).toEqual(['cancelled']);
    expect(item(sales, task.id)).toMatchObject({ needsAction: false, statusLabelFa: 'منتظر پذیرش' });
    expect(item(buyer, task.id)).toMatchObject({ needsAction: true, statusLabelFa: 'منتظر پذیرش' });
  });

  it('change once it is taken: the one doing it may hand it back, not say no', () => {
    const task = to(buyer, make(sales, { assigneeId: 'u_buyer' }), 'accepted');
    expect(offered(buyer, task.id)).toEqual(['blocked', 'completed', 'in_progress', 'returned', 'waiting']);
    expect(offered(sales, task.id)).toEqual(['cancelled']);
  });

  it('are the giver’s own once it came back', () => {
    const task = to(buyer, make(sales, { assigneeId: 'u_buyer' }), 'declined', { reason: 'نمی‌رسم' });
    expect(offered(sales, task.id)).toEqual(['accepted', 'cancelled']);
  });

  it('call a task of one’s own "open", not "waiting to be taken"', () => {
    const own = make(acc, { assigneeId: 'u_acc' });
    expect(item(acc, own.id)).toMatchObject({ needsAction: true, statusLabelFa: 'باز' });
    expect(offered(acc, own.id)).toEqual(['accepted', 'blocked', 'cancelled', 'in_progress', 'waiting']);
  });
});

describe('handing a task on', () => {
  it('is for its maker, the one doing it and whoever runs the business, under the same ties', () => {
    const task = make(sales, { assigneeId: 'u_buyer' });
    expect(statusOf(() => give(acc, task, 'u_acc'))).toBe(403);
    expect(statusOf(() => give(keeper, task, 'u_keeper'))).toBe(403);
    expect(statusOf(() => give(stranger, task, 'u_x'))).toBe(404);
    expect(statusOf(() => give(sales, task, 'u_acc'))).toBe(403);
    expect(statusOf(() => give(buyer, task, 'u_keeper'))).toBe(403);
    expect(statusOf(() => give(sales, task, 'u_buyer'))).toBe(400);
    expect(give(owner, task, 'u_acc').assigneeId).toBe('u_acc');
  });

  it('is not for somebody who only sees the task in their group', () => {
    const task = make(sales, { assigneeId: 'u_sales', podId: group });
    expect(seenBy(buyer, task.id)).toBeDefined();
    expect(statusOf(() => give(buyer, task, 'u_buyer'))).toBe(403);
    expect(seenBy(sales, task.id)).toMatchObject({ assigneeId: 'u_sales' });
  });

  it('puts the task before the new person to answer, tells them, and writes who gave it', () => {
    const doing = to(buyer, to(buyer, make(owner, { assigneeId: 'u_buyer' }), 'accepted'), 'in_progress');
    const passed = give(buyer, doing, 'u_sales', { note: 'من فردا نیستم' });
    expect([passed.status, passed.assigneeId, passed.givenById, passed.givenByName]).toEqual(['open', 'u_sales', 'u_buyer', 'کاربر u_buyer']);
    expect(lastEvent(passed)).toMatchObject({ actorId: 'u_buyer', action: 'سپرد به کاربر u_sales', reason: 'من فردا نیستم', fromState: 'in_progress', toState: 'open' });
    expect(told(sales)).toEqual(['وظیفه جدید به شما ارجاع شد | کاربر u_buyer: «تماس با مشتری»']);
    // The one it is taken from hears of it when somebody else moves it.
    give(owner, passed, 'u_keeper');
    expect(told(sales)).toContain('کاربر u_owner وظیفه را به کاربر u_keeper سپرد | «تماس با مشتری»');
  });

  it('does not hand on a task that is finished or called off, nor one the new person would not see', () => {
    const done = to(buyer, to(buyer, make(owner, { assigneeId: 'u_buyer' }), 'accepted'), 'completed');
    expect(statusOf(() => give(owner, done, 'u_sales'))).toBe(409);
    const off = to(owner, make(owner, { assigneeId: 'u_buyer' }), 'cancelled', { reason: 'لازم نیست' });
    expect(statusOf(() => give(owner, off, 'u_sales'))).toBe(409);
    const secret = make(owner, { assigneeId: 'u_acc', sensitive: true });
    expect(statusOf(() => give(owner, secret, 'u_keeper'))).toBe(409);
    expect(told(keeper)).toEqual([]);
  });

  it('keeps the same ties when the older door names a new person', () => {
    const task = make(sales, { assigneeId: 'u_buyer' });
    expect(statusOf(() => to(sales, task, 'open', { assigneeId: 'u_acc' }))).toBe(403);
    expect(statusOf(() => to(owner, task, 'open', { assigneeId: 'u_x' }))).toBe(400);
    const moved = to(owner, task, 'open', { assigneeId: 'u_acc' });
    expect([moved.assigneeId, moved.givenById]).toEqual(['u_acc', 'u_owner']);
    expect(told(acc)).toEqual(['وظیفه جدید به شما ارجاع شد | کاربر u_owner: «تماس با مشتری»']);
  });
});

describe('when an account is turned off', () => {
  it('gives back what the person was doing to those who gave it, and tells them', () => {
    const given = to(buyer, make(sales, { assigneeId: 'u_buyer' }), 'accepted');
    const fresh = make(owner, { assigneeId: 'u_buyer' });
    const done = to(buyer, to(buyer, make(sales, { assigneeId: 'u_buyer' }), 'accepted'), 'completed');
    turnOff('u_buyer');
    const back = seenBy(sales, given.id)!;
    expect([back.status, back.assigneeId]).toEqual(['returned', 'u_sales']);
    expect(lastEvent(back)).toMatchObject({ actorId: 'u_owner', action: 'برگشت', reason: 'حساب کاربر u_buyer خاموش شد', fromState: 'accepted', toState: 'returned' });
    expect(seenBy(owner, fresh.id)).toMatchObject({ status: 'returned', assigneeId: 'u_owner' });
    expect(seenBy(sales, done.id)).toMatchObject({ status: 'completed', assigneeId: 'u_buyer' });
    expect(told(sales)).toContain('وظیفه به شما برگشت | «تماس با مشتری»: حساب کاربر u_buyer خاموش شد');
  });

  it('leaves the person’s own tasks with nobody on them, open for whoever may take them', () => {
    const own = to(buyer, make(buyer, { assigneeId: 'u_buyer', podId: group }), 'accepted');
    turnOff('u_buyer');
    const left = seenBy(sales, own.id)!;
    expect([left.status, left.assigneeId, left.assigneeName]).toEqual(['open', undefined, undefined]);
    expect(lastEvent(left)).toMatchObject({ action: 'بی‌مسئول ماند', reason: 'حساب کاربر u_buyer خاموش شد' });
    expect(to(sales, left, 'accepted').assigneeId).toBe('u_sales');
  });

  it('goes past a giver who is off too', () => {
    const passed = to(sales, give(buyer, to(buyer, make(owner, { assigneeId: 'u_buyer' }), 'accepted'), 'u_sales'), 'accepted');
    db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'").run();
    turnOff('u_sales');
    expect(seenBy(owner, passed.id)).toMatchObject({ status: 'returned', assigneeId: 'u_owner', givenById: 'u_owner' });
  });

  it('touches nothing of another person or another business', () => {
    const other = make(owner, { assigneeId: 'u_keeper' });
    turnOff('u_buyer');
    expect(seenBy(owner, other.id)).toMatchObject({ status: 'open', assigneeId: 'u_keeper' });
  });
});

describe('changing what a task says', () => {
  let task: WorkTask;
  const change = (by: TeamActor, changes: Record<string, unknown>, expected = task.updatedAtIso): WorkTask =>
    updateWorkTaskTx(db, by, { taskId: task.id, expectedUpdatedAtIso: expected, ...changes }).task;
  beforeEach(() => {
    task = make(sales, { assigneeId: 'u_buyer', description: 'شمارهٔ تازه را بگیر', dueDateIso: '2026-12-25' });
    db.prepare("UPDATE work_tasks SET updated_at_iso = '2026-12-22T08:00:00.000Z' WHERE id = ?").run(task.id);
    task = seenBy(sales, task.id)!;
  });

  it('is for its maker and whoever runs the business, and is written in its history', () => {
    const next = change(sales, { title: 'تماس با مشتری تازه', description: 'شمارهٔ همراه را بگیر', priority: 'high', dueDateIso: '2026-12-28' });
    expect([next.title, next.description, next.priority, next.dueDateIso]).toEqual(['تماس با مشتری تازه', 'شمارهٔ همراه را بگیر', 'high', '2026-12-28']);
    expect(lastEvent(next)).toMatchObject({ actorId: 'u_sales', action: 'تغییر عنوان، شرح، اولویت و موعد' });
    expect(next.updatedAtIso).not.toBe(task.updatedAtIso);
    expect(next.status).toBe('open');
    task = next;
    expect(lastEvent(change(owner, { dueDateIso: null }))).toMatchObject({ actorId: 'u_owner', action: 'تغییر موعد' });
    expect(seenBy(sales, task.id)!.dueDateIso).toBeUndefined();
  });

  it('tells the one doing it what was changed', () => {
    change(sales, { title: 'تماس با مشتری تازه', dueDateIso: '2026-12-28' });
    expect(told(buyer)).toContain('کاربر u_sales وظیفه را تغییر داد | «تماس با مشتری تازه»: عنوان و موعد');
  });

  it('does not let new words make it a task its maker could not have made, or its holder cannot open', () => {
    expect(statusOf(() => change(sales, { title: 'بازبینی لیست حقوق' }))).toBe(403);
    expect(statusOf(() => change(owner, { description: 'فیش حقوق آذر را ببین' }))).toBe(409);
    expect(statusOf(() => change(sales, { dueDateIso: 'فردا' }))).toBe(400);
    expect(seenBy(sales, task.id)).toMatchObject({ title: 'تماس با مشتری', description: 'شمارهٔ تازه را بگیر', dueDateIso: '2026-12-25' });
  });

  it('writes nothing when nothing changed', () => {
    const same = change(sales, { title: 'تماس با مشتری', priority: 'medium' });
    expect([same.history.length, same.updatedAtIso]).toEqual([task.history.length, task.updatedAtIso]);
  });

  it('is not for the one doing it, a bystander or another business', () => {
    expect(statusOf(() => change(buyer, { title: 'کار دیگر' }))).toBe(403);
    expect(statusOf(() => change(acc, { title: 'کار دیگر' }))).toBe(403);
    expect(statusOf(() => change(stranger, { title: 'کار دیگر' }))).toBe(404);
    expect(seenBy(sales, task.id)!.title).toBe('تماس با مشتری');
  });

  it('refuses a title too short and a priority that is not one', () => {
    expect(statusOf(() => change(sales, { title: ' ' }))).toBe(400);
    expect(statusOf(() => change(sales, { priority: 'urgent' }))).toBe(400);
  });

  it('is refused when somebody changed the task meanwhile, and says who', () => {
    to(buyer, task, 'accepted');
    expect(() => change(sales, { title: 'کار دیگر' })).toThrow('کاربر u_buyer همین حالا این وظیفه را تغییر داد. آن را دوباره ببینید و بعد تغییر خود را ثبت کنید.');
    expect(statusOf(() => change(sales, { title: 'کار دیگر' }))).toBe(409);
    expect(statusOf(() => change(sales, { title: 'کار دیگر' }, ''))).toBe(409);
    expect(seenBy(sales, task.id)!.title).toBe('تماس با مشتری');
  });

  it('is refused when the caller does not say which state of the task they saw', () => {
    expect(statusOf(() => updateWorkTaskTx(db, sales, { taskId: task.id, title: 'کار دیگر' }))).toBe(409);
    expect(seenBy(sales, task.id)!.title).toBe('تماس با مشتری');
  });

  it('refuses a stale answer or hand-over the same way when the caller says what they saw', () => {
    to(buyer, task, 'accepted');
    expect(statusOf(() => to(buyer, task, 'in_progress', { expectedUpdatedAtIso: task.updatedAtIso }))).toBe(409);
    expect(statusOf(() => give(sales, task, 'u_sales', { expectedUpdatedAtIso: task.updatedAtIso }))).toBe(409);
    expect(seenBy(sales, task.id)).toMatchObject({ status: 'accepted', assigneeId: 'u_buyer' });
    // Without it the older callers go on as before.
    expect(to(buyer, task, 'in_progress').status).toBe('in_progress');
  });

  it('always moves the time on, so that a caller who saw the earlier state is always told', () => {
    db.prepare("UPDATE work_tasks SET updated_at_iso = '2099-01-01T00:00:00.000Z' WHERE id = ?").run(task.id);
    const next = change(sales, { title: 'کار دیگر' }, '2099-01-01T00:00:00.000Z');
    expect(next.updatedAtIso).toBe('2099-01-01T00:00:00.001Z');
  });

  it('is closed once the task is finished or called off', () => {
    const done = to(buyer, to(buyer, task, 'accepted'), 'completed');
    expect(statusOf(() => change(sales, { title: 'کار دیگر' }, done.updatedAtIso))).toBe(409);
  });
});

describe('what the new-task sheet is told', () => {
  const names = (who: TeamActor): string[] => taskSetup(db, who).people.map((p) => p.userId);

  it('is oneself first, then the people one has a tie to', () => {
    expect(names(sales)).toEqual(['u_sales', 'u_buyer']);
    expect(names(acc)).toEqual(['u_acc']);
    expect(names(keeper)).toEqual(['u_keeper']);
    expect(names(owner)).toEqual(['u_owner', 'u_acc', 'u_buyer', 'u_hr', 'u_keeper', 'u_sales']);
    expect(taskSetup(db, sales).people[1]).toEqual({ userId: 'u_buyer', name: 'کاربر u_buyer', role: 'buyer' });
  });

  it('leaves out an account that is off, and gives nothing to one', () => {
    db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'").run();
    expect(names(sales)).toEqual(['u_sales']);
    expect(taskSetup(db, buyer)).toEqual({ people: [], groups: [] });
  });

  it('names the open groups one writes in', () => {
    expect(taskSetup(db, buyer).groups).toEqual([{ id: group, name: 'سفارش‌ها' }]);
    expect(taskSetup(db, keeper).groups).toEqual([]);
    expect(taskSetup(db, owner).groups).toEqual([]);
    archiveSpaceTx(db, sales, group);
    expect(taskSetup(db, sales).groups).toEqual([]);
  });
});
