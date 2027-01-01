import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { InvoiceRecord } from '../../../src/engine/types.ts';
import { addMember, BIZ, makeTeamDb, NOW, saleParams, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { confirmDraftInvoiceTx, createInvoiceTx } from '../invoiceLifecycleService.ts';
import { decideApprovalTx, listNotifications, listWorkApprovals, sendForApprovalAgainTx } from '../workCenterService.ts';

const REASON = 'قیمت برنج اشتباه است';

let db: DatabaseSync;
let owner: TeamActor;
let acc: TeamActor;
let sales: TeamActor;
let other: TeamActor;
let buyer: TeamActor;

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  acc = addMember(db, { id: 'u_acc', role: 'accountant', payroll: true });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
  other = addMember(db, { id: 'u_other_sales', role: 'sales' });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
});

const saleDraft = () => createInvoiceTx(db, saleParams(sales, 2, false)).invoice;
const purchaseDraft = () =>
  createInvoiceTx(db, { ...saleParams(buyer, 2, false, 'pty_sup'), type: 'purchase' as const }).invoice;
const stored = (id: string) => {
  const row = db.prepare('SELECT status, data_json FROM invoices WHERE id = ?').get(id) as { status: string; data_json: string };
  return { status: row.status, record: JSON.parse(row.data_json) as InvoiceRecord };
};
const decide = (actor: TeamActor, entityId: string, decision: 'approve' | 'reject' | 'request_changes', domainKind = 'draft_invoice') =>
  decideApprovalTx(db, actor, { domainKind: domainKind as 'draft_invoice', entityId, decision, reason: REASON });
const queue = (actor: TeamActor) => listWorkApprovals(db, actor).map((a) => a.entityId);
const told = (actor: TeamActor, entityId: string) =>
  listNotifications(db, actor).filter((n) => n.entityId === entityId).map((n) => `${n.title} ${n.body}`);

