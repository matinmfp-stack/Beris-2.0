import { describe, expect, it } from 'vitest';
import { confirmDraftInvoiceTx, createInvoiceTx, discardDraftInvoiceTx, HttpServiceError, type LifecycleActor } from '../services/invoiceLifecycleService.ts';
import { heldDraftsFor } from '../services/heldDraftService.ts';
import { runInTransaction } from '../services/transaction.ts';
import type { InvoiceRecord } from '../../src/engine/types.ts';
import { addMember, makeTeamDb, saleParams } from './helpers/teamFixture.ts';

/** WRK-09, SHL-15: one's own draft was "waiting for you", with a button that ended in a refusal. */
function setup() {
  const db = makeTeamDb();
  const owner = addMember(db, { id: 'u_owner', role: 'admin' });
  const seller = addMember(db, { id: 'u_sales', role: 'sales' });
  const accountant = addMember(db, { id: 'u_acc', role: 'accountant', limitRial: 20_000_000 });
  const drafts = [
    createInvoiceTx(db, saleParams(seller, 10, false)).invoice,
    createInvoiceTx(db, saleParams(seller, 30, false)).invoice,
    createInvoiceTx(db, saleParams(accountant, 12, false)).invoice,
  ];
  return { db, owner, seller, accountant, drafts };
}
const NEVER_ON_SHIFT = { daysOfWeek: [], startTime: '08:00', endTime: '17:00', timezone: 'Asia/Tehran' };
const held = (db: ReturnType<typeof makeTeamDb>, actor: LifecycleActor, drafts: InvoiceRecord[]) => heldDraftsFor(db, actor, drafts);

describe('WRK-09, SHL-15: a draft waits only for somebody who may post it', () => {
  it('tells each person the same as the button would: role, ceiling and own work', () => {
    const { db, owner, seller, accountant, drafts } = setup();
    for (const actor of [owner, seller, accountant]) {
      const told = held(db, actor, drafts) ?? {};
      for (const draft of drafts) {
        let refused: string | undefined;
        try {
          runInTransaction(db, () => {
            confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id, acceptOverCredit: true });
            throw new Error('undo');
          });
        } catch (err) {
          refused = err instanceof HttpServiceError ? err.message : undefined;
          if (!refused && (err as Error).message !== 'undo') throw err;
        }
        expect(told[draft.id]?.reasonFa, `${actor.userId} ${draft.number}`).toBe(refused);
      }
    }
    expect(held(db, owner, drafts)).toBeUndefined();
    expect(Object.keys(held(db, seller, drafts)!)).toHaveLength(3);
    expect(held(db, accountant, drafts)![drafts[0].id]).toBeUndefined();
  });

  it('says who may drop the draft', () => {
    const { db, seller, accountant, drafts } = setup();
    const told = held(db, seller, drafts)!;
    expect(told[drafts[0].id].mayDiscard).toBe(true);
    expect(held(db, accountant, drafts)![drafts[1].id].mayDiscard).toBe(true);
    const keeper = addMember(db, { id: 'u_keeper', role: 'warehouse' });
    expect(held(db, keeper, drafts)![drafts[0].id].mayDiscard).toBe(false);
    expect(() => discardDraftInvoiceTx(db, keeper, drafts[0].id)).toThrow(HttpServiceError);
    expect(discardDraftInvoiceTx(db, seller, drafts[0].id)).toEqual({ ok: true });
  });

  it('does not hold a draft only because it is outside the shift: that changes with the clock, not with the data', () => {
    const { db, accountant, drafts } = setup();
    db.prepare("UPDATE user_policies SET can_override_after_hours = 0, shift_json = ? WHERE user_id = 'u_acc'").run(JSON.stringify(NEVER_ON_SHIFT));
    expect(() => confirmDraftInvoiceTx(db, { actor: accountant, invoiceId: drafts[0].id })).toThrow('شیفت');
    expect(held(db, accountant, drafts)![drafts[0].id]).toBeUndefined();
  });
});

describe('a quotation is turned into an invoice only by somebody who may post it', () => {
  it('is held for a seller, not for the owner', () => {
    const { db, owner, seller } = setup();
    const quote = createInvoiceTx(db, { ...saleParams(seller, 5, false), docKind: 'quote' }).invoice;
    expect(held(db, seller, [quote])![quote.id].reasonFa).toBeTruthy();
    expect(held(db, owner, [quote])).toBeUndefined();
  });
});
