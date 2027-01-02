import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { conversationIdOfRecord, recordOfConversation } from '../../src/types/conversations.ts';
import { createBackup } from '../services/backupService.ts';
import { completeUploadTx, openFile, putChunkTx, startUploadTx } from '../services/conversationFiles.ts';
import { listConversations, markConversationReadTx, postMessageTx, readConversation, recordTalkInfo, talkMark } from '../services/conversationService.ts';
import { createInvoiceTx } from '../services/invoiceLifecycleService.ts';
import { setTaskPersonTx } from '../services/taskParts.ts';
import { createWorkTaskTx, isWorkTaskVisibleTo } from '../services/workCenterService.ts';
import { addMember, BIZ, makeTeamDb, NOW, saleParams, statusOf, type TeamActor } from './helpers/teamFixture.ts';

/**
 * The conversation of one record (a customer or supplier, an invoice, a product, a task). Whoever may
 * see the record reads and writes its conversation, and nobody else; the question is asked again at
 * every call, so a person who loses the record loses its conversation with it.
 */
let db: DatabaseSync;
let owner: TeamActor, sales: TeamActor, sales2: TeamActor, buyer: TeamActor, keeper: TeamActor, acc: TeamActor, hr: TeamActor, stranger: TeamActor;
let invoiceId = '';
let taskId = '';

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
  sales2 = addMember(db, { id: 'u_other_sales', role: 'sales' });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  keeper = addMember(db, { id: 'u_keeper', role: 'warehouse' });
  acc = addMember(db, { id: 'u_acc', role: 'accountant' });
  hr = addMember(db, { id: 'u_hr', role: 'hr' });
  db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  stranger = { userId: 'u_x', businessId: 'biz_x', name: 'بیگانه', role: 'owner' };
  invoiceId = createInvoiceTx(db, saleParams(sales, 2, false)).invoice.id;
  taskId = createWorkTaskTx(db, owner, { title: 'شمارش قفسهٔ سه', assigneeId: 'u_keeper' }).task.id;
});

const everyone = () => [owner, sales, sales2, buyer, keeper, acc, hr];
const cv = conversationIdOfRecord;
const reads = (who: TeamActor, id: string) => statusOf(() => readConversation(db, who, id));
const whoReads = (id: string) => everyone().filter((who) => reads(who, id) === 'ok').map((who) => who.userId);
const say = (who: TeamActor, id: string, body: string, more: Record<string, unknown> = {}) => postMessageTx(db, who, id, { body, ...more });
const mine = (who: TeamActor, id: string) => listConversations(db, who).find((c) => c.id === id);
const turnOff = (userId: string) => db.prepare('UPDATE user_policies SET active = 0 WHERE user_id = ?').run(userId);

describe('the id of a record conversation', () => {
  it('is made of the kind of record and its own id, and read back', () => {
    expect(cv('party', 'pty_mine')).toBe('rc_party_pty_mine');
    expect(recordOfConversation('rc_party_pty_mine')).toEqual({ type: 'party', id: 'pty_mine' });
    expect(recordOfConversation('rc_invoice_inv_1_a')).toEqual({ type: 'invoice', id: 'inv_1_a' });
  });

  it('is nothing for another kind of id or an unknown kind of record', () => {
    for (const id of ['cv_sp1', 'dm_1', 'rc_', 'rc_party_', 'rc_payroll_p1', 'rc_party', '']) expect(recordOfConversation(id)).toBeNull();
  });
});

