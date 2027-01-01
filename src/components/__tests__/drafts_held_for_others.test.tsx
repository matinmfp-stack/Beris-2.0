// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { InvoiceRecord } from '../../engine/types.ts';
import { waitsForMe } from '../../engine/approvals.ts';
import { ApprovalInboxView } from '../ApprovalInboxView.tsx';
import { appSnapshot } from './appTestKit.tsx';

afterEach(cleanup);

const draft = (id: string, number: string): InvoiceRecord => ({
  id, businessId: 'biz_1', number, type: 'sale', partyId: 'p1', partyName: `مشتری ${number}`, issueDateIso: '2027-01-01', dueDateIso: '2027-01-31',
  lines: [{ id: `l_${id}`, productId: 'x', description: 'شکر', qty: 1, unit: 'عدد', unitPriceRial: 1_000_000, discountRial: 0, taxRateBps: 0, lineTotalRial: 1_000_000 }],
  subtotalRial: 1_000_000, discountRial: 0, taxRial: 0, grandTotalRial: 1_000_000, paidCashRial: 0, paidBankRial: 0, paidCheckRial: 0, remainingCreditRial: 1_000_000,
  status: 'draft', createdBy: 'usr_sales', createdAt: '2027-01-01T08:00:00.000Z',
} as unknown as InvoiceRecord);

const REASON = 'نقش شما مجوز ثبت قطعی این سند را ندارد.';
function open(heldDrafts: Record<string, { reasonFa: string; mayDiscard: boolean }> | undefined) {
  const workspace = { ...appSnapshot(), invoices: [draft('i1', 'DRAFT-1'), draft('i2', 'DRAFT-2')], reviewQueue: [], checks: [], workPods: [], heldDrafts };
  render(
    <ApprovalInboxView
      {...({
        workspace, activeRoleId: 'sales', recentApprovalTimestampsMs: [], onConfirmDraft: vi.fn(), onDiscardDraft: vi.fn(), onTransitionHandoff: vi.fn(),
        onOpenOcrReview: vi.fn(), onOpenPods: vi.fn(), onOpenChecks: vi.fn(), onInspectTrace: vi.fn(),
      } as unknown as ComponentProps<typeof ApprovalInboxView>)}
    />
  );
}

describe('WRK-09, SHL-15: work that waits for a colleague is not offered as mine', () => {
  it('counts only what this person may post', () => {
    expect(waitsForMe(draft('i1', 'DRAFT-1'), undefined)).toBe(true);
    expect(waitsForMe(draft('i1', 'DRAFT-1'), { i1: { reasonFa: REASON, mayDiscard: true } })).toBe(false);
  });

  it('keeps it apart, says why, and offers no button that would be refused', () => {
    open({ i1: { reasonFa: REASON, mayDiscard: true }, i2: { reasonFa: REASON, mayDiscard: false } });
    expect(screen.queryByRole('listitem')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /منتظر همکار/ }));
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.textContent).toContain(REASON);
      expect(within(row).queryByRole('button', { name: 'تأیید و ثبت' })).toBeNull();
    }
    expect(within(rows[0]).getByRole('button', { name: 'حذف' })).toBeTruthy();
    expect(within(rows[1]).queryByRole('button', { name: 'حذف' })).toBeNull();
  });

  it('changes nothing for somebody who may post them all', () => {
    open(undefined);
    expect(screen.getAllByRole('button', { name: 'تأیید و ثبت' })).toHaveLength(2);
    expect(screen.queryByRole('tab', { name: /منتظر همکار/ })).toBeNull();
  });
});
