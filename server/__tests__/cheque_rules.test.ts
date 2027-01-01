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
