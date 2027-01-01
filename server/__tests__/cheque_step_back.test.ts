import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { addDaysIso, todayIsoDate } from '../../src/engine/jalali.ts';
import type { InvoiceRecord, JournalEntry } from '../../src/engine/types.ts';

// server/db.ts opens <cwd>/data/business.db at import time: import it from a throw-away folder.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-cheque-steps-'));
const prev = process.cwd();
process.chdir(dir);
const { db, getWorkspaceSnapshot, initDatabase } = await import('../db.ts').finally(() => process.chdir(prev));
const { createInvoiceTx, reverseConfirmedInvoiceTx } = await import('../services/invoiceLifecycleService.ts');
const { computeInvoiceOutstandingRial, createMixedSettlementTx, reverseSettlementPaymentTx } = await import('../services/settlementService.ts');
const { changeCheckStatusTx, createCheckTx, stepBackCheckTx } = await import('../services/checkService.ts');

const NOW = '2026-06-01T08:00:00.000Z';
const DAY = '2026-06-01';
const AMOUNT = 50_000;
let seq = 0;

/** A fresh business with a customer and a supplier per test. */
function setup() {
  const n = ++seq;
  const businessId = `biz_step_${n}`;
  const actor = { userId: `usr_${n}`, businessId, name: 'مدیر', role: 'owner' as const };
  const settings = (over: object = {}) => JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, enabledModules: [], ...over });
  db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)").run(businessId, settings(), NOW);
  const party = (id: string, name: string, type: string) => {
    db.prepare("INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at) VALUES (?, ?, ?, ?, '', '', 0, ?)").run(id, businessId, name, type, NOW);
    return id;
  };
  const customer = party(`c_${n}`, 'مشتری', 'customer');
  const supplier = party(`s_${n}`, 'تأمین‌کننده', 'supplier');
  const entries = () => getWorkspaceSnapshot(businessId)!.journalEntries as JournalEntry[];
  /** What each account holds, by person where it has one. */
  const books = () => {
    const sums: Record<string, number> = {};
    for (const l of entries().flatMap((e) => e.lines)) {
      const key = l.partyId && ['1100', '2100'].includes(l.accountCode) ? `${l.accountCode}:${l.partyId === customer ? 'c' : 's'}` : l.accountCode;
      sums[key] = (sums[key] ?? 0) + l.debitRial - l.creditRial;
    }
    return Object.fromEntries(Object.entries(sums).filter(([, v]) => v !== 0).sort());
  };
  const row = (id: string) => db.prepare('SELECT * FROM checks WHERE id = ?').get(id) as Record<string, unknown>;
  const cheque = (over: object = {}) =>
    createCheckTx(db, actor, { direction: 'receivable', partyId: customer, sayadId: String(4_000_000_000_000_000 + ++seq), serialNumber: '1', bankName: 'ملت', amountRial: AMOUNT, issueDateIso: DAY, dueDateIso: '2026-06-20', ...over }).id;
  const move = (id: string, nextStatus: string, over: object = {}) =>
    changeCheckStatusTx(db, actor, { checkId: id, nextStatus, dateIso: DAY, reason: 'کسری موجودی', ...over });
  const back = (id: string, over: object = {}) =>
    stepBackCheckTx(db, actor, { checkId: id, expectedStatus: String(row(id).status), reason: 'اشتباه زده شد', ...over });
  return { businessId, actor, customer, supplier, entries, books, row, cheque, move, back, lock: (iso: string) => db.prepare('UPDATE businesses SET settings_json = ? WHERE id = ?').run(settings({ lockedUntilIso: iso }), businessId) };
}
const statusOf = (run: () => unknown) => {
  try { run(); } catch (e) { return (e as { statusCode?: number }).statusCode ?? String(e); }
  return 'ok';
};

beforeAll(() => initDatabase());

describe('FIN-21: a cheque that was given on and bounced', () => {
  it('puts both debts back: the customer owes us, and we owe the supplier', () => {
    const t = setup();
    const id = t.cheque();
    t.move(id, 'endorsed', { endorsedToPartyId: t.supplier });
    expect(t.books()).toEqual({ '1100:c': -AMOUNT, '2100:s': AMOUNT });
    t.move(id, 'bounced');
    expect(t.books()).toEqual({});
    expect(t.row(id)).toMatchObject({ status: 'bounced', endorsed_to_party_id: t.supplier, bounce_reason: 'کسری موجودی' });
    // It is an ordinary bounced cheque from here on.
    t.move(id, 'deposited');
    t.move(id, 'cleared');
    expect(t.books()).toEqual({ '1020': AMOUNT, '1100:c': -AMOUNT });
  });

  it('is not given on to the person who wrote it (FIN-22)', () => {
    const t = setup();
    const id = t.cheque();
    expect(statusOf(() => t.move(id, 'endorsed', { endorsedToPartyId: t.customer }))).toBe(400);
  });
});

