import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConversationSummary, RecordTalkInfo } from '../../src/types/conversations.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * The conversation of a record through the real server. Every door answers by the record itself:
 * what a person's workspace shows them has a conversation for them, and what it hides has none.
 */
let srv: LiveServer;
let invoiceId = '';
let taskId = '';
const PEOPLE = ['u_owner', 'u_sales', 'u_other_sales', 'u_buyer', 'u_keeper', 'u_acc', 'u_hr'];

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_other_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_keeper', role: 'warehouse' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_hr', role: 'hr' },
  ]);
  const made = await as('u_sales', 'POST', '/api/invoices', {
    type: 'sale', docKind: 'invoice', partyId: 'pty_mine', issueDateIso: '2026-12-30', dueDateIso: '2027-01-29', confirmNow: false,
    lines: [{ productId: 'prd_x', description: 'کالا', qty: 2, unit: 'عدد', unitPriceRial: 1_000_000 }],
  });
  invoiceId = made.body.invoice.id as string;
  const task = await as('u_owner', 'POST', '/api/work-center/tasks', { title: 'شمارش قفسهٔ سه', assigneeId: 'u_keeper' });
  taskId = task.body.task.id as string;
}, 60_000);
afterAll(() => srv?.stop());

beforeEach(() => {
  srv.db.exec("UPDATE user_policies SET active = 1; UPDATE parties SET assigned_salesperson_id = 'u_sales' WHERE id = 'pty_mine';");
});

async function as(who: string, method: string, url: string, body?: unknown) {
  return srv.call(await srv.login(who), method, url, body);
}
const info = (who: string, type: string, id: string) => as(who, 'GET', `/api/conversations/record/${type}/${id}`);
const read = (who: string, conversationId: string) => as(who, 'GET', `/api/conversations/${conversationId}/messages`);
const say = (who: string, conversationId: string, body: string, more: Record<string, unknown> = {}) =>
  as(who, 'POST', `/api/conversations/${conversationId}/messages`, { body, ...more });
const mine = async (who: string): Promise<ConversationSummary[]> => (await as(who, 'GET', '/api/conversations')).body.conversations as ConversationSummary[];
const marks = async (who: string): Promise<{ mark: string; talk: string }> => (await as(who, 'GET', '/api/workspace/pulse')).body;

describe('the door that opens the conversation of a record', () => {
  it('needs a sign-in', async () => {
    expect((await srv.call(null, 'GET', '/api/conversations/record/party/pty_mine')).status).toBe(401);
    expect((await srv.call(null, 'GET', '/api/conversations/rc_party_pty_mine/messages')).status).toBe(401);
  });

  it('tells the id, the name of the record and who can be named', async () => {
    const res = await info('u_sales', 'party', 'pty_mine');
    expect(res.status).toBe(200);
    const body = res.body as RecordTalkInfo;
    expect(body).toMatchObject({ conversationId: 'rc_party_pty_mine', label: 'مشتری من' });
    expect(body.people.map((p) => p.userId).sort()).toEqual(['u_acc', 'u_owner', 'u_sales']);
    const invoice = (await info('u_owner', 'invoice', invoiceId)).body as RecordTalkInfo;
    expect(invoice.label).toContain('فاکتور فروش');
    expect(invoice.label).toContain('مشتری من');
  });

  it('is not there for a record the person may not see, an unknown record or an unknown kind', async () => {
    expect((await info('u_other_sales', 'party', 'pty_mine')).status).toBe(404);
    expect((await info('u_owner', 'party', 'pty_nobody')).status).toBe(404);
    expect((await info('u_owner', 'payroll', 'x')).status).toBe(404);
    expect((await info('u_hr', 'product', 'prd_x')).status).toBe(404);
  });
});

describe('a record conversation and the workspace agree', () => {
  it('whoever is shown a record has its conversation, and whoever is not shown it has none', async () => {
    const records: Array<{ type: string; id: string; list: 'parties' | 'products' | 'invoices' }> = [
      { type: 'party', id: 'pty_mine', list: 'parties' },
      { type: 'party', id: 'pty_other', list: 'parties' },
      { type: 'party', id: 'pty_sup', list: 'parties' },
      { type: 'product', id: 'prd_x', list: 'products' },
      { type: 'invoice', id: invoiceId, list: 'invoices' },
    ];
    let shown = 0;
    let hidden = 0;
    for (const who of PEOPLE) {
      const workspace = (await as(who, 'GET', '/api/workspace')).body as Record<'parties' | 'products' | 'invoices', Array<{ id: string }>>;
      for (const record of records) {
        const inWorkspace = workspace[record.list].some((row) => row.id === record.id);
        const status = (await read(who, `rc_${record.type}_${record.id}`)).status;
        expect(`${who} ${record.id} ${status}`).toBe(`${who} ${record.id} ${inWorkspace ? 200 : 404}`);
        if (inWorkspace) shown += 1;
        else hidden += 1;
      }
    }
    // Both answers were really given, so the agreement is not an empty one.
    expect(shown).toBeGreaterThan(10);
    expect(hidden).toBeGreaterThan(10);
  });

  it('a task: whoever has it in their task list has its conversation', async () => {
    for (const who of PEOPLE) {
      const tasks = (await as(who, 'GET', '/api/work-center/tasks')).body.tasks as Array<{ id: string }>;
      const status = (await read(who, `rc_task_${taskId}`)).status;
      expect(`${who} ${status}`).toBe(`${who} ${tasks.some((t) => t.id === taskId) ? 200 : 404}`);
    }
  });
});

