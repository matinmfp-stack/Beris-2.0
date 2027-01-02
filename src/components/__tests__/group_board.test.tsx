// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PodHandoffItem, WorkPod } from '../../engine/osContracts.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { WorkPodBoardView } from '../WorkPodBoardView.tsx';

/**
 * The handoff board under the groups page. It shows the work handed over inside one group, in the words
 * of the groups page ("گروه"), and it is read only for a closed group and for somebody who only follows.
 */
afterEach(cleanup);

const item = (id: string, more: Partial<PodHandoffItem> = {}): PodHandoffItem =>
  ({
    id, podId: 'g1', kind: 'purchase_invoice', titleFa: `فاکتور ${id}`, stage: 'needs_review', createdByUserId: 'u1', assignedToUserId: 'u2',
    trace: { sourceType: 'manual', sourceId: 'x' }, createdAtIso: '2026-12-01T00:00:00.000Z', ...more,
  }) as unknown as PodHandoffItem;
const group = (more: Partial<WorkPod> = {}): WorkPod => ({
  id: 'g1', nameFa: 'خرید و انبار', memberUserIds: ['u1', 'u2'], followerUserIds: ['u3'], closed: false,
  allowedKinds: ['purchase_invoice', 'task'], autoDraftForTargetRole: true, pinnedNotes: [], items: [item('h1')], ...more,
});
const users = [
  { id: 'u1', name: 'مینا', role: 'buyer' },
  { id: 'u2', name: 'رضا', role: 'warehouse' },
  { id: 'u3', name: 'سارا', role: 'accountant' },
];
const doors = () => ({
  onUploadPhoto: vi.fn(async () => {}), onVerifyOcrFields: vi.fn(async () => {}), onHandoffOcrToPod: vi.fn(async () => {}),
  onCreateHandoff: vi.fn(async () => {}), onTransitionHandoff: vi.fn(async () => {}), onAddPodNote: vi.fn(async () => {}),
  onOpenDetailedOcr: vi.fn(), onInspectTrace: vi.fn(),
});
const show = (pods: WorkPod[], who = 'u1', more: { chosenPodId?: string } = {}) => {
  const d = doors();
  const view = render(
    <WorkPodBoardView
      workspace={{ workPods: pods, reviewQueue: [], users } as unknown as WorkspaceSnapshot}
      activeRoleId="buyer"
      myUserId={who}
      {...more}
      {...d}
    />
  );
  return { ...d, ...view };
};
const board = () => screen.getByRole('region', { name: /^تحویل‌های کار/ });

describe('the handoff board of a group', () => {
  it('is named after the chosen group and speaks of groups, with no dot beside a number', () => {
    const { container } = show([group(), group({ id: 'g2', nameFa: 'فروش و مالی', items: [] })]);
    expect(screen.getByRole('heading', { name: 'تحویل‌های کار «خرید و انبار»' })).toBeTruthy();
    expect(container.textContent).not.toMatch(/غرفه|اتاق|Work Pod/);
    expect(container.textContent).not.toMatch(/[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/);
    // Making a group lives on the groups page, not here.
    expect(screen.queryByRole('button', { name: /غرفه جدید|گروه تازه|گروه جدید/ })).toBeNull();
  });

  it('follows the group opened on the groups page', () => {
    const pods = [group(), group({ id: 'g2', nameFa: 'فروش و مالی', items: [item('h9', { titleFa: 'پیگیری چک' })] })];
    const { rerender, ...d } = show(pods, 'u1', { chosenPodId: 'g2' });
    expect(screen.getByRole('heading', { name: 'تحویل‌های کار «فروش و مالی»' })).toBeTruthy();
    expect(within(board()).getByText('پیگیری چک')).toBeTruthy();
    rerender(
      <WorkPodBoardView workspace={{ workPods: pods, reviewQueue: [], users } as unknown as WorkspaceSnapshot} activeRoleId="buyer" myUserId="u1" chosenPodId="g1" {...d} />
    );
    expect(screen.getByRole('heading', { name: 'تحویل‌های کار «خرید و انبار»' })).toBeTruthy();
  });

  it('shows nothing of its own while there is no group: the groups page says so', () => {
    show([]);
    expect(screen.queryByRole('region', { name: /^تحویل‌های کار/ })).toBeNull();
  });

  it('shows the notes of the group, newest first, and adds one', async () => {
    const { onAddPodNote } = show([group({ pinnedNotes: ['کلید انبار پیش نگهبان است', 'بار فردا ساعت ده می‌رسد'] })]);
    const notes = within(board()).getByRole('list', { name: 'یادداشت‌های گروه' });
    expect(within(notes).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['بار فردا ساعت ده می‌رسد', 'کلید انبار پیش نگهبان است']);
    fireEvent.change(within(board()).getByPlaceholderText(/یادداشت کوتاه/), { target: { value: 'هماهنگ شد' } });
    fireEvent.click(within(board()).getByRole('button', { name: 'ثبت یادداشت' }));
    await waitFor(() => expect(onAddPodNote).toHaveBeenCalledWith('g1', 'هماهنگ شد'));
  });

  it('is read only for a closed group: what is under way can be finished, nothing new is taken', () => {
    show([group({ closed: true, pinnedNotes: ['کلید انبار پیش نگهبان است'] })]);
    const b = board();
    expect(b.textContent).toContain('این گروه بسته شده است');
    expect(within(b).queryByPlaceholderText(/یادداشت کوتاه/)).toBeNull();
    expect(within(b).queryByRole('button', { name: /پیش‌نویس رسید/ })).toBeNull();
    // The note that is there stays readable, and the handoff under way can still be moved on.
    expect(within(b).getByText('کلید انبار پیش نگهبان است')).toBeTruthy();
    expect(within(b).getByRole('button', { name: /تحویل به انبار/ })).toBeTruthy();
  });

  it('is read only for somebody who only follows the group', () => {
    show([group()], 'u3');
    const b = board();
    expect(b.textContent).toContain('شما دنبال‌کنندهٔ این گروه هستید');
    expect(within(b).getByText('فاکتور h1')).toBeTruthy();
    expect(within(b).queryByPlaceholderText(/یادداشت کوتاه/)).toBeNull();
    expect(within(b).queryByRole('button', { name: /تحویل به انبار/ })).toBeNull();
    expect(within(b).queryByRole('button', { name: /پیش‌نویس رسید/ })).toBeNull();
  });

  it('lets a member work as before', () => {
    show([group()]);
    const b = board();
    expect(within(b).getByRole('button', { name: /تحویل به انبار/ })).toBeTruthy();
    expect(within(b).getByRole('button', { name: /پیش‌نویس رسید/ })).toBeTruthy();
    expect(within(b).getByPlaceholderText(/یادداشت کوتاه/)).toBeTruthy();
    expect(b.textContent).not.toContain('بسته شده');
  });
});
