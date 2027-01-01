import { afterAll, beforeAll, expect, it } from 'vitest';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { JournalLine } from '../../src/engine/types.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner: string;
let hr: string;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }, { id: 'u_hr', role: 'hr' }]);
  owner = await srv.login('u_owner');
  hr = await srv.login('u_hr');
}, 60_000);
afterAll(() => srv?.stop());

const today = todayIsoDate();
const post = (url: string, body: unknown, token = owner) => srv.call(token, 'POST', url, body);
const hire = async (fullName: string, advancesRial: number) =>
  (await post('/api/hr/employees', { fullName, roleTitle: 'انباردار', baseSalaryRial: 100_000_000, advancesRial, hireDateIso: '2026-01-01' })).body.employee.id as string;
const STAGES = ['draft', 'accountant_review', 'approved', 'batch_paid', 'posted'];
/** A list of the month, moved on to the stage. */
const list = async (periodJalali: string, stage: string, adjustmentsByEmployee?: object) => {
  const made = await post('/api/hr/payroll-runs', { periodJalali, adjustmentsByEmployee });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const id = made.body.payrollRun.id as string;
  for (const nextStatus of STAGES.slice(1, STAGES.indexOf(stage) + 1)) {
    expect((await post(`/api/hr/payroll-runs/${id}/transition`, { nextStatus })).status).toBe(200);
  }
  return id;
};
const takeBack = (id: string, expectedStatus: string, reason: unknown = 'حقوق یک نفر اشتباه بود', token = owner) =>
  post(`/api/hr/payroll-runs/${id}/reverse`, { expectedStatus, reason }, token);
const statusOf = (id: string) => (srv.db.prepare('SELECT status FROM payroll_runs WHERE id = ?').get(id) as { status: string }).status;
const advanceOf = (id: string) => (srv.db.prepare('SELECT advances_rial AS n FROM employees WHERE id = ?').get(id) as { n: number }).n;
const entries = () => (srv.db.prepare('SELECT COUNT(*) AS n FROM journal_entries').get() as { n: number }).n;
const balances = () => {
  const sum: Record<string, number> = {};
  for (const { lines_json } of srv.db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>) {
    for (const l of JSON.parse(lines_json) as JournalLine[]) sum[l.accountCode] = (sum[l.accountCode] ?? 0) + l.debitRial - l.creditRial;
  }
  return Object.fromEntries(Object.entries(sum).filter(([, n]) => n !== 0));
};

let maryam: string;
let reza: string;

it('MEM-05f: a posted list is taken back with a mirror entry, the advances come back and the month is free again', async () => {
  maryam = await hire('مریم رضایی', 30_000_000);
  // Owes more than a month pays: only a part of it is recovered.
  reza = await hire('رضا کریمی', 250_000_000);
  const id = await list('1405/01', 'posted');
  expect(advanceOf(maryam)).toBe(0);
  expect(advanceOf(reza)).toBeGreaterThan(150_000_000);

  const done = await takeBack(id, 'posted');
  expect([done.status, statusOf(id)]).toEqual([200, 'reversed']);
  expect([advanceOf(maryam), advanceOf(reza)]).toEqual([30_000_000, 250_000_000]);
  // What people owed stays on the books; nothing else of the list does.
  expect(balances()).toEqual({ 1150: 280_000_000, 3100: -280_000_000 });
  expect(srv.db.prepare('SELECT date_iso, is_reversal, reference_type FROM journal_entries WHERE id = ?').get(done.body.reversalEntryId)).toEqual({ date_iso: today, is_reversal: 1, reference_type: 'reversal' });
  const shown = (await srv.call(owner, 'GET', '/api/workspace')).body.payrollRuns.find((r: { id: string }) => r.id === id);
  expect(shown).toMatchObject({ status: 'reversed', reversalReason: 'حقوق یک نفر اشتباه بود' });

  const corrected = await list('1405/01', 'posted', { [maryam]: { advanceDeductionRial: 10_000_000 } });
  expect(statusOf(corrected)).toBe('posted');
  expect(advanceOf(maryam)).toBe(20_000_000);
  expect(balances()[1150]).toBe(advanceOf(maryam) + advanceOf(reza));
  // The month is taken again, by the corrected list.
  expect((await post('/api/hr/payroll-runs', { periodJalali: '1405/01' })).status).toBe(409);
});

