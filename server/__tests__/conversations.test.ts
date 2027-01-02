import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { conversationIdOfSpace } from '../../src/types/conversations.ts';
import {
  editMessageTx,
  listConversations,
  markConversationReadTx,
  messageRevisions,
  postMessageTx,
  readConversation,
  removeMessageTx,
} from '../services/conversationService.ts';
import { DATA_CLASS } from '../services/dataClasses.ts';
import { archiveSpaceTx, createSpaceTx, removeSpaceMemberTx, restoreSpaceTx, setSpaceMemberTx } from '../services/spaceService.ts';
import { addMember, makeTeamDb, NOW, statusOf, type TeamActor } from './helpers/teamFixture.ts';

/**
 * A group's conversation is read by the people of the group and nobody else. Whoever runs the business
 * does not read it silently, a follower does not write in it, and a closed group takes nothing new.
 */
let db: DatabaseSync;
let owner: TeamActor, sales: TeamActor, buyer: TeamActor, keeper: TeamActor, acc: TeamActor, stranger: TeamActor;
let spaceId: string;
let cv: string;

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  keeper = addMember(db, { id: 'u_keeper', role: 'warehouse' });
  acc = addMember(db, { id: 'u_acc', role: 'accountant' });
  db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  stranger = { userId: 'u_x', businessId: 'biz_x', name: 'بیگانه', role: 'owner' };
  // A project group of the salesperson, with the buyer in it.
  spaceId = createSpaceTx(db, sales, { name: 'نمایشگاه پاییز', kind: 'project', memberUserIds: ['u_buyer'] }).id;
  cv = conversationIdOfSpace(spaceId);
});

const say = (by: TeamActor, body: string, more: Record<string, unknown> = {}) => postMessageTx(db, by, cv, { body, ...more });
const texts = (asker: TeamActor) => readConversation(db, asker, cv).messages.filter((m) => m.kind === 'text').map((m) => m.body);
const events = (asker: TeamActor) => readConversation(db, asker, cv).messages.filter((m) => m.kind === 'event').map((m) => m.event);
const summary = (asker: TeamActor) => listConversations(db, asker).find((c) => c.id === cv);
const storedRows = (): number => (db.prepare('SELECT COUNT(*) AS n FROM conversation_messages').get() as { n: number }).n;

