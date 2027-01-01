import { describe, expect, it } from 'vitest';
import { addMember, DAY, lastAudit, makeTeamDb, statusOf } from '../../__tests__/helpers/teamFixture.ts';
import { createInvoiceTx, HttpServiceError } from '../invoiceLifecycleService.ts';

describe('SAL-07, DSN-03: a sale with a zero price is asked about before it is posted', () => {
  const setup = () => {
    const db = makeTeamDb();
    const actor = addMember(db, { id: 'u_admin', role: 'admin' });
    const sell = (over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) =>
      createInvoiceTx(db, {
        actor, type: 'sale', partyId: 'pty_mine', issueDateIso: DAY, confirmNow: true,
        lines: [{ productId: 'prd_x', description: 'کالا', qty: 2, unit: 'عدد', unitPriceRial: 0, ...line }],
        ...over,
      });
    const stock = () => (db.prepare("SELECT stock_qty AS q FROM products WHERE id = 'prd_x'").get() as { q: number }).q;
    return { db, sell, stock };
  };

  it('refuses it with the name of the goods, and moves nothing', () => {
    const { sell, stock } = setup();
    let error: unknown;
    try { sell(); } catch (e) { error = e; }
    expect((error as HttpServiceError).statusCode).toBe(409);
    expect((error as HttpServiceError).details).toEqual({ zeroPriceLines: ['کالا'] });
    expect(stock()).toBe(1000);
  });

  it('posts it once a person says the goods are free, and says so in the audit row', () => {
    const { db, sell, stock } = setup();
    expect(sell({ zeroPriceConfirmed: true }).invoice.grandTotalRial).toBe(0);
    expect(stock()).toBe(998);
    expect(lastAudit(db).summary).toContain('رایگان');
  });

  it('does not ask about drafts or priced goods, and still refuses a fraction', () => {
    const { sell } = setup();
    expect(sell({ confirmNow: false }).invoice.status).toBe('draft');
    expect(sell({}, { unitPriceRial: 10 }).invoice.status).toBe('confirmed');
    expect(statusOf(() => { try { sell({}, { unitPriceRial: 10, qty: 2.5 }); } catch { throw new HttpServiceError(400, 'x'); } })).toBe(400);
  });
});