it('MEM-05f: a list that is approved or paid but not on the books yet is taken back without an entry', async () => {
  for (const [period, stage] of [['1405/02', 'approved'], ['1405/03', 'batch_paid']] as const) {
    const before = [advanceOf(maryam), advanceOf(reza), entries(), balances()];
    const id = await list(period, stage);
    expect((await takeBack(id, stage)).status).toBe(200);
    expect([advanceOf(maryam), advanceOf(reza), entries(), balances()]).toEqual(before);
    // Its advances are no longer promised to it: the corrected list can hold them back.
    const again = await post('/api/hr/payroll-runs', { periodJalali: period });
    expect(again.status).toBe(201);
    expect(again.body.payrollRun.lines.find((l: { employeeId: string }) => l.employeeId === maryam).advanceDeductionRial).toBe(20_000_000);
    srv.db.prepare('DELETE FROM payroll_runs WHERE id = ?').run(again.body.payrollRun.id);
  }
});

it('MEM-05f: it happens once, with a reason, by who may approve, from the stage that was seen', async () => {
  const id = await list('1405/04', 'posted');
  const before = [advanceOf(maryam), entries()];
  expect((await takeBack(id, 'posted', 'x')).status).toBe(400);
  expect((await takeBack(id, 'posted', undefined, hr)).status).toBe(403);
  expect((await post(`/api/hr/payroll-runs/${id}/reverse`, { reason: 'اشتباه بود' })).status).toBe(400);
  expect((await takeBack(id, 'batch_paid')).status).toBe(409);
  expect((await takeBack('pr_nobody', 'posted')).status).toBe(404);
  // The ordinary step cannot do it: it would leave the entry and the advances behind.
  expect((await post(`/api/hr/payroll-runs/${id}/transition`, { nextStatus: 'reversed' })).status).toBe(409);
  expect([statusOf(id), advanceOf(maryam), entries()]).toEqual(['posted', ...before]);

  const send = (key: string) =>
    fetch(`${srv.base}/api/hr/payroll-runs/${id}/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner}`, 'Idempotency-Key': key },
      body: JSON.stringify({ expectedStatus: 'posted', reason: 'اشتباه بود' }),
    }).then((r) => r.status);
  expect((await Promise.all([send('pr_a'), send('pr_a'), send('pr_b')])).sort()).toEqual([200, 200, 409]);
  expect(entries()).toBe((before[1] as number) + 1);
  expect((await takeBack(id, 'reversed')).status).toBe(409);

  const draft = await list('1405/05', 'accountant_review');
  expect((await takeBack(draft, 'accountant_review')).status).toBe(409);
  srv.db.prepare('DELETE FROM payroll_runs WHERE id = ?').run(draft);
});

it('MEM-05f: a closed period stays closed', async () => {
  const id = await list('1405/06', 'posted');
  const { settings_json } = srv.db.prepare('SELECT settings_json FROM businesses').get() as { settings_json: string };
  const settings = (json: string) => srv.db.prepare('UPDATE businesses SET settings_json = ?').run(json);
  settings(JSON.stringify({ ...JSON.parse(settings_json), lockedUntilIso: today }));
  const res = await takeBack(id, 'posted');
  settings(settings_json);
  expect([res.status >= 400, statusOf(id)]).toEqual([true, 'posted']);
});

it('MEM-05f: when an older version did not keep how much of an advance was recovered, it does not guess', async () => {
  const saeed = await hire('سعید احمدی', 20_000_000);
  const id = await list('1405/07', 'batch_paid');
  // Less is owed by now than the list holds back, so less is recovered than its line says.
  srv.db.prepare('UPDATE employees SET advances_rial = 5000000 WHERE id = ?').run(saeed);
  expect((await post(`/api/hr/payroll-runs/${id}/transition`, { nextStatus: 'posted' })).status).toBe(200);
  const kept = (srv.db.prepare('SELECT lines_json FROM payroll_runs WHERE id = ?').get(id) as { lines_json: string }).lines_json;
  const old = JSON.stringify((JSON.parse(kept) as Array<Record<string, unknown>>).map(({ advanceRecoveredRial: _gone, ...l }) => l));
  srv.db.prepare('UPDATE payroll_runs SET lines_json = ? WHERE id = ?').run(old, id);
  expect((await takeBack(id, 'posted')).status).toBe(409);

  srv.db.prepare('UPDATE payroll_runs SET lines_json = ? WHERE id = ?').run(kept, id);
  expect((await takeBack(id, 'posted')).status).toBe(200);
  expect(advanceOf(saeed)).toBe(5_000_000);
});
