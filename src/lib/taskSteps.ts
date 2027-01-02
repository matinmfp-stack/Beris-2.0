import type { WorkTask, WorkTaskStatus } from '../types/workCenter.ts';

export interface QuickStep {
  next: WorkTaskStatus;
  label: string;
  primary: boolean;
}

/**
 * The one button a task gets on the desk: the step its holder would take next. Answering a task is
 * its holder's own, so a task somebody else is doing gets no button here; the full set of moves is
 * on the task itself.
 */
export function quickStepFor(task: Pick<WorkTask, 'status' | 'assigneeId'>, userId: string): QuickStep | null {
  if (task.status === 'completed' || task.status === 'cancelled') return null;
  if (!task.assigneeId) return task.status === 'open' ? { next: 'accepted', label: 'برمی‌دارم', primary: false } : null;
  if (task.assigneeId !== userId) return null;
  switch (task.status) {
    case 'open':
    case 'accepted':
      return { next: 'in_progress', label: 'شروع انجام', primary: false };
    case 'blocked':
      return { next: 'in_progress', label: 'ادامه کار', primary: false };
    case 'declined':
    case 'returned':
      return { next: 'accepted', label: 'خودم انجام می‌دهم', primary: false };
    default:
      return { next: 'completed', label: 'تکمیل وظیفه', primary: true };
  }
}