describe('who reads the conversation of a record', () => {
  it('a customer: whoever runs the business, the accountant, and the seller it is given to', () => {
    expect(whoReads(cv('party', 'pty_mine'))).toEqual(['u_owner', 'u_sales', 'u_acc']);
    expect(whoReads(cv('party', 'pty_other'))).toEqual(['u_owner', 'u_other_sales', 'u_acc']);
  });

  it('a supplier: the buyer and the warehouse with them, and no seller', () => {
    expect(whoReads(cv('party', 'pty_sup'))).toEqual(['u_owner', 'u_buyer', 'u_keeper', 'u_acc']);
  });

  it('an invoice: the ones who see the invoice', () => {
    expect(whoReads(cv('invoice', invoiceId))).toEqual(['u_owner', 'u_sales', 'u_acc']);
  });

  it('a product: everybody who works with goods', () => {
    expect(whoReads(cv('product', 'prd_x'))).toEqual(['u_owner', 'u_sales', 'u_other_sales', 'u_buyer', 'u_keeper', 'u_acc']);
  });

  it('a task: exactly the ones who see the task', () => {
    const see = everyone().filter((who) => isWorkTaskVisibleTo(db, who, taskId)).map((who) => who.userId);
    expect(whoReads(cv('task', taskId))).toEqual(see);
    expect(see).toContain('u_owner');
    expect(see).not.toContain('u_sales');
  });

  it('gives one answer for "not yours", "no such record", another business and another kind of thing', () => {
    const refusal = (who: TeamActor, id: string) => {
      try {
        readConversation(db, who, id);
        return 'ok';
      } catch (err) {
        return `${(err as { statusCode?: number }).statusCode} ${(err as Error).message}`;
      }
    };
    const notThere = refusal(owner, cv('party', 'pty_nobody'));
    expect(notThere.startsWith('404 ')).toBe(true);
    expect(refusal(sales2, cv('party', 'pty_mine'))).toBe(notThere);
    expect(refusal(stranger, cv('party', 'pty_mine'))).toBe(notThere);
    expect(refusal(owner, 'rc_payroll_pr_1')).toBe(notThere);
    expect(refusal(hr, cv('product', 'prd_x'))).toBe(notThere);
  });

  it('refuses every door to somebody who does not see the record', () => {
    const id = cv('party', 'pty_mine');
    const said = say(sales, id, 'مشتری تخفیف خواست.');
    expect(statusOf(() => say(sales2, id, 'من هم هستم'))).toBe(404);
    expect(statusOf(() => markConversationReadTx(db, sales2, id, 1))).toBe(404);
    expect(statusOf(() => startUploadTx(db, sales2, id, { name: 'a.png', size: 100 }))).toBe(404);
    expect(statusOf(() => recordTalkInfo(db, sales2, 'party', 'pty_mine'))).toBe(404);
    expect(readConversation(db, owner, id).messages.map((m) => m.body)).toEqual([said.body]);
    expect(mine(sales2, id)).toBeUndefined();
  });

  it('closes at once for a person who loses the record, and opens for the one who gets it', () => {
    const id = cv('party', 'pty_mine');
    say(sales, id, 'قرار شد شنبه تسویه کند.');
    db.prepare("UPDATE parties SET assigned_salesperson_id = 'u_other_sales' WHERE id = 'pty_mine'").run();
    expect(reads(sales, id)).toBe(404);
    expect(mine(sales, id)).toBeUndefined();
    // The conversation belongs to the record: the new seller reads what was said before.
    expect(readConversation(db, sales2, id).messages.map((m) => m.body)).toEqual(['قرار شد شنبه تسویه کند.']);
  });

  it('closes for a person whose account is turned off', () => {
    const id = cv('product', 'prd_x');
    say(keeper, id, 'کارتن‌ها خیس شده‌اند.');
    turnOff('u_keeper');
    expect(reads(keeper, id)).toBe(404);
    expect(listConversations(db, keeper)).toEqual([]);
  });
});

