import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { todayIsoDate } from '../../../src/engine/jalali.ts';
import type { InvoiceType, JournalLine } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { changeCheckStatusTx, createCheckTx } from '../checkService.ts';
import { createInvoiceTx } from '../invoiceLifecycleService.ts';
import {
  computeInvoiceOutstandingRial,
  createMixedSettlementTx,
  recordPartySettlementTx,
  reverseSettlementPaymentTx,
} from '../settlementService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_rf', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';
const cheque = { sayadId: '1234567890123456', serialNumber: '778', bankName: 'ملت', dueDateIso: '2027-01-20' };

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0 }), NOW);
  for (const id of ['pty', 'pty2']) {
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, 'طرف', 'both', '', '', 0, ?)`).run(id, actor.businessId, NOW);
  }
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 500, 100, 100, 0, 0)`).run(actor.businessId);
  return db;
}

const post = (db: DatabaseSync, type: InvoiceType, totalRial: number, over: Partial<Parameters<typeof createInvoiceTx>[1]> = {}) =>
  createInvoiceTx(db, {
    actor, type, partyId: 'pty', confirmNow: true,
    lines: [{ productId: 'prd', description: 'کالا', qty: 1, unit: 'عدد', unitPriceRial: totalRial }],
    ...over,
  }).invoice;
/** What the party owes on 1100 and on 2100 (negative: owed to the party). */
const account = (db: DatabaseSync, partyId = 'pty') => {
  const lines = (db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>)
    .flatMap((r) => JSON.parse(r.lines_json) as JournalLine[])
    .filter((l) => l.partyId === partyId);
  const net = (code: string) => lines.filter((l) => l.accountCode === code).reduce((s, l) => s + l.debitRial - l.creditRial, 0);
  return [net('1100'), net('2100')];
};
const settle = (
  db: DatabaseSync,
  direction: 'receive' | 'pay',
  amountRial: number,
  allocations: Array<{ invoiceId: string; amountRial: number }> = [],
  byCheque = false
) =>
  createMixedSettlementTx(db, actor, {
    direction, partyId: 'pty', allocations,
    instruments: [byCheque ? { kind: 'cheque', amountRial, ...cheque } : { kind: 'cash', amountRial }],
  });
const paidSaleWithReturn = (db: DatabaseSync, totalRial = 1000) => {
  const sale = post(db, 'sale', totalRial, { paidCashRial: totalRial });
  return post(db, 'sale_return', totalRial, { originalInvoiceId: sale.id });
};

describe('money given back settles the account that owes it', () => {
  it('a refund of a sale return closes the credit of the customer', () => {
    const db = makeDb();
    const back = paidSaleWithReturn(db);
    expect(account(db)).toEqual([-1000, 0]);
    const refund = settle(db, 'pay', 1000, [{ invoiceId: back.id, amountRial: 1000 }]);
    expect(account(db)).toEqual([0, 0]);
    reverseSettlementPaymentTx(db, actor, { paymentId: refund.id, reason: 'اشتباه در مبلغ' });
    expect(account(db)).toEqual([-1000, 0]);
    // The short receipt/payment form finds the return by itself.
    recordPartySettlementTx(db, actor, { partyId: 'pty', direction: 'pay', channel: 'bank', amountRial: 1000 });
    expect(account(db)).toEqual([0, 0]);
  });

  it('money a supplier gives back for a purchase return closes what the supplier owed', () => {
    const db = makeDb();
    post(db, 'purchase', 1000, { paidCashRial: 1000 });
    const back = post(db, 'purchase_return', 1000);
    expect(account(db)).toEqual([0, 1000]);
    settle(db, 'receive', 1000, [{ invoiceId: back.id, amountRial: 1000 }]);
    expect(account(db)).toEqual([0, 0]);
  });

  it('one payment for a purchase and a sale return is split between the two accounts', () => {
    const db = makeDb();
    const back = paidSaleWithReturn(db, 400);
    const purchase = post(db, 'purchase', 600);
    settle(db, 'pay', 1000, [{ invoiceId: back.id, amountRial: 400 }, { invoiceId: purchase.id, amountRial: 600 }]);
    expect(account(db)).toEqual([0, 0]);
  });

  it('money with no invoice closes an open credit first and is an advance only beyond it', () => {
    const db = makeDb();
    settle(db, 'receive', 700);
    expect(account(db)).toEqual([-700, 0]);
    settle(db, 'pay', 1000);
    expect(account(db)).toEqual([0, 300]);
    settle(db, 'receive', 500);
    expect(account(db)).toEqual([-200, 0]);
    // Another party's balance has no say in it.
    createMixedSettlementTx(db, actor, { direction: 'pay', partyId: 'pty2', instruments: [{ kind: 'cash', amountRial: 50 }] });
    expect(account(db)).toEqual([-200, 0]);
    expect(account(db, 'pty2')).toEqual([0, 50]);
  });

  it('what is owed on a purchase is paid before an older credit of the same party', () => {
    const db = makeDb();
    settle(db, 'receive', 700);
    post(db, 'purchase', 600);
    settle(db, 'pay', 600);
    expect(account(db)).toEqual([-700, 0]);
  });
});

