import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * WRK-21, SHL-23: outside their working hours a person was refused an invoice but could still record an
 * expense, a payment or a cheque. One rule holds for everything that reaches the books, the stock or payroll.
 */
let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }, { id: 'u_acc', role: 'accountant', payroll: true }, { id: 'u_late', role: 'accountant', payroll: true }]);
  // No working day at all, so the test does not depend on the clock.
  const closed = JSON.stringify({ daysOfWeek: [], startTime: '08:00', endTime: '17:00', timezone: 'Asia/Tehran' });
  srv.db.prepare("UPDATE user_policies SET shift_json = ?, can_override_after_hours = CASE user_id WHEN 'u_acc' THEN 0 ELSE 1 END").run(closed);
}, 60_000);
afterAll(() => srv?.stop());

const SHIFT = /ساعت شیفت/;
const WRITES: Array<[string, string]> = [
  ['POST', '/api/settlements'], ['POST', '/api/enterprise/settlements'], ['POST', '/api/enterprise/settlements/x/reverse'],
  ['POST', '/api/expenses'], ['POST', '/api/checks'], ['PATCH', '/api/checks/x/status'], ['POST', '/api/checks/missing'],
  ['POST', '/api/journal/manual'], ['POST', '/api/accounting/inventory-correction'], ['POST', '/api/assets'], ['POST', '/api/loans'],
  ['POST', '/api/hr/payroll-runs'], ['POST', '/api/hr/payroll-runs/x/transition'],
  ['POST', '/api/products'], ['POST', '/api/products/prd_x/adjust'], ['POST', '/api/inventory/batches'], ['POST', '/api/inventory/transfer'],
  ['POST', '/api/inventory/stocktake'], ['POST', '/api/inventory/batches/x/recall'],
  ['POST', '/api/invoices'], ['POST', '/api/invoices/x/confirm'], ['POST', '/api/invoices/x/reverse'],
  ['POST', '/api/enterprise/procurement/orders'], ['POST', '/api/enterprise/procurement/reorder-drafts'], ['POST', '/api/enterprise/procurement/grns'], ['POST', '/api/enterprise/procurement/inspections/x/resolve'],
  ['POST', '/api/enterprise/deliveries'], ['POST', '/api/enterprise/sales-orders'], ['POST', '/api/enterprise/treasury/reconcile'],
  ['POST', '/api/enterprise/treasury/accounts'], ['POST', '/api/enterprise/support/returns'], ['POST', '/api/parties/merge'],
];

describe('outside working hours', () => {
  it('nothing is recorded in the books, the stock or payroll', async () => {
    const token = await srv.login('u_acc');
    const answers = await Promise.all(WRITES.map(async ([method, url]) => [`${method} ${url}`, await srv.call(token, method, url, {})] as const));
    expect(answers.filter(([, r]) => r.status !== 403 || !SHIFT.test(r.body?.error ?? '')).map(([name, r]) => `${name} → ${r.status}`)).toEqual([]);
  });

  it('a person allowed after hours, the owner included, is not held back by it', async () => {
    for (const id of ['u_late', 'u_owner']) {
      const token = await srv.login(id);
      const answers = await Promise.all(WRITES.map(async ([method, url]) => [`${method} ${url}`, await srv.call(token, method, url, {})] as const));
      expect(answers.filter(([, r]) => SHIFT.test(JSON.stringify(r.body))).map(([name]) => name)).toEqual([]);
    }
    const expense = await srv.call(await srv.login('u_late'), 'POST', '/api/expenses', { title: 'آب', category: 'سایر', amountRial: 1_000_000, paymentMethod: 'cash' });
    expect(expense.status).toBe(200);
  });

  it('reading, asking and noting stay open', async () => {
    const token = await srv.login('u_acc');
    expect((await srv.call(token, 'GET', '/api/workspace')).status).toBe(200);
    for (const [method, url] of [['POST', '/api/parties/pty_mine/activities'], ['POST', '/api/work-center/tasks'], ['POST', '/api/ai/command']]) {
      expect(SHIFT.test(JSON.stringify((await srv.call(token, method, url, { title: 'یاد', text: 'سلام', summary: 'تماس', type: 'call' })).body)), url).toBe(false);
    }
  });
});