describe('who reads a group conversation', () => {
  it('offers it to the people of the group only', () => {
    expect(summary(sales)).toMatchObject({ kind: 'space', spaceId, lastSeq: 0, unread: 0, mentions: 0, mayPost: true });
    expect(summary(buyer)).toBeTruthy();
    expect(listConversations(db, keeper)).toEqual([]);
    expect(listConversations(db, stranger)).toEqual([]);
    // Whoever runs the business can arrange the group, and is not one of its readers.
    expect(listConversations(db, owner)).toEqual([]);
  });

  it('gives what was said, in order, to a person of the group', () => {
    const first = say(sales, 'بار نمایشگاه فردا می‌رسد');
    say(buyer, 'فاکتورش را می‌فرستم');
    expect(first).toMatchObject({ seq: 1, kind: 'text', authorUserId: 'u_sales', authorName: 'کاربر u_sales', mine: true, removed: false, edited: false });
    const page = readConversation(db, buyer, cv);
    expect(page.messages.map((m) => [m.seq, m.body, m.mine])).toEqual([[1, 'بار نمایشگاه فردا می‌رسد', false], [2, 'فاکتورش را می‌فرستم', true]]);
    expect(page).toMatchObject({ conversationId: cv, lastSeq: 2, hasEarlier: false, mayPost: true });
  });

  it('is "not found" for a colleague outside the group and for another business, reading or writing', () => {
    say(sales, 'سلام');
    for (const outsider of [keeper, acc, stranger]) {
      expect(statusOf(() => readConversation(db, outsider, cv))).toBe(404);
      expect(statusOf(() => say(outsider, 'من هم هستم'))).toBe(404);
      expect(statusOf(() => markConversationReadTx(db, outsider, cv, 1))).toBe(404);
    }
    expect(statusOf(() => readConversation(db, sales, 'cv_no_such_group'))).toBe(404);
    expect(storedRows()).toBe(1);
  });

  it('does not let whoever runs the business read silently: they join first, and the group is told', () => {
    say(sales, 'قیمت را با هم ببندیم');
    expect(statusOf(() => readConversation(db, owner, cv))).toBe(403);
    expect(statusOf(() => say(owner, 'من می‌بینم'))).toBe(403);

    setSpaceMemberTx(db, owner, spaceId, 'u_owner', 'member');
    expect(texts(owner)).toEqual(['قیمت را با هم ببندیم']);
    expect(events(sales)).toEqual([{ type: 'joined', userId: 'u_owner', userName: 'کاربر u_owner', byUserId: 'u_owner', byName: 'کاربر u_owner' }]);
  });

  it('lets a follower read and not write', () => {
    setSpaceMemberTx(db, sales, spaceId, 'u_acc', 'follower');
    say(sales, 'برای اطلاع حسابداری');
    expect(texts(acc)).toEqual(['برای اطلاع حسابداری']);
    expect(readConversation(db, acc, cv).mayPost).toBe(false);
    expect(statusOf(() => say(acc, 'دیدم'))).toBe(403);
  });

  it('stops giving it to a person who is taken out, and says in the group that they went', () => {
    say(sales, 'سلام');
    removeSpaceMemberTx(db, sales, spaceId, 'u_buyer');
    expect(statusOf(() => readConversation(db, buyer, cv))).toBe(404);
    expect(listConversations(db, buyer)).toEqual([]);
    expect(events(sales)).toEqual([{ type: 'removed', userId: 'u_buyer', userName: 'کاربر u_buyer', byUserId: 'u_sales', byName: 'کاربر u_sales' }]);
  });

  it('refuses a person whose account is turned off', () => {
    say(sales, 'سلام');
    db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'").run();
    expect(statusOf(() => readConversation(db, buyer, cv))).toBe(404);
    expect(statusOf(() => say(buyer, 'هنوز هستم'))).toBe(404);
    expect(listConversations(db, buyer)).toEqual([]);
  });

  it('lets a person who joins later read what was said before, with nothing marked as new', () => {
    say(sales, 'یک');
    say(buyer, 'دو');
    setSpaceMemberTx(db, sales, spaceId, 'u_acc', 'member');
    expect(texts(acc)).toEqual(['یک', 'دو']);
    expect(summary(acc)).toMatchObject({ unread: 0, mentions: 0 });
    expect(events(acc)).toEqual([{ type: 'added', userId: 'u_acc', userName: 'کاربر u_acc', byUserId: 'u_sales', byName: 'کاربر u_sales' }]);
  });
});

describe('a closed group', () => {
  it('stays readable, takes nothing new, and says when it was closed and opened again', () => {
    say(sales, 'پیش از بستن');
    archiveSpaceTx(db, sales, spaceId);
    expect(texts(buyer)).toEqual(['پیش از بستن']);
    expect(readConversation(db, buyer, cv).mayPost).toBe(false);
    expect(statusOf(() => say(buyer, 'پس از بستن'))).toBe(409);

    restoreSpaceTx(db, sales, spaceId);
    say(buyer, 'پس از باز شدن');
    expect(texts(sales)).toEqual(['پیش از بستن', 'پس از باز شدن']);
    expect(events(sales).map((e) => e?.type)).toEqual(['closed', 'reopened']);
  });
});