describe('who is told of what is said about a record', () => {
  it('the writer, and the people the record belongs to, follow it from the first message', () => {
    const id = cv('invoice', invoiceId);
    const before = { sales: talkMark(db, sales), acc: talkMark(db, acc) };
    say(owner, id, 'این تخفیف زیاد نیست؟');
    // The seller made the invoice: told without anybody naming them.
    expect(mine(sales, id)).toMatchObject({ kind: 'record', spaceId: null, unread: 1, mentions: 0, mayPost: true, record: { type: 'invoice', id: invoiceId, what: 'فاکتور' } });
    expect(mine(sales, id)?.record?.label).toContain('فاکتور');
    expect(mine(owner, id)).toMatchObject({ unread: 0 });
    expect(talkMark(db, sales)).not.toBe(before.sales);
    // The accountant may read it, and is not told of every word said about every record.
    expect(mine(acc, id)).toBeUndefined();
    expect(talkMark(db, acc)).toBe(before.acc);
  });

  it('a task: its maker and the one it is given to', () => {
    const id = cv('task', taskId);
    say(owner, id, 'تا ظهر تمام می‌شود؟');
    expect(mine(keeper, id)).toMatchObject({ unread: 1, record: { type: 'task', id: taskId, label: 'شمارش قفسهٔ سه' } });
    say(keeper, id, 'بله.');
    expect(mine(owner, id)).toMatchObject({ unread: 1 });
  });

  it('a task: also the people put on it, who read its conversation because they see the task', () => {
    const id = cv('task', taskId);
    expect(reads(acc, id)).toBe(404);
    setTaskPersonTx(db, owner, { taskId, userId: 'u_acc', role: 'watcher' });
    setTaskPersonTx(db, owner, { taskId, userId: 'u_sales', role: 'collaborator' });
    expect([reads(acc, id), reads(sales, id), reads(buyer, id)]).toEqual(['ok', 'ok', 404]);
    say(keeper, id, 'قفسه خالی است.');
    expect(mine(acc, id)).toMatchObject({ unread: 1, record: { type: 'task', id: taskId } });
    expect(mine(sales, id)).toMatchObject({ unread: 1 });
    expect(mine(buyer, id)).toBeUndefined();
  });

  it('a person who is named follows it, when they may see the record', () => {
    const id = cv('party', 'pty_sup');
    say(buyer, id, 'بار فردا می‌رسد.', { mentionUserIds: ['u_keeper'] });
    expect(mine(keeper, id)).toMatchObject({ unread: 1, mentions: 1, record: { type: 'party', id: 'pty_sup', label: 'تأمین‌کننده' } });
    markConversationReadTx(db, keeper, id, 1);
    expect(mine(keeper, id)).toMatchObject({ unread: 0, mentions: 0 });
  });

  it('nobody can be named who does not see the record, or whose account is off', () => {
    const id = cv('party', 'pty_mine');
    expect(statusOf(() => say(sales, id, 'ببین', { mentionUserIds: ['u_other_sales'] }))).toBe(400);
    expect(statusOf(() => say(sales, id, 'ببین', { mentionUserIds: ['u_x'] }))).toBe(400);
    turnOff('u_acc');
    expect(statusOf(() => say(sales, id, 'ببین', { mentionUserIds: ['u_acc'] }))).toBe(400);
    expect(readConversation(db, sales, id).messages).toEqual([]);
  });

  it('stops telling a person who no longer sees the record', () => {
    const id = cv('party', 'pty_mine');
    say(sales, id, 'یک');
    db.prepare("UPDATE parties SET assigned_salesperson_id = 'u_other_sales' WHERE id = 'pty_mine'").run();
    say(owner, id, 'دو');
    expect(mine(sales, id)).toBeUndefined();
    // The seller the customer went to is told from here on, and not of what was said before.
    expect(mine(sales2, id)).toMatchObject({ unread: 1, lastSeq: 2 });
    // And tells them again, with what they missed, if the record comes back to them.
    db.prepare("UPDATE parties SET assigned_salesperson_id = 'u_sales' WHERE id = 'pty_mine'").run();
    expect(mine(sales, id)).toMatchObject({ unread: 1 });
  });

  it('does not tell somebody the record belongs to while they may not see it', () => {
    // A task marked sensitive is hidden from a keeper even with their name on it, by the rule of the task
    // list. The door no longer hands such a task over, so the name is put there as older data has it.
    const hidden = createWorkTaskTx(db, owner, { title: 'بازبینی دسترسی‌ها', sensitive: true }).task.id;
    db.prepare("UPDATE work_tasks SET assignee_id = 'u_keeper', assignee_name = 'کاربر u_keeper' WHERE id = ?").run(hidden);
    expect(isWorkTaskVisibleTo(db, keeper, hidden)).toBe(false);
    const id = cv('task', hidden);
    say(owner, id, 'فقط برای خودم.');
    expect(reads(keeper, id)).toBe(404);
    expect(mine(keeper, id)).toBeUndefined();
    expect((db.prepare('SELECT COUNT(*) AS n FROM conversation_members WHERE conversation_id = ?').get(id) as { n: number }).n).toBe(1);
  });

  it('a person who comes to it later starts at the message that brought them, not at everything before', () => {
    const id = cv('product', 'prd_x');
    say(keeper, id, 'یک');
    say(keeper, id, 'دو');
    say(keeper, id, 'سه', { mentionUserIds: ['u_buyer'] });
    expect(mine(buyer, id)).toMatchObject({ unread: 1, mentions: 1, lastSeq: 3 });
    // Said again to somebody who already follows: what they have not read stays counted.
    say(keeper, id, 'چهار', { mentionUserIds: ['u_buyer'] });
    expect(mine(buyer, id)).toMatchObject({ unread: 2, mentions: 2 });
  });
});

