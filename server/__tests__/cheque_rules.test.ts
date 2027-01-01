import { afterAll, beforeAll, expect, it } from 'vitest';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner: string;
let partyId: string;
const today = todayIsoDate();

beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
  owner = await srv.login('u_owner');
  partyId = (await srv.call(owner, 'POST', '/api/parties', { name: 'مشتری نمونه', type: 'customer', phone: '02100000001' })).body.id;
}, 60_000);
afterAll(() => srv?.stop());

const post = (url: string, body: unknown) => srv.call(owner, 'POST', url, body);
const cheque = (sayadId: string, over: object = {}) => ({ direction: 'receivable', partyId, sayadId, serialNumber: '123', bankName: 'بانک نمونه', amountRial: 50_000_000, issueDateIso: today, dueDateIso: today, ...over });
const count = (table: string) => (srv.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const books = () => [count('checks'), count('journal_entries'), count('settlement_payments')];

it('FIN-19: one cheque is registered once, however it is entered', async () => {
  const first = await post('/api/checks', cheque('1111111111111111'));
  expect(first.status).toBe(200);
  const before = books();
  const again = await post('/api/checks', cheque('۱۱۱۱ ۱۱۱۱ ۱۱۱۱ ۱۱۱۱', { direction: 'payable', serialNumber: '999' }));
  expect(again.status).toBe(409);
  expect(again.body.error).toContain('صیاد');
  const settled = await post('/api/enterprise/settlements', { direction: 'receive', partyId, dateIso: today, instruments: [{ kind: 'cheque', amountRial: 50_000_000, sayadId: '1111111111111111', serialNumber: '123', bankName: 'بانک نمونه', dueDateIso: today }] });
  expect(settled.status).toBe(409);
  expect(books()).toEqual(before);

  const together = await Promise.all([1, 2, 3].map(() => post('/api/checks', cheque('2222222222222222'))));
  expect(together.map((r) => r.status).sort()).toEqual([200, 409, 409]);
});

it('FIN-19: a cleared or bounced cheque is still that cheque; a cancelled one frees its number', async () => {
  for (const [sayadId, status] of [['3333333333333333', 'cleared'], ['4444444444444444', 'bounced']]) {
    const { body } = await post('/api/checks', cheque(sayadId));
    srv.db.prepare('UPDATE checks SET status = ? WHERE id = ?').run(status, body.check.id);
    expect((await post('/api/checks', cheque(sayadId))).status, status).toBe(409);
    srv.db.prepare("UPDATE checks SET status = 'cancelled' WHERE id = ?").run(body.check.id);
    expect((await post('/api/checks', cheque(sayadId))).status, status).toBe(200);
  }
});

it('FIN-26: an empty serial, bank or due date is asked for, never filled in', async () => {
  const before = books();
  for (const over of [{ serialNumber: '' }, { serialNumber: undefined }, { bankName: ' ' }, { bankName: undefined }, { dueDateIso: undefined }, { dueDateIso: '1405/10/11' }, { issueDateIso: 'x' }]) {
    expect((await post('/api/checks', cheque('5555555555555555', over))).status, JSON.stringify(over)).toBe(400);
  }
  expect(books()).toEqual(before);
});

it('FIN-20: a bounce is recorded with its reason and day, and only with both', async () => {
  const day = (back: number) => new Date(Date.parse(today) - back * 86_400_000).toISOString().slice(0, 10);
  const { body } = await post('/api/checks', cheque('6666666666666666', { issueDateIso: day(10) }));
  const id = body.check.id as string;
  const bounce = (more: object) => post(`/api/checks/${id}/status`, { nextStatus: 'bounced', ...more });
  const before = books();
  for (const more of [{}, { reason: 'کسری موجودی' }, { dateIso: today }, { reason: ' ', dateIso: today }, { reason: 'کسری موجودی', dateIso: day(-1) }, { reason: 'کسری موجودی', dateIso: day(11) }, { reason: 'کسری موجودی', dateIso: '1405/10/01' }]) {
    expect((await bounce(more)).status, JSON.stringify(more)).toBe(400);
  }
  expect(books()).toEqual(before);

  expect((await bounce({ reason: 'کسری موجودی', dateIso: day(2) })).status).toBe(200);
  const ws = (await srv.call(owner, 'GET', '/api/workspace')).body;
  expect(ws.checks.find((c: { id: string }) => c.id === id)).toMatchObject({ status: 'bounced', bounceReason: 'کسری موجودی', bouncedDateIso: day(2) });
  const entry = srv.db.prepare("SELECT date_iso FROM journal_entries WHERE reference_id = ? AND id LIKE '%bounced%'").get(id);
  expect(entry).toEqual({ date_iso: day(2) });
  const log = srv.db.prepare("SELECT summary FROM audit_logs WHERE target_id = ? ORDER BY rowid DESC LIMIT 1").get(id) as { summary: string };
  expect(log.summary).toContain('کسری موجودی');

  // Only a bounce takes a day from the request: a collection is still dated today.
  const other = (await post('/api/checks', cheque('7777777777777777', { issueDateIso: day(10) }))).body.check.id as string;
  expect((await post(`/api/checks/${other}/status`, { nextStatus: 'cleared', dateIso: day(5) })).status).toBe(200);
  expect(srv.db.prepare("SELECT date_iso FROM journal_entries WHERE reference_id = ? AND id LIKE '%cleared%'").get(other)).toEqual({ date_iso: today });
});

it('FIN-18: a cheque of ours lowers what we owe, and an unclear direction is not taken for a receipt', async () => {
  const taken = await post('/api/checks', cheque('9100000000000001', { direction: 'payable' }));
  expect(taken.status).toBe(200);
  const entry = srv.db.prepare('SELECT lines_json FROM journal_entries WHERE reference_id = ?').get(taken.body.check.id) as { lines_json: string };
  const lines = JSON.parse(entry.lines_json) as Array<{ accountCode: string; debitRial: number; creditRial: number }>;
  expect(lines.find((l) => l.accountCode === '2120')?.creditRial).toBe(50_000_000);
  expect(lines.filter((l) => l.accountCode !== '2120').reduce((s, l) => s + l.debitRial, 0)).toBe(50_000_000);
  const before = books();
  expect((await post('/api/checks', cheque('9100000000000002', { direction: 'pay' }))).status).toBe(400);
  expect(books()).toEqual(before);
});

it('FIN-21: a wrong step is taken back once over the network, with the day and reason of a return', async () => {
  const { body } = await post('/api/checks', cheque('9100000000000003'));
  const id = body.check.id as string;
  expect((await post(`/api/checks/${id}/status`, { nextStatus: 'cleared' })).status).toBe(200);
  const before = count('journal_entries');
  const send = (key: string) =>
    fetch(`${srv.base}/api/checks/${id}/step-back`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner}`, 'Idempotency-Key': key },
      body: JSON.stringify({ expectedStatus: 'cleared', reason: 'اشتباه زده شد' }),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const [a, b] = await Promise.all([send('back_1'), send('back_1')]);
  expect([a.status, b.status, b.body]).toEqual([200, 200, a.body]);
  expect(a.body.status).toBe('in_flow');
  // Another press, from a screen that still shows the old step, does not take a second step back.
  expect((await send('back_2')).status).toBe(409);
  expect(count('journal_entries')).toBe(before + 1);

  expect((await post(`/api/checks/${id}/status`, { nextStatus: 'returned' })).status).toBe(400);
  expect((await post(`/api/checks/${id}/status`, { nextStatus: 'returned', reason: 'نقد پرداخت شد', dateIso: today })).status).toBe(200);
  const shown = (await srv.call(owner, 'GET', '/api/workspace')).body.checks.find((c: { id: string }) => c.id === id);
  expect(shown).toMatchObject({ status: 'returned', returnedReason: 'نقد پرداخت شد', returnedDateIso: today });
});