describe('writing a message', () => {
  it('makes one message when the same one is sent twice from a weak connection', () => {
    const first = say(sales, 'فقط یک بار', { clientKey: 'k1' });
    const again = say(sales, 'فقط یک بار', { clientKey: 'k1' });
    expect(again.id).toBe(first.id);
    expect(again.seq).toBe(1);
    expect(storedRows()).toBe(1);
    // The key is the sender's own: the same key from another person is another message.
    expect(say(buyer, 'مال من', { clientKey: 'k1' }).seq).toBe(2);
  });

  it('refuses an empty message and one that is too long, and trims the rest', () => {
    expect(statusOf(() => say(sales, '   '))).toBe(400);
    expect(statusOf(() => say(sales, 'ا'.repeat(4001)))).toBe(400);
    expect(statusOf(() => say(sales, 42 as unknown as string))).toBe(400);
    expect(say(sales, '  سلام  ').body).toBe('سلام');
  });

  it('keeps a reply tied to the message it answers, which must be of the same conversation', () => {
    say(sales, 'کی می‌رسد؟');
    expect(say(buyer, 'فردا', { replyToSeq: 1 }).replyToSeq).toBe(1);
    expect(statusOf(() => say(buyer, 'به هیچ', { replyToSeq: 9 }))).toBe(400);
    expect(statusOf(() => say(buyer, 'به هیچ', { replyToSeq: 'x' }))).toBe(400);
    expect(readConversation(db, sales, cv).messages[1].replyToSeq).toBe(1);
  });

  it('names a colleague only if they read the group', () => {
    const named = say(sales, 'این را ببین', { mentionUserIds: ['u_buyer', 'u_buyer'] });
    expect(named.mentionUserIds).toEqual(['u_buyer']);
    for (const outsider of ['u_keeper', 'u_x', 'nobody']) {
      expect(statusOf(() => say(sales, 'تو هم ببین', { mentionUserIds: [outsider] }))).toBe(400);
    }
    expect(statusOf(() => say(sales, 'تو هم ببین', { mentionUserIds: 'u_buyer' }))).toBe(400);
    // Somebody who has left the group is no longer one of its readers.
    removeSpaceMemberTx(db, sales, spaceId, 'u_buyer');
    expect(statusOf(() => say(sales, 'کجایی؟', { mentionUserIds: ['u_buyer'] }))).toBe(400);
  });
});

describe('changing and taking back a message', () => {
  it('lets the writer change their message and keeps the earlier text for the people of the group', () => {
    const message = say(sales, 'بار پنجشنبه می‌رسد');
    const changed = editMessageTx(db, sales, message.id, { body: 'بار شنبه می‌رسد' });
    expect(changed).toMatchObject({ seq: 1, body: 'بار شنبه می‌رسد', edited: true, removed: false });
    expect(texts(buyer)).toEqual(['بار شنبه می‌رسد']);
    expect(messageRevisions(db, buyer, message.id).map((r) => r.body)).toEqual(['بار پنجشنبه می‌رسد']);
    // The same text again is not a change.
    editMessageTx(db, sales, message.id, { body: 'بار شنبه می‌رسد' });
    expect(messageRevisions(db, buyer, message.id)).toHaveLength(1);
  });

  it('lets nobody else change or take back a message, not the group manager either', () => {
    const message = say(buyer, 'قیمت خرید بالا رفته');
    expect(statusOf(() => editMessageTx(db, sales, message.id, { body: 'قیمت خوب است' }))).toBe(403);
    expect(statusOf(() => removeMessageTx(db, sales, message.id))).toBe(403);
    for (const outsider of [keeper, stranger, owner]) {
      expect(statusOf(() => editMessageTx(db, outsider, message.id, { body: 'x' }))).toBe(404);
      expect(statusOf(() => removeMessageTx(db, outsider, message.id))).toBe(404);
      expect(statusOf(() => messageRevisions(db, outsider, message.id))).toBe(404);
    }
    expect(texts(sales)).toEqual(['قیمت خرید بالا رفته']);
  });

  it('takes a message back for everybody: its place stays and its text is no longer given', () => {
    const message = say(sales, 'شمارهٔ کارت مشتری');
    editMessageTx(db, sales, message.id, { body: 'شمارهٔ کارت مشتری ۱۲۳' });
    const gone = removeMessageTx(db, sales, message.id);
    expect(gone).toMatchObject({ seq: 1, body: '', removed: true });
    const seen = readConversation(db, buyer, cv).messages[0];
    expect(seen).toMatchObject({ seq: 1, body: '', removed: true, mentionUserIds: [] });
    expect(messageRevisions(db, buyer, message.id)).toEqual([]);
    expect(JSON.stringify(readConversation(db, buyer, cv))).not.toContain('کارت');
    // The message's own row no longer holds it either.
    expect(db.prepare('SELECT body FROM conversation_messages WHERE id = ?').get(message.id)).toEqual({ body: '' });
    // Once taken back it is not changed again.
    expect(statusOf(() => editMessageTx(db, sales, message.id, { body: 'برگشت' }))).toBe(409);
  });

  it('leaves what the group itself said (who came, who went) as it is', () => {
    setSpaceMemberTx(db, sales, spaceId, 'u_acc', 'member');
    const note = readConversation(db, sales, cv).messages.find((m) => m.kind === 'event')!;
    expect(statusOf(() => editMessageTx(db, sales, note.id, { body: 'کسی نیامد' }))).toBe(404);
    expect(statusOf(() => removeMessageTx(db, sales, note.id))).toBe(404);
    expect(events(buyer)).toHaveLength(1);
  });

  it('changes nothing in a closed group', () => {
    const message = say(sales, 'پیش از بستن');
    archiveSpaceTx(db, sales, spaceId);
    expect(statusOf(() => editMessageTx(db, sales, message.id, { body: 'پس از بستن' }))).toBe(409);
    expect(statusOf(() => removeMessageTx(db, sales, message.id))).toBe(409);
  });
});

