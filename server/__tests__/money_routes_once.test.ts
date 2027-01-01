import { afterAll, beforeAll, expect, it } from 'vitest';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * GAP-FIN-06: when an answer is lost on the way, the screen sends the same request with the same key.
 * The second one must get the first answer and change nothing.
 */
let srv: LiveServer;
let token: string;
let partyId: string;
const today = todayIsoDate();
let keys = 0;

beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
  token = await srv.login('u_owner');
  partyId = (await srv.call(token, 'POST', '/api/parties', { name: 'مشتری نمونه', type: 'customer', phone: '02100000000' })).body.id;
}, 60_000);
afterAll(() => srv?.stop());

const send = async (url: string, body: unknown, key: string) => {
  const res = await fetch(srv.base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
/** Sends one request twice at the same moment and once more later, all with one key. */
const sendAgain = async (url: string, body: unknown) => {
  const key = `k_${++keys}`;
  const answers = [...(await Promise.all([send(url, body, key), send(url, body, key)])), await send(url, body, key)];
  expect(answers.map((a) => a.status), `${url} ${JSON.stringify(answers[2].body)}`).toEqual([answers[0].status, answers[0].status, answers[0].status]);
  expect(answers[0].status).toBeLessThan(300);
  expect(answers[1].body).toEqual(answers[0].body);
  expect(answers[2].body).toEqual(answers[0].body);
  return answers[0].body;
};
const count = (table: string) => (srv.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;
const audits = (action: string) => (srv.db.prepare('SELECT COUNT(*) n FROM audit_logs WHERE action = ?').get(action) as { n: number }).n;

it('a settlement is reversed once', async () => {
  const paid = await srv.call(token, 'POST', '/api/enterprise/settlements', { direction: 'receive', partyId, dateIso: today, instruments: [{ kind: 'cash', amountRial: 10_000 }] });
  expect(paid.status).toBe(201);
  const before = count('journal_entries');
  await sendAgain(`/api/enterprise/settlements/${paid.body.id}/reverse`, { reason: 'اشتباه ثبت شد' });
  expect(count('journal_entries')).toBe(before + 1);
});

it('a bank account, its statement rows and matching are done once', async () => {
  const account = await sendAgain('/api/enterprise/treasury/accounts', { label: 'بانک نمونه', openingBalanceRial: 0 });
  expect(count('bank_accounts')).toBe(1);
  await sendAgain('/api/enterprise/treasury/statements/import', { bankAccountId: account.id, rows: [{ txDateIso: today, direction: 'in', amountRial: 77_000, referenceNumber: 'r1' }] });
  expect(count('bank_statements')).toBe(1);
  await sendAgain('/api/enterprise/treasury/reconcile', {});
  expect(audits('تطبیق چندسیگناله صورت‌حساب بانکی')).toBe(1);

  const { id } = srv.db.prepare('SELECT id FROM bank_statements').get() as { id: string };
  srv.db.prepare("UPDATE bank_statements SET status = 'matched' WHERE id = ?").run(id);
  await sendAgain(`/api/enterprise/treasury/statements/${id}/reverse`, {});
});

it('a promise to pay and its outcome are recorded once', async () => {
  const { promise } = await sendAgain('/api/checks/promises', { partyId, promisedDateIso: today, amountRial: 50_000 });
  expect(count('payment_promises')).toBe(1);
  await sendAgain(`/api/checks/promises/${promise.id}/status`, { status: 'kept' });
  expect(audits('به‌روزرسانی قول پرداخت')).toBe(1);
  expect((await srv.call(token, 'POST', '/api/checks/promises', { partyId, promisedDateIso: '1405/10/01', amountRial: 50_000 })).status).toBe(400);
});

it('a report link is made once, and its secret is not copied into the list of requests', async () => {
  const { share } = await sendAgain('/api/accountant/shares', { label: 'حسابدار', expiresInDays: 7 });
  expect(count('accountant_shares')).toBe(1);
  expect(share).toMatchObject({ label: 'حسابدار', revoked: false });
  expect((await srv.call(null, 'GET', `/api/accountant/shared/${share.token}`)).status).toBe(200);
  const kept = srv.db.prepare('SELECT response_json FROM idempotency_records').all() as Array<{ response_json: string }>;
  expect(kept.some((r) => r.response_json.includes(share.token))).toBe(false);
});