describe('FIN-21: the last step of a cheque is taken back', () => {
  it('a wrong «cleared»: the bank is as before, both entries stay, and the cheque goes on', () => {
    const t = setup();
    const id = t.cheque();
    t.move(id, 'deposited');
    const before = t.books();
    t.move(id, 'cleared');
    t.back(id);
    expect(t.books()).toEqual(before);
    expect(t.row(id).status).toBe('deposited');
    const cleared = t.entries().find((e) => e.id.includes('_cleared_') && !e.isReversal)!;
    const mirror = t.entries().find((e) => e.reversesEntryId === cleared.id)!;
    expect(mirror).toMatchObject({ isReversal: true, dateIso: todayIsoDate() });
    expect(cleared.reversedByEntryId).toBe(mirror.id);
    expect(mirror.description).toContain('اشتباه زده شد');
    t.move(id, 'cleared');
    expect(t.books()).toEqual({ '1020': AMOUNT, '1100:c': -AMOUNT });
  });

  it('a wrong bounce: what follows starts from the right account', () => {
    const t = setup();
    const id = t.cheque();
    t.move(id, 'deposited');
    t.move(id, 'bounced');
    t.back(id);
    expect(t.row(id)).toMatchObject({ status: 'deposited', bounce_reason: null, bounced_date_iso: null });
    const count = t.entries().length;
    t.move(id, 'cleared');
    expect(t.entries()).toHaveLength(count + 1);
    expect(t.books()).toEqual({ '1020': AMOUNT, '1100:c': -AMOUNT });
  });

  it('a wrong endorsement, and a wrong bounce of an endorsed cheque', () => {
    const t = setup();
    const id = t.cheque();
    const before = t.books();
    t.move(id, 'endorsed', { endorsedToPartyId: t.supplier });
    const endorsed = t.books();
    t.move(id, 'bounced');
    t.back(id);
    expect(t.books()).toEqual(endorsed);
    expect(t.row(id)).toMatchObject({ status: 'endorsed', endorsed_to_party_id: t.supplier, endorsed_to_party_name: 'تأمین‌کننده' });
    t.back(id);
    expect(t.books()).toEqual(before);
    expect(t.row(id)).toMatchObject({ status: 'in_flow', endorsed_to_party_id: null });
  });

  it('goes back through every step, one at a time, to the day it was registered', () => {
    const t = setup();
    const id = t.cheque();
    const seen = [t.books()];
    for (const next of ['deposited', 'bounced', 'deposited', 'cleared']) {
      t.move(id, next);
      seen.push(t.books());
    }
    for (const [status, books] of [['deposited', seen[3]], ['bounced', seen[2]], ['deposited', seen[1]], ['in_flow', seen[0]]] as const) {
      t.back(id);
      expect([t.row(id).status, t.books()]).toEqual([status, books]);
    }
    t.back(id);
    expect([t.row(id).status, t.books()]).toEqual(['cancelled', {}]);
    expect(statusOf(() => t.back(id))).toBe(409);
  });

  it('asks why, needs the step the person saw, and respects the closed period', () => {
    const t = setup();
    const id = t.cheque();
    t.move(id, 'cleared');
    const before = t.books();
    expect(statusOf(() => t.back(id, { reason: ' ' }))).toBe(400);
    expect(statusOf(() => t.back(id, { expectedStatus: 'deposited' }))).toBe(409);
    expect(statusOf(() => t.back(id, { expectedStatus: undefined }))).toBe(400);
    t.lock(todayIsoDate());
    expect(statusOf(() => t.back(id))).not.toBe('ok');
    expect([t.row(id).status, t.books()]).toEqual(['cleared', before]);
    t.lock(addDaysIso(todayIsoDate(), -1));
    expect(statusOf(() => t.back(id))).toBe('ok');
  });
});

