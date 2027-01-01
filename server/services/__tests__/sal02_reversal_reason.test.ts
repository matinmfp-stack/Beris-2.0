// SAL-02: a posted invoice was reversed with one press and a fixed reason; now somebody has to say why.
import { describe, expect, it } from 'vitest';
import { addMember, lastAudit, makeTeamDb, saleParams } from '../../__tests__/helpers/teamFixture.ts';
import { createInvoiceTx, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';

describe('SAL-02: a reversal has a reason somebody wrote', () => {
  it('refuses a missing or empty reason and changes nothing', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'usr_o', role: 'admin' });
    const { invoice } = createInvoiceTx(db, saleParams(owner, 2, true));
    for (const reason of [undefined, '', '   ', 'نه'] as unknown as string[]) {
      expect(() => reverseConfirmedInvoiceTx(db, { actor: owner, invoiceId: invoice.id, reason })).toThrow(/دلیل/);
    }
    expect((db.prepare('SELECT status FROM invoices WHERE id = ?').get(invoice.id) as { status: string }).status).toBe('confirmed');
  });

  it('keeps the reason and the person on the document, in the ledger and in the log', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'usr_o', role: 'admin' });
    const { invoice } = createInvoiceTx(db, saleParams(owner, 2, true));
    const reason = 'کالا به مشتری دیگری فروخته شده بود';
    const { invoice: after } = reverseConfirmedInvoiceTx(db, { actor: owner, invoiceId: invoice.id, reason: `  ${reason} ` });
    expect(after.reversal).toMatchObject({ reason, byUserId: 'usr_o', byName: owner.name });
    const entry = db.prepare('SELECT description FROM journal_entries WHERE is_reversal = 1').get() as { description: string };
    expect(entry.description).toContain(reason);
    expect(JSON.stringify(lastAudit(db))).toContain(reason);
  });
});
