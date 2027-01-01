import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { addMember, makeTeamDb, saleParams, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { createInvoiceTx } from '../invoiceLifecycleService.ts';
import { computeSlaInfo, getWorkCenterInbox, listWorkApprovals } from '../workCenterService.ts';

let db: DatabaseSync;
let owner: TeamActor;
let sales: TeamActor;
beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
});

describe('WRK-07: what a person needs to decide is in front of them', () => {
  it('the document is there: each row, the warehouse, the day of payment and what makes the total', () => {
    const { invoice } = createInvoiceTx(db, { ...saleParams(sales, 2, false), dueDateIso: '2026-12-25' });
    const [found] = listWorkApprovals(db, owner);
    expect(found.document).toMatchObject({
      paymentDueIso: '2026-12-25',
      warehouseName: 'انبار الف',
      lines: invoice.lines.map((l) => ({ label: l.description, qty: 2, unitPriceRial: l.unitPriceRial })),
    });
    expect(found.document!.lines[0].unit).toBeTruthy();
  });

  it('the day the customer pays is not a deadline for the person who approves', () => {
    createInvoiceTx(db, { ...saleParams(sales, 2, false), issueDateIso: '2026-12-01', dueDateIso: '2026-12-02' });
    const item = getWorkCenterInbox(db, owner, {}).items.find((i) => i.kind === 'approval')!;
    expect(item.dueDateIso).toBeUndefined();
    expect(item.sla.status).toBe('none');
    expect(item.priorityReasonFa).not.toContain('موعد');
  });

  it('a wait of weeks is told in days, a short one in hours', () => {
    const nowDate = new Date('2026-12-31T08:00:00+03:30');
    const sla = (createdAtIso: string, dueDateIso?: string) => computeSlaInfo({ createdAtIso, dueDateIso, isCompleted: false, policy: null, nowDate }).labelFa;
    expect(sla('2026-12-30T22:00:00+03:30')).toBe('۱۰ ساعت در انتظار');
    expect(sla('2026-12-11T08:00:00+03:30')).toBe('۲۰ روز در انتظار');
    expect(sla('2026-12-01T08:00:00+03:30', '2026-12-10')).toBe('۲۱ روز تأخیر');
  });
});
