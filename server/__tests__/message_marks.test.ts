import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { conversationIdOfRecord, conversationIdOfSpace, PINS_MAX, REACTIONS } from '../../src/types/conversations.ts';
import { createBackup } from '../services/backupService.ts';
import {
  listBookmarks,
  listPins,
  openDirectConversationTx,
  postMessageTx,
  readConversation,
  removeMessageTx,
  setBookmarkTx,
  setPinTx,
  setReactionTx,
  talkMark,
} from '../services/conversationService.ts';
import { DATA_CLASS } from '../services/dataClasses.ts';
import { archiveSpaceTx, createSpaceTx, removeSpaceMemberTx, setSpaceMemberTx } from '../services/spaceService.ts';
import { addMember, BIZ, makeTeamDb, NOW, statusOf, type TeamActor } from './helpers/teamFixture.ts';

/**
 * Three small things a reader does with a message. A reaction and a pin are seen by everybody who
 * reads the conversation, so only somebody who may write there makes them. A bookmark is the
 * person's own: nobody else is ever told of it, whatever their role, and no backup but theirs holds it.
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
  spaceId = createSpaceTx(db, sales, { name: 'نمایشگاه پاییز', kind: 'project', memberUserIds: ['u_buyer'] }).id;
  cv = conversationIdOfSpace(spaceId);
});

const say = (by: TeamActor, body: string, where = cv) => postMessageTx(db, by, where, { body });
const seen = (asker: TeamActor, where = cv) => readConversation(db, asker, where).messages.filter((m) => m.kind === 'text');
const react = (by: TeamActor, messageId: string, emoji: unknown, on: unknown = true) => setReactionTx(db, by, messageId, { emoji, on });
const pin = (by: TeamActor, messageId: string, on: unknown = true) => setPinTx(db, by, messageId, { on });
const keep = (by: TeamActor, messageId: string, on: unknown = true) => setBookmarkTx(db, by, messageId, { on });
const rows = (table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const [LIKE, DONE] = REACTIONS;

describe('a new message', () => {
  it('carries no reaction, is not pinned and is nobody\'s bookmark', () => {
    expect(say(sales, 'بار فردا می‌رسد')).toMatchObject({ reactions: [], pinned: false, bookmarked: false });
    expect(seen(buyer)[0]).toMatchObject({ reactions: [], pinned: false, bookmarked: false });
  });
});

describe('reacting to a message', () => {
  it('shows every reader who reacted with what, and which are the asker\'s own', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    expect(react(buyer, m.id, LIKE).reactions).toEqual([{ emoji: LIKE, count: 1, mine: true, names: ['کاربر u_buyer'] }]);
    react(sales, m.id, LIKE);
    react(sales, m.id, DONE);
    expect(seen(sales)[0].reactions).toEqual([
      { emoji: LIKE, count: 2, mine: true, names: ['کاربر u_buyer', 'کاربر u_sales'] },
      { emoji: DONE, count: 1, mine: true, names: ['کاربر u_sales'] },
    ]);
    expect(seen(buyer)[0].reactions.map((r) => [r.emoji, r.count, r.mine])).toEqual([[LIKE, 2, true], [DONE, 1, false]]);
  });

  it('lists the reactions in the order the app offers them, whoever came first', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    react(sales, m.id, REACTIONS[3]);
    react(buyer, m.id, REACTIONS[1]);
    expect(seen(sales)[0].reactions.map((r) => r.emoji)).toEqual([REACTIONS[1], REACTIONS[3]]);
  });

  it('counts one person once for one reaction, however often it is sent', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    react(buyer, m.id, LIKE);
    expect(react(buyer, m.id, LIKE).reactions).toEqual([{ emoji: LIKE, count: 1, mine: true, names: ['کاربر u_buyer'] }]);
    expect(rows('conversation_reactions')).toBe(1);
  });

  it('is taken back by the person who made it, and only theirs goes', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    react(buyer, m.id, LIKE);
    react(sales, m.id, LIKE);
    react(sales, m.id, DONE);
    expect(react(buyer, m.id, LIKE, false).reactions).toEqual([
      { emoji: LIKE, count: 1, mine: false, names: ['کاربر u_sales'] },
      { emoji: DONE, count: 1, mine: false, names: ['کاربر u_sales'] },
    ]);
    // One of a person's two reactions goes, the other stays.
    expect(react(sales, m.id, DONE, false).reactions).toEqual([{ emoji: LIKE, count: 1, mine: true, names: ['کاربر u_sales'] }]);
    // Taking back what was never given changes nothing.
    expect(react(buyer, m.id, DONE, false).reactions).toHaveLength(1);
    expect(rows('conversation_reactions')).toBe(1);
  });

  it('takes only the reactions the app offers, and a plain yes or no', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    expect(statusOf(() => react(buyer, m.id, '💣'))).toBe(400);
    expect(statusOf(() => react(buyer, m.id, 'خوب'))).toBe(400);
    expect(statusOf(() => react(buyer, m.id, undefined))).toBe(400);
    expect(statusOf(() => react(buyer, m.id, [LIKE]))).toBe(400);
    expect(statusOf(() => react(buyer, m.id, LIKE, 'yes'))).toBe(400);
    expect(statusOf(() => setReactionTx(db, buyer, m.id, { emoji: LIKE, on: undefined }))).toBe(400);
    expect(statusOf(() => react(buyer, m.id, LIKE, null))).toBe(400);
    expect(rows('conversation_reactions')).toBe(0);
  });

  it('is for the people who may write there: not a follower, nobody outside, nobody in a closed group', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    setSpaceMemberTx(db, sales, spaceId, 'u_acc', 'follower');
    expect(statusOf(() => react(acc, m.id, LIKE))).toBe(403);
    expect(statusOf(() => react(keeper, m.id, LIKE))).toBe(404);
    // Whoever runs the business is not one of the group's people.
    expect(statusOf(() => react(owner, m.id, LIKE))).toBe(404);
    expect(statusOf(() => react(stranger, m.id, LIKE))).toBe(404);
    expect(statusOf(() => react(buyer, 'msg_nothing', LIKE))).toBe(404);
    react(buyer, m.id, LIKE);
    archiveSpaceTx(db, sales, spaceId);
    expect(statusOf(() => react(sales, m.id, DONE))).toBe(409);
    expect(statusOf(() => react(buyer, m.id, LIKE, false))).toBe(409);
    // What was there stays readable.
    expect(seen(sales)[0].reactions.map((r) => r.emoji)).toEqual([LIKE]);
  });

  it('is not made on what the group itself said, nor on a message that was taken back', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    setSpaceMemberTx(db, sales, spaceId, 'u_acc', 'member');
    const joined = readConversation(db, sales, cv).messages.find((x) => x.kind === 'event');
    expect(joined).toBeTruthy();
    expect(statusOf(() => react(buyer, joined!.id, LIKE))).toBe(404);
    react(buyer, m.id, LIKE);
    removeMessageTx(db, sales, m.id);
    expect(statusOf(() => react(buyer, m.id, DONE))).toBe(409);
    expect(statusOf(() => react(buyer, m.id, LIKE, false))).toBe(409);
  });

  it('goes with the message when its writer takes it back', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    react(buyer, m.id, LIKE);
    expect(removeMessageTx(db, sales, m.id).reactions).toEqual([]);
    expect(seen(buyer)[0].reactions).toEqual([]);
    expect(rows('conversation_reactions')).toBe(0);
  });

  it('stays after the person who made it leaves, and they can no longer change it', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    react(buyer, m.id, LIKE);
    removeSpaceMemberTx(db, sales, spaceId, 'u_buyer');
    expect(statusOf(() => react(buyer, m.id, LIKE, false))).toBe(404);
    expect(seen(sales)[0].reactions).toEqual([{ emoji: LIKE, count: 1, mine: false, names: ['کاربر u_buyer'] }]);
  });

  it('moves the mark of the people who read the conversation, and of nobody else', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    const before = { buyer: talkMark(db, buyer), keeper: talkMark(db, keeper) };
    react(sales, m.id, LIKE);
    expect(talkMark(db, buyer)).not.toBe(before.buyer);
    expect(talkMark(db, keeper)).toBe(before.keeper);
    // Sending the same again is nothing new.
    const after = talkMark(db, buyer);
    react(sales, m.id, LIKE);
    expect(talkMark(db, buyer)).toBe(after);
  });

  it('is not counted as something new to read', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    const before = readConversation(db, sales, cv).lastSeq;
    react(buyer, m.id, LIKE);
    expect(readConversation(db, sales, cv).lastSeq).toBe(before);
  });
});

describe('pinning a message', () => {
  it('shows the pin to every reader, with who pinned it, newest pin first', () => {
    const first = say(sales, 'نشانی غرفه: سالن ۳۸، ردیف ب');
    const second = say(buyer, 'شمارهٔ راننده را اینجا می‌گذارم');
    expect(pin(buyer, first.id)).toMatchObject({ id: first.id, pinned: true });
    pin(sales, second.id);
    const pins = listPins(db, sales, cv);
    expect(pins.map((p) => [p.message.body, p.pinnedByUserId, p.pinnedByName])).toEqual([
      ['شمارهٔ راننده را اینجا می‌گذارم', 'u_sales', 'کاربر u_sales'],
      ['نشانی غرفه: سالن ۳۸، ردیف ب', 'u_buyer', 'کاربر u_buyer'],
    ]);
    expect(pins[0].pinnedAtIso >= pins[1].pinnedAtIso).toBe(true);
    expect(pins[0].message).toMatchObject({ pinned: true, mine: false, authorName: 'کاربر u_buyer' });
    expect(seen(buyer).map((m) => m.pinned)).toEqual([true, true]);
    // A pin belongs to its own conversation and shows in no other.
    const dm = openDirectConversationTx(db, sales, { userIds: ['u_buyer'] }).id;
    say(sales, 'سلام', dm);
    expect(listPins(db, sales, dm)).toEqual([]);
  });

  it('keeps who pinned first when it is pinned again, and unpins for everybody', () => {
    const m = say(sales, 'نشانی غرفه');
    pin(buyer, m.id);
    pin(sales, m.id);
    expect(listPins(db, sales, cv).map((p) => p.pinnedByUserId)).toEqual(['u_buyer']);
    expect(pin(sales, m.id, false)).toMatchObject({ pinned: false });
    expect(listPins(db, buyer, cv)).toEqual([]);
    expect(pin(sales, m.id, false).pinned).toBe(false);
    expect(statusOf(() => pin(sales, m.id, 'no'))).toBe(400);
  });

  it('is for the people who may write there', () => {
    const m = say(sales, 'نشانی غرفه');
    setSpaceMemberTx(db, sales, spaceId, 'u_acc', 'follower');
    expect(statusOf(() => pin(acc, m.id))).toBe(403);
    expect(statusOf(() => pin(keeper, m.id))).toBe(404);
    expect(statusOf(() => pin(owner, m.id))).toBe(404);
    expect(statusOf(() => pin(stranger, m.id))).toBe(404);
    pin(buyer, m.id);
    // A follower reads the pins like everything else.
    expect(listPins(db, acc, cv)).toHaveLength(1);
    expect(statusOf(() => listPins(db, keeper, cv))).toBe(404);
    expect(statusOf(() => listPins(db, owner, cv))).toBe(403);
    expect(statusOf(() => listPins(db, stranger, cv))).toBe(404);
    archiveSpaceTx(db, sales, spaceId);
    expect(statusOf(() => pin(sales, m.id, false))).toBe(409);
    expect(listPins(db, sales, cv)).toHaveLength(1);
  });

  it('holds so many in one conversation and says so at the next', () => {
    // What is pinned somewhere else is not counted here.
    const dm = openDirectConversationTx(db, sales, { userIds: ['u_buyer'] }).id;
    pin(sales, say(sales, 'سلام', dm).id);
    const messages = Array.from({ length: PINS_MAX + 1 }, (_, i) => say(sales, `پیام ${i + 1}`));
    messages.slice(0, PINS_MAX).forEach((m) => pin(sales, m.id));
    expect(statusOf(() => pin(sales, messages[PINS_MAX].id))).toBe(409);
    // Only a new pin is refused: taking a pin off one that has none is nothing, and is not refused.
    expect(pin(sales, messages[PINS_MAX].id, false).pinned).toBe(false);
    // One that is already pinned is no new pin.
    expect(pin(buyer, messages[0].id).pinned).toBe(true);
    pin(sales, messages[0].id, false);
    expect(pin(sales, messages[PINS_MAX].id).pinned).toBe(true);
    expect(listPins(db, sales, cv)).toHaveLength(PINS_MAX);
  });

  it('comes off when the writer takes the message back, and a taken-back message is not pinned', () => {
    const m = say(sales, 'نشانی غرفه');
    pin(buyer, m.id);
    expect(removeMessageTx(db, sales, m.id).pinned).toBe(false);
    expect(listPins(db, buyer, cv)).toEqual([]);
    expect(rows('conversation_pins')).toBe(0);
    expect(statusOf(() => pin(buyer, m.id))).toBe(409);
  });

  it('moves the mark of the readers when it changes, and not when it does not', () => {
    const m = say(sales, 'نشانی غرفه');
    const before = talkMark(db, buyer);
    pin(sales, m.id);
    const pinned = talkMark(db, buyer);
    expect(pinned).not.toBe(before);
    pin(sales, m.id);
    expect(talkMark(db, buyer)).toBe(pinned);
    pin(sales, m.id, false);
    expect(talkMark(db, buyer)).not.toBe(pinned);
  });

  it('answers with nothing for a conversation where nothing was said yet', () => {
    const empty = createSpaceTx(db, sales, { name: 'گروه تازه', kind: 'project', memberUserIds: [] }).id;
    expect(db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(conversationIdOfSpace(empty))).toBeUndefined();
    expect(listPins(db, sales, conversationIdOfSpace(empty))).toEqual([]);
  });
});

describe('bookmarking a message', () => {
  it('is seen by the person who made it and by nobody else', () => {
    const m = say(sales, 'شمارهٔ حساب تأمین‌کننده را بعداً لازم دارم');
    expect(keep(buyer, m.id)).toMatchObject({ id: m.id, bookmarked: true });
    expect(seen(buyer)[0].bookmarked).toBe(true);
    expect(seen(sales)[0].bookmarked).toBe(false);
    expect(listBookmarks(db, sales)).toEqual([]);
    setSpaceMemberTx(db, owner, spaceId, 'u_owner', 'manager');
    expect(seen(owner)[0].bookmarked).toBe(false);
    expect(listBookmarks(db, owner)).toEqual([]);
  });

  it('tells nobody: no mark moves', () => {
    const m = say(sales, 'شمارهٔ حساب');
    const before = { sales: talkMark(db, sales), buyer: talkMark(db, buyer) };
    keep(buyer, m.id);
    expect(talkMark(db, sales)).toBe(before.sales);
    expect(talkMark(db, buyer)).toBe(before.buyer);
  });

  it('lists the person\'s own, newest first, each with where it was said', () => {
    const inGroup = say(sales, 'شمارهٔ حساب');
    const dm = openDirectConversationTx(db, buyer, { userIds: ['u_sales'] }).id;
    const inDirect = say(sales, 'قیمت تازه را فردا می‌گویم', dm);
    const party = conversationIdOfRecord('party', 'pty_sup');
    const onRecord = say(buyer, 'این تأمین‌کننده دیر می‌فرستد', party);
    keep(buyer, inGroup.id);
    keep(buyer, inDirect.id);
    keep(buyer, onRecord.id);
    keep(buyer, inGroup.id);
    const mine = listBookmarks(db, buyer);
    expect(mine.map((b) => [b.conversationId, b.kind, b.message.body])).toEqual([
      [party, 'record', 'این تأمین‌کننده دیر می‌فرستد'],
      [dm, 'direct', 'قیمت تازه را فردا می‌گویم'],
      [cv, 'space', 'شمارهٔ حساب'],
    ]);
    expect(mine[0]).toMatchObject({ spaceId: null, record: { type: 'party', id: 'pty_sup', label: 'تأمین‌کننده' }, people: [] });
    expect(mine[1].people.map((p) => p.userId).sort()).toEqual(['u_buyer', 'u_sales']);
    expect(mine[2]).toMatchObject({ spaceId, people: [] });
    expect(mine[2].record).toBeUndefined();
    expect(mine.every((b) => b.message.bookmarked)).toBe(true);
    expect(mine[0].savedAtIso >= mine[2].savedAtIso).toBe(true);
  });

  it('is open to anybody who reads, a follower and a closed group included', () => {
    const m = say(sales, 'شمارهٔ حساب');
    setSpaceMemberTx(db, sales, spaceId, 'u_acc', 'follower');
    expect(keep(acc, m.id).bookmarked).toBe(true);
    archiveSpaceTx(db, sales, spaceId);
    expect(keep(buyer, m.id).bookmarked).toBe(true);
    expect(keep(buyer, m.id, false).bookmarked).toBe(false);
    expect(listBookmarks(db, buyer)).toEqual([]);
    expect(listBookmarks(db, acc)).toHaveLength(1);
  });

  it('is not made by somebody who may not read the message', () => {
    const m = say(sales, 'شمارهٔ حساب');
    expect(statusOf(() => keep(keeper, m.id))).toBe(404);
    expect(statusOf(() => keep(owner, m.id))).toBe(404);
    expect(statusOf(() => keep(stranger, m.id))).toBe(404);
    expect(statusOf(() => keep(buyer, 'msg_nothing'))).toBe(404);
    expect(statusOf(() => keep(buyer, m.id, 1))).toBe(400);
    expect(rows('conversation_bookmarks')).toBe(0);
  });

  it('shows nothing of a conversation the person has left, and gives it back if they return', () => {
    const m = say(sales, 'شمارهٔ حساب');
    keep(buyer, m.id);
    removeSpaceMemberTx(db, sales, spaceId, 'u_buyer');
    expect(listBookmarks(db, buyer)).toEqual([]);
    expect(statusOf(() => keep(buyer, m.id, false))).toBe(404);
    setSpaceMemberTx(db, sales, spaceId, 'u_buyer', 'member');
    expect(listBookmarks(db, buyer).map((b) => b.message.body)).toEqual(['شمارهٔ حساب']);
  });

  it('shows nothing to a person whose account is off', () => {
    const m = say(sales, 'شمارهٔ حساب');
    keep(buyer, m.id);
    db.prepare('UPDATE user_policies SET active = 0 WHERE user_id = ?').run('u_buyer');
    expect(listBookmarks(db, buyer)).toEqual([]);
  });

  it('goes when the writer takes the message back', () => {
    const m = say(sales, 'شمارهٔ حساب');
    keep(buyer, m.id);
    removeMessageTx(db, sales, m.id);
    expect(listBookmarks(db, buyer)).toEqual([]);
    expect(rows('conversation_bookmarks')).toBe(0);
    expect(statusOf(() => keep(buyer, m.id))).toBe(409);
  });

  it('keeps the changed text of a message, not the text it had when it was bookmarked', () => {
    const m = say(sales, 'شمارهٔ حساب ۱۲۳');
    keep(buyer, m.id);
    db.prepare("UPDATE conversation_messages SET body = 'شمارهٔ حساب ۴۵۶', edited_at_iso = ? WHERE id = ?").run(NOW, m.id);
    expect(listBookmarks(db, buyer)[0].message).toMatchObject({ body: 'شمارهٔ حساب ۴۵۶', edited: true });
  });
});

describe('another business', () => {
  it('reaches nothing here, and its own marks are its own', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    react(buyer, m.id, LIKE);
    pin(buyer, m.id);
    keep(buyer, m.id);
    // A row of another business that points at this message is not counted here.
    db.prepare("INSERT INTO conversation_reactions (message_id, business_id, conversation_id, user_id, emoji, created_at_iso) VALUES (?, 'biz_x', ?, 'u_x', ?, ?)").run(m.id, cv, DONE, NOW);
    db.prepare("INSERT INTO conversation_bookmarks (user_id, message_id, business_id, conversation_id, created_at_iso) VALUES ('u_x', ?, 'biz_x', ?, ?)").run(m.id, cv, NOW);
    expect(seen(sales)[0].reactions.map((r) => r.emoji)).toEqual([LIKE]);
    expect(listBookmarks(db, stranger)).toEqual([]);
    expect(statusOf(() => listPins(db, stranger, cv))).toBe(404);
  });
});

describe('a backup', () => {
  const tablesOf = (maker: TeamActor): Record<string, { columns: string[]; rows: unknown[][] }> =>
    JSON.parse(gunzipSync(createBackup(db, { businessId: BIZ, userId: maker.userId })).toString('utf8')).tables;
  const column = (tables: ReturnType<typeof tablesOf>, table: string, name: string): unknown[] => {
    const at = tables[table].columns.indexOf(name);
    return tables[table].rows.map((row) => row[at]);
  };

  it('holds only the bookmarks of whoever makes it', () => {
    const m = say(sales, 'شمارهٔ حساب');
    keep(buyer, m.id);
    keep(sales, m.id);
    setSpaceMemberTx(db, owner, spaceId, 'u_owner', 'manager');
    expect(column(tablesOf(owner), 'conversation_bookmarks', 'user_id')).toEqual([]);
    expect(column(tablesOf(buyer), 'conversation_bookmarks', 'user_id')).toEqual(['u_buyer']);
  });

  it('holds the reactions and pins of a group, and of a direct conversation only for its own people', () => {
    const m = say(sales, 'بار فردا می‌رسد');
    react(buyer, m.id, LIKE);
    pin(buyer, m.id);
    const dm = openDirectConversationTx(db, sales, { userIds: ['u_buyer'] }).id;
    const secret = say(sales, 'بین خودمان', dm);
    react(buyer, secret.id, DONE);
    pin(sales, secret.id);

    const others = tablesOf(owner);
    expect(column(others, 'conversation_reactions', 'conversation_id')).toEqual([cv]);
    expect(column(others, 'conversation_pins', 'conversation_id')).toEqual([cv]);
    const own = tablesOf(sales);
    expect(column(own, 'conversation_reactions', 'conversation_id').sort()).toEqual([cv, dm].sort());
    expect(column(own, 'conversation_pins', 'conversation_id').sort()).toEqual([cv, dm].sort());
  });
});

describe('where these are kept', () => {
  it('is three tables with a kind: two of the team, one of the person', () => {
    expect(DATA_CLASS.conversation_reactions).toBe('shared_team');
    expect(DATA_CLASS.conversation_pins).toBe('shared_team');
    expect(DATA_CLASS.conversation_bookmarks).toBe('private_personal');
  });
});
