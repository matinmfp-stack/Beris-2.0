import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TaskPersonRole, WorkCenterInboxItem, WorkTask, WorkTaskStatus } from '../../src/types/workCenter.ts';
import { upsertUserPolicyTx } from '../services/osOperationsService.ts';
import { createSpaceTx, setSpaceMemberTx } from '../services/spaceService.ts';
import {
  addTaskStepTx,
  removeTaskPersonTx,
  removeTaskStepTx,
  setTaskPersonTx,
  taskDetail,
  updateTaskStepTx,
} from '../services/taskParts.ts';
import {
  createWorkTaskTx,
  getWorkCenterInbox,
  giveWorkTaskTx,
  isWorkTaskVisibleTo,
  listNotifications,
  listWorkTasks,
  transitionWorkTaskStatusTx,
  updateWorkTaskTx,
} from '../services/workCenterService.ts';
import { addMember, makeTeamDb, NOW, statusOf, type TeamActor } from './helpers/teamFixture.ts';

/**
 * The people on a task besides its holder, and its steps. A collaborator helps do the work and a
 * watcher only follows it; either one sees the task because they are on it, and nothing more than
 * the task: the record it is about still asks for the reader's own rights. Steps are the work cut
 * into pieces; only whoever does the work ticks them, and the progress shown is their count.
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
const give = (by: TeamActor, task: WorkTask, assigneeId: string): WorkTask => giveWorkTaskTx(db, by, { taskId: task.id, assigneeId }).task;
const put = (by: TeamActor, task: WorkTask, userId: string, role: TaskPersonRole | string): WorkTask =>
  setTaskPersonTx(db, by, { taskId: task.id, userId, role: role as TaskPersonRole }).task;
const drop = (by: TeamActor, task: WorkTask, userId: string): WorkTask => removeTaskPersonTx(db, by, { taskId: task.id, userId }).task;
const step = (by: TeamActor, task: WorkTask, title: string): WorkTask => addTaskStepTx(db, by, { taskId: task.id, title }).task;
const tick = (by: TeamActor, task: WorkTask, at: number, done = true): WorkTask =>
  updateTaskStepTx(db, by, { taskId: task.id, stepId: seenBy(owner, task.id)!.steps[at].id, done }).task;
const seenBy = (who: TeamActor, id: string): WorkTask | undefined => listWorkTasks(db, who).find((t) => t.id === id);
const told = (who: TeamActor): string[] =>
  listNotifications(db, who)
    .filter((n) => n.category === 'task')
    .map((n) => `${n.title} | ${n.body}`);
const item = (who: TeamActor, id: string): WorkCenterInboxItem | undefined =>
  getWorkCenterInbox(db, who, { pageSize: 100 }).items.find((i) => i.kind === 'task' && i.sourceRecordId === id);
const lastEvent = (task: WorkTask) => task.history[task.history.length - 1];
const rows = (sql: string, ...args: string[]): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args) as { n: number }).n;
const on = (task: WorkTask): string[] => task.people.map((p) => `${p.userId}:${p.role}`);

describe('the people on a task', () => {
  it('are added by its maker from the colleagues they may give work to; it is written and the person is told', () => {
    const task = put(sales, make(sales, { assigneeId: 'u_sales' }), 'u_buyer', 'collaborator');
    expect(task.people).toMatchObject([{ userId: 'u_buyer', name: 'کاربر u_buyer', role: 'collaborator', addedById: 'u_sales', addedByName: 'کاربر u_sales' }]);
    expect(task.people[0].addedAtIso).toBe(task.updatedAtIso);
    expect(lastEvent(task)).toMatchObject({ actorId: 'u_sales', action: 'کاربر u_buyer را همکار کرد' });
    expect(rows("audit_logs WHERE action = 'افزودن به وظیفه' AND target_id = ? AND user_id = 'u_sales'", task.id)).toBe(1);
    expect(told(buyer)).toEqual(['به وظیفه‌ای افزوده شدید | کاربر u_sales شما را همکار این وظیفه کرد: «تماس با مشتری»']);
    expect(lastEvent(put(sales, task, 'u_buyer', 'watcher')).action).toBe('کاربر u_buyer را پیگیر کرد');
  });

  it('see the task because they are on it, and stop seeing it when they are taken off', () => {
    const task = make(owner, { assigneeId: 'u_owner' });
    expect([seenBy(buyer, task.id), isWorkTaskVisibleTo(db, buyer, task.id)]).toEqual([undefined, false]);
    put(owner, task, 'u_buyer', 'watcher');
    expect(seenBy(buyer, task.id)).toMatchObject({ id: task.id, title: 'تماس با مشتری' });
    expect(isWorkTaskVisibleTo(db, buyer, task.id)).toBe(true);
    drop(owner, task, 'u_buyer');
    expect([seenBy(buyer, task.id), isWorkTaskVisibleTo(db, buyer, task.id)]).toEqual([undefined, false]);
  });

  it('are not shown the record the task is about unless they may see that record themselves', () => {
    const task = put(owner, make(owner, { assigneeId: 'u_owner', relatedEntityType: 'party', relatedEntityId: 'pty_other' }), 'u_sales', 'collaborator');
    expect(task.relatedDocLabel).toBe('مشتری دیگری');
    const forSales = seenBy(sales, task.id)!;
    expect([forSales.relatedHidden, forSales.relatedEntityId, forSales.relatedDocLabel]).toEqual([true, undefined, undefined]);
    expect(taskDetail(db, sales, task.id).task).toMatchObject({ relatedHidden: true });
    expect(taskDetail(db, sales, task.id).task.relatedEntityId).toBeUndefined();
  });

  it('cannot be somebody the task stays closed to for another reason', () => {
    const pay = make(hr, { title: 'بازبینی لیست حقوق', assigneeId: 'u_hr' });
    expect(statusOf(() => put(owner, pay, 'u_sales', 'watcher'))).toBe(409);
    expect(() => put(owner, pay, 'u_sales', 'watcher')).toThrow('کاربر u_sales این وظیفه را نمی‌بیند. کسی را بیفزایید که به این بخش دسترسی دارد.');
    const shelf = make(owner, { assigneeId: 'u_owner', scopeWarehouseId: 'wh_b' });
    expect(statusOf(() => put(owner, shelf, 'u_keeper', 'collaborator'))).toBe(409);
    expect([seenBy(owner, pay.id)!.people, seenBy(owner, shelf.id)!.people, told(sales), told(keeper)]).toEqual([[], [], [], []]);
    expect(seenBy(sales, pay.id)).toBeUndefined();
  });

  it('need the tie that giving a task needs', () => {
    const task = make(sales, { assigneeId: 'u_sales' });
    expect(statusOf(() => put(sales, task, 'u_acc', 'watcher'))).toBe(403);
    expect(() => put(sales, task, 'u_acc', 'collaborator')).toThrow('با این همکار در هیچ گروهی هم‌کار نیستید. کسی از گروه خودتان را بیفزایید یا از مدیر بخواهید.');
    expect(statusOf(() => put(sales, task, 'u_keeper', 'watcher'))).toBe(403);
    expect(put(owner, task, 'u_acc', 'watcher').people.map((p) => p.userId)).toEqual(['u_acc']);
  });

  it('are set by the maker, the holder and whoever oversees, and by nobody who only sees the task', () => {
    const task = make(sales, { assigneeId: 'u_buyer', podId: group });
    expect(on(put(buyer, task, 'u_sales', 'watcher'))).toEqual(['u_sales:watcher']);
    drop(sales, task, 'u_sales');
    setSpaceMemberTx(db, sales, group, 'u_keeper', 'member');
    expect(statusOf(() => put(keeper, task, 'u_sales', 'watcher'))).toBe(403);
    expect(() => put(keeper, task, 'u_keeper', 'collaborator')).toThrow('همکار و پیگیر را سازنده، مسئول وظیفه یا مدیر می‌افزاید. خودتان می‌توانید پیگیر این وظیفه شوید.');
    expect(seenBy(sales, task.id)!.people).toEqual([]);
  });

  it('can be oneself as a watcher, for anybody who sees the task, without telling anybody', () => {
    setSpaceMemberTx(db, sales, group, 'u_keeper', 'member');
    const task = put(keeper, make(sales, { assigneeId: 'u_buyer', podId: group }), 'u_keeper', 'watcher');
    expect(on(task)).toEqual(['u_keeper:watcher']);
    expect(lastEvent(task)).toMatchObject({ actorId: 'u_keeper', action: 'پیگیر شد' });
    expect(told(keeper)).toEqual([]);
    // Following a task one cannot see is asking for a task that is not there.
    const closed = make(owner, { assigneeId: 'u_owner' });
    expect(statusOf(() => put(keeper, closed, 'u_keeper', 'watcher'))).toBe(403);
    expect(statusOf(() => put(stranger, closed, 'u_x', 'watcher'))).toBe(404);
  });

  it('keep following after the tie that let them see the task is gone, until they leave', () => {
    setSpaceMemberTx(db, sales, group, 'u_keeper', 'member');
    const task = put(keeper, make(sales, { assigneeId: 'u_buyer', podId: group }), 'u_keeper', 'watcher');
    setSpaceMemberTx(db, sales, group, 'u_keeper', 'follower');
    expect(seenBy(keeper, task.id)).toBeDefined();
    const left = drop(keeper, task, 'u_keeper');
    expect([left.people, lastEvent(left).action]).toEqual([[], 'از وظیفه کنار رفت']);
  });

  it('hold one place each: a new role replaces the old one, and the same role again writes nothing', () => {
    const first = put(sales, make(sales, { assigneeId: 'u_sales' }), 'u_buyer', 'collaborator');
    const again = put(sales, first, 'u_buyer', 'collaborator');
    expect([again.history.length, again.updatedAtIso]).toEqual([first.history.length, first.updatedAtIso]);
    expect(on(put(sales, first, 'u_buyer', 'watcher'))).toEqual(['u_buyer:watcher']);
    expect(told(buyer)).toHaveLength(2);
  });

  it('are never the holder, an account that is off, somebody of another business, or a role that is not one', () => {
    const task = make(sales, { assigneeId: 'u_buyer' });
    expect(() => put(sales, task, 'u_buyer', 'watcher')).toThrow('کاربر u_buyer مسئول همین وظیفه است.');
    expect(statusOf(() => put(sales, task, 'u_buyer', 'watcher'))).toBe(400);
    expect(statusOf(() => put(owner, task, 'u_x', 'watcher'))).toBe(400);
    expect(() => put(owner, task, 'u_nobody', 'watcher')).toThrow('این همکار در این کسب‌وکار یافت نشد.');
    expect(statusOf(() => put(owner, task, 'u_acc', 'boss'))).toBe(400);
    upsertUserPolicyTx(db, owner, 'u_keeper', { active: false });
    expect(() => put(owner, task, 'u_keeper', 'watcher')).toThrow('این همکار دیگر این‌جا کار نمی‌کند.');
    expect(seenBy(sales, task.id)!.people).toEqual([]);
  });

  it('are taken off by the maker, the holder or whoever oversees, and by themselves; not by another person on the task', () => {
    const task = make(sales, { assigneeId: 'u_buyer' });
    put(owner, task, 'u_keeper', 'watcher');
    put(owner, task, 'u_acc', 'watcher');
    expect(statusOf(() => drop(keeper, task, 'u_acc'))).toBe(403);
    expect(() => drop(keeper, task, 'u_acc')).toThrow('برداشتن دیگران از وظیفه با سازنده، مسئول وظیفه یا مدیر است.');
    const byHolder = drop(buyer, task, 'u_acc');
    expect([on(byHolder), lastEvent(byHolder).action]).toEqual([['u_keeper:watcher'], 'کاربر u_acc را از وظیفه برداشت']);
    expect(rows("audit_logs WHERE action = 'برداشتن از وظیفه' AND target_id = ? AND user_id = 'u_buyer'", task.id)).toBe(1);
    expect(told(acc)).toContain('از وظیفه‌ای برداشته شدید | کاربر u_buyer شما را از این وظیفه برداشت: «تماس با مشتری»');
    expect(seenBy(acc, task.id)).toBeUndefined();
    expect(on(drop(sales, task, 'u_keeper'))).toEqual([]);
    // Taking off somebody who is not on the task changes nothing.
    const same = drop(sales, task, 'u_keeper');
    expect(same.history.length).toBe(seenBy(sales, task.id)!.history.length);
  });

  it('leave the list when the task itself becomes theirs', () => {
    const handed = give(sales, put(sales, make(sales, { assigneeId: 'u_sales' }), 'u_buyer', 'collaborator'), 'u_buyer');
    expect([handed.assigneeId, handed.people]).toEqual(['u_buyer', []]);
    // A giver who stayed on as a watcher gets the task back as its holder, not as both.
    const passed = give(sales, to(sales, make(owner, { assigneeId: 'u_sales', podId: group }), 'accepted'), 'u_buyer');
    put(sales, passed, 'u_sales', 'watcher');
    const back = to(buyer, seenBy(buyer, passed.id)!, 'declined', { reason: 'نمی‌رسم' });
    expect([back.assigneeId, back.people]).toEqual(['u_sales', []]);
    // Taking a task nobody holds does the same.
    const free = make(sales, { podId: group });
    put(buyer, free, 'u_buyer', 'watcher');
    expect(to(buyer, seenBy(buyer, free.id)!, 'accepted')).toMatchObject({ assigneeId: 'u_buyer', people: [] });
  });

  it('hear when the task is finished or called off, if they still see it', () => {
    const task = make(sales, { assigneeId: 'u_buyer' });
    put(owner, task, 'u_keeper', 'collaborator');
    put(owner, task, 'u_acc', 'watcher');
    to(buyer, to(buyer, seenBy(buyer, task.id)!, 'accepted'), 'completed');
    expect(told(keeper)).toContain('کاربر u_buyer وظیفه را انجام داد | «تماس با مشتری»');
    expect(told(acc)).toContain('کاربر u_buyer وظیفه را انجام داد | «تماس با مشتری»');

    const second = make(sales, { title: 'کار دوم', assigneeId: 'u_buyer' });
    put(owner, second, 'u_keeper', 'watcher');
    put(owner, second, 'u_acc', 'watcher');
    upsertUserPolicyTx(db, owner, 'u_acc', { active: false });
    to(sales, seenBy(sales, second.id)!, 'cancelled', { reason: 'مشتری منصرف شد' });
    expect(told(keeper)).toContain('کاربر u_sales وظیفه را لغو کرد | «کار دوم»: مشتری منصرف شد');
    expect(told(acc).some((line) => line.includes('کار دوم') && line.includes('لغو'))).toBe(false);
  });

  it('do not move the task: only its holder does', () => {
    const task = put(sales, make(sales, { assigneeId: 'u_sales' }), 'u_buyer', 'collaborator');
    expect(statusOf(() => to(buyer, task, 'in_progress'))).toBe(403);
    expect(statusOf(() => give(buyer, task, 'u_buyer'))).toBe(403);
    expect(statusOf(() => updateWorkTaskTx(db, buyer, { taskId: task.id, title: 'کار دیگر', expectedUpdatedAtIso: task.updatedAtIso }))).toBe(403);
    expect(item(buyer, task.id)).toMatchObject({ needsAction: false, allowedActions: [] });
  });

  it('are closed on a task that is over, though anybody on it may still leave', () => {
    const task = put(owner, make(sales, { assigneeId: 'u_sales' }), 'u_acc', 'watcher');
    const done = to(sales, to(sales, seenBy(sales, task.id)!, 'accepted'), 'completed');
    expect(statusOf(() => put(sales, done, 'u_buyer', 'watcher'))).toBe(409);
    expect(() => put(sales, done, 'u_buyer', 'watcher')).toThrow('وظیفه تمام‌شده یا لغوشده همکار یا پیگیر تازه نمی‌گیرد.');
    expect(statusOf(() => drop(sales, done, 'u_acc'))).toBe(409);
    expect(drop(acc, done, 'u_acc').people).toEqual([]);
  });

  it('leave unfinished work when their account is turned off, and stay in the record of finished work', () => {
    const going = put(owner, make(sales, { assigneeId: 'u_sales' }), 'u_acc', 'watcher');
    put(owner, going, 'u_keeper', 'collaborator');
    const done = put(owner, make(sales, { title: 'کار تمام', assigneeId: 'u_sales' }), 'u_acc', 'collaborator');
    to(sales, to(sales, seenBy(sales, done.id)!, 'accepted'), 'completed');
    upsertUserPolicyTx(db, owner, 'u_acc', { active: false });
    const after = seenBy(owner, going.id)!;
    expect(on(after)).toEqual(['u_keeper:collaborator']);
    expect(lastEvent(after)).toMatchObject({ actorId: 'u_owner', action: 'کاربر u_acc را از وظیفه برداشت', reason: 'حساب کاربر u_acc خاموش شد' });
    expect(on(seenBy(owner, done.id)!)).toEqual(['u_acc:collaborator']);
    expect(seenBy(acc, done.id)).toBeUndefined();
  });

  it('are not touched when the account turned off is only the one who put them there', () => {
    createSpaceTx(db, acc, { name: 'حساب‌ها', kind: 'project', memberUserIds: ['u_keeper', 'u_hr'] });
    const task = put(acc, make(acc, { assigneeId: 'u_keeper' }), 'u_hr', 'watcher');
    expect(task.people[0]).toMatchObject({ userId: 'u_hr', addedById: 'u_acc' });
    upsertUserPolicyTx(db, owner, 'u_acc', { active: false });
    const after = seenBy(owner, task.id)!;
    expect([on(after), after.history.length, after.updatedAtIso]).toEqual([['u_hr:watcher'], task.history.length, task.updatedAtIso]);
  });

  it('read as nobody when what is stored is not a list the program wrote', () => {
    const task = make(sales, { assigneeId: 'u_sales' });
    const store = (people: string, steps: string) => db.prepare('UPDATE work_tasks SET people_json = ?, steps_json = ? WHERE id = ?').run(people, steps, task.id);
    store('{"userId":"u_buyer","role":"watcher"}', '"گام"');
    expect([seenBy(owner, task.id)!.people, seenBy(owner, task.id)!.steps, seenBy(buyer, task.id)]).toEqual([[], [], undefined]);
    store('[null, 7, {"userId":"u_buyer","role":"boss"}, {"userId":7,"role":"watcher"}]', '[null, {"id":"stp_1"}, {"title":"گام"}, "گام"]');
    expect([seenBy(owner, task.id)!.people, seenBy(owner, task.id)!.steps, seenBy(buyer, task.id)]).toEqual([[], [], undefined]);
    store('not json', 'not json');
    expect([seenBy(owner, task.id)!.people, seenBy(owner, task.id)!.steps]).toEqual([[], []]);
  });

  it('can be named when the task is made, under the same rules; a refusal leaves no task behind', () => {
    const task = make(sales, { assigneeId: 'u_sales', people: [{ userId: 'u_buyer', role: 'collaborator' }] });
    expect(on(task)).toEqual(['u_buyer:collaborator']);
    expect(on(seenBy(owner, task.id)!)).toEqual(['u_buyer:collaborator']);
    expect(task.people[0]).toMatchObject({ addedById: 'u_sales', addedAtIso: task.createdAtIso });
    expect(told(buyer)).toEqual(['به وظیفه‌ای افزوده شدید | کاربر u_sales شما را همکار این وظیفه کرد: «تماس با مشتری»']);
    // Named twice, a person holds the place named last.
    const twice = make(sales, { assigneeId: 'u_sales', people: [{ userId: 'u_buyer', role: 'collaborator' }, { userId: 'u_buyer', role: 'watcher' }] });
    expect(on(twice)).toEqual(['u_buyer:watcher']);
    const before = listWorkTasks(db, owner).length;
    expect(statusOf(() => make(sales, { assigneeId: 'u_sales', people: [{ userId: 'u_buyer', role: 'boss' }] }))).toBe(400);
    expect(statusOf(() => make(sales, { assigneeId: 'u_sales', people: [{ userId: 'u_acc', role: 'watcher' }] }))).toBe(403);
    expect(statusOf(() => make(sales, { assigneeId: 'u_buyer', people: [{ userId: 'u_buyer', role: 'watcher' }] }))).toBe(400);
    expect(() => make(sales, { people: 'u_buyer' })).toThrow('همکاران و پیگیران وظیفه باید یک فهرست باشد.');
    expect(statusOf(() => make(sales, { people: { userId: 'u_buyer', role: 'watcher' } }))).toBe(400);
    expect(listWorkTasks(db, owner).length).toBe(before);
  });
});

describe('the steps of a task', () => {
  let task: WorkTask;
  beforeEach(() => {
    task = make(sales, { assigneeId: 'u_buyer' });
    put(owner, task, 'u_keeper', 'collaborator');
    put(owner, task, 'u_acc', 'watcher');
    task = to(buyer, seenBy(buyer, task.id)!, 'accepted');
  });

  it('are added in order by whoever made the task or does it, and written in its history', () => {
    step(sales, task, 'گرفتن شماره تازه');
    step(buyer, task, '  تماس  ');
    const third = step(keeper, task, 'ثبت نتیجه');
    expect(third.steps.map((s) => [s.title, s.done, s.addedById])).toEqual([
      ['گرفتن شماره تازه', false, 'u_sales'],
      ['تماس', false, 'u_buyer'],
      ['ثبت نتیجه', false, 'u_keeper'],
    ]);
    expect(new Set(third.steps.map((s) => s.id)).size).toBe(3);
    expect(lastEvent(third)).toMatchObject({ actorId: 'u_keeper', action: 'گام افزود', reason: 'ثبت نتیجه' });
    expect(step(owner, task, 'بازبینی').steps).toHaveLength(4);
  });

  it('are ticked by whoever does the work, its holder and its collaborators, with who and when', () => {
    step(sales, task, 'گرفتن شماره تازه');
    step(sales, task, 'تماس');
    const one = tick(buyer, task, 0);
    expect(one.steps[0]).toMatchObject({ done: true, doneById: 'u_buyer', doneByName: 'کاربر u_buyer' });
    expect(one.steps[0].doneAtIso).toBe(one.updatedAtIso);
    expect(lastEvent(one)).toMatchObject({ actorId: 'u_buyer', action: 'گام را انجام داد', reason: 'گرفتن شماره تازه' });
    const two = tick(keeper, task, 1);
    expect(two.steps.map((s) => [s.done, s.doneById])).toEqual([[true, 'u_buyer'], [true, 'u_keeper']]);
  });

  it('are not ticked by the maker who gave the work away, whoever oversees, or a watcher', () => {
    step(sales, task, 'تماس');
    for (const who of [sales, owner, acc]) expect(statusOf(() => tick(who, task, 0))).toBe(403);
    expect(() => tick(sales, task, 0)).toThrow('گام را کسی می‌زند که وظیفه را انجام می‌دهد: مسئول یا همکار آن.');
    expect(seenBy(owner, task.id)!.steps[0].done).toBe(false);
  });

  it('can be put back, and ticking what is ticked writes nothing', () => {
    step(sales, task, 'تماس');
    const done = tick(buyer, task, 0);
    const again = tick(keeper, task, 0);
    expect([again.history.length, again.updatedAtIso, again.steps[0].doneById]).toEqual([done.history.length, done.updatedAtIso, 'u_buyer']);
    const undone = tick(keeper, task, 0, false);
    expect(undone.steps[0]).toMatchObject({ done: false });
    expect([undone.steps[0].doneById, undone.steps[0].doneAtIso]).toEqual([undefined, undefined]);
    expect(lastEvent(undone)).toMatchObject({ actorId: 'u_keeper', action: 'گام را برگرداند', reason: 'تماس' });
    expect(tick(buyer, task, 0, false).history.length).toBe(undone.history.length);
  });

  it('are renamed and taken out by whoever shapes the task, or by the one who added the step', () => {
    step(sales, task, 'تماس');
    const mine = step(keeper, task, 'ثبت نتیجه');
    const [first, second] = mine.steps;
    const rename = (by: TeamActor, stepId: string, title: string) => updateTaskStepTx(db, by, { taskId: task.id, stepId, title }).task;
    const out = (by: TeamActor, stepId: string) => removeTaskStepTx(db, by, { taskId: task.id, stepId }).task;
    expect(statusOf(() => rename(keeper, first.id, 'تماس دوباره'))).toBe(403);
    expect(() => out(keeper, first.id)).toThrow('این گام را سازنده وظیفه، مسئول آن، مدیر یا کسی که گام را افزوده تغییر می‌دهد.');
    const renamed = rename(keeper, second.id, 'ثبت نتیجه در پرونده');
    expect(renamed.steps[1].title).toBe('ثبت نتیجه در پرونده');
    expect(lastEvent(renamed)).toMatchObject({ action: 'نام گام را عوض کرد', reason: 'ثبت نتیجه در پرونده' });
    expect(rename(buyer, first.id, 'تماس دوباره').steps[0].title).toBe('تماس دوباره');
    expect(rename(owner, first.id, 'تماس').steps[0].title).toBe('تماس');
    const removed = out(sales, second.id);
    expect(removed.steps.map((s) => s.title)).toEqual(['تماس']);
    expect(lastEvent(removed)).toMatchObject({ actorId: 'u_sales', action: 'گام را برداشت', reason: 'ثبت نتیجه در پرونده' });
    // The same name again writes nothing.
    expect(rename(sales, first.id, 'تماس').history.length).toBe(removed.history.length);
    // A collaborator who becomes a watcher no longer changes even the step they added.
    const late = step(keeper, task, 'بایگانی').steps[1];
    put(owner, task, 'u_keeper', 'watcher');
    expect(statusOf(() => rename(keeper, late.id, 'بایگانی پرونده'))).toBe(403);
    expect(statusOf(() => out(keeper, late.id))).toBe(403);
  });

  it('are closed to somebody who only sees the task or only follows it', () => {
    const inGroup = make(sales, { assigneeId: 'u_sales', podId: group });
    expect(seenBy(buyer, inGroup.id)).toBeDefined();
    expect(statusOf(() => step(buyer, inGroup, 'تماس'))).toBe(403);
    expect(() => step(acc, task, 'تماس')).toThrow('گام را کسی می‌افزاید که وظیفه را ساخته یا انجامش می‌دهد.');
    expect(statusOf(() => step(stranger, task, 'تماس'))).toBe(404);
    expect(statusOf(() => step(hr, task, 'تماس'))).toBe(403);
    expect(seenBy(owner, task.id)!.steps).toEqual([]);
  });

  it('refuse a name too short, a step that is not there, and more than fifty', () => {
    expect(statusOf(() => step(sales, task, ' ا '))).toBe(400);
    expect(statusOf(() => updateTaskStepTx(db, buyer, { taskId: task.id, stepId: 'stp_nothing', done: true }))).toBe(404);
    expect(statusOf(() => removeTaskStepTx(db, sales, { taskId: task.id, stepId: 'stp_nothing' }))).toBe(404);
    const first = step(sales, task, 'تماس').steps[0];
    expect(statusOf(() => updateTaskStepTx(db, sales, { taskId: task.id, stepId: first.id, title: ' ' }))).toBe(400);
    expect(statusOf(() => updateTaskStepTx(db, buyer, { taskId: task.id, stepId: first.id, done: 'yes' as unknown as boolean }))).toBe(400);
    expect(step(sales, task, 'ب'.repeat(300)).steps[1].title).toHaveLength(200);
    for (let n = 3; n <= 50; n += 1) step(sales, task, `گام ${n}`);
    expect(() => step(sales, task, 'گام آخر')).toThrow('هر وظیفه تا ۵۰ گام می‌گیرد.');
    expect(statusOf(() => step(sales, task, 'گام آخر'))).toBe(409);
    expect(seenBy(owner, task.id)!.steps).toHaveLength(50);
  });

  it('keep the task from being finished while any is open, and say how many', () => {
    step(sales, task, 'گرفتن شماره تازه');
    step(sales, task, 'تماس');
    tick(buyer, task, 0);
    expect(statusOf(() => to(buyer, task, 'completed'))).toBe(409);
    expect(() => to(buyer, task, 'completed')).toThrow('۱ گام از این وظیفه هنوز انجام نشده است. گام‌ها را انجام‌شده بزنید یا بردارید و بعد وظیفه را تمام کنید.');
    expect(seenBy(owner, task.id)!.status).toBe('accepted');
    tick(keeper, task, 1);
    expect(to(buyer, task, 'completed').status).toBe('completed');
  });

  it('do not change once the task is over', () => {
    const first = step(sales, task, 'تماس').steps[0];
    tick(buyer, task, 0);
    to(buyer, task, 'completed');
    expect(statusOf(() => step(sales, task, 'یک گام دیگر'))).toBe(409);
    expect(() => tick(buyer, task, 0, false)).toThrow('وظیفه تمام‌شده یا لغوشده گام تازه نمی‌گیرد و گام‌هایش تغییر نمی‌کند.');
    expect(statusOf(() => removeTaskStepTx(db, sales, { taskId: task.id, stepId: first.id }))).toBe(409);
    expect(seenBy(owner, task.id)!.steps.map((s) => [s.title, s.done])).toEqual([['تماس', true]]);
  });

  it('move the time on, so a change made from before a tick is refused with the name of who ticked', () => {
    step(sales, task, 'تماس');
    const before = seenBy(sales, task.id)!;
    tick(buyer, task, 0);
    expect(() => updateWorkTaskTx(db, sales, { taskId: task.id, title: 'کار دیگر', expectedUpdatedAtIso: before.updatedAtIso })).toThrow(
      'کاربر u_buyer همین حالا این وظیفه را تغییر داد.'
    );
  });

  it('stay with the task when it is handed on, and count for everybody who sees it', () => {
    step(sales, task, 'گرفتن شماره تازه');
    step(sales, task, 'تماس');
    tick(buyer, task, 0);
    const handed = give(sales, seenBy(sales, task.id)!, 'u_sales');
    expect(handed.steps.map((s) => s.done)).toEqual([true, false]);
    expect(item(acc, task.id)!.task!.steps.map((s) => s.done)).toEqual([true, false]);
  });

  it('can be named when the task is made', () => {
    const made = make(sales, { assigneeId: 'u_buyer', steps: ['گرفتن شماره تازه', ' تماس '] });
    expect(made.steps.map((s) => [s.title, s.done, s.addedById])).toEqual([['گرفتن شماره تازه', false, 'u_sales'], ['تماس', false, 'u_sales']]);
    const before = listWorkTasks(db, owner).length;
    expect(statusOf(() => make(sales, { steps: ['تماس', ' '] }))).toBe(400);
    expect(() => make(sales, { steps: 'تماس' })).toThrow('گام‌های وظیفه باید یک فهرست باشد.');
    expect(statusOf(() => make(sales, { steps: { 0: 'تماس' } }))).toBe(400);
    expect(statusOf(() => make(sales, { steps: Array.from({ length: 51 }, (_, n) => `گام ${n}`) }))).toBe(409);
    expect(listWorkTasks(db, owner).length).toBe(before);
  });
});

describe('overseeing a task', () => {
  it('is the accountant\'s on a task of the books, and comes to nobody by being put on a task', () => {
    const books = make(sales, { title: 'پیگیری چک برگشتی', assigneeId: 'u_sales' });
    expect(taskDetail(db, acc, books.id).my).toMatchObject({ as: null, actions: ['in_progress', 'blocked', 'waiting', 'cancelled'], mayGive: true, maySetPeople: true, mayAddSteps: true, mayShapeSteps: true });
    const other = put(owner, make(sales, { assigneeId: 'u_sales' }), 'u_acc', 'watcher');
    expect(taskDetail(db, acc, other.id).my).toMatchObject({ as: 'watcher', actions: [], mayGive: false, maySetPeople: false });
    expect(statusOf(() => to(acc, other, 'cancelled', { reason: 'لازم نیست' }))).toBe(403);
    expect(statusOf(() => give(acc, other, 'u_acc'))).toBe(403);
    expect(to(acc, books, 'cancelled', { reason: 'چک وصول شد' }).status).toBe('cancelled');
  });
});

describe('one task, asked for by its id', () => {
  let task: WorkTask;
  beforeEach(() => {
    task = make(sales, { assigneeId: 'u_buyer', podId: group, relatedEntityType: 'party', relatedEntityId: 'pty_mine' });
    put(owner, task, 'u_acc', 'watcher');
    task = to(buyer, seenBy(buyer, task.id)!, 'accepted');
  });

  it('comes with what this person may do on it: the holder', () => {
    expect(taskDetail(db, buyer, task.id).my).toEqual({
      as: 'holder',
      actions: ['in_progress', 'blocked', 'waiting', 'completed', 'returned'],
      mayGive: true,
      mayEdit: false,
      maySetPeople: true,
      mayFollow: false,
      mayAddSteps: true,
      mayTickSteps: true,
      mayShapeSteps: true,
    });
  });

  it('comes with what this person may do on it: the maker who gave it away', () => {
    expect(taskDetail(db, sales, task.id).my).toEqual({
      as: null,
      actions: ['cancelled'],
      mayGive: true,
      mayEdit: true,
      maySetPeople: true,
      mayFollow: true,
      mayAddSteps: true,
      mayTickSteps: false,
      mayShapeSteps: true,
    });
  });

  it('comes with what this person may do on it: a watcher, a collaborator, and somebody who only sees it', () => {
    const none = { actions: [], mayGive: false, mayEdit: false, maySetPeople: false, mayAddSteps: false, mayTickSteps: false, mayShapeSteps: false };
    expect(taskDetail(db, acc, task.id).my).toEqual({ ...none, as: 'watcher', mayFollow: false });
    setSpaceMemberTx(db, sales, group, 'u_keeper', 'member');
    expect(taskDetail(db, keeper, task.id).my).toEqual({ ...none, as: null, mayFollow: true });
    put(owner, task, 'u_keeper', 'collaborator');
    expect(taskDetail(db, keeper, task.id).my).toEqual({ ...none, as: 'collaborator', mayFollow: false, mayAddSteps: true, mayTickSteps: true });
  });

  it('offers nothing to change once the task is over, except leaving it', () => {
    const done = to(buyer, task, 'completed');
    const my = taskDetail(db, sales, done.id).my;
    expect([my.mayGive, my.mayEdit, my.maySetPeople, my.mayFollow, my.mayAddSteps, my.mayShapeSteps]).toEqual([false, false, false, false, false, false]);
    expect(taskDetail(db, buyer, done.id).my).toMatchObject({ as: 'holder', actions: [], mayGive: false, mayAddSteps: false, mayTickSteps: false, mayShapeSteps: false });
  });

  it('names the record only for a reader who sees it, and is closed to everybody else', () => {
    expect(taskDetail(db, sales, task.id).task.relatedDocLabel).toBe('مشتری من');
    expect(taskDetail(db, acc, task.id).task.relatedDocLabel).toBe('مشتری من');
    expect(taskDetail(db, buyer, task.id).task).toMatchObject({ relatedHidden: true });
    expect(statusOf(() => taskDetail(db, hr, task.id))).toBe(403);
    expect(statusOf(() => taskDetail(db, stranger, task.id))).toBe(404);
    expect(statusOf(() => taskDetail(db, owner, 'tsk_nothing'))).toBe(404);
  });
});
