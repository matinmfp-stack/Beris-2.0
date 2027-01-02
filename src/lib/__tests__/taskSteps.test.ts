import { describe, expect, it } from 'vitest';
import { quickStepFor } from '../taskSteps.ts';

/** The one button a task gets on «میز کار من»: the next step its holder would take, and nothing for anybody else. */
const task = (status: string, assigneeId?: string) => ({ status, assigneeId }) as Parameters<typeof quickStepFor>[0];

describe('the quick step of a task on the desk', () => {
  it('is starting for a task that waits, and finishing for one under way', () => {
    expect(quickStepFor(task('open', 'me'), 'me')).toEqual({ next: 'in_progress', label: 'شروع انجام', primary: false });
    expect(quickStepFor(task('accepted', 'me'), 'me')).toEqual({ next: 'in_progress', label: 'شروع انجام', primary: false });
    expect(quickStepFor(task('in_progress', 'me'), 'me')).toEqual({ next: 'completed', label: 'تکمیل وظیفه', primary: true });
    expect(quickStepFor(task('waiting', 'me'), 'me')).toEqual({ next: 'completed', label: 'تکمیل وظیفه', primary: true });
  });

  it('is going on with it for a task that was stuck, since a stuck task is not finished in one step', () => {
    expect(quickStepFor(task('blocked', 'me'), 'me')).toEqual({ next: 'in_progress', label: 'ادامه کار', primary: false });
  });

  it('is taking it oneself for a task that came back', () => {
    expect(quickStepFor(task('declined', 'me'), 'me')).toEqual({ next: 'accepted', label: 'خودم انجام می‌دهم', primary: false });
    expect(quickStepFor(task('returned', 'me'), 'me')).toEqual({ next: 'accepted', label: 'خودم انجام می‌دهم', primary: false });
  });

  it('is taking it for a task with nobody on it', () => {
    expect(quickStepFor(task('open'), 'me')).toEqual({ next: 'accepted', label: 'برمی‌دارم', primary: false });
  });

  it('is nothing for a task somebody else is doing, or one that is over', () => {
    expect(quickStepFor(task('open', 'other'), 'me')).toBeNull();
    expect(quickStepFor(task('in_progress', 'other'), 'me')).toBeNull();
    expect(quickStepFor(task('completed', 'me'), 'me')).toBeNull();
    expect(quickStepFor(task('cancelled', 'me'), 'me')).toBeNull();
  });
});
