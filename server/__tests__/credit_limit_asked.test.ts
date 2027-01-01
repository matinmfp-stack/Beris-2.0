import { describe, expect, it } from 'vitest';
import { confirmDraftInvoiceTx, createInvoiceTx, HttpServiceError } from '../services/invoiceLifecycleService.ts';
import { decideApprovalTx } from '../services/workCenterService.ts';
import { addMember, BIZ, lastAudit, makeTeamDb, saleParams } from './helpers/teamFixture.ts';

/** WRK-06: 250 million on credit went to a customer with a 20 million limit, and nobody was told. */
function setup(limitRial: number) {
  const db = makeTeamDb();
  db.prepare("UPDATE parties SET credit_limit_rial = ? WHERE id = 'pty_mine'").run(limitRial);
  const owner = addMember(db, { id: 'u_owner', role: 'admin' });
  const seller = addMember(db, { id: 'u_sales', role: 'sales' });
  return { db, owner, seller };
}
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    if (err instanceof HttpServiceError) return { status: err.statusCode, message: err.message, ...(err.details ?? {}) } as Record<string, unknown>;
    throw err;
  }
  return 'posted';
};
const entries = (db: ReturnType<typeof makeTeamDb>) =>
  (db.prepare('SELECT COUNT(*) AS c FROM journal_entries WHERE business_id = ?').get(BIZ) as { c: number }).c;

describe('WRK-06: a sale above the customer’s credit limit is posted only by someone who was told', () => {
  it('asks before a draft is posted, says the figures, and posts once it is answered', () => {
    const { db, owner, seller } = setup(20_000_000);
    createInvoiceTx(db, saleParams(owner, 15, true));
    const { invoice } = createInvoiceTx(db, saleParams(seller, 10, false));
    const before = entries(db);
    expect(refusal(() => confirmDraftInvoiceTx(db, { actor: owner, invoiceId: invoice.id }))).toMatchObject({
      status: 409,
      overCredit: { limitRial: 20_000_000, owedNowRial: 15_000_000, addsRial: 10_000_000, overByRial: 5_000_000 },
    });
    expect(entries(db)).toBe(before);
    const { invoice: posted } = confirmDraftInvoiceTx(db, { actor: owner, invoiceId: invoice.id, acceptOverCredit: true });
    expect(posted.status).toBe('confirmed');
    expect(lastAudit(db).summary).toContain('بالاتر از سقف نسیه');
  });

  it('asks in the approvals of the work centre as well', () => {
    const { db, owner, seller } = setup(5_000_000);
    const { invoice } = createInvoiceTx(db, saleParams(seller, 10, false));
    const decide = (acceptOverCredit?: boolean) =>
      decideApprovalTx(db, owner, { domainKind: 'draft_invoice', entityId: invoice.id, decision: 'approve', acceptOverCredit });
    expect(refusal(() => decide())).toMatchObject({ status: 409, overCredit: { overByRial: 5_000_000 } });
    expect(decide(true)).toMatchObject({ ok: true, requestStatus: 'approved' });
  });

  it('asks when a sale is written and posted in one step', () => {
    const { db, owner } = setup(5_000_000);
    expect(refusal(() => createInvoiceTx(db, saleParams(owner, 10, true)))).toMatchObject({ status: 409, overCredit: { overByRial: 5_000_000 } });
    expect(entries(db)).toBe(0);
    expect(createInvoiceTx(db, { ...saleParams(owner, 10, true), acceptOverCredit: true }).invoice.status).toBe('confirmed');
  });

  it('does not ask for a draft, for money that was paid, within the limit, or when no limit was ever set', () => {
    const { db, owner } = setup(5_000_000);
    expect(createInvoiceTx(db, saleParams(owner, 10, false)).invoice.status).toBe('draft');
    expect(createInvoiceTx(db, { ...saleParams(owner, 10, true), paidCashRial: 10_000_000 }).invoice.status).toBe('confirmed');
    expect(createInvoiceTx(db, saleParams(owner, 5, true)).invoice.status).toBe('confirmed');
    const open = setup(0);
    expect(createInvoiceTx(open.db, saleParams(open.owner, 900, true)).invoice.status).toBe('confirmed');
  });
});
