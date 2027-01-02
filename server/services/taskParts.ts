import type { DatabaseSync } from 'node:sqlite';
import type { TaskDetail, TaskPersonRole, TaskStep, WorkTask } from '../../src/types/workCenter.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';
import {
  auditTask,
  canActOnTask,
  forReader,
  getEffectiveRoleId,
  isOver,
  loadTaskFor,
  mayEditTaskWords,
  newTaskStep,
  stepTitleOf,
  TASK_ROLE_FA,
  taskActionsFor,
  taskPersonFor,
  taskStanding,
  tellAboutTask,
  tellPutOnTask,
  writeTaskChange,
  type LoadedTask,
} from './workCenterService.ts';

/**
 * The people on a task besides its holder, and its steps.
 *
 * A collaborator helps do the work and a watcher follows it. Either sees the task because they are
 * on it, and only the task: what it is about still asks for the reader's own rights. They are put
 * on by whoever shapes the task (its maker, its holder, whoever oversees it) from the colleagues
 * that person may give work to; anybody who sees a task may follow it themself, and anybody on a
 * task may leave it.
 *
 * Steps are the work cut into pieces. Whoever shapes the task or helps do it adds them; only who
 * does the work (holder, collaborators) ticks them; the progress a reader is shown is their count.
 */

interface Opened {
  who: ReturnType<typeof getEffectiveRoleId>;
  loaded: LoadedTask;
  task: WorkTask;
  standing: ReturnType<typeof taskStanding>;
  /** Maker, holder or overseer: the ones who decide what the task is and who is on it. */
  shapes: boolean;
}

/** The task, for somebody who may see it, with how they stand to it. */
function openTask(db: DatabaseSync, actor: LifecycleActor, taskId: string): Opened {
  const who = getEffectiveRoleId(db, actor);
  if (who.policy && !who.policy.active) throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
  const loaded = loadTaskFor(db, actor, who.roleId, who.policy, String(taskId ?? ''));
  const standing = taskStanding(loaded.task, actor, who.roleId);
  return { who, loaded, task: loaded.task, standing, shapes: standing.mine || standing.made || standing.oversees };
}

const event = (actor: LifecycleActor, task: WorkTask, action: string, reason?: string) => ({
  actorId: actor.userId,
  actorName: actor.name,
  action,
  fromState: task.status,
  toState: task.status,
  reason,
});

const shown = (db: DatabaseSync, opened: Opened, task: WorkTask): { task: WorkTask } => ({ task: forReader(db, opened.who.auth, [task])[0] });

/** One task with what the person looking may do on it as it stands. */
export function taskDetail(db: DatabaseSync, actor: LifecycleActor, taskId: string): TaskDetail {
  const opened = openTask(db, actor, taskId);
  const { who, loaded, task, standing, shapes } = opened;
  const going = !isOver(task.status);
  return {
    task: shown(db, opened, task).task,
    my: {
      as: standing.mine ? 'holder' : standing.collaborates ? 'collaborator' : standing.watches ? 'watcher' : null,
      actions: taskActionsFor(task, actor, who.roleId, who.policy, loaded.memberPodIds),
      mayGive: going && canActOnTask(task, actor, who.roleId, who.policy, { nextStatus: 'open', reassigning: true }, loaded.memberPodIds),
      mayEdit: going && mayEditTaskWords(task, actor, who.auth),
      maySetPeople: going && shapes,
      mayFollow: going && !standing.mine && !standing.collaborates && !standing.watches,
      mayAddSteps: going && (shapes || standing.collaborates),
      mayTickSteps: going && (standing.mine || standing.collaborates),
      mayShapeSteps: going && shapes,
    },
  };
}

