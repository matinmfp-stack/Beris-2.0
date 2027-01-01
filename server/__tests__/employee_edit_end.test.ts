import { afterAll, beforeAll, expect, it } from 'vitest';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { EmployeeRecord } from '../../src/engine/types.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner: string;
const today = todayIsoDate();
const day = (back: number) => new Date(Date.parse(today) - back * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }, { id: 'u_sales', role: 'sales' }]);
  owner = await srv.login('u_owner');
}, 60_000);
afterAll(() => srv?.stop());

const post = (url: string, body: unknown, token = owner) => srv.call(token, 'POST', url, body);
const hire = async (fullName: string, over: object = {}) =>
  (await post('/api/hr/employees', { fullName, roleTitle: 'انباردار', phone: '', baseSalaryRial: 150_000_000, advancesRial: 0, hireDateIso: day(300), ...over })).body.employee as EmployeeRecord;
const find = async (id: string) => ((await srv.call(owner, 'GET', '/api/workspace')).body.employees as EmployeeRecord[]).find((e) => e.id === id);
const namesInList = async (periodJalali: string) => {
  const res = await post('/api/hr/payroll-runs', { periodJalali });
  return res.status === 200 || res.status === 201 ? (res.body.payrollRun.lines as Array<{ employeeName: string }>).map((l) => l.employeeName).sort() : res;
};

it('FIN-30: a colleague is corrected, and the change says what it was before', async () => {
  const emp = await hire('مریم رضایی');
  const edited = await post(`/api/hr/employees/${emp.id}`, { fullName: 'مریم رضایی‌فر', roleTitle: 'سرپرست انبار', phone: '02100000009', baseSalaryRial: 180_000_000, advancesRial: 5_000_000, hireDateIso: day(200) });
  expect(edited.status).toBe(200);
  expect(await find(emp.id)).toMatchObject({ fullName: 'مریم رضایی‌فر', roleTitle: 'سرپرست انبار', phone: '02100000009', baseSalaryRial: 180_000_000, advancesRial: 5_000_000, hireDateIso: day(200), status: 'active' });
  const log = srv.db.prepare("SELECT before_json FROM audit_logs WHERE target_type = 'employee' AND target_id = ? ORDER BY rowid DESC LIMIT 1").get(emp.id) as { before_json: string };
  expect(JSON.parse(log.before_json)).toMatchObject({ fullName: 'مریم رضایی', baseSalaryRial: 150_000_000 });

  const good = { fullName: 'مریم', roleTitle: '', phone: '', baseSalaryRial: 1, advancesRial: 0, hireDateIso: day(1) };
  for (const bad of [{ fullName: 'م' }, { baseSalaryRial: undefined }, { baseSalaryRial: 12.5 }, { baseSalaryRial: '100' }, { advancesRial: -1 }, { hireDateIso: '1405/10/01' }]) {
    expect((await post(`/api/hr/employees/${emp.id}`, { ...good, ...bad })).status, JSON.stringify(bad)).toBe(400);
  }
  expect((await post('/api/hr/employees/nobody', good)).status).toBe(404);
  expect((await post(`/api/hr/employees/${emp.id}`, good, await srv.login('u_sales'))).status).toBe(403);
  expect((await find(emp.id))?.fullName).toBe('مریم رضایی‌فر');
});

it('FIN-30: an advance that is already on the books is not rewritten here', async () => {
  const emp = await hire('رضا کریمی', { advancesRial: 5_000_000 });
  srv.db.prepare(`INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at) VALUES (?, 'biz_team', ?, 'opening', ?, '', '[]', 'u', ?)`).run(`jrn_adv_open_${emp.id}`, today, emp.id, today);
  const body = { fullName: 'رضا کریمی', roleTitle: '', phone: '', baseSalaryRial: 160_000_000, hireDateIso: day(300) };
  expect((await post(`/api/hr/employees/${emp.id}`, { ...body, advancesRial: 0 })).status).toBe(409);
  expect((await post(`/api/hr/employees/${emp.id}`, { ...body, advancesRial: 5_000_000 })).status).toBe(200);
});

it('FIN-30, FIN-31: payroll skips who has left and who has no salary, and no one is deleted', async () => {
  const leaver = await hire('سعید احمدی');
  await hire('بدون حقوق', { baseSalaryRial: 0 });
  expect((await post(`/api/hr/employees/${leaver.id}/status`, { status: 'inactive' })).status).toBe(400);
  expect((await post(`/api/hr/employees/${leaver.id}/status`, { status: 'inactive', endDateIso: day(301) })).status).toBe(400);
  expect((await post(`/api/hr/employees/${leaver.id}/status`, { status: 'inactive', endDateIso: day(-1) })).status).toBe(400);
  expect(await namesInList('1405/05')).toEqual(['رضا کریمی', 'سعید احمدی', 'مریم رضایی‌فر']);

  expect((await post(`/api/hr/employees/${leaver.id}/status`, { status: 'inactive', endDateIso: day(3) })).status).toBe(200);
  expect((await post(`/api/hr/employees/${leaver.id}/status`, { status: 'inactive', endDateIso: day(3) })).status).toBe(409);
  expect(await find(leaver.id)).toMatchObject({ status: 'inactive', endDateIso: day(3) });
  expect(await namesInList('1405/06')).toEqual(['رضا کریمی', 'مریم رضایی‌فر']);

  expect((await post(`/api/hr/employees/${leaver.id}/status`, { status: 'active' })).status).toBe(200);
  const returned = await find(leaver.id);
  expect([returned?.status, returned?.endDateIso]).toEqual(['active', undefined]);
});

it('FIN-31: when nobody has a salary it says so instead of making an empty list', async () => {
  srv.db.exec('UPDATE employees SET base_salary_rial = 0');
  const res = (await namesInList('1405/07')) as { status: number; body: { error: string } };
  expect(res.status).toBe(400);
  expect(res.body.error).toContain('حقوق پایه');
});
