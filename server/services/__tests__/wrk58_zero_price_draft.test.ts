import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { addMember, DAY, lastAudit, makeTeamDb, saleParams, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { confirmDraftInvoiceTx, convertDocumentToInvoiceTx, createInvoiceTx, HttpServiceError } from '../invoiceLifecycleService.ts';
import { decideApprovalTx, listWorkApprovals } from '../workCenterService.ts';

let db: DatabaseSync;
let owner: TeamActor;
let sales: TeamActor;

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
});

// The seller has said why the price is under the list; whether the goods are free is the approver's to confirm.
const draft = (prices: number[], over: Record<string, unknown> = {}) =>
  createInvoiceTx(db, {
    actor: sales, type: 'sale', partyId: 'pty_mine', issueDateIso: DAY, confirmNow: false, priceChangeReason: 'به خواست مشتری',
    lines: prices.map((unitPriceRial, i) => ({ productId: 'prd_x', description: `کالای ${i + 1}`, qty: 2, unit: 'عدد', unitPriceRial })),
    ...over,
  }).invoice;
const stock = () => Number((db.prepare("SELECT stock_qty AS n FROM products WHERE id = 'prd_x'").get() as { n: number }).n);
const approve = (id: string, more: { confirmFree?: boolean; reason?: string } = {}) =>
  decideApprovalTx(db, owner, { domainKind: 'draft_invoice', entityId: id, decision: 'approve', ...more });

describe('WRK-58: a draft without a price is never posted silently', () => {
  it('is marked in the approvals and refused, with the name of the goods', () => {
    const inv = draft([1_000_000, 0]);
    expect(listWorkApprovals(db, owner).find((a) => a.entityId === inv.id)).toMatchObject({
      hasDiscrepancy: true, zeroPriceLines: ['کالای 2'],
    });
    let error: HttpServiceError | undefined;
    try { confirmDraftInvoiceTx(db, { actor: owner, invoiceId: inv.id }); } catch (e) { error = e as HttpServiceError; }
    expect(error).toMatchObject({ statusCode: 409, details: { zeroPriceLines: ['کالای 2'] } });
    expect(error!.message).toContain('کالای 2');
    // A note of the approver is not the same as saying that the goods are free.
    expect(statusOf(() => approve(inv.id, { reason: 'بررسی شد' }))).toBe(409);
    expect(statusOf(() => approve(inv.id, { confirmFree: true }))).toBe(409);
    expect(stock()).toBe(1000);
  });

  it('also when a discount takes the whole amount away', () => {
    expect(statusOf(() => approve(draft([1_000_000], { invoiceDiscountRial: 2_000_000 }).id))).toBe(409);
  });

  it('is posted when a person says the goods are free and why, and the reason is kept', () => {
    expect(approve(draft([0]).id, { confirmFree: true, reason: 'نمونهٔ رایگان برای مشتری' })).toMatchObject({ newStage: 'confirmed' });
    expect(stock()).toBe(998);
    expect(lastAudit(db).summary).toContain('نمونهٔ رایگان برای مشتری');
    expect(lastAudit(db).after_json).toContain('نمونهٔ رایگان برای مشتری');
  });

  it('asks nothing about priced drafts', () => {
    expect(approve(draft([1_000_000]).id)).toMatchObject({ newStage: 'confirmed' });
  });

  it('does not turn a quote of zero into an invoice', () => {
    const quote = createInvoiceTx(db, {
      ...saleParams(owner, 1, false), docKind: 'proforma',
      lines: [{ productId: 'prd_x', description: 'کالا', qty: 1, unit: 'عدد', unitPriceRial: 0 }],
    }).invoice;
    expect(() => convertDocumentToInvoiceTx(db, { actor: owner, sourceInvoiceId: quote.id })).toThrow(/صفر/);
  });
});
