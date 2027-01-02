import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TaskSetup, WorkCenterInboxItem, WorkTask } from '../../src/types/workCenter.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * Handing a task to somebody, through the real server: the doors take the person from their
 * session, answer with the right status, and give each reader only what is theirs.
 */
let srv: LiveServer;
let group = '';

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_acc', role: 'accountant' },
  ]);
  const made = await as('u_sales', 'POST', '/api/spaces', { name: 'سفارش‌ها', kind: 'project', purpose: '', memberUserIds: ['u_buyer'] });
  group = made.body.space.id as string;
}, 60_000);
afterAll(() => srv?.stop());

async function as(who: string, method: string, url: string, body?: unknown) {
  return srv.call(await srv.login(who), method, url, body);
}
const newTask = async (who: string, body: Record<string, unknown>): Promise<WorkTask> =>
  (await as(who, 'POST', '/api/work-center/tasks', { title: 'تماس با مشتری', ...body })).body.task as WorkTask;

describe('the doors of a task', () => {
  it('tell the new-task sheet who may be given a task and where it may be put', async () => {
    const setup = (await as('u_sales', 'GET', '/api/work-center/tasks/setup')).body as TaskSetup;
    expect(setup.people.map((p) => p.userId)).toEqual(['u_sales', 'u_buyer']);
    expect(setup.groups).toEqual([{ id: group, name: 'سفارش‌ها' }]);
    expect((await as('u_acc', 'GET', '/api/work-center/tasks/setup')).body).toEqual({ people: [{ userId: 'u_acc', name: 'کاربر u_acc', role: 'accountant' }], groups: [] });
    expect((await srv.call('', 'GET', '/api/work-center/tasks/setup')).status).toBe(401);
  });

  it('refuse a task for somebody the giver has no tie to, and say what to do', async () => {
    const refused = await as('u_sales', 'POST', '/api/work-center/tasks', { title: 'تماس با مشتری', assigneeId: 'u_acc' });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain('وظیفه را به کسی از گروه خودتان بدهید');
  });

  it('carry a task from giving to refusing to handing on', async () => {
    const task = await newTask('u_sales', { assigneeId: 'u_buyer' });
    expect([task.status, task.assigneeId, task.givenById]).toEqual(['open', 'u_buyer', 'u_sales']);

    const noReason = await as('u_buyer', 'PATCH', `/api/work-center/tasks/${task.id}/status`, { nextStatus: 'declined' });
    expect(noReason.status).toBe(400);
    const notMine = await as('u_owner', 'PATCH', `/api/work-center/tasks/${task.id}/status`, { nextStatus: 'declined', reason: 'به جای او' });
    expect(notMine.status).toBe(403);
    const declined = await as('u_buyer', 'PATCH', `/api/work-center/tasks/${task.id}/status`, { nextStatus: 'declined', reason: 'این هفته نیستم' });
    expect(declined.status).toBe(200);
    expect([declined.body.task.status, declined.body.task.assigneeId]).toEqual(['declined', 'u_sales']);

    const inbox = (await as('u_sales', 'GET', '/api/work-center/inbox?kind=task&pageSize=100')).body.items as WorkCenterInboxItem[];
    const mine = inbox.find((i) => i.sourceRecordId === task.id)!;
    expect([mine.statusLabelFa, mine.needsAction, [...mine.allowedActions].sort()]).toEqual(['نپذیرفته', true, ['accepted', 'cancelled']]);

    const staleAnswer = await as('u_sales', 'PATCH', `/api/work-center/tasks/${task.id}/status`, { nextStatus: 'accepted', expectedUpdatedAtIso: task.updatedAtIso });
    expect(staleAnswer.status).toBe(409);
    expect((await srv.call('', 'POST', `/api/work-center/tasks/${task.id}/give`, { assigneeId: 'u_acc' })).status).toBe(401);
    expect((await srv.call('', 'PATCH', `/api/work-center/tasks/${task.id}`, { title: 'کار دیگر' })).status).toBe(401);

    const noTie = await as('u_sales', 'POST', `/api/work-center/tasks/${task.id}/give`, { assigneeId: 'u_acc' });
    expect(noTie.status).toBe(403);
    const stale = await as('u_sales', 'POST', `/api/work-center/tasks/${task.id}/give`, { assigneeId: 'u_buyer', expectedUpdatedAtIso: task.updatedAtIso });
    expect(stale.status).toBe(409);
    const given = await as('u_owner', 'POST', `/api/work-center/tasks/${task.id}/give`, { assigneeId: 'u_acc', note: 'حساب این مشتری با شماست' });
    expect(given.status).toBe(200);
    expect([given.body.task.status, given.body.task.assigneeId, given.body.task.givenById]).toEqual(['open', 'u_acc', 'u_owner']);
    expect(given.body.task.history.at(-1).reason).toBe('حساب این مشتری با شماست');
  });

  it('change what a task says only for a caller who saw its latest state', async () => {
    const task = await newTask('u_sales', { assigneeId: 'u_buyer' });
    const blind = await as('u_sales', 'PATCH', `/api/work-center/tasks/${task.id}`, { title: 'تماس با مشتری تازه' });
    expect(blind.status).toBe(409);
    const notMaker = await as('u_buyer', 'PATCH', `/api/work-center/tasks/${task.id}`, { title: 'کار دیگر', expectedUpdatedAtIso: task.updatedAtIso });
    expect(notMaker.status).toBe(403);
    const changed = await as('u_sales', 'PATCH', `/api/work-center/tasks/${task.id}`, {
      title: 'تماس با مشتری تازه', priority: 'high', dueDateIso: '2027-02-01', expectedUpdatedAtIso: task.updatedAtIso,
    });
    expect(changed.status).toBe(200);
    expect([changed.body.task.title, changed.body.task.priority, changed.body.task.dueDateIso]).toEqual(['تماس با مشتری تازه', 'high', '2027-02-01']);
    const again = await as('u_sales', 'PATCH', `/api/work-center/tasks/${task.id}`, { dueDateIso: null, expectedUpdatedAtIso: task.updatedAtIso });
    expect(again.status).toBe(409);
    const cleared = await as('u_sales', 'PATCH', `/api/work-center/tasks/${task.id}`, { dueDateIso: null, expectedUpdatedAtIso: changed.body.task.updatedAtIso });
    expect([cleared.status, cleared.body.task.dueDateIso]).toEqual([200, undefined]);
  });

  it('name the record a task is about only for a reader who may see it', async () => {
    const hidden = await as('u_sales', 'POST', '/api/work-center/tasks', { title: 'پیگیری', relatedEntityType: 'party', relatedEntityId: 'pty_other' });
    expect(hidden.status).toBe(404);
    const task = await newTask('u_owner', { assigneeId: 'u_sales', relatedEntityType: 'party', relatedEntityId: 'pty_other', relatedDocLabel: 'نام دلخواه' });
    expect(task.relatedDocLabel).toBe('مشتری دیگری');
    const forSales = ((await as('u_sales', 'GET', '/api/work-center/tasks')).body.tasks as WorkTask[]).find((t) => t.id === task.id)!;
    expect([forSales.relatedEntityId, forSales.relatedDocLabel, forSales.relatedHidden]).toEqual([undefined, undefined, true]);
    const inbox = await as('u_sales', 'GET', '/api/work-center/inbox?kind=task&pageSize=100');
    expect(JSON.stringify(inbox.body)).not.toContain('مشتری دیگری');
    expect(JSON.stringify(inbox.body)).not.toContain('pty_other');
  });
});
