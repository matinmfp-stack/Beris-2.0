import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDaysIso, todayIsoDate } from '../../src/engine/jalali.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
}, 60_000);
afterAll(() => srv?.stop());

const post = async (url: string, body: object) => srv.call(await srv.login('u_owner'), 'POST', url, body);
const day = (n: number) => addDaysIso(todayIsoDate(), n);
const count = (table: string) => (srv.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('SAL-40: dates that make no sense are refused', () => {
  const sale = (over: object) => post('/api/invoices', {
    type: 'sale', partyId: 'pty_mine', confirmNow: true,
    lines: [{ productId: 'prd_x', description: 'کالا', qty: 1, unit: 'عدد', unitPriceRial: 1_000_000 }],
    ...over,
  });

  it('an invoice is not issued in the future, and not due before it was issued', async () => {
    const before = count('invoices');
    for (const confirmNow of [true, false]) {
      expect((await sale({ confirmNow, issueDateIso: day(1), dueDateIso: day(30) })).body.error).toMatch(/تاریخ آینده/);
      expect((await sale({ confirmNow, issueDateIso: day(0), dueDateIso: day(-1) })).body.error).toMatch(/پیش از تاریخ صدور/);
      expect((await sale({ confirmNow, issueDateIso: day(0), dueDateIso: 'soon' })).status).toBe(400);
    }
    expect(count('invoices')).toBe(before);
    expect((await sale({ issueDateIso: day(0), dueDateIso: day(0) })).status).toBe(200);
  });

  it('a draft an older version dated in the future waits for its day', async () => {
    const draft = (await sale({ confirmNow: false, issueDateIso: day(0) })).body.invoice.id as string;
    srv.db.prepare("UPDATE invoices SET issue_date_iso = ?, data_json = json_set(data_json, '$.issueDateIso', ?) WHERE id = ?").run(day(3), day(3), draft);
    const refused = await post(`/api/invoices/${draft}/confirm`, {});
    expect([refused.status, refused.body.error]).toEqual([400, expect.stringMatching(/تاریخ آینده/)]);
  });

  it('a promise to pay is for today or later', async () => {
    const promise = (promisedDateIso?: string) =>
      post('/api/checks/promises', { partyId: 'pty_mine', amountRial: 10_000, ...(promisedDateIso ? { promisedDateIso } : {}) });
    expect((await promise(day(-1))).body.error).toMatch(/گذشته/);
    expect((await promise('someday')).status).toBe(400);
    expect(count('payment_promises')).toBe(0);
    for (const ok of [day(0), day(5), undefined]) expect((await promise(ok)).status).toBe(200);
  });
});

describe('STK-47: a purchase order', () => {
  const order = (over: object = {}, unitPriceRial = 700_000) => post('/api/enterprise/procurement/orders', {
    supplierId: 'pty_sup', warehouseId: 'wh_a', lines: [{ productId: 'prd_x', qty: 2, unitPriceRial }], ...over,
  });

  it('is not expected in the past, and neither is the delivery of a sales order', async () => {
    expect((await order({ expectedDateIso: day(-1) })).body.error).toMatch(/گذشته/);
    expect((await order({ expectedDateIso: day(0) })).status).toBe(201);
    const sales = (expectedDeliveryIso: string) => post('/api/enterprise/sales-orders', {
      partyId: 'pty_mine', warehouseId: 'wh_a', expectedDeliveryIso, lines: [{ productId: 'prd_x', qty: 1, unitPriceRial: 1000 }],
    });
    expect((await sales(day(-1))).body.error).toMatch(/گذشته/);
    expect((await sales(day(2))).status).toBe(201);
  });

  it('with a price of zero asks whether the goods are free, because the receipt takes its cost from it', async () => {
    const asked = await order({}, 0);
    expect([asked.status, asked.body.zeroPriceLines]).toEqual([409, ['کالا']]);
    expect((await order({ zeroPriceConfirmed: true }, 0)).status).toBe(201);
  });
});
