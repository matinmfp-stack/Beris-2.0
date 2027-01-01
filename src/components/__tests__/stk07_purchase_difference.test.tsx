// @vitest-environment jsdom
// STK-07: a bill that differs from its order can be accepted with a reason or corrected, from the approval itself.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkApprovalItem, WorkCenterInboxItem } from '../../types/workCenter.ts';
import { WorkCenterDetailPanel } from '../workcenter/WorkCenterDetailPanel.tsx';

const panel = (acceptable: boolean) => {
  const approval = {
    id: 'draft_invoice:inv_1', domainKind: 'draft_invoice', entityId: 'inv_1', title: 'تأیید فاکتور ۱', requesterName: 'خرید',
    policyCompatible: true, hasDiscrepancy: true, canApprove: true, canReject: true, canRequestChanges: true,
    createdAtIso: '2026-12-08T08:00:00Z',
    purchaseDifference: { acceptable, notes: ['اختلاف قیمت برنج'], lines: [{ label: 'برنج', qty: 10, unitPriceRial: 1_200_000 }] },
  } as WorkApprovalItem;
  const item = {
    id: 'approval:1', kind: 'approval', title: 'تأیید فاکتور ۱', createdAtIso: '2026-12-08T08:00:00Z', allowedActions: [],
    sla: { labelFa: '' }, approval,
  } as unknown as WorkCenterInboxItem;
  const onDecideApproval = vi.fn();
  const onCorrectPurchase = vi.fn();
  render(
    <WorkCenterDetailPanel
      item={item} users={[]} busy={false} errorMsg={null} onClose={vi.fn()} onTransitionTask={vi.fn()} onHandoffAction={vi.fn()}
      onRetryMission={vi.fn()} onDecideMission={vi.fn()} onMarkNotificationRead={vi.fn()}
      onDecideApproval={onDecideApproval} onCorrectPurchase={onCorrectPurchase}
    />
  );
  return { onDecideApproval, onCorrectPurchase };
};

afterEach(cleanup);

describe('STK-07: the way out of a purchase difference', () => {
  it('accepts only with a written reason', async () => {
    const { onDecideApproval } = panel(true);
    expect(screen.getByText('اختلاف قیمت برنج')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'پذیرش اختلاف و ثبت' }));
    expect(onDecideApproval).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('دلیل');
    fireEvent.change(screen.getByLabelText(/دلیل پذیرش اختلاف/), { target: { value: 'قیمت تازهٔ فروشنده' } });
    fireEvent.click(screen.getByRole('button', { name: 'پذیرش اختلاف و ثبت' }));
    await waitFor(() =>
      expect(onDecideApproval).toHaveBeenCalledWith({
        domainKind: 'draft_invoice', entityId: 'inv_1', decision: 'approve', reason: 'قیمت تازهٔ فروشنده', acceptDifference: true,
      })
    );
  });

  it('offers no acceptance for goods that did not arrive, and sends a correction in rial', async () => {
    const { onCorrectPurchase } = panel(false);
    expect((screen.getByRole('button', { name: 'پذیرش اختلاف و ثبت' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'اصلاح تعداد یا قیمت' }));
    fireEvent.change(screen.getByLabelText('قیمت واحد (تومان)'), { target: { value: '' } });
    expect((screen.getByRole('button', { name: 'ذخیره و مقایسهٔ دوباره' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('قیمت واحد (تومان)'), { target: { value: '۱۰۰٬۰۰۰' } });
    fireEvent.change(screen.getByLabelText('تعداد'), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره و مقایسهٔ دوباره' }));
    await waitFor(() => expect(onCorrectPurchase).toHaveBeenCalledWith('inv_1', [{ qty: 8, unitPriceRial: 1_000_000 }]));
  });
});