describe('a refund by cheque', () => {
  it('that bounces owes the customer again on the same account, and can be paid again', () => {
    const db = makeDb();
    const back = paidSaleWithReturn(db);
    settle(db, 'pay', 1000, [{ invoiceId: back.id, amountRial: 1000 }], true);
    expect(account(db)).toEqual([0, 0]);
    const { id } = db.prepare('SELECT id FROM checks').get() as { id: string };
    changeCheckStatusTx(db, actor, { checkId: id, nextStatus: 'bounced', reason: 'کسری موجودی', dateIso: todayIsoDate() });
    expect(account(db)).toEqual([-1000, 0]);
    expect(computeInvoiceOutstandingRial(db, actor.businessId, back.id).outstandingRial).toBe(1000);
    changeCheckStatusTx(db, actor, { checkId: id, nextStatus: 'deposited' });
    expect(account(db)).toEqual([0, 0]);
    changeCheckStatusTx(db, actor, { checkId: id, nextStatus: 'bounced', reason: 'کسری موجودی', dateIso: todayIsoDate() });
    settle(db, 'pay', 1000, [{ invoiceId: back.id, amountRial: 1000 }]);
    expect(account(db)).toEqual([0, 0]);
  });

  it('of a payment for two accounts bounces on the accounts it paid', () => {
    const db = makeDb();
    const back = paidSaleWithReturn(db, 400);
    const purchase = post(db, 'purchase', 600);
    const payment = createMixedSettlementTx(db, actor, {
      direction: 'pay', partyId: 'pty',
      allocations: [{ invoiceId: back.id, amountRial: 400 }, { invoiceId: purchase.id, amountRial: 600 }],
      instruments: [{ kind: 'cash', amountRial: 500 }, { kind: 'cheque', amountRial: 500, ...cheque }],
    });
    const { id } = db.prepare('SELECT id FROM checks').get() as { id: string };
    changeCheckStatusTx(db, actor, { checkId: id, nextStatus: 'bounced', reason: 'کسری موجودی', dateIso: todayIsoDate() });
    // The same invoices are open again in the list of documents and in the ledger.
    const open = (invoiceId: string) => computeInvoiceOutstandingRial(db, actor.businessId, invoiceId).outstandingRial;
    expect([open(back.id), open(purchase.id)]).toEqual([0, 500]);
    expect(account(db)).toEqual([0, -500]);
    reverseSettlementPaymentTx(db, actor, { paymentId: payment.id, reason: 'چک برگشت خورد' });
    expect(account(db)).toEqual([-400, -600]);
  });

  it('recorded on its own closes the credit of the customer too', () => {
    const db = makeDb();
    paidSaleWithReturn(db);
    const check = createCheckTx(db, actor, { direction: 'payable', partyId: 'pty', amountRial: 1000, issueDateIso: '2026-12-22', ...cheque });
    expect(account(db)).toEqual([0, 0]);
    changeCheckStatusTx(db, actor, { checkId: check.id, nextStatus: 'bounced', reason: 'کسری موجودی', dateIso: todayIsoDate() });
    expect(account(db)).toEqual([-1000, 0]);
    changeCheckStatusTx(db, actor, { checkId: check.id, nextStatus: 'cleared' });
    expect(account(db)).toEqual([0, 0]);
  });
});
