import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { InvoiceRecord } from '../../../src/engine/types.ts';
import { addMember, BIZ, lastAudit, makeTeamDb, NOW, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { resolveReviewItemTx } from '../invoiceLifecycleService.ts';
import { createPurchaseOrderTx, postGoodsReceiptTx, runThreeWayMatchTx } from '../procurementService.ts';
import { correctPurchaseDraftTx } from '../purchaseDifferenceService.ts';
import { decideApprovalTx, listWorkApprovals } from '../workCenterService.ts';

const REASON = 'فروشنده قیمت را از اول ماه بالا برده است';
let db: DatabaseSync;
let owner: TeamActor;
let acc: TeamActor;
let buyer: TeamActor;

/** Ten pieces ordered and received at 1,000,000 rial; the photographed bill says something else. */
function billFromPhoto(line: { qty: number; unitPriceRial: number }, by: TeamActor = buyer): InvoiceRecord {
  const po = createPurchaseOrderTx(db, owner, {
    supplierId: 'pty_sup', warehouseId: 'wh_a', lines: [{ productId: 'prd_x', qty: 10, unitPriceRial: 1_000_000 }],
  });
  const grn = postGoodsReceiptTx(db, owner, {
    poId: po.id, supplierId: 'pty_sup', warehouseId: 'wh_a',
    lines: [{ productId: 'prd_x', acceptedQty: 10, quarantinedQty: 0, damagedQty: 0, unitCostRial: 1_000_000 }],
  });
  const item = {
    id: 'rev_1', businessId: BIZ, kind: 'invoice_photo', title: 'قبض', invoiceType: 'purchase', partyName: '', partyId: 'pty_sup',
    issueDateIso: NOW.slice(0, 10), dueDateIso: NOW.slice(0, 10), fields: [], status: 'pending', createdAt: NOW, providerName: 't',
    lines: [{ description: 'کالا', unit: 'عدد', confidence: 0.99, productId: 'prd_x', ...line }],
  };
  db.prepare(
    `INSERT INTO review_queue (id, business_id, kind, title, image_data_url, data_json, status, created_at, provider_name)
     VALUES ('rev_1', ?, 'invoice_photo', 'قبض', NULL, ?, 'pending', ?, 't')`
  ).run(BIZ, JSON.stringify(item), NOW);
  const draft = resolveReviewItemTx(db, { actor: by, reviewId: 'rev_1', decision: 'approve' }).invoice!;
  runThreeWayMatchTx(db, buyer, { poId: po.id, grnId: grn.id, invoiceId: draft.id });
  return draft;
}
const stored = (id: string) =>
  JSON.parse((db.prepare('SELECT data_json FROM invoices WHERE id = ?').get(id) as { data_json: string }).data_json) as InvoiceRecord;
const decide = (actor: TeamActor, id: string, decision: 'approve' | 'reject', more: { acceptDifference?: boolean; reason?: string } = {}) =>
  decideApprovalTx(db, actor, { domainKind: 'draft_invoice', entityId: id, decision, ...more });
const entries = () => Number((db.prepare('SELECT COUNT(*) AS n FROM journal_entries').get() as { n: number }).n);
const stock = () => Number((db.prepare("SELECT stock_qty AS n FROM products WHERE id = 'prd_x'").get() as { n: number }).n);

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  acc = addMember(db, { id: 'u_acc', role: 'accountant', limitRial: 500_000_000 });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
});

