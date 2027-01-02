import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TaskDetail, WorkTask } from '../../src/types/workCenter.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * The people and the steps of a task, through the real server: each door takes the person from
 * their session, answers with the right status, and gives a reader only the task they may see.
 */
let srv: LiveServer;

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_acc', role: 'accountant' },
  ]);
  await as('u_sales', 'POST', '/api/spaces', { name: 'سفارش‌ها', kind: 'project', purpose: '', memberUserIds: ['u_buyer'] });
}, 60_000);
afterAll(() => srv?.stop());

async function as(who: string, method: string, url: string, body?: unknown) {
  return srv.call(await srv.login(who), method, url, body);
}
const newTask = async (who: string, body: Record<string, unknown>): Promise<WorkTask> =>
  (await as(who, 'POST', '/api/work-center/tasks', { title: 'تماس با مشتری', ...body })).body.task as WorkTask;
const at = (task: WorkTask, rest = '') => `/api/work-center/tasks/${task.id}${rest}`;

describe('the doors of the people and the steps of a task', () => {
  it('make a task with its people and steps, and refuse one whose people the maker has no tie to', async () => {
    const made = await as('u_sales', 'POST', '/api/work-center/tasks', {
      title: 'تماس با مشتری',
      assigneeId: 'u_sales',
      people: [{ userId: 'u_buyer', role: 'collaborator' }],
      steps: ['گرفتن شماره تازه', 'تماس'],
    });
    expect(made.status).toBe(201);
    const task = made.body.task as WorkTask;
    expect(task.people.map((p) => [p.userId, p.role])).toEqual([['u_buyer', 'collaborator']]);
    expect(task.steps.map((s) => s.title)).toEqual(['گرفتن شماره تازه', 'تماس']);
    const refused = await as('u_sales', 'POST', '/api/work-center/tasks', { title: 'تماس با مشتری', people: [{ userId: 'u_acc', role: 'watcher' }] });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain('کسی از گروه خودتان را بیفزایید');
  });

  it('give one task with what the asker may do on it, and nothing to somebody it is closed to', async () => {
    const task = await newTask('u_sales', { assigneeId: 'u_buyer' });
    const mine = await as('u_buyer', 'GET', at(task));
    expect(mine.status).toBe(200);
    const detail = mine.body as TaskDetail;
    expect([detail.task.id, detail.my.as, detail.my.mayTickSteps, detail.my.mayEdit]).toEqual([task.id, 'holder', true, false]);
    expect((await as('u_sales', 'GET', at(task))).body.my).toMatchObject({ as: null, mayEdit: true, mayTickSteps: false });
    expect((await as('u_acc', 'GET', at(task))).status).toBe(403);
    expect((await as('u_owner', 'GET', '/api/work-center/tasks/tsk_nothing')).status).toBe(404);
    expect((await srv.call('', 'GET', at(task))).status).toBe(401);
    // The sheet of a new task still has its own door.
    expect((await as('u_sales', 'GET', '/api/work-center/tasks/setup')).body.people).toBeDefined();
  });

  it('put somebody on a task, change their place, and take them off', async () => {
    const task = await newTask('u_sales', { assigneeId: 'u_sales' });
    const put = await as('u_sales', 'PUT', at(task, '/people/u_buyer'), { role: 'collaborator' });
    expect(put.status).toBe(200);
    expect((put.body.task as WorkTask).people).toMatchObject([{ userId: 'u_buyer', role: 'collaborator', addedById: 'u_sales' }]);
    expect((await as('u_buyer', 'GET', at(task))).body.my.as).toBe('collaborator');
    expect(((await as('u_sales', 'PUT', at(task, '/people/u_buyer'), { role: 'watcher' })).body.task as WorkTask).people[0].role).toBe('watcher');

    expect((await as('u_sales', 'PUT', at(task, '/people/u_buyer'), { role: 'boss' })).status).toBe(400);
    expect((await as('u_sales', 'PUT', at(task, '/people/u_buyer'), {})).status).toBe(400);
    expect((await as('u_sales', 'PUT', at(task, '/people/u_acc'), { role: 'watcher' })).status).toBe(403);
    expect((await as('u_buyer', 'PUT', at(task, '/people/u_sales'), { role: 'watcher' })).status).toBe(403);
    expect((await as('u_acc', 'PUT', at(task, '/people/u_acc'), { role: 'watcher' })).status).toBe(403);
    expect((await srv.call('', 'PUT', at(task, '/people/u_buyer'), { role: 'watcher' })).status).toBe(401);
    expect((await srv.call('', 'DELETE', at(task, '/people/u_buyer'))).status).toBe(401);

    const off = await as('u_sales', 'DELETE', at(task, '/people/u_buyer'));
    expect([off.status, (off.body.task as WorkTask).people]).toEqual([200, []]);
    expect((await as('u_buyer', 'GET', at(task))).status).toBe(403);
  });

  it('add a step, tick it, rename it and take it out, each for who may', async () => {
    const task = await newTask('u_sales', { assigneeId: 'u_buyer' });
    const added = await as('u_sales', 'POST', at(task, '/steps'), { title: 'گرفتن شماره تازه' });
    expect(added.status).toBe(201);
    const step = (added.body.task as WorkTask).steps[0];
    expect([step.title, step.done, step.addedById]).toEqual(['گرفتن شماره تازه', false, 'u_sales']);
    expect((await as('u_sales', 'POST', at(task, '/steps'), { title: ' ' })).status).toBe(400);
    expect((await as('u_sales', 'POST', at(task, '/steps'), {})).status).toBe(400);
    expect((await srv.call('', 'POST', at(task, '/steps'), { title: 'تماس' })).status).toBe(401);

    expect((await as('u_sales', 'PATCH', at(task, `/steps/${step.id}`), { done: true })).status).toBe(403);
    expect((await as('u_buyer', 'PATCH', at(task, `/steps/${step.id}`), { done: 'yes' })).status).toBe(400);
    expect((await as('u_buyer', 'PATCH', at(task, `/steps/${step.id}`), {})).status).toBe(400);
    expect((await as('u_buyer', 'PATCH', at(task, '/steps/stp_nothing'), { done: true })).status).toBe(404);
    expect((await srv.call('', 'PATCH', at(task, `/steps/${step.id}`), { done: true })).status).toBe(401);
    const ticked = await as('u_buyer', 'PATCH', at(task, `/steps/${step.id}`), { done: true });
    expect(ticked.status).toBe(200);
    expect((ticked.body.task as WorkTask).steps[0]).toMatchObject({ done: true, doneById: 'u_buyer' });

    const renamed = await as('u_sales', 'PATCH', at(task, `/steps/${step.id}`), { title: 'گرفتن شماره' });
    expect((renamed.body.task as WorkTask).steps[0]).toMatchObject({ title: 'گرفتن شماره', done: true });

    await as('u_sales', 'POST', at(task, '/steps'), { title: 'تماس' });
    expect((await as('u_buyer', 'PATCH', at(task, '/status'), { nextStatus: 'accepted' })).status).toBe(200);
    const early = await as('u_buyer', 'PATCH', at(task, '/status'), { nextStatus: 'completed' });
    expect(early.status).toBe(409);
    expect(early.body.error).toContain('۱ گام از این وظیفه هنوز انجام نشده است.');

    expect((await srv.call('', 'DELETE', at(task, `/steps/${step.id}`))).status).toBe(401);
    expect((await as('u_acc', 'DELETE', at(task, `/steps/${step.id}`))).status).toBe(403);
    const out = await as('u_buyer', 'DELETE', at(task, `/steps/${step.id}`));
    expect([out.status, (out.body.task as WorkTask).steps.map((s) => s.title)]).toEqual([200, ['تماس']]);
    expect((await as('u_buyer', 'DELETE', at(task, `/steps/${step.id}`))).status).toBe(404);
  });

  it('do not write twice when the same request is sent again', async () => {
    const task = await newTask('u_sales', { assigneeId: 'u_sales' });
    const token = await srv.login('u_sales');
    const send = () => srv.call(token, 'POST', at(task, '/steps'), { title: 'تماس', idempotencyKey: 'step-once-1' });
    const [first, second] = [await send(), await send()];
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(((await as('u_sales', 'GET', at(task))).body as TaskDetail).task.steps).toHaveLength(1);
  });
});
