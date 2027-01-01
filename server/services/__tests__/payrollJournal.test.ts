import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { JournalLine } from '../../../src/engine/types.ts';
import { addMember, BIZ, DAY, makeTeamDb, NOW } from '../../__tests__/helpers/teamFixture.ts';
import type { PayrollRun } from '../../../src/engine/osContracts.ts';
import { computeBalanceSheet } from '../../../src/engine/accounting.ts';
import { HttpServiceError } from '../invoiceLifecycleService.ts';
import { runMigrations } from '../../migrations.ts';
import { createPayrollRunTx, transitionPayrollRunTx } from '../osOperationsService.ts';

function employee(db: DatabaseSync, id: string, baseSalaryRial: number, advancesRial: number) {
  db.prepare(`INSERT INTO employees (id, business_id, full_name, role_title, phone, base_salary_rial, advances_rial, hire_date_iso, status, created_at)
    VALUES (?, ?, ?, '', '', ?, ?, ?, 'active', ?)`).run(id, BIZ, id, baseSalaryRial, advancesRial, DAY, NOW);
}

function postPayroll(db: DatabaseSync): JournalLine[] {
  const owner = addMember(db, { id: 'u_owner', role: 'admin' });
  const runId = createPayrollRunTx(db, owner, { periodJalali: '1405/10' }).payrollRun.id;
  let lines: JournalLine[] = [];
  for (const nextStatus of ['accountant_review', 'approved', 'batch_paid', 'posted'] as const) {
    lines = transitionPayrollRunTx(db, owner, { runId, nextStatus }).journalEntry?.lines ?? [];
  }
  return lines;
}
const total = (lines: JournalLine[], code: string, side: 'debitRial' | 'creditRial') =>
  lines.filter((l) => l.accountCode === code).reduce((s, l) => s + l[side], 0);

describe('the payroll entry', () => {
  it('books the pay people earned as the cost, also when someone owes more than this month pays', () => {
    const db = makeTeamDb();
    employee(db, 'emp_1', 10_000_000, 0);
    // Owes 8,000,000 on a 5,000,000 salary: nothing is paid out, and only 5,000,000 can be held back.
    employee(db, 'emp_2', 5_000_000, 8_000_000);
    const lines = postPayroll(db);
    expect(total(lines, '6100', 'debitRial')).toBe(15_000_000);
    expect(total(lines, '1020', 'creditRial')).toBe(9_300_000);
    // Insurance comes first; what is left of the pay goes against the advance.
    expect(total(lines, '2100', 'creditRial')).toBe(700_000 + 350_000);
    expect(lines.reduce((s, l) => s + l.debitRial - l.creditRial, 0)).toBe(0);
    expect(lines.reduce((s, l) => s + l.creditRial, 0)).toBe(15_000_000);
  });

  it('is unchanged when every deduction fits in the pay', () => {
    const db = makeTeamDb();
    employee(db, 'emp_1', 10_000_000, 1_000_000);
    const lines = postPayroll(db);
    expect(total(lines, '6100', 'debitRial')).toBe(10_000_000);
    expect(total(lines, '1020', 'creditRial')).toBe(8_300_000);
    expect(total(lines, '2100', 'creditRial')).toBe(700_000);
    expect(lines.reduce((s, l) => s + l.creditRial, 0)).toBe(10_000_000);
  });
});