/** Puts somebody on the task as a collaborator or a watcher, or changes which of the two they are. */
export function setTaskPersonTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { taskId: string; userId: string; role: TaskPersonRole }
): { task: WorkTask } {
  return runInTransaction(db, () => {
    const opened = openTask(db, actor, params.taskId);
    const { who, loaded, task, shapes } = opened;
    const role = params.role;
    if (role !== 'collaborator' && role !== 'watcher') throw new HttpServiceError(400, 'جایگاه هر نفر روی وظیفه «همکار» یا «پیگیر» است.');
    if (isOver(task.status)) throw new HttpServiceError(409, 'وظیفه تمام‌شده یا لغوشده همکار یا پیگیر تازه نمی‌گیرد.');
    const userId = String(params.userId ?? '').trim();
    const self = userId === actor.userId;
    // Following a task one sees is one's own to decide; everything else is for whoever shapes the task.
    if (!shapes && !(self && role === 'watcher')) {
      throw new HttpServiceError(403, 'همکار و پیگیر را سازنده، مسئول وظیفه یا مدیر می‌افزاید. خودتان می‌توانید پیگیر این وظیفه شوید.');
    }
    const person = taskPersonFor(db, who.auth, actor, task, userId, role, loaded.podsMap);
    if (task.people.some((p) => p.userId === userId && p.role === role)) return shown(db, opened, task);

    const action = self ? `${TASK_ROLE_FA[role]} شد` : `${person.name} را ${TASK_ROLE_FA[role]} کرد`;
    const updated = writeTaskChange(db, loaded, { people: [...task.people.filter((p) => p.userId !== userId), person] }, event(actor, task, action));
    tellPutOnTask(db, updated, person, actor, loaded.podsMap);
    auditTask(
      db,
      actor,
      task,
      'افزودن به وظیفه',
      `${person.name} ${TASK_ROLE_FA[role]} وظیفه «${task.title}» شد`,
      { people: task.people.map((p) => `${p.userId}:${p.role}`) },
      { people: updated.people.map((p) => `${p.userId}:${p.role}`) }
    );
    return shown(db, opened, updated);
  });
}

/** Takes a collaborator or a watcher off the task. Anybody may take themself off, even when the task is over. */
export function removeTaskPersonTx(db: DatabaseSync, actor: LifecycleActor, params: { taskId: string; userId: string }): { task: WorkTask } {
  return runInTransaction(db, () => {
    const opened = openTask(db, actor, params.taskId);
    const { loaded, task, shapes } = opened;
    const userId = String(params.userId ?? '').trim();
    const self = userId === actor.userId;
    if (!self && !shapes) throw new HttpServiceError(403, 'برداشتن دیگران از وظیفه با سازنده، مسئول وظیفه یا مدیر است.');
    const person = task.people.find((p) => p.userId === userId);
    if (!person) return shown(db, opened, task);
    if (!self && isOver(task.status)) throw new HttpServiceError(409, 'وظیفه تمام‌شده یا لغوشده تغییر نمی‌کند.');

    const updated = writeTaskChange(
      db,
      loaded,
      { people: task.people.filter((p) => p.userId !== userId) },
      event(actor, task, self ? 'از وظیفه کنار رفت' : `${person.name} را از وظیفه برداشت`)
    );
    if (!self) {
      tellAboutTask(db, updated, userId, actor, loaded.podsMap, {
        title: 'از وظیفه‌ای برداشته شدید',
        body: `${actor.name} شما را از این وظیفه برداشت: «${task.title.slice(0, 100)}»`,
        seenAs: task,
      });
    }
    auditTask(
      db,
      actor,
      task,
      'برداشتن از وظیفه',
      `${person.name} از وظیفه «${task.title}» ${self ? 'کنار رفت' : 'برداشته شد'}`,
      { people: task.people.map((p) => `${p.userId}:${p.role}`) },
      { people: updated.people.map((p) => `${p.userId}:${p.role}`) }
    );
    return shown(db, opened, updated);
  });
}

const OVER_FOR_STEPS = 'وظیفه تمام‌شده یا لغوشده گام تازه نمی‌گیرد و گام‌هایش تغییر نمی‌کند.';

