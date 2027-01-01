import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import { createMixedSettlementTx, reverseSettlementPaymentTx } from '../settlementService.ts';
import {
  createBankAccountTx,
  getTreasuryOverview,
  importBankStatementsTx,
  previewBankReconciliation,
  runMultiSignalReconciliationTx,
} from '../treasuryService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_test', name: 'مدیر تست', role: 'owner' as const };

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  return db;
}

function addPayment(
  db: DatabaseSync,
  id: string,
  o: { dir?: string; amount?: number; date?: string; ref?: string; party?: string; method?: string; label?: string }
) {
  db.prepare(
    `INSERT INTO settlement_payments (
      id, business_id, direction, party_id, party_name, date_iso, method,
      total_amount_rial, allocated_amount_rial, unallocated_amount_rial,
      reference_number, bank_account_label, instruments_json, journal_entry_id,
      status, reverses_payment_id, notes, created_by_user_id, created_at_iso, updated_at_iso
    ) VALUES (?, 'biz_test', ?, 'p', ?, ?, ?, ?, 0, ?, ?, ?, '[]', NULL, 'posted', NULL, '', 'u', '2026-01-01', '2026-01-01')`
  ).run(
    id,
    o.dir ?? 'receive',
    o.party ?? 'مشتری',
    o.date ?? '2026-12-10',
    o.method ?? 'bank_transfer',
    o.amount ?? 1000,
    o.amount ?? 1000,
    o.ref ?? '',
    o.label ?? ''
  );
}

const row = (o: Partial<{ txDateIso: string; direction: 'in' | 'out'; amountRial: number; referenceNumber: string }> = {}) => ({
  txDateIso: '2026-12-10',
  direction: 'in' as const,
  amountRial: 1000,
  ...o,
});

describe('the opening balance of a bank account', () => {
  it('is refused when it cannot be read or is below zero, instead of becoming zero', () => {
    const db = makeDb();
    const accounts = () => (db.prepare('SELECT COUNT(*) AS n FROM bank_accounts').get() as { n: number }).n;
    for (const bad of ['۱٬۰۰۰', 'صد', '1000', '', -1, 10.5, Number.NaN, Infinity, 2 ** 60, true, {}]) {
      expect(() => createBankAccountTx(db, actor, { label: 'ملت', openingBalanceRial: bad as number }), String(bad)).toThrow(/مانده اول‌دوره/);
    }
    expect(accounts()).toBe(0);
    expect(createBankAccountTx(db, actor, { label: 'ملت', openingBalanceRial: 5_000_000 }).openingBalanceRial).toBe(5_000_000);
    // Left out means the account starts from nothing.
    expect(createBankAccountTx(db, actor, { label: 'ملی' }).openingBalanceRial).toBe(0);
  });
});

describe('treasury import dedupe', () => {
  it('keeps two identical reference-less rows, skips only as many as already exist', () => {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    const first = importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row(), row()] });
    expect(first.importedCount).toBe(2);
    const again = importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row(), row()] });
    expect(again.importedCount).toBe(0);
    expect(again.duplicatesSkipped).toBe(2);
    const more = importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row(), row(), row()] });
    expect(more.importedCount).toBe(1);
  });

  it('still dedupes rows that carry the same reference', () => {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    const r = importBankStatementsTx(db, actor, {
      bankAccountId: acc.id,
      rows: [row({ referenceNumber: 'A1' }), row({ referenceNumber: 'a1' })],
    });
    expect(r.importedCount).toBe(1);
    expect(r.duplicatesSkipped).toBe(1);
  });
});

describe('treasury overview counts', () => {
  it('counts beyond the 150-row page', () => {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    const rows = Array.from({ length: 160 }, (_, i) => row({ amountRial: 1000 + i }));
    importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows });
    const ov = getTreasuryOverview(db, actor);
    expect(ov.statements).toHaveLength(150);
    expect(ov.unmatchedCount).toBe(160);
    expect(ov.matchedCount).toBe(0);
  });
});

describe('treasury reconciliation', () => {
  it('matches same amount/direction, prefers closest date, ties by id, one payment once', () => {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    addPayment(db, 'pay_b', { date: '2026-12-10' });
    addPayment(db, 'pay_a', { date: '2026-12-10' });
    addPayment(db, 'pay_far', { date: '2026-12-12' });
    addPayment(db, 'pay_out', { dir: 'pay', date: '2026-12-10' });
    addPayment(db, 'pay_amt', { amount: 999, date: '2026-12-10' });
    importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row(), row({ amountRial: 1000, referenceNumber: 'Z' })] });
    const res = runMultiSignalReconciliationTx(db, actor);
    expect(res.matchedCount).toBe(2);
    const used = res.matches.map((m) => m.paymentId).sort();
    expect(used).toEqual(['pay_a', 'pay_b']);
    for (const m of res.matches) expect(m.score).toBe(65);
  });

  it('does not match a cash payment to a bank statement', () => {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    addPayment(db, 'pay_cash', { method: 'cash' });
    importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row()] });
    expect(runMultiSignalReconciliationTx(db, actor).matchedCount).toBe(0);
  });

  it('does not match a payment labelled for another known account', () => {
    const db = makeDb();
    const a = createBankAccountTx(db, actor, { label: 'ملت' });
    createBankAccountTx(db, actor, { label: 'ملی' });
    addPayment(db, 'pay_meli', { label: 'ملی' });
    importBankStatementsTx(db, actor, { bankAccountId: a.id, rows: [row()] });
    expect(runMultiSignalReconciliationTx(db, actor).matchedCount).toBe(0);
  });
});