describe('WRK-03: rejecting and returning change the document, not only the history', () => {
  it.each([
    ['sale', () => saleDraft(), () => sales],
    ['purchase', () => purchaseDraft(), () => buyer],
  ])('returns a %s draft to its maker and closes approval until it is sent again', (_kind, make, maker) => {
    const draft = make();
    expect(queue(acc)).toContain(draft.id);

    const result = decide(acc, draft.id, 'request_changes');
    expect(result).toMatchObject({ newStage: 'draft', requestStatus: 'returned' });
    expect(result.statusMessage).toContain('برگشت');

    const after = stored(draft.id);
    expect(after.status).toBe('draft');
    expect(after.record.approval).toMatchObject({ status: 'returned', reason: REASON, decidedBy: acc.userId, decidedByName: acc.name });

    // Nobody can approve it from any door while it waits for its maker.
    expect(statusOf(() => decide(owner, draft.id, 'approve'))).toBe(409);
    expect(statusOf(() => confirmDraftInvoiceTx(db, { actor: owner, invoiceId: draft.id }))).toBe(409);
    expect(queue(acc)).not.toContain(draft.id);
    expect(told(maker(), draft.id).join(' ')).toContain(REASON);

    const again = sendForApprovalAgainTx(db, maker(), draft.id);
    expect(again.invoice.approval?.status).toBe('requested');
    expect(queue(acc)).toContain(draft.id);
    expect(listWorkApprovals(db, acc).find((a) => a.entityId === draft.id)?.whyAssignedFa).toContain(REASON);
    expect(told(acc, draft.id)).toHaveLength(1);
  });

  it('marks a rejected draft as rejected, tells the maker, and posts nothing', () => {
    const draft = saleDraft();
    expect(decide(acc, draft.id, 'reject')).toMatchObject({ newStage: 'rejected', requestStatus: 'rejected' });
    const after = stored(draft.id);
    expect(after.status).toBe('rejected');
    expect(after.record).toMatchObject({ status: 'rejected', approval: { status: 'rejected', reason: REASON } });
    expect(statusOf(() => confirmDraftInvoiceTx(db, { actor: owner, invoiceId: draft.id }))).toBe(409);
    expect(statusOf(() => decide(owner, draft.id, 'approve'))).toBe(409);
    expect(queue(owner)).not.toContain(draft.id);
    expect(told(sales, draft.id).join(' ')).toContain(REASON);
    expect((db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get() as { c: number }).c).toBe(0);

    sendForApprovalAgainTx(db, sales, draft.id);
    expect(stored(draft.id).status).toBe('draft');
    decide(acc, draft.id, 'approve');
    expect(stored(draft.id).status).toBe('confirmed');
  });

  it('lets only the people who may prepare the document send it again, and only when it came back', () => {
    const draft = saleDraft();
    expect(statusOf(() => sendForApprovalAgainTx(db, sales, draft.id))).toBe(409);
    decide(acc, draft.id, 'request_changes');
    expect(statusOf(() => sendForApprovalAgainTx(db, other, draft.id))).toBe(403);
    expect(statusOf(() => sendForApprovalAgainTx(db, buyer, draft.id))).toBe(403);
    expect(statusOf(() => sendForApprovalAgainTx(db, acc, draft.id))).toBe('ok');
  });

  it('does not offer a quotation for approval', () => {
    const quote = createInvoiceTx(db, { ...saleParams(sales, 1, false), docKind: 'quote' as const }).invoice;
    expect(queue(acc)).not.toContain(quote.id);
    expect(statusOf(() => decide(acc, quote.id, 'reject'))).toBe(409);
  });

  function payroll(status: string) {
    db.prepare(
      `INSERT INTO payroll_runs (id, business_id, period_jalali, status, policy_disclaimer_fa, lines_json, journal_entry_id, created_by, created_at, updated_at)
       VALUES ('pr_1', ?, '۱۴۰۵/۰۹', ?, '', '[{"netPayableRial":20000000}]', NULL, 'u_acc', ?, ?)`
    ).run(BIZ, status, NOW, NOW);
  }
  const payrollStatus = () => (db.prepare("SELECT status FROM payroll_runs WHERE id = 'pr_1'").get() as { status: string }).status;
  const actions = (actor: TeamActor, id: string) => {
    const a = listWorkApprovals(db, actor).find((x) => x.entityId === id)!;
    return { reject: a.canReject, changes: a.canRequestChanges };
  };

  it('returns a payroll list that waits for approval, and refuses one that is not waiting', () => {
    payroll('accountant_review');
    expect(actions(owner, 'pr_1')).toEqual({ reject: false, changes: true });
    expect(decide(owner, 'pr_1', 'request_changes', 'payroll_run')).toMatchObject({ newStage: 'draft' });
    expect(payrollStatus()).toBe('draft');
    expect(told(acc, 'pr_1').join(' ')).toContain(REASON);

    for (const status of ['draft', 'approved']) {
      db.prepare("UPDATE payroll_runs SET status = ? WHERE id = 'pr_1'").run(status);
      expect(actions(owner, 'pr_1')).toEqual({ reject: false, changes: false });
      expect(statusOf(() => decide(owner, 'pr_1', 'request_changes', 'payroll_run'))).toBe(409);
      expect(payrollStatus()).toBe(status);
    }
    expect(statusOf(() => decide(owner, 'pr_1', 'reject', 'payroll_run'))).toBe(409);
  });

  function handoff(state: string) {
    db.prepare(
      `INSERT OR IGNORE INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, auto_draft_for_target_role, pinned_notes_json, created_at, updated_at)
       VALUES ('pod_1', ?, 'فروش و مالی', '["u_sales","u_acc"]', '["task"]', 1, '[]', ?, ?)`
    ).run(BIZ, NOW, NOW);
    db.prepare(
      `INSERT OR REPLACE INTO pod_handoff_items (id, pod_id, business_id, kind, title_fa, stage, action_state, created_by_user_id, assigned_to_user_id,
         trace_json, low_confidence_fields_json, created_at_jalali, updated_at_jalali, created_at, updated_at)
       VALUES ('ho_1', 'pod_1', ?, 'task', 'تحویل مدارک', 'handed_off', ?, 'u_sales', 'u_acc', '{}', '[]', '', '', ?, ?)`
    ).run(BIZ, state, NOW, NOW);
  }

  it.each([['reject', 'rejected'], ['request_changes', 'returned']] as const)('takes a handoff out of the queue after %s and tells its maker why', (decision, state) => {
    handoff('sent');
    expect(actions(acc, 'ho_1')).toEqual({ reject: true, changes: true });
    expect(decide(acc, 'ho_1', decision, 'pod_handoff').requestStatus).toBe(state);
    expect(queue(acc)).not.toContain('ho_1');
    expect(statusOf(() => decide(acc, 'ho_1', 'approve', 'pod_handoff'))).toBe(409);
    expect(told(sales, 'ho_1').join(' ')).toContain(REASON);
  });

  it('offers reject but not "return for changes" on a photo waiting for review', () => {
    const item = { id: 'rev_1', businessId: BIZ, kind: 'invoice_photo', status: 'pending', title: 'عکس فاکتور', invoiceType: 'sale', lines: [], fields: [], createdAt: NOW };
    db.prepare("INSERT INTO review_queue (id, business_id, kind, title, status, data_json, created_at, provider_name) VALUES ('rev_1', ?, 'invoice_photo', 'عکس فاکتور', 'pending', ?, ?, '')")
      .run(BIZ, JSON.stringify(item), NOW);
    expect(actions(acc, 'rev_1')).toEqual({ reject: true, changes: false });
    expect(statusOf(() => decide(acc, 'rev_1', 'request_changes', 'ocr_review'))).toBe(409);
    expect(decide(acc, 'rev_1', 'reject', 'ocr_review')).toMatchObject({ newStage: 'rejected' });
    expect(queue(acc)).not.toContain('rev_1');
  });
});
