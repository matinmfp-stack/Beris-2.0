// @vitest-environment jsdom
// WRK-03: a button that does nothing is not offered, and what is said comes from the server's answer.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoiceStatusLabelFa, wasSentBack } from '../../engine/approvals.ts';
import type { WorkApprovalItem, WorkCenterInboxItem } from '../../types/workCenter.ts';
import { WorkCenterDetailPanel } from '../workcenter/WorkCenterDetailPanel.tsx';
import { WorkCenterView } from '../workcenter/WorkCenterView.tsx';

const approval = (over: Partial<WorkApprovalItem>): WorkApprovalItem => ({
  id: 'draft_invoice:inv_1', domainKind: 'draft_invoice', entityId: 'inv_1', title: 'تأیید فاکتور ۱', subtitle: 'پیش‌نویس فروش',
  requesterId: 'u1', requesterName: 'فروشنده', whyAssignedFa: '', amountRial: 1_000_000, impactSummaryFa: '',
  policyCompatible: true, policyNoteFa: '', hasDiscrepancy: false, onApproveEffectFa: '', onRejectEffectFa: '',
  canApprove: true, canReject: true, canRequestChanges: true, isSelfApprovalBlocked: false, requiresSecondApprover: false,
  documentStage: 'pending_approval', createdAtIso: '2026-12-08T08:00:00Z', priority: 'high', ...over,
});

const inboxItem = (a: WorkApprovalItem): WorkCenterInboxItem => ({
  id: `approval:${a.id}`, kind: 'approval', sourceModule: 'InvoiceLifecycle', sourceRecordId: a.entityId, title: a.title,
  shortDescription: '', currentOwnerName: 'مدیر', senderName: a.requesterName, priority: 'high', priorityScore: 90, priorityReasonFa: '',
  createdAtIso: a.createdAtIso, statusLabelFa: 'منتظر تأیید', statusKey: 'pending_approval', needsAction: true,
  allowedActions: [], sensitivity: 'high', orgScope: 'کل کسب‌وکار',
  sla: { status: 'on_track', labelFa: '', isEstimate: false, timezone: 'Asia/Tehran' }, approval: a,
} as unknown as WorkCenterInboxItem);

const panel = (a: WorkApprovalItem, over: Record<string, unknown> = {}) =>
  render(
    <WorkCenterDetailPanel
      item={inboxItem(a)} users={[]} busy={false} errorMsg={null} onClose={vi.fn()} onTransitionTask={vi.fn()}
      onDecideApproval={vi.fn()} onHandoffAction={vi.fn()} onRetryMission={vi.fn()} onDecideMission={vi.fn()}
      onMarkNotificationRead={vi.fn()} {...over}
    />
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WRK-03: decision buttons follow what the document allows', () => {
  it('offers only "return" on payroll and asks for a reason', () => {
    const onDecideApproval = vi.fn();
    panel(approval({ domainKind: 'payroll_run', canReject: false }), { onDecideApproval });
    expect(screen.queryByRole('button', { name: 'رد با دلیل' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'برگشت برای اصلاح' }));
    expect(onDecideApproval).not.toHaveBeenCalled();
  });

  it('opens the photo instead of a button the server always refuses', () => {
    const onDecideApproval = vi.fn();
    const onOpenRelatedModule = vi.fn();
    panel(approval({ domainKind: 'ocr_review', canApprove: false, canRequestChanges: false }), { onDecideApproval, onOpenRelatedModule });
    expect(screen.queryByRole('button', { name: 'برگشت برای اصلاح' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'بررسی عکس' }));
    expect(onOpenRelatedModule).toHaveBeenCalledTimes(1);
    expect(onDecideApproval).not.toHaveBeenCalled();
  });

  it('WRK-58: goods without a price are named, and posting them needs the reason they are free', async () => {
    const onDecideApproval = vi.fn();
    panel(approval({ zeroPriceLines: ['برنج'] }), { onDecideApproval });
    expect(screen.getByText(/«برنج»/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'رایگان است؛ ثبت شود' }));
    expect(onDecideApproval).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/دلیل رایگان بودن/), { target: { value: 'نمونه برای مشتری' } });
    fireEvent.click(screen.getByRole('button', { name: 'رایگان است؛ ثبت شود' }));
    await waitFor(() => expect(onDecideApproval).toHaveBeenCalledWith(expect.objectContaining({ decision: 'approve', confirmFree: true, reason: 'نمونه برای مشتری' })));
  });

  it('hides both, with the reason box, from someone who may not decide', () => {
    panel(approval({ canApprove: false, canReject: false, canRequestChanges: false }));
    expect(screen.queryByRole('button', { name: 'رد با دلیل' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('says what the server says after a decision', async () => {
    const fetchInbox = vi.fn().mockResolvedValue({
      items: [inboxItem(approval({}))], total: 1, page: 1, pageSize: 20, counts: {}, sourceErrors: [], workPods: [], users: [],
      warehouses: [], workload: [], generatedAtIso: '2026-12-19T08:00:00Z', roleId: 'admin', withinShift: true, shiftLabel: '',
    });
    const onToast = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ ok: true, statusMessage: 'S-1 رد شد و به فروشنده خبر داده شد.' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )));
    render(<WorkCenterView fetchInbox={fetchInbox} onToast={onToast} />);
    fireEvent.click((await screen.findAllByText('تأیید فاکتور ۱'))[0]);
    fireEvent.change(await screen.findByLabelText(/دلیل رد یا برگشت/), { target: { value: 'قیمت نادرست است' } });
    fireEvent.click(screen.getByRole('button', { name: 'رد با دلیل' }));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('S-1 رد شد و به فروشنده خبر داده شد.'));
  });
});

