import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { OcrReviewItem } from '../../../src/engine/types.ts';
import { addMember, BIZ, DAY, lastAudit, makeTeamDb, NOW, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { insertAuditLogRow } from '../../db.ts';
import { confirmDraftInvoiceTx, resolveReviewItemTx } from '../invoiceLifecycleService.ts';

function queue(db: DatabaseSync, id: string, o: { type?: 'sale' | 'purchase'; qty: number; by?: TeamActor; kind?: OcrReviewItem['kind']; productId?: string | null }) {
  const type = o.type ?? 'sale';
  const item: OcrReviewItem = {
    id, businessId: BIZ, kind: o.kind ?? 'invoice_photo', title: 'سند', invoiceType: type,
    partyName: 'x', partyId: type === 'sale' ? 'pty_mine' : 'pty_sup', issueDateIso: DAY, dueDateIso: DAY,
    lines: [{ description: 'کالا', qty: o.qty, unit: 'عدد', unitPriceRial: 1_000_000, confidence: 0.99, ...(o.productId === null ? {} : { productId: o.productId ?? 'prd_x' }) }],
    fields: [], status: 'pending', createdAt: NOW, providerName: 'test',
  };
  db.prepare(`INSERT INTO review_queue (id, business_id, kind, title, image_data_url, data_json, status, created_at, provider_name)
    VALUES (?, ?, ?, 'سند', NULL, ?, 'pending', ?, 'test')`).run(id, BIZ, item.kind, JSON.stringify(item), NOW);
  if (o.by) {
    insertAuditLogRow(db, {
      businessId: BIZ, userId: o.by.userId, userName: o.by.name, userRole: o.by.role,
      action: 'ارسال تصویر به صف بررسی', targetType: 'review_queue', targetId: id, summary: 'x',
    });
  }
}

const approve = (db: DatabaseSync, actor: TeamActor, reviewId: string) =>
  statusOf(() => resolveReviewItemTx(db, { actor, reviewId, decision: 'approve' }));
const draftOf = (db: DatabaseSync, actor: TeamActor, reviewId: string) =>
  resolveReviewItemTx(db, { actor, reviewId, decision: 'approve' }).invoice!;
const post = (db: DatabaseSync, actor: TeamActor, invoiceId: string) => statusOf(() => confirmDraftInvoiceTx(db, { actor, invoiceId }));
const counts = (db: DatabaseSync) =>
  ['journal_entries', 'inventory_movements'].map((t) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n));

describe('finding 5: the review queue follows the same rules as confirming an invoice', () => {
  it('WRK-35: a sale read from a photo is only a draft, whoever takes it, whatever its kind', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin' });
    const sales = addMember(db, { id: 'u_sales', role: 'sales', limitRial: 2_000_000_000 });
    const before = counts(db);
    for (const [id, actor, kind] of [['r_own', owner, 'invoice_photo'], ['r_sale', sales, 'invoice_photo'], ['r_cmd', sales, 'command_draft']] as const) {
      queue(db, id, { qty: 3, kind });
      const draft = draftOf(db, actor, id);
      expect(draft).toMatchObject({ status: 'draft', createdBy: actor.userId });
      expect(draft.number).toMatch(/^DRAFT-/);
      expect(draft.confirmedAt).toBeUndefined();
    }
    expect(counts(db)).toEqual(before);
  });

  it('WRK-35: refuses a line that is not one of the business\'s products and keeps the photo waiting', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin' });
    queue(db, 'r_none', { qty: 1, productId: null });
    queue(db, 'r_foreign', { qty: 1, productId: 'prd_of_someone_else' });
    expect(() => resolveReviewItemTx(db, { actor: owner, reviewId: 'r_none', decision: 'approve' })).toThrow(/کالا را از فهرست/);
    expect(approve(db, owner, 'r_foreign')).toBe(400);
    expect(db.prepare("SELECT COUNT(*) AS n FROM review_queue WHERE status = 'pending'").get()).toMatchObject({ n: 2 });
  });

  it('applies role, ceiling and the maker-checker rule when the draft is posted', () => {
    const db = makeTeamDb();
    const sales = addMember(db, { id: 'u_sales', role: 'sales', limitRial: 2_000_000_000 });
    const acc = addMember(db, { id: 'u_acc', role: 'accountant', limitRial: 500_000_000 });
    queue(db, 'r_over', { qty: 600 });
    queue(db, 'r_own', { qty: 60 });
    queue(db, 'r_theirs', { qty: 60 });
    const theirs = draftOf(db, sales, 'r_theirs').id;
    expect(post(db, sales, theirs)).toBe(403);
    expect(post(db, acc, draftOf(db, sales, 'r_over').id)).toBe(403);
    expect(post(db, acc, draftOf(db, acc, 'r_own').id)).toBe(403);
    expect(post(db, acc, theirs)).toBe('ok');
  });

  it('matches the role to the document type and respects the shift', () => {
    const db = makeTeamDb();
    const sales = addMember(db, { id: 'u_sales', role: 'sales' });
    const buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
    const off = addMember(db, { id: 'u_off', role: 'accountant' });
    db.prepare("UPDATE user_policies SET can_override_after_hours = 0, shift_json = ? WHERE user_id = 'u_off'")
      .run(JSON.stringify({ daysOfWeek: [], startTime: '00:00', endTime: '23:59', timezone: 'Asia/Tehran' }));
    queue(db, 'r_buy', { type: 'purchase', qty: 1 });
    queue(db, 'r_sale', { qty: 1, by: sales });
    expect(approve(db, sales, 'r_buy')).toBe(403);
    expect(statusOf(() => resolveReviewItemTx(db, { actor: sales, reviewId: 'r_buy', decision: 'reject' }))).toBe(403);
    expect(approve(db, buyer, 'r_sale')).toBe(403);
    expect(approve(db, off, 'r_sale')).toBe(403);
    expect(approve(db, buyer, 'r_buy')).toBe('ok');
  });

  it('never blocks a one-person business and records the exception', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin', limitRial: 1 });
    queue(db, 'r1', { qty: 60, by: owner });
    expect(post(db, owner, draftOf(db, owner, 'r1').id)).toBe('ok');
    expect(JSON.parse(lastAudit(db).after_json!).segregationOfDuties.reasonFa).toContain('کسب‌وکار یک‌نفره');
  });
});