describe('what is new for each person', () => {
  it('counts the messages of others after the last one seen, and the ones that name the person', () => {
    say(sales, 'یک');
    say(sales, 'دو', { mentionUserIds: ['u_buyer'] });
    say(buyer, 'سه');
    expect(summary(buyer)).toMatchObject({ lastSeq: 3, lastReadSeq: 0, unread: 2, mentions: 1 });
    expect(summary(sales)).toMatchObject({ unread: 1, mentions: 0 });

    markConversationReadTx(db, buyer, cv, 2);
    expect(summary(buyer)).toMatchObject({ lastReadSeq: 2, unread: 0, mentions: 0 });
    // It never goes back, and never past the last message.
    markConversationReadTx(db, buyer, cv, 1);
    markConversationReadTx(db, sales, cv, 99);
    expect(summary(buyer)?.lastReadSeq).toBe(2);
    expect(summary(sales)).toMatchObject({ lastReadSeq: 3, unread: 0 });
    expect(readConversation(db, sales, cv).lastReadSeq).toBe(3);
  });

  it('does not count a message that was taken back', () => {
    const message = say(sales, 'اشتباه', { mentionUserIds: ['u_buyer'] });
    removeMessageTx(db, sales, message.id);
    expect(summary(buyer)).toMatchObject({ unread: 0, mentions: 0 });
  });
});

describe('a long conversation', () => {
  it('gives the newest messages first, and earlier or later ones on request', () => {
    for (const n of [1, 2, 3, 4, 5]) say(sales, `پیام ${n}`);
    const newest = readConversation(db, buyer, cv, { limit: 2 });
    expect(newest.messages.map((m) => m.seq)).toEqual([4, 5]);
    expect(newest.hasEarlier).toBe(true);
    const earlier = readConversation(db, buyer, cv, { beforeSeq: 4, limit: 2 });
    expect(earlier.messages.map((m) => m.seq)).toEqual([2, 3]);
    expect(earlier.hasEarlier).toBe(true);
    expect(readConversation(db, buyer, cv, { beforeSeq: 2 })).toMatchObject({ hasEarlier: false });
    expect(readConversation(db, buyer, cv, { afterSeq: 3 }).messages.map((m) => m.seq)).toEqual([4, 5]);
    expect(readConversation(db, buyer, cv, { afterSeq: 5 }).messages).toEqual([]);
  });
});

describe('where conversations are kept', () => {
  it('counts them as the group\'s own data', () => {
    for (const table of ['conversations', 'conversation_messages', 'conversation_message_revisions', 'conversation_reads']) {
      expect(DATA_CLASS[table]).toBe('shared_team');
    }
  });

  it('keeps every row under its business', () => {
    say(sales, 'سلام');
    markConversationReadTx(db, buyer, cv, 1);
    for (const table of ['conversations', 'conversation_messages', 'conversation_reads']) {
      const rows = db.prepare(`SELECT business_id FROM ${table}`).all() as Array<{ business_id: string }>;
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.business_id === sales.businessId)).toBe(true);
    }
  });
});