describe('a record conversation through the ordinary doors', () => {
  it('is written and read by the ones who see the record, and every door is shut to the others', async () => {
    const id = 'rc_party_pty_mine';
    const sent = await say('u_sales', id, 'مشتری تخفیف خواست.');
    expect(sent.status).toBe(201);
    expect((await read('u_owner', id)).body.messages.map((m: { body: string }) => m.body)).toContain('مشتری تخفیف خواست.');
    const messageId = sent.body.message.id as string;
    for (const other of ['u_other_sales', 'u_buyer', 'u_keeper', 'u_hr']) {
      expect((await read(other, id)).status).toBe(404);
      expect((await say(other, id, 'من هم')).status).toBe(404);
      expect((await as(other, 'POST', `/api/conversations/${id}/read`, { seq: 1 })).status).toBe(404);
      expect((await as(other, 'GET', `/api/conversations/messages/${messageId}/revisions`)).status).toBe(404);
      expect((await as(other, 'POST', `/api/conversations/${id}/files`, { name: 'a.png', size: 100 })).status).toBe(404);
      expect((await mine(other)).some((c) => c.id === id)).toBe(false);
    }
  });

  it('tells the people of the record and the ones who are named, and nobody else', async () => {
    const id = `rc_invoice_${invoiceId}`;
    const before = { sales: await marks('u_sales'), acc: await marks('u_acc'), keeper: await marks('u_keeper') };
    expect((await say('u_owner', id, 'این تخفیف زیاد نیست؟')).status).toBe(201);
    const forSeller = (await mine('u_sales')).find((c) => c.id === id);
    expect(forSeller).toMatchObject({ kind: 'record', unread: 1, record: { type: 'invoice', id: invoiceId } });
    const after = { sales: await marks('u_sales'), acc: await marks('u_acc'), keeper: await marks('u_keeper') };
    expect(after.sales.talk).not.toBe(before.sales.talk);
    // The accountant may read it and was not named: nothing moves for them, and nothing for somebody who may not read it.
    expect(after.acc.talk).toBe(before.acc.talk);
    expect(after.keeper.talk).toBe(before.keeper.talk);
    // What people say is not a change of the business's records.
    expect(after.sales.mark).toBe(before.sales.mark);
    expect((await say('u_owner', id, 'نگاه کن', { mentionUserIds: ['u_acc'] })).status).toBe(201);
    expect((await mine('u_acc')).find((c) => c.id === id)).toMatchObject({ unread: 1, mentions: 1 });
    expect((await say('u_owner', id, 'نگاه کن', { mentionUserIds: ['u_keeper'] })).status).toBe(400);
  });

  it('closes at once for a seller the customer is taken from, and their screen is told', async () => {
    const id = 'rc_party_pty_mine';
    await say('u_sales', id, 'قرار شد شنبه تسویه کند.');
    const before = await marks('u_sales');
    srv.db.exec("UPDATE parties SET assigned_salesperson_id = 'u_other_sales' WHERE id = 'pty_mine'");
    expect((await read('u_sales', id)).status).toBe(404);
    expect((await mine('u_sales')).some((c) => c.id === id)).toBe(false);
    // Their list has changed, so their open screen loads it again.
    expect((await marks('u_sales')).talk).not.toBe(before.talk);
    expect((await read('u_other_sales', id)).status).toBe(200);
  });

  it('closes for an account that is turned off', async () => {
    const id = 'rc_product_prd_x';
    expect((await say('u_keeper', id, 'کارتن‌ها خیس شده‌اند.')).status).toBe(201);
    const token = await srv.login('u_keeper');
    srv.db.exec("UPDATE user_policies SET active = 0 WHERE user_id = 'u_keeper'");
    const after = await srv.call(token, 'GET', `/api/conversations/${id}/messages`);
    expect([401, 403, 404]).toContain(after.status);
    expect(JSON.stringify(after.body)).not.toContain('کارتن');
  });
});