describe('reconciliation preview', () => {
  function prepared() {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    addPayment(db, 'pay_same_day', { ref: 'R-77', party: 'داروخانه نور' });
    addPayment(db, 'pay_far', { amount: 7000, date: '2026-10-01' });
    addPayment(db, 'pay_alone', { amount: 555 });
    importBankStatementsTx(db, actor, {
      bankAccountId: acc.id,
      rows: [row({ referenceNumber: 'R-77' }), row({ amountRial: 7000 }), row({ amountRial: 42 })],
    });
    return db;
  }

  it('says what would match and why the rest would not, and writes nothing', () => {
    const db = prepared();
    const dump = () => JSON.stringify([db.prepare('SELECT * FROM bank_statements').all(), db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()]);
    const before = dump();
    const preview = previewBankReconciliation(db, actor);
    expect(dump()).toBe(before);
    expect(preview.matches).toHaveLength(1);
    expect(preview.matches[0]).toMatchObject({ amountRial: 1000, score: 90, payment: { id: 'pay_same_day', partyName: 'داروخانه نور' } });
    expect(preview.matches[0].signals.join(' ')).toContain('شماره پیگیری');
    expect(preview.matchedAmountRial).toBe(1000);
    const reasons = Object.fromEntries(preview.unmatchedStatements.map((item) => [item.amountRial, item.reasonFa]));
    expect(reasons[7000]).toContain('تاریخ');
    expect(reasons[42]).toContain('مبلغ');
    expect(preview.unmatchedPayments.map((payment) => payment.id).sort()).toEqual(['pay_alone', 'pay_far']);
  });

  it('proposes exactly what the reconcile button then does', () => {
    const db = prepared();
    const preview = previewBankReconciliation(db, actor);
    const done = runMultiSignalReconciliationTx(db, actor);
    expect(done.matches.map((m) => [m.statementId, m.paymentId, m.score])).toEqual(preview.matches.map((m) => [m.statementId, m.payment.id, m.score]));
  });

  it('is refused to someone who may not reconcile', () => {
    expect(() => previewBankReconciliation(prepared(), { ...actor, userId: 'usr_x', role: 'salesperson' as const })).toThrow();
  });
});

describe('the bank line of a settlement that is taken back', () => {
  /** A receipt of 1000 matched with its bank line, and a second line that belongs to another receipt. */
  function matched() {
    const db = makeDb();
    db.prepare(
      `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
       VALUES ('p', 'biz_test', 'مشتری', 'customer', '', '', 0, '2026-01-01')`
    ).run();
    const receive = (amountRial: number) =>
      createMixedSettlementTx(db, actor, {
        direction: 'receive', partyId: 'p', dateIso: '2026-12-10', instruments: [{ kind: 'bank_transfer', amountRial }],
      }).id;
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    const [paymentId, otherId] = [receive(1000), receive(700)];
    importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row({ referenceNumber: 'R-1' }), row({ amountRial: 700 })] });
    expect(runMultiSignalReconciliationTx(db, actor).matchedCount).toBe(2);
    const line = (amountRial: number) => getTreasuryOverview(db, actor).statements.find((s) => s.amountRial === amountRial)!;
    return { db, receive, paymentId, otherId, line };
  }

  it('is free again with a trace, and can be matched with the receipt entered in its place', () => {
    const { db, receive, paymentId, otherId, line } = matched();
    reverseSettlementPaymentTx(db, actor, { paymentId, reason: 'اشتباه در طرف‌حساب' });
    expect(line(1000)).toMatchObject({ status: 'unmatched', matchedPaymentId: null, matchScore: 0, matchExplanation: [] });
    expect(line(700)).toMatchObject({ status: 'matched', matchedPaymentId: otherId });
    expect(db.prepare("SELECT target_id, before_json FROM audit_logs WHERE action = 'لغو تطبیق صورت‌حساب بانکی'").all()).toMatchObject([
      { target_id: line(1000).id, before_json: JSON.stringify({ status: 'matched', matchedPaymentId: paymentId }) },
    ]);
    const again = receive(1000);
    expect(runMultiSignalReconciliationTx(db, actor).matches).toMatchObject([{ statementId: line(1000).id, paymentId: again }]);
  });

  it('stays matched when the reversal is refused', () => {
    const { db, paymentId, line } = matched();
    db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
      VALUES ('biz_test', 'تست', 'general', 'مدیر', '{"lockedUntilIso":"2999-12-31"}', 1, '2026-01-01')`).run();
    expect(() => reverseSettlementPaymentTx(db, actor, { paymentId, reason: 'اشتباه در طرف‌حساب' })).toThrow(/قفل/);
    expect(line(1000)).toMatchObject({ status: 'matched', matchedPaymentId: paymentId });
  });

  it('that an older version left matched is freed once by the update', () => {
    const { db, paymentId, otherId, line } = matched();
    db.prepare("UPDATE settlement_payments SET status = 'reversed' WHERE id = ?").run(paymentId);
    db.prepare("DELETE FROM schema_migrations WHERE name = '060_free_bank_lines_of_reversed_settlements'").run();
    expect(runMigrations(db)).toEqual(['060_free_bank_lines_of_reversed_settlements']);
    expect(line(1000)).toMatchObject({ status: 'unmatched', matchedPaymentId: null });
    expect(line(700)).toMatchObject({ status: 'matched', matchedPaymentId: otherId });
    expect(db.prepare("SELECT target_id FROM audit_logs WHERE action = 'لغو تطبیق صورت‌حساب بانکی'").all()).toEqual([{ target_id: line(1000).id }]);
  });
});
