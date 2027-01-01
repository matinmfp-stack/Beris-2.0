import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner: string;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
  owner = await srv.login('u_owner');
  await srv.call(owner, 'POST', '/api/hr/employees', { fullName: 'مریم رضایی', roleTitle: 'صندوقدار', baseSalaryRial: 100_000_000 });
}, 60_000);
afterAll(() => srv?.stop());

const newList = async (periodJalali: string) =>
  (await srv.call(owner, 'POST', '/api/hr/payroll-runs', { periodJalali })).body.payrollRun.id as string;
const statusOf = (id: string) => (srv.db.prepare('SELECT status FROM payroll_runs WHERE id = ?').get(id) as { status: string }).status;
const move = (id: string, nextStatus: string, expectedStatus?: string) =>
  srv.call(owner, 'POST', `/api/hr/payroll-runs/${id}/transition`, { nextStatus, expectedStatus });
const decide = (entityId: string, decision: string) =>
  srv.call(owner, 'POST', '/api/work-center/approvals/decision', { domainKind: 'payroll_run', entityId, decision, reason: 'اصلاح شود' });
const codes = (answers: Array<{ status: number }>) => answers.map((a) => a.status).sort();

it('WRK-10: pressing approve again leaves an approved list approved, and says so', async () => {
  const id = await newList('1405/01');
  // A draft has not been sent for review yet: there is nothing to approve.
  expect((await decide(id, 'approve')).status).toBe(409);
  expect(statusOf(id)).toBe('draft');

  expect((await move(id, 'accountant_review')).status).toBe(200);
  const answers = await Promise.all([1, 2, 3, 4].map(() => decide(id, 'approve')));
  expect(codes(answers)).toEqual([200, 409, 409, 409]);
  expect(answers.find((a) => a.status === 200)?.body.statusMessage).toContain('تأیید');
  expect(answers.find((a) => a.status === 409)?.body.error).toContain('«تأییدشده»');
  expect(statusOf(id)).toBe('approved');
});

it('WRK-10: a reject after approval is refused, changes nothing and leaves no audit row', async () => {
  const id = await newList('1405/02');
  await move(id, 'accountant_review');
  await decide(id, 'approve');
  const audits = () => (srv.db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE target_id = ?").get(id) as { n: number }).n;
  const before = audits();
  for (const decision of ['reject', 'request_changes']) expect((await decide(id, decision)).status).toBe(409);
  expect([statusOf(id), audits()]).toEqual(['approved', before]);

  const other = await newList('1405/03');
  await move(other, 'accountant_review');
  // A payroll list is never thrown away; it goes back to its maker with the reason (WRK-03).
  expect([(await decide(other, 'reject')).status, statusOf(other)]).toEqual([409, 'accountant_review']);
  const returned = await decide(other, 'request_changes');
  expect([returned.status, returned.body.newStage, statusOf(other)]).toEqual([200, 'draft', 'draft']);
});

it('WRK-10: paying and posting happen once however many requests arrive together', async () => {
  const id = await newList('1405/04');
  await move(id, 'accountant_review');
  await move(id, 'approved');
  // What the person saw on the screen no longer holds.
  expect((await move(id, 'batch_paid', 'accountant_review')).status).toBe(409);
  expect(statusOf(id)).toBe('approved');

  expect(codes(await Promise.all([1, 2, 3].map(() => move(id, 'batch_paid', 'approved'))))).toEqual([200, 409, 409]);
  const posts = await Promise.all([1, 2, 3].map(() => move(id, 'posted', 'batch_paid')));
  expect(codes(posts)).toEqual([200, 409, 409]);
  expect(posts.find((a) => a.status === 409)?.body.error).toContain('«ثبت‌شده در دفتر»');
  expect(srv.db.prepare('SELECT COUNT(*) AS n FROM journal_entries WHERE reference_id = ?').get(id)).toEqual({ n: 1 });
});

it('WRK-10: the approval list offers approval only for a list that waits for it', async () => {
  const id = await newList('1405/05');
  const mine = async () =>
    ((await srv.call(owner, 'GET', '/api/work-center/approvals')).body.approvals as Array<{ entityId: string; canApprove: boolean; blockedReasonFa?: string }>).find((a) => a.entityId === id);
  expect((await mine())?.canApprove).toBe(false);
  await move(id, 'accountant_review');
  expect((await mine())?.canApprove).toBe(true);
  await move(id, 'approved');
  expect(await mine()).toMatchObject({ canApprove: false, blockedReasonFa: expect.stringContaining('پرداخت') });
});