describe('FIN-21: a cheque registered by mistake is cancelled', () => {
  it('with the mirror of its receipt, for both kinds, and its number is free again', () => {
    const t = setup();
    for (const over of [{}, { direction: 'payable', partyId: t.supplier }]) {
      const sayadId = String(4_100_000_000_000_000 + ++seq);
      const id = t.cheque({ sayadId, ...over });
      t.back(id);
      expect([t.row(id).status, t.books()]).toEqual(['cancelled', {}]);
      expect(statusOf(() => t.cheque({ sayadId, ...over }))).toBe('ok');
      t.back((db.prepare("SELECT id FROM checks WHERE sayad_id = ? AND status = 'in_flow'").get(sayadId) as { id: string }).id);
    }
  });

  it('a cheque that came with a document is cancelled with that document', () => {
    const t = setup();
    createMixedSettlementTx(db, t.actor, { direction: 'receive', partyId: t.customer, dateIso: DAY, instruments: [{ kind: 'cheque', amountRial: AMOUNT, sayadId: '4200000000000001', serialNumber: '7', bankName: 'ملت', dueDateIso: '2026-06-20' }] });
    const { id } = db.prepare('SELECT id FROM checks WHERE business_id = ?').get(t.businessId) as { id: string };
    const before = t.books();
    expect(statusOf(() => t.back(id))).toBe(409);
    expect([t.row(id).status, t.books()]).toEqual(['in_flow', before]);
  });
});

describe('FIN-21: a cheque is given back to the person who wrote it', () => {
  const sale = (t: ReturnType<typeof setup>) =>
    createInvoiceTx(db, {
      actor: t.actor, type: 'sale', partyId: t.customer, confirmNow: true, issueDateIso: DAY, paidCheckRial: AMOUNT,
      cheque: { sayadId: String(4_300_000_000_000_000 + ++seq), serialNumber: '8', bankName: 'ملت', dueDateIso: '2026-06-20' },
      lines: [{ description: 'خدمت', qty: 1, unit: 'عدد', unitPriceRial: AMOUNT }],
    }).invoice;
  const open = (t: ReturnType<typeof setup>, id: string) => {
    const inv = getWorkspaceSnapshot(t.businessId)!.invoices.find((i: InvoiceRecord) => i.id === id)!;
    return [computeInvoiceOutstandingRial(db, t.businessId, id).outstandingRial, inv.openBalanceRial ?? inv.remainingCreditRial];
  };
  const chequeOf = (t: ReturnType<typeof setup>) => (db.prepare('SELECT id FROM checks WHERE business_id = ?').get(t.businessId) as { id: string }).id;

  for (const first of [[], ['bounced']]) {
    it(`${first.length ? 'after a bounce' : 'from our hands'}: the debt and its invoice are open, once`, () => {
      const t = setup();
      const inv = sale(t);
      const id = chequeOf(t);
      expect(open(t, inv.id)).toEqual([0, 0]);
      for (const s of first) t.move(id, s);
      t.move(id, 'returned', { reason: 'توافق شد نقد بدهد' });
      expect(t.row(id)).toMatchObject({ status: 'returned', returned_reason: 'توافق شد نقد بدهد', returned_date_iso: DAY });
      expect(t.books()['1100:c']).toBe(AMOUNT);
      expect(t.books()['1120']).toBeUndefined();
      expect(open(t, inv.id)).toEqual([AMOUNT, AMOUNT]);

      // A mistake here is taken back like any other step.
      t.back(id);
      expect(t.row(id).status).toBe(first[0] ?? 'in_flow');
      t.move(id, 'returned');
      // And the invoice can still be reversed, to nothing.
      reverseConfirmedInvoiceTx(db, { actor: t.actor, invoiceId: inv.id, reason: 'فروش انجام نشد' });
      expect(t.books()).toEqual({});
    });
  }

  it('a cheque of ours taken back from the supplier leaves us owing them', () => {
    const t = setup();
    const id = t.cheque({ direction: 'payable', partyId: t.supplier });
    expect(t.books()).toEqual({ '2100:s': AMOUNT, '2120': -AMOUNT });
    t.move(id, 'returned');
    expect(t.books()).toEqual({});
  });

  it('a settlement whose cheque was given back can be reversed', () => {
    const t = setup();
    const pay = createMixedSettlementTx(db, t.actor, { direction: 'receive', partyId: t.customer, dateIso: DAY, instruments: [{ kind: 'cheque', amountRial: AMOUNT, sayadId: '4200000000000002', serialNumber: '7', bankName: 'ملت', dueDateIso: '2026-06-20' }] });
    t.move(chequeOf(t), 'returned');
    reverseSettlementPaymentTx(db, t.actor, { paymentId: pay.id, reason: 'اشتباه ثبت شد' });
    expect(t.books()).toEqual({});
  });

  it('asks why and when', () => {
    const t = setup();
    const id = t.cheque();
    expect(statusOf(() => t.move(id, 'returned', { reason: '' }))).toBe(400);
    expect(statusOf(() => t.move(id, 'returned', { dateIso: undefined }))).toBe(400);
  });
});