describe('WRK-03: one name for each state', () => {
  const sent = (status: 'returned' | 'rejected' | 'requested') =>
    ({ status, reason: 'x', decidedBy: 'u', decidedByName: 'n', decidedAtIso: '' });
  it('tells a returned draft from a waiting one', () => {
    expect(invoiceStatusLabelFa({ status: 'draft' })).toBe('پیش‌نویس');
    expect(invoiceStatusLabelFa({ status: 'draft', approval: sent('returned') })).toBe('برگشت برای اصلاح');
    expect(invoiceStatusLabelFa({ status: 'rejected', approval: sent('rejected') })).toBe('ردشده');
    expect(wasSentBack({ status: 'draft', approval: sent('requested') })).toBe(false);
  });
});

describe('WRK-07: the details are enough to decide, in words', () => {
  const document = {
    lines: [
      { label: 'برنج هاشمی', qty: 12, unit: 'کیسه', unitPriceRial: 1_000_000, netRial: 12_000_000 },
      { label: 'شکر', qty: 3, unit: 'بسته', unitPriceRial: 500_000, netRial: 1_500_000 },
    ],
    lineDiscountRial: 0, discountRial: 500_000, taxRial: 0, paymentDueIso: '2026-12-25', warehouseName: 'انبار الف',
  };

  it('shows the rows, the discount, the warehouse and the day of payment, and no internal code', () => {
    panel(approval({ document }));
    const rows = within(screen.getByRole('list', { name: 'ردیف‌های سند' })).getAllByRole('listitem').map((r) => r.textContent);
    expect(rows[0]).toContain('برنج هاشمی');
    expect(rows[0]).toContain('۱۲ کیسه × ۱۰۰٬۰۰۰ تومان');
    expect(rows[0]).toContain('۱٬۲۰۰٬۰۰۰ تومان');
    expect(rows).toHaveLength(2);
    const text = window.document.body.textContent ?? '';
    for (const part of ['تخفیف', '۵۰٬۰۰۰ تومان', 'انبار الف', 'روز پرداخت', '۱۴۰۵/۱۰/۰۴']) expect(text).toContain(part);
    expect(text).not.toMatch(/InvoiceLifecycle|draft_invoice/);
    expect(text).not.toContain('مالیات');
  });

  it('an entry of the history names the role in words and no record code', () => {
    const activity = { id: 'a', actorId: 'u', actorName: 'سارا', actorRole: 'salesperson', actorType: 'human', eventType: 'x', entityType: 'invoice', entityId: 'inv_9', description: 'ثبت شد', scope: 'invoice', timestampIso: '2026-12-08T08:00:00Z', sourceRef: 'invoice:inv_9' };
    render(
      <WorkCenterDetailPanel
        item={{ ...inboxItem(approval({})), kind: 'activity', sourceModule: 'AuditLog', approval: undefined, activity } as unknown as WorkCenterInboxItem}
        users={[]} busy={false} errorMsg={null} onClose={vi.fn()} onTransitionTask={vi.fn()} onDecideApproval={vi.fn()} onHandoffAction={vi.fn()}
        onRetryMission={vi.fn()} onDecideMission={vi.fn()} onMarkNotificationRead={vi.fn()}
      />
    );
    const text = window.document.body.textContent ?? '';
    expect(text).toContain('سارا (فروشنده)');
    expect(text).not.toMatch(/AuditLog|inv_9|salesperson/);
  });
});
