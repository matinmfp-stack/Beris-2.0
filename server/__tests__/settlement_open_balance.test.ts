import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { computeCashFlowForecast, computeLiquiditySummary } from '../../src/engine/accounting.ts';
import type { InvoiceRecord } from '../../src/engine/types.ts';

// server/db.ts opens <cwd>/data/business.db at import time: import it from a throw-away folder.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-open-balance-'));
const prev = process.cwd();
process.chdir(dir);
const { db, getWorkspaceSnapshot, initDatabase } = await import('../db.ts').finally(() => process.chdir(prev));
const { runMigrations } = await import('../migrations.ts');
const { createInvoiceTx } = await import('../services/invoiceLifecycleService.ts');
const { computeInvoiceOutstandingRial, createMixedSettlementTx, getSettlementOverview, recordPartySettlementTx, reverseSettlementPaymentTx } =
  await import('../services/settlementService.ts');

const { changeCheckStatusTx } = await import('../services/checkService.ts');

const NOW = '2026-06-01T08:00:00.000Z';
const DAY = '2026-06-01';
let seq = 0;

/** A fresh business per test, so the figures of one never reach another. */
function setup() {
  const businessId = `biz_open_${++seq}`;
  const actor = { userId: `usr_${seq}`, businessId, name: 'مدیر', role: 'owner' as const };
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, enabledModules: [] }), NOW);
  const partyId = `pty_open_${seq}`;
  db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
    VALUES (?, ?, 'مشتری', 'customer', '', '', 0, ?)`).run(partyId, businessId, NOW);
  const sell = (amountRial: number, issueDateIso = DAY) =>
    createInvoiceTx(db, {
      actor, type: 'sale', partyId, confirmNow: true, issueDateIso,
      lines: [{ description: 'خدمت', qty: 1, unit: 'عدد', unitPriceRial: amountRial }],
    }).invoice;
  const figures = () => {
    const snap = getWorkspaceSnapshot(businessId)!;
    return {
      due7: computeLiquiditySummary(snap.journalEntries, snap.invoices, snap.checks, DAY).receivablesDue7DaysRial,
      forecast: computeCashFlowForecast(snap.journalEntries, snap.invoices, snap.checks, [], DAY, 30).endingProjectedRial,
      open: snap.invoices.map((i: InvoiceRecord) => i.openBalanceRial ?? i.remainingCreditRial),
    };
  };
  const outstanding = (id: string) => computeInvoiceOutstandingRial(db, businessId, id).outstandingRial;
  return { businessId, actor, partyId, sell, figures, outstanding };
}

beforeAll(() => initDatabase());

describe('settled invoices are no longer expected money', () => {
  it('an allocated settlement lowers receivables and is not counted twice in the forecast', () => {
    const t = setup();
    const inv = t.sell(10_000);
    const pay = createMixedSettlementTx(db, t.actor, {
      direction: 'receive', partyId: t.partyId, dateIso: DAY,
      instruments: [{ kind: 'cash', amountRial: 10_000 }], allocations: [{ invoiceId: inv.id, amountRial: 10_000 }],
    });
    expect(t.figures()).toEqual({ due7: 0, forecast: 10_000, open: [0] });
    reverseSettlementPaymentTx(db, t.actor, { paymentId: pay.id, reason: 'اشتباه ثبت شد' });
    expect(t.figures().open).toEqual([10_000]);
  });

  it('the simple receipt form settles the oldest open invoices and can be reversed', () => {
    const t = setup();
    const older = t.sell(6_000, '2026-05-01');
    const newer = t.sell(4_000);
    const res = recordPartySettlementTx(db, t.actor, { partyId: t.partyId, direction: 'receive', channel: 'bank', amountRial: 7_000, dateIso: DAY });
    expect([t.outstanding(older.id), t.outstanding(newer.id)]).toEqual([0, 3_000]);
    expect(t.figures().due7).toBe(3_000);
    reverseSettlementPaymentTx(db, t.actor, { paymentId: res.id, reason: 'اشتباه ثبت شد' });
    expect([t.outstanding(older.id), t.outstanding(newer.id)]).toEqual([6_000, 4_000]);
  });

  it('keeps what is left over as credit of the party', () => {
    const t = setup();
    t.sell(5_000);
    const res = recordPartySettlementTx(db, t.actor, { partyId: t.partyId, direction: 'receive', channel: 'cash', amountRial: 8_000, dateIso: DAY });
    expect(res).toMatchObject({ allocatedAmountRial: 5_000, unallocatedAmountRial: 3_000 });
  });

  it('gives receipts recorded by an older version a settlement row, once, without touching the ledger', () => {
    const t = setup();
    const inv = t.sell(5_000);
    const later = t.sell(9_000, '2026-06-20');
    const insert = db.prepare(`INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id)
      VALUES (?, ?, ?, 'invoice', ?, 'دریافت وجه از مشتری', ?, 'u', ?, ?, ?)`);
    const lines = JSON.stringify([
      { accountCode: '1020', accountName: 'بانک', debitRial: 7_000, creditRial: 0 },
      { accountCode: '1100', accountName: 'دریافتنی', partyId: t.partyId, debitRial: 0, creditRial: 7_000 },
    ]);
    const live = `jrn_stl_stl_${seq}_a`;
    const undone = `jrn_stl_stl_${seq}_b`;
    insert.run(live, t.businessId, DAY, `stl_${seq}_a`, lines, NOW, 0, null);
    insert.run(undone, t.businessId, DAY, `stl_${seq}_b`, lines, NOW, 0, null);
    insert.run(`rev_${undone}`, t.businessId, DAY, undone, '[]', NOW, 1, undone);
    const journals = () => JSON.stringify(db.prepare('SELECT * FROM journal_entries WHERE business_id = ? ORDER BY id').all(t.businessId));
    const before = journals();

    for (let i = 0; i < 2; i++) {
      db.prepare("DELETE FROM schema_migrations WHERE name = '030_register_simple_settlements'").run();
      runMigrations(db);
    }
    const payments = db.prepare('SELECT * FROM settlement_payments WHERE business_id = ?').all(t.businessId);
    expect(payments).toMatchObject([{ journal_entry_id: live, total_amount_rial: 7_000, allocated_amount_rial: 5_000, unallocated_amount_rial: 2_000 }]);
    // An invoice issued after the money came in is left alone.
    expect([t.outstanding(inv.id), t.outstanding(later.id)]).toEqual([0, 9_000]);
    expect(journals()).toBe(before);
  });

  describe('a return that names its sale', () => {
    const giveBack = (t: ReturnType<typeof setup>, saleId: string, amountRial: number) =>
      createInvoiceTx(db, {
        actor: t.actor, type: 'sale_return', partyId: t.partyId, confirmNow: true, issueDateIso: DAY, originalInvoiceId: saleId,
        lines: [{ description: 'خدمت', qty: 1, unit: 'عدد', unitPriceRial: amountRial }],
      }).invoice;
    const openInSnapshot = (t: ReturnType<typeof setup>, id: string) => {
      const inv = getWorkspaceSnapshot(t.businessId)!.invoices.find((i: InvoiceRecord) => i.id === id)!;
      return inv.openBalanceRial ?? inv.remainingCreditRial;
    };
    const openList = (t: ReturnType<typeof setup>) =>
      getSettlementOverview(db, t.actor).openInvoices.map((i) => [i.invoiceId, i.outstandingRial]);

    it('lowers what the sale still owes, and is itself owed to nobody', () => {
      const t = setup();
      const sale = t.sell(10_000);
      const ret = giveBack(t, sale.id, 4_000);
      expect([t.outstanding(sale.id), t.outstanding(ret.id)]).toEqual([6_000, 0]);
      expect([openInSnapshot(t, sale.id), openInSnapshot(t, ret.id)]).toEqual([6_000, 0]);
      expect(t.figures().due7).toBe(6_000);
      expect(openList(t)).toEqual([[sale.id, 6_000]]);

      // The customer pays the rest: nothing is left open and nothing is left over.
      const res = recordPartySettlementTx(db, t.actor, { partyId: t.partyId, direction: 'receive', channel: 'bank', amountRial: 6_000, dateIso: DAY });
      expect(res).toMatchObject({ allocatedAmountRial: 6_000, unallocatedAmountRial: 0 });
      expect([t.outstanding(sale.id), t.outstanding(ret.id)]).toEqual([0, 0]);
      expect(openList(t)).toEqual([]);
    });

    it('is owed back to the customer when the sale was already paid', () => {
      const t = setup();
      const sale = t.sell(10_000);
      recordPartySettlementTx(db, t.actor, { partyId: t.partyId, direction: 'receive', channel: 'bank', amountRial: 10_000, dateIso: DAY });
      const ret = giveBack(t, sale.id, 4_000);
      expect([t.outstanding(sale.id), t.outstanding(ret.id)]).toEqual([0, 4_000]);
      const refund = recordPartySettlementTx(db, t.actor, { partyId: t.partyId, direction: 'pay', channel: 'bank', amountRial: 4_000, dateIso: DAY });
      expect(refund).toMatchObject({ allocatedAmountRial: 4_000 });
      expect([t.outstanding(sale.id), t.outstanding(ret.id)]).toEqual([0, 0]);
    });

    it('covers the unpaid part of the sale first and leaves the rest owed to the customer', () => {
      const t = setup();
      const sale = t.sell(10_000);
      recordPartySettlementTx(db, t.actor, { partyId: t.partyId, direction: 'receive', channel: 'bank', amountRial: 8_000, dateIso: DAY });
      const first = giveBack(t, sale.id, 1_500);
      const second = giveBack(t, sale.id, 2_500);
      // Which of the two returns covers the sale depends on which was confirmed first; the three places agree on it.
      const owedBack = [t.outstanding(first.id), t.outstanding(second.id)];
      expect(t.outstanding(sale.id)).toBe(0);
      expect(owedBack[0] + owedBack[1]).toBe(2_000);
      expect([openInSnapshot(t, sale.id), openInSnapshot(t, first.id), openInSnapshot(t, second.id)]).toEqual([0, ...owedBack]);
      expect(openList(t).reduce((s, [, rial]) => s + Number(rial), 0)).toBe(2_000);
      expect(openList(t).every(([id, rial]) => rial === t.outstanding(String(id)))).toBe(true);
    });

    it('leaves another sale of the same customer as it was', () => {
      const t = setup();
      const sale = t.sell(10_000);
      const other = t.sell(3_000);
      giveBack(t, sale.id, 4_000);
      expect(t.outstanding(other.id)).toBe(3_000);
    });
  });
});

describe('a bounced cheque opens the invoice it was given for again', () => {
  const cheque = { sayadId: '1234567890123456', serialNumber: '778', bankName: 'ملت', dueDateIso: '2026-06-20' };
  const view = (t: ReturnType<typeof setup>, id: string) => {
    const inv = getWorkspaceSnapshot(t.businessId)!.invoices.find((i: InvoiceRecord) => i.id === id)!;
    return {
      outstanding: t.outstanding(id),
      snapshot: inv.openBalanceRial ?? inv.remainingCreditRial,
      listed: getSettlementOverview(db, t.actor).openInvoices.find((i) => i.invoiceId === id)?.outstandingRial ?? 0,
    };
  };
  const all = (rial: number) => ({ outstanding: rial, snapshot: rial, listed: rial });
  const move = (t: ReturnType<typeof setup>, nextStatus: string, serial = cheque.serialNumber) => {
    const { id } = db.prepare('SELECT id FROM checks WHERE business_id = ? AND serial_number = ?').get(t.businessId, serial) as { id: string };
    changeCheckStatusTx(db, t.actor, { checkId: id, nextStatus, dateIso: DAY, reason: 'کسری موجودی' } as Parameters<typeof changeCheckStatusTx>[2]);
  };
  const receivable = (t: ReturnType<typeof setup>) =>
    getWorkspaceSnapshot(t.businessId)!.journalEntries.flatMap((j) => j.lines).filter((l) => l.accountCode === '1100').reduce((s, l) => s + l.debitRial - l.creditRial, 0);

  it('when the cheque was given with the invoice itself', () => {
    const t = setup();
    const inv = createInvoiceTx(db, {
      actor: t.actor, type: 'sale', partyId: t.partyId, confirmNow: true, issueDateIso: DAY, paidCashRial: 3_000, paidCheckRial: 7_000, cheque,
      lines: [{ description: 'خدمت', qty: 1, unit: 'عدد', unitPriceRial: 10_000 }],
    }).invoice;
    expect(view(t, inv.id)).toEqual(all(0));
    move(t, 'bounced');
    expect(view(t, inv.id)).toEqual(all(7_000));
    expect(receivable(t)).toBe(7_000);

    // The customer pays it another way; the invoice is settled and nothing is left over.
    const res = recordPartySettlementTx(db, t.actor, { partyId: t.partyId, direction: 'receive', channel: 'cash', amountRial: 7_000, dateIso: DAY });
    expect(res).toMatchObject({ allocatedAmountRial: 7_000, unallocatedAmountRial: 0 });
    expect(view(t, inv.id)).toEqual(all(0));
  });

  it('when the cheque came in a settlement, and closes again once the cheque is presented again', () => {
    const t = setup();
    const inv = t.sell(10_000);
    createMixedSettlementTx(db, t.actor, {
      direction: 'receive', partyId: t.partyId, dateIso: DAY,
      instruments: [{ kind: 'cheque', amountRial: 10_000, ...cheque }], allocations: [{ invoiceId: inv.id, amountRial: 10_000 }],
    });
    move(t, 'bounced');
    expect(view(t, inv.id)).toEqual(all(10_000));
    move(t, 'deposited');
    expect(view(t, inv.id)).toEqual(all(0));
  });

  it('only for the part the rest of the payment does not cover, the last invoice first', () => {
    const t = setup();
    const older = t.sell(6_000, '2026-05-01');
    const newer = t.sell(4_000);
    // 5,000 cash and a cheque of 7,000 for invoices of 10,000: 2,000 of it was left over.
    createMixedSettlementTx(db, t.actor, {
      direction: 'receive', partyId: t.partyId, dateIso: DAY,
      instruments: [{ kind: 'cash', amountRial: 5_000 }, { kind: 'cheque', amountRial: 7_000, ...cheque }],
      allocations: [{ invoiceId: older.id, amountRial: 6_000 }, { invoiceId: newer.id, amountRial: 4_000 }],
    });
    move(t, 'bounced');
    expect([view(t, older.id), view(t, newer.id)]).toEqual([all(1_000), all(4_000)]);
    expect(receivable(t)).toBe(5_000);
  });

  it('and a reversed settlement is not counted twice', () => {
    const t = setup();
    const inv = t.sell(10_000);
    const pay = createMixedSettlementTx(db, t.actor, {
      direction: 'receive', partyId: t.partyId, dateIso: DAY,
      instruments: [{ kind: 'cheque', amountRial: 10_000, ...cheque }], allocations: [{ invoiceId: inv.id, amountRial: 10_000 }],
    });
    move(t, 'bounced');
    reverseSettlementPaymentTx(db, t.actor, { paymentId: pay.id, reason: 'چک برگشت خورد' });
    expect(view(t, inv.id)).toEqual(all(10_000));
    expect(receivable(t)).toBe(10_000);
  });

  it('on the buying side too: our own bounced cheque leaves the purchase unpaid', () => {
    const t = setup();
    const inv = createInvoiceTx(db, {
      actor: t.actor, type: 'purchase', partyId: t.partyId, confirmNow: true, issueDateIso: DAY, paidCheckRial: 8_000, cheque,
      lines: [{ description: 'خدمت', qty: 1, unit: 'عدد', unitPriceRial: 8_000 }],
    }).invoice;
    move(t, 'bounced');
    expect(view(t, inv.id)).toEqual(all(8_000));
  });
});
