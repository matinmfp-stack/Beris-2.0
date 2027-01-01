// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoiceStages } from '../../engine/documentStages.ts';
import type { InvoiceRecord, UserAccount } from '../../engine/types.ts';
import { DetailPanel } from '../ModalsAndPanels.tsx';
import { SourceTraceTimelineSheet } from '../os/GlassPrimitives.tsx';

vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => null }));
afterEach(cleanup);

const users = [
  { id: 'u_seller', name: 'کاربر فروش' },
  { id: 'u_owner', name: 'مالک نمونه' },
] as UserAccount[];
const invoice = (o: Partial<InvoiceRecord>): InvoiceRecord =>
  ({
    id: 'i1', number: 'DRAFT-1', type: 'sale', docKind: 'invoice', status: 'draft', partyId: 'p', partyName: 'سوپرمارکت امید', lines: [],
    issueDateIso: '2026-12-20', dueDateIso: '2026-12-30', grandTotalRial: 1000, paidTotalRial: 0, remainingCreditRial: 1000,
    createdBy: 'u_seller', createdAt: '2026-12-20T06:05:00.000Z',
    trace: { label: 'فاکتور', formula: 'جمع', documentIds: ['DRAFT-1'], details: ['جمع کل'] },
    ...o,
  }) as unknown as InvoiceRecord;
const posted = invoice({ number: 'F-1005', draftNumber: 'DRAFT-1', status: 'confirmed', confirmedBy: 'u_owner', confirmedAt: '2026-12-21T08:30:00.000Z' });
const sheet = (inv: InvoiceRecord) =>
  render(<SourceTraceTimelineSheet trace={{ ...inv.trace, stages: invoiceStages(inv, users) }} onClose={vi.fn()} />);
const done = () => screen.getAllByRole('listitem').filter((li) => li.getAttribute('data-done') === 'true').map((li) => li.textContent);

describe('WRK-08: the evidence sheet ticks only what has happened', () => {
  it('ticks nothing but the preparation of a draft', () => {
    sheet(invoice({}));
    expect(done()).toHaveLength(1);
    expect(done()[0]).toContain('کاربر فروش');
    expect(screen.getByText(/منتظر تأیید/)).toBeTruthy();
    expect(screen.getByText(/هنوز در دفتر ثبت نشده/)).toBeTruthy();
  });

  it('says who sent a draft back, and why', () => {
    sheet(invoice({ approval: { status: 'returned', decidedByName: 'مالک نمونه', reason: 'قیمت اشتباه است' } as never }));
    expect(done()).toHaveLength(1);
    expect(screen.getByText(/مالک نمونه.*قیمت اشتباه است/)).toBeTruthy();
  });

  it('ticks a posted invoice with the name and time of each step', () => {
    sheet(posted);
    expect(done()).toHaveLength(3);
    expect(done()[1]).toContain('مالک نمونه');
    expect(done()[1]).toContain('۱۲:۰۰');
  });

  it('says so when the approver was not recorded, instead of guessing', () => {
    sheet(invoice({ status: 'confirmed', confirmedAt: '2026-12-21', number: 'F-1' }));
    expect(screen.getByText(/نام تأییدکننده ثبت نشده است/)).toBeTruthy();
  });

  it('shows no chain of approval for a figure that is not a document', () => {
    render(<SourceTraceTimelineSheet trace={{ label: 'نقدینگی', formula: 'صندوق و بانک', documentIds: ['J-1'], details: ['بانک'] }} onClose={vi.fn()} />);
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.getByText('صندوق و بانک')).toBeTruthy();
  });

  it('does not say an order waits to be posted', () => {
    const stages = invoiceStages(invoice({ docKind: 'order', number: 'ORD-1' }), users);
    expect(stages.map((s) => s.id)).toEqual(['prepared', 'posted']);
    expect(stages[1].done).toBe(false);
    expect(stages[1].note).toContain('در دفتر ثبت نمی‌شود');
  });
});

describe('WRK-19: a posted invoice says who approved it', () => {
  it('names the maker and the approver, and keeps the number of the draft', () => {
    render(
      <DetailPanel item={{ kind: 'invoice', invoice: posted }} parties={[]} checks={[]} users={users} onClose={vi.fn()} onChangeCheckStatus={vi.fn()} onSendReminder={vi.fn()} onConfirmDraft={vi.fn()} />
    );
    const steps = within(screen.getByRole('list', { name: 'تهیه، تأیید و ثبت' })).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(steps[0]).toContain('کاربر فروش');
    expect(steps[0]).toContain('DRAFT-1');
    expect(steps[1]).toContain('مالک نمونه');
  });
});