describe('STK-07, ROL-S3: a bill whose price differs from the order has a way out', () => {
  it('shows the difference on the approval and refuses a silent approval', () => {
    const draft = billFromPhoto({ qty: 10, unitPriceRial: 1_200_000 });
    const shown = listWorkApprovals(db, acc).find((a) => a.entityId === draft.id)!;
    expect(shown).toMatchObject({ hasDiscrepancy: true, purchaseDifference: { acceptable: true } });
    expect(shown.purchaseDifference!.notes.join(' ')).toContain('اختلاف');
    expect(() => decide(acc, draft.id, 'approve')).toThrow(/با نوشتن دلیل بپذیرید/);
    expect(statusOf(() => decide(acc, draft.id, 'approve', { acceptDifference: true, reason: ' ' }))).toBe(409);
    expect(entries()).toBe(0);
  });

  it('an accountant accepts it with a reason: the bill is posted once, the goods are not added again', () => {
    const draft = billFromPhoto({ qty: 10, unitPriceRial: 1_200_000 });
    const before = stock();
    expect(decide(acc, draft.id, 'approve', { acceptDifference: true, reason: REASON })).toMatchObject({ newStage: 'confirmed' });
    expect(stored(draft.id)).toMatchObject({
      status: 'confirmed', grandTotalRial: 12_000_000, acceptedDifference: { reason: REASON, byUserId: acc.userId },
    });
    expect(stock()).toBe(before);
    expect(entries()).toBe(1);
    const audit = lastAudit(db);
    expect(audit.summary).toContain(REASON);
    expect(audit.after_json).toContain(REASON);
  });

  it('keeps role and ceiling: a buyer may not accept, nor an accountant above the ceiling', () => {
    const draft = billFromPhoto({ qty: 10, unitPriceRial: 90_000_000 });
    expect(statusOf(() => decide(buyer, draft.id, 'approve', { acceptDifference: true, reason: REASON }))).toBe(403);
    expect(statusOf(() => decide(acc, draft.id, 'approve', { acceptDifference: true, reason: REASON }))).toBe(403);
    expect(stored(draft.id).status).toBe('draft');
  });

  it('never accepts a bill for goods that did not arrive', () => {
    const draft = billFromPhoto({ qty: 12, unitPriceRial: 1_000_000 });
    expect(listWorkApprovals(db, owner).find((a) => a.entityId === draft.id)!.purchaseDifference!.acceptable).toBe(false);
    expect(() => decide(owner, draft.id, 'approve', { acceptDifference: true, reason: REASON })).toThrow(/تعداد/);
    expect(stored(draft.id).status).toBe('draft');
  });

  it('a misread price or quantity is corrected, checked again and then approved as usual', () => {
    const draft = billFromPhoto({ qty: 12, unitPriceRial: 1_200_000 });
    const result = correctPurchaseDraftTx(db, acc, { invoiceId: draft.id, lines: [{ qty: 10, unitPriceRial: 1_000_000 }] });
    expect(result.matches).toBe(true);
    expect(stored(draft.id)).toMatchObject({ status: 'draft', grandTotalRial: 10_000_000, remainingCreditRial: 10_000_000 });
    const audit = db
      .prepare("SELECT before_json, after_json FROM audit_logs WHERE action = 'اصلاح پیش‌نویس فاکتور خرید'")
      .get() as { before_json: string; after_json: string };
    expect(audit.before_json).toContain('14400000');
    expect(audit.after_json).toContain('10000000');
    expect(decide(acc, draft.id, 'approve')).toMatchObject({ newStage: 'confirmed' });
  });

  it('above the second-person amount, whoever changed the numbers cannot also accept what still differs', () => {
    const draft = billFromPhoto({ qty: 12, unitPriceRial: 6_000_000 });
    expect(correctPurchaseDraftTx(db, acc, { invoiceId: draft.id, lines: [{ qty: 10, unitPriceRial: 6_000_000 }] }).matches).toBe(false);
    expect(listWorkApprovals(db, acc).find((a) => a.entityId === draft.id)!.canApprove).toBe(false);
    expect(statusOf(() => decide(acc, draft.id, 'approve', { acceptDifference: true, reason: REASON }))).toBe(403);
    expect(decide(owner, draft.id, 'approve', { acceptDifference: true, reason: REASON })).toMatchObject({ newStage: 'confirmed' });
  });

  it('correcting is for those who may decide, and only on an open draft with the same rows', () => {
    const draft = billFromPhoto({ qty: 10, unitPriceRial: 1_200_000 });
    const to = (lines: Array<{ qty: number; unitPriceRial: number }>) => ({ invoiceId: draft.id, lines });
    expect(statusOf(() => correctPurchaseDraftTx(db, buyer, to([{ qty: 10, unitPriceRial: 1_000_000 }])))).toBe(403);
    expect(statusOf(() => correctPurchaseDraftTx(db, acc, to([])))).toBe(400);
    expect(statusOf(() => correctPurchaseDraftTx(db, acc, to([{ qty: 1.5, unitPriceRial: 1_000_000 }])))).toBe(400);
    expect(statusOf(() => correctPurchaseDraftTx(db, acc, to([{ qty: 10, unitPriceRial: 0 }])))).toBe(400);
    decide(acc, draft.id, 'approve', { acceptDifference: true, reason: REASON });
    expect(statusOf(() => correctPurchaseDraftTx(db, acc, to([{ qty: 10, unitPriceRial: 1_000_000 }])))).toBe(409);
  });

  it('can be rejected with a reason', () => {
    const draft = billFromPhoto({ qty: 10, unitPriceRial: 1_200_000 });
    expect(decide(acc, draft.id, 'reject', { reason: REASON })).toMatchObject({ newStage: 'rejected' });
  });
});