describe('what the screen asks before it opens the conversation of a record', () => {
  it('gets the id, the name of the record, what is new, and the colleagues who can be named', () => {
    say(owner, cv('party', 'pty_mine'), 'سلام');
    const info = recordTalkInfo(db, sales, 'party', 'pty_mine');
    expect(info).toMatchObject({ conversationId: 'rc_party_pty_mine', label: 'مشتری من', lastSeq: 1, unread: 1, mentions: 0 });
    expect(info.people.map((p) => p.userId).sort()).toEqual(['u_acc', 'u_owner', 'u_sales']);
    expect(info.people.find((p) => p.userId === 'u_owner')?.name).toBe('کاربر u_owner');
  });

  it('answers before anything was said, and leaves out a colleague whose account is off', () => {
    turnOff('u_acc');
    const info = recordTalkInfo(db, owner, 'product', 'prd_x');
    expect(info).toMatchObject({ conversationId: 'rc_product_prd_x', label: 'کالا', lastSeq: 0, unread: 0 });
    expect(info.people.map((p) => p.userId)).not.toContain('u_acc');
    expect(info.people.map((p) => p.userId)).not.toContain('u_hr');
    expect((db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE kind = 'record'").get() as { n: number }).n).toBe(0);
  });

  it('says what kind of thing the record is, in the words of the screen', () => {
    db.prepare(
      `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, customer_group, assigned_salesperson_id, created_at)
       VALUES ('pty_both', ?, 'هر دو', 'both', '', '', 0, 'retail', NULL, ?)`
    ).run(BIZ, NOW);
    const what = (type: string, id: string) => recordTalkInfo(db, owner, type, id).what;
    expect(what('party', 'pty_mine')).toBe('مشتری');
    expect(what('party', 'pty_sup')).toBe('تأمین‌کننده');
    expect(what('party', 'pty_both')).toBe('مشتری و تأمین‌کننده');
    expect(what('invoice', invoiceId)).toBe('فاکتور');
    expect(what('task', taskId)).toBe('وظیفه');
    expect(what('product', 'prd_x')).toBe('کالا');
    db.prepare("UPDATE products SET kind = 'service' WHERE id = 'prd_x'").run();
    expect(what('product', 'prd_x')).toBe('خدمت');
  });

  it('knows only the four kinds of record', () => {
    expect(statusOf(() => recordTalkInfo(db, owner, 'payroll', 'x'))).toBe(404);
    expect(statusOf(() => recordTalkInfo(db, owner, 'party', 'pty_nobody'))).toBe(404);
  });
});

describe('files and backups of a record conversation', () => {
  it('hands a file to the ones who see the record', () => {
    const id = cv('party', 'pty_sup');
    const bytes = new Uint8Array(300);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const begun = startUploadTx(db, buyer, id, { name: 'bar.png', size: bytes.length });
    putChunkTx(db, buyer, begun.id, 0, bytes);
    const file = completeUploadTx(db, buyer, begun.id);
    say(buyer, id, '', { fileIds: [file.id] });
    expect(openFile(db, keeper, file.id).file.name).toBe('bar.png');
    expect(statusOf(() => openFile(db, sales, file.id))).toBe(404);
  });

  it('is in the business backup, like the record it is about', () => {
    say(sales, cv('party', 'pty_mine'), 'در پشتیبان بماند');
    const backup = JSON.parse(gunzipSync(createBackup(db, { businessId: BIZ, userId: 'u_owner' })).toString('utf8')) as {
      tables: Record<string, { columns: string[]; rows: unknown[][] }>;
    };
    const ids = backup.tables.conversations.rows.map((r) => r[backup.tables.conversations.columns.indexOf('id')]);
    expect(ids).toContain('rc_party_pty_mine');
    expect(JSON.stringify(backup.tables.conversation_messages.rows)).toContain('در پشتیبان بماند');
  });
});