describe('a payroll period and the advances of the staff', () => {
  const STAGES = ['accountant_review', 'approved', 'batch_paid', 'posted'] as const;
  const setup = () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin' });
    const create = (periodJalali: string, adjustmentsByEmployee?: Parameters<typeof createPayrollRunTx>[2]['adjustmentsByEmployee']) =>
      createPayrollRunTx(db, owner, { periodJalali, adjustmentsByEmployee }).payrollRun;
    const advance = (run: PayrollRun, upTo: (typeof STAGES)[number]) => {
      for (const nextStatus of STAGES.slice(0, STAGES.indexOf(upTo) + 1)) transitionPayrollRunTx(db, owner, { runId: run.id, nextStatus });
    };
    const owed = (id: string) => (db.prepare('SELECT advances_rial AS a FROM employees WHERE id = ?').get(id) as { a: number }).a;
    const journals = () =>
      (db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>).flatMap((r) => JSON.parse(r.lines_json) as JournalLine[]);
    const balance = (code: string) => total(journals(), code, 'debitRial') - total(journals(), code, 'creditRial');
    return { db, create, advance, owed, balance };
  };
  const statusOf = (run: () => unknown) => {
    try { run(); } catch (e) { return (e as HttpServiceError).statusCode; }
    return 'no refusal';
  };

  it('holds an advance back once, not again every month', () => {
    const t = setup();
    employee(t.db, 'emp_1', 10_000_000, 3_000_000);
    const first = t.create('1405/09');
    expect(first.lines[0].advanceDeductionRial).toBe(3_000_000);
    t.advance(first, 'posted');
    expect(t.owed('emp_1')).toBe(0);
    expect(t.create('1405/10').lines[0].advanceDeductionRial).toBe(0);
  });

  it('posts a month in which the advance takes all of the pay', () => {
    const t = setup();
    employee(t.db, 'emp_1', 10_000_000, 12_000_000);
    t.advance(t.create('1405/09'), 'posted');
    expect(t.owed('emp_1')).toBe(12_000_000 - 9_300_000);
    expect([t.balance('6100'), t.balance('1020'), t.balance('1150')]).toEqual([10_000_000, 0, 2_700_000]);
  });

  it('carries over what one month could not cover', () => {
    const t = setup();
    employee(t.db, 'emp_1', 5_000_000, 8_000_000);
    employee(t.db, 'emp_2', 5_000_000, 0);
    t.advance(t.create('1405/09'), 'posted');
    expect(t.owed('emp_1')).toBe(8_000_000 - 4_650_000);
    expect(t.create('1405/10').lines.find((l) => l.employeeId === 'emp_1')?.advanceDeductionRial).toBe(3_350_000);
  });

  it('does not promise the same advance to two lists that are both still open', () => {
    const t = setup();
    employee(t.db, 'emp_1', 10_000_000, 3_000_000);
    t.advance(t.create('1405/09'), 'approved');
    expect(t.create('1405/10').lines[0].advanceDeductionRial).toBe(0);
    expect(statusOf(() => t.create('1405/11', { emp_1: { advanceDeductionRial: 1 } }))).toBe(400);
  });

  it('never touches the customers account; the staff account ends at what is still owed', () => {
    const t = setup();
    employee(t.db, 'emp_1', 10_000_000, 3_000_000);
    t.advance(t.create('1405/09', { emp_1: { advanceDeductionRial: 1_000_000 } }), 'posted');
    expect(t.balance('1100')).toBe(0);
    expect(t.balance('1150')).toBe(2_000_000);
    expect(t.owed('emp_1')).toBe(2_000_000);
    t.advance(t.create('1405/10'), 'posted');
    expect(t.balance('1150')).toBe(0);
  });

  it('counts what the staff owe as an asset in the balance sheet', () => {
    const line = (accountCode: JournalLine['accountCode'], debitRial: number, creditRial: number) => ({ accountCode, accountName: '', debitRial, creditRial });
    const sheet = computeBalanceSheet(
      [{ id: 'j', businessId: BIZ, dateIso: DAY, referenceType: 'manual', referenceId: 'j', description: '', lines: [line('1150', 500, 0), line('3100', 0, 500)], createdBy: 'u', createdAt: NOW }] as Parameters<typeof computeBalanceSheet>[0],
      [], DAY
    );
    expect(sheet.assets).toMatchObject({ staffReceivableRial: 500, totalAssetsRial: 500 });
    expect(sheet.balanced).toBe(true);
  });

  it('refuses a second list for a period that is already approved, however the period is written', () => {
    const t = setup();
    employee(t.db, 'emp_1', 10_000_000, 0);
    t.advance(t.create('1405/09'), 'approved');
    for (const same of ['1405/9', '۱۴۰۵/۰۹', '1405-09', ' ۱۴۰۵/۹ ']) expect(statusOf(() => t.create(same)), same).toBe(409);
  });

  it('lets somebody hired later be paid for the period, and only them', () => {
    const t = setup();
    employee(t.db, 'emp_1', 10_000_000, 0);
    t.advance(t.create('1405/09'), 'posted');
    employee(t.db, 'emp_2', 6_000_000, 0);
    expect(t.create('1405/09').lines.map((l) => l.employeeId)).toEqual(['emp_2']);
  });

  it('replaces an earlier draft of the period, and leaves one that is under review alone', () => {
    const t = setup();
    employee(t.db, 'emp_1', 10_000_000, 3_000_000);
    t.create('1405/09');
    const second = t.create('1405/09');
    expect(second.lines[0].advanceDeductionRial).toBe(3_000_000);
    expect(t.db.prepare('SELECT id FROM payroll_runs').all()).toEqual([{ id: second.id }]);
    t.advance(second, 'accountant_review');
    expect(statusOf(() => t.create('1405/09'))).toBe(409);
  });

  it('does not approve an old duplicate list of people already in an approved one', () => {
    const t = setup();
    employee(t.db, 'emp_1', 10_000_000, 0);
    const first = t.create('1405/09');
    // Lists made before this rule existed can be twins.
    t.db.prepare(`INSERT INTO payroll_runs (id, business_id, period_jalali, status, policy_disclaimer_fa, lines_json, created_by, created_at, updated_at)
      SELECT 'twin', business_id, '۱۴۰۵/۹', 'accountant_review', policy_disclaimer_fa, lines_json, created_by, created_at, updated_at FROM payroll_runs`).run();
    t.advance(first, 'approved');
    const owner = { userId: 'u_owner', businessId: BIZ, name: 'u_owner', role: 'owner' as const };
    expect(statusOf(() => transitionPayrollRunTx(t.db, owner, { runId: 'twin', nextStatus: 'approved' }))).toBe(409);
  });

  it('the migration takes off advances that posted lists already held back', () => {
    const t = setup();
    employee(t.db, 'emp_1', 10_000_000, 3_000_000);
    employee(t.db, 'emp_2', 5_000_000, 8_000_000);
    t.advance(t.create('1405/09'), 'posted');
    // As the older version left them.
    t.db.prepare("UPDATE employees SET advances_rial = CASE id WHEN 'emp_1' THEN 3000000 ELSE 8000000 END").run();
    t.db.prepare("DELETE FROM schema_migrations WHERE name = '049_recovered_staff_advances'").run();
    runMigrations(t.db);
    expect([t.owed('emp_1'), t.owed('emp_2')]).toEqual([0, 3_350_000]);
  });
});