/** Adds a step at the end. */
export function addTaskStepTx(db: DatabaseSync, actor: LifecycleActor, params: { taskId: string; title: string }): { task: WorkTask } {
  return runInTransaction(db, () => {
    const opened = openTask(db, actor, params.taskId);
    const { loaded, task, standing, shapes } = opened;
    if (isOver(task.status)) throw new HttpServiceError(409, OVER_FOR_STEPS);
    if (!shapes && !standing.collaborates) throw new HttpServiceError(403, 'گام را کسی می‌افزاید که وظیفه را ساخته یا انجامش می‌دهد.');
    const step = newTaskStep(stepTitleOf(params.title), actor, task.steps);
    return shown(db, opened, writeTaskChange(db, loaded, { steps: [...task.steps, step] }, event(actor, task, 'گام افزود', step.title)));
  });
}

/** The step, for somebody who may rename it or take it out: whoever shapes the task, or the collaborator who added it. */
function stepToShape(opened: Opened, actor: LifecycleActor, stepId: string): TaskStep {
  const step = stepOf(opened.task, stepId);
  if (!opened.shapes && !(opened.standing.collaborates && step.addedById === actor.userId)) {
    throw new HttpServiceError(403, 'این گام را سازنده وظیفه، مسئول آن، مدیر یا کسی که گام را افزوده تغییر می‌دهد.');
  }
  return step;
}

function stepOf(task: WorkTask, stepId: string): TaskStep {
  const step = task.steps.find((s) => s.id === String(stepId ?? ''));
  if (!step) throw new HttpServiceError(404, 'این گام پیدا نشد.');
  return step;
}

/** Ticks a step or puts it back (`done`), or renames it (`title`). Each is written as its own line of history. */
export function updateTaskStepTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { taskId: string; stepId: string; done?: boolean; title?: string }
): { task: WorkTask } {
  return runInTransaction(db, () => {
    const opened = openTask(db, actor, params.taskId);
    const { standing } = opened;
    if (isOver(opened.task.status)) throw new HttpServiceError(409, OVER_FOR_STEPS);
    if (params.done === undefined && params.title === undefined) throw new HttpServiceError(400, 'چیزی برای تغییر این گام فرستاده نشده است.');
    if (params.done !== undefined && typeof params.done !== 'boolean') throw new HttpServiceError(400, 'انجام‌شدن گام فقط «بله» یا «نه» است.');
    let loaded = opened.loaded;
    const change = (steps: TaskStep[], action: string, reason: string) => {
      loaded = { ...loaded, task: writeTaskChange(db, loaded, { steps }, event(actor, loaded.task, action, reason)) };
    };
    const swap = (next: TaskStep) => loaded.task.steps.map((s) => (s.id === next.id ? next : s));

    if (params.title !== undefined) {
      const step = stepToShape(opened, actor, params.stepId);
      const title = stepTitleOf(params.title);
      if (title !== step.title) change(swap({ ...step, title }), 'نام گام را عوض کرد', title);
    }
    if (params.done !== undefined) {
      const step = stepOf(loaded.task, params.stepId);
      if (!standing.mine && !standing.collaborates) {
        throw new HttpServiceError(403, 'گام را کسی می‌زند که وظیفه را انجام می‌دهد: مسئول یا همکار آن.');
      }
      if (params.done && !step.done) {
        change(swap({ ...step, done: true, doneById: actor.userId, doneByName: actor.name, doneAtIso: '' }), 'گام را انجام داد', step.title);
      } else if (!params.done && step.done) {
        const { id, title, addedById, addedByName } = step;
        change(swap({ id, title, done: false, addedById, addedByName }), 'گام را برگرداند', step.title);
      }
    }
    return shown(db, opened, loaded.task);
  });
}

/** Takes a step out. */
export function removeTaskStepTx(db: DatabaseSync, actor: LifecycleActor, params: { taskId: string; stepId: string }): { task: WorkTask } {
  return runInTransaction(db, () => {
    const opened = openTask(db, actor, params.taskId);
    const { loaded, task } = opened;
    if (isOver(task.status)) throw new HttpServiceError(409, OVER_FOR_STEPS);
    const step = stepToShape(opened, actor, params.stepId);
    return shown(db, opened, writeTaskChange(db, loaded, { steps: task.steps.filter((s) => s.id !== step.id) }, event(actor, task, 'گام را برداشت', step.title)));
  });
}
