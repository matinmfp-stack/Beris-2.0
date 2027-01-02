import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { conversationIdOfRecord, conversationIdOfSpace, REACTIONS, type ConversationMessage } from '../../src/types/conversations.ts';
import { MIGRATIONS, runMigrations } from '../migrations.ts';
import { createBackup } from '../services/backupService.ts';
import { completeUploadTx, openFile, putChunkTx, startUploadTx } from '../services/conversationFiles.ts';
import {
  editMessageTx,
  listBookmarks,
  listConversations,
  listPins,
  messageRevisions,
  moveMessageTx,
  movePlaces,
  openDirectConversationTx,
  postMessageTx,
  readConversation,
  removeMessageTx,
  searchConversations,
  setBookmarkTx,
  setPinTx,
  setReactionTx,
  talkMark,
} from '../services/conversationService.ts';
import { archiveSpaceTx, createSpaceTx, removeSpaceMemberTx, setSpaceMemberTx } from '../services/spaceService.ts';
import { addMember, BIZ, makeTeamDb, NOW, statusOf, type TeamActor } from './helpers/teamFixture.ts';

/**
 * Taking a message to the conversation it belongs in. The message itself goes (its id, its files,
 * what it said before), a line stays in its old place, and nothing said in one place is told to
 * somebody who does not read that place: not its name, not the earlier words of the message.
 *
 * The people: sales arranges both groups; buyer is in both; keeper reads only the first and the
 * accountant only the second; whoever runs the business is in neither until they join.
 */
let db: DatabaseSync;
let owner: TeamActor, sales: TeamActor, buyer: TeamActor, keeper: TeamActor, acc: TeamActor, stranger: TeamActor;
let spaceA = '', spaceB = '', cvA = '', cvB = '', dm = '';

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  keeper = addMember(db, { id: 'u_keeper', role: 'warehouse' });
  acc = addMember(db, { id: 'u_acc', role: 'accountant' });
  db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  db.prepare("INSERT INTO conversations (id, business_id, kind, last_seq, created_at_iso) VALUES ('dm_other', 'biz_x', 'direct', 0, ?)").run(NOW);
  db.prepare("INSERT INTO conversation_members (conversation_id, business_id, user_id, added_at_iso) VALUES ('dm_other', 'biz_x', 'u_x', ?)").run(NOW);
  stranger = { userId: 'u_x', businessId: 'biz_x', name: 'بیگانه', role: 'owner' };
  spaceA = createSpaceTx(db, sales, { name: 'نمایشگاه پاییز', kind: 'project', memberUserIds: ['u_buyer', 'u_keeper'] }).id;
  spaceB = createSpaceTx(db, sales, { name: 'سفارش‌ها', kind: 'project', memberUserIds: ['u_buyer', 'u_acc'] }).id;
  cvA = conversationIdOfSpace(spaceA);
  cvB = conversationIdOfSpace(spaceB);
  dm = openDirectConversationTx(db, sales, { userIds: ['u_buyer'] }).id;
});

const say = (by: TeamActor, body: string, where = cvA, more: Record<string, unknown> = {}) => postMessageTx(db, by, where, { body, ...more });
const move = (by: TeamActor, messageId: string, to: unknown = cvB) => moveMessageTx(db, by, messageId, { toConversationId: to });
const page = (asker: TeamActor, where: string): ConversationMessage[] => readConversation(db, asker, where).messages;
const at = (asker: TeamActor, where: string, seq: number): ConversationMessage => page(asker, where).find((m) => m.seq === seq)!;
const inPlace = (asker: TeamActor, where: string, id: string): ConversationMessage => page(asker, where).find((m) => m.id === id)!;
const texts = (asker: TeamActor, where: string): string[] => page(asker, where).filter((m) => m.kind === 'text').map((m) => m.body);
const unread = (who: TeamActor, where: string): number | undefined => listConversations(db, who).find((c) => c.id === where)?.unread;
const lastSeq = (who: TeamActor, where: string): number => readConversation(db, who, where).lastSeq;
const count = (sql: string, ...args: string[]): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args) as { n: number }).n;
const turnOff = (userId: string) => db.prepare('UPDATE user_policies SET active = 0 WHERE user_id = ?').run(userId);
/** Makes a message one that was written long ago, so that the moment it is moved is never the moment it was written. */
const LONG_AGO = '2020-03-04T05:06:07.000Z';
const writtenLongAgo = (messageId: string) => db.prepare('UPDATE conversation_messages SET created_at_iso = ? WHERE id = ?').run(LONG_AGO, messageId);
const PLACE_A = () => ({ conversationId: cvA, kind: 'space', spaceId: spaceA, people: [], name: 'نمایشگاه پاییز' });
const PLACE_B = () => ({ conversationId: cvB, kind: 'space', spaceId: spaceB, people: [], name: 'سفارش‌ها' });
const upload = (by: TeamActor, where: string, name: string): string => {
  const bytes = new Uint8Array(300);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const begun = startUploadTx(db, by, where, { name, size: bytes.length });
  putChunkTx(db, by, begun.id, 0, bytes);
  return completeUploadTx(db, by, begun.id).id;
};

describe('moving a message to another conversation', () => {
  it('takes the message itself, with its id and its words, to the end of that conversation', () => {
    const first = say(buyer, 'فاکتور دوازده آماده است');
    say(sales, 'دیدم');
    const endOfB = lastSeq(sales, cvB);
    const moved = move(buyer, first.id);
    expect(moved).toMatchObject({
      id: first.id, seq: endOfB + 1, kind: 'text', body: 'فاکتور دوازده آماده است', authorUserId: 'u_buyer', mine: true, removed: false, edited: false,
    });
    expect(lastSeq(acc, cvB)).toBe(endOfB + 1);
    const there = page(acc, cvB);
    expect(there[there.length - 1]).toMatchObject({ id: first.id, body: 'فاکتور دوازده آماده است', authorName: 'کاربر u_buyer', mine: false });
    expect(texts(keeper, cvA)).toEqual(['دیدم']);
  });

  it('says on the message where it was brought from, by whom, and when it was written', () => {
    const first = say(buyer, 'فاکتور دوازده آماده است');
    writtenLongAgo(first.id);
    const moved = move(sales, first.id);
    // With the number of the line left there, for somebody who wants to see where it stood.
    expect(moved.moved).toEqual({
      from: { ...PLACE_A(), seq: first.seq }, byUserId: 'u_sales', byName: 'کاربر u_sales', movedAtIso: moved.createdAtIso, writtenAtIso: LONG_AGO,
    });
    // Where it arrives it stands at the moment it arrived, after what was there.
    expect(Date.parse(moved.createdAtIso)).toBeGreaterThan(Date.parse(LONG_AGO));
    // A message that was never moved says nothing of the kind.
    expect(say(sales, 'دیدم').moved).toBeUndefined();
  });

  it('leaves a line in its old place, under the same number, that says whose message was moved by whom', () => {
    const before = say(sales, 'یک');
    const first = say(buyer, 'فاکتور دوازده آماده است');
    const after = say(sales, 'سه');
    writtenLongAgo(first.id);
    const end = lastSeq(sales, cvA);
    const moved = move(sales, first.id);
    const line = at(buyer, cvA, first.seq);
    expect(line).toMatchObject({ kind: 'event', body: '', files: [], reactions: [], pinned: false, bookmarked: false, createdAtIso: LONG_AGO });
    expect(line.id).not.toBe(first.id);
    expect(line.event).toEqual({
      type: 'moved', userId: 'u_buyer', userName: 'کاربر u_buyer', byUserId: 'u_sales', byName: 'کاربر u_sales', movedTo: { ...PLACE_B(), seq: moved.seq },
    });
    // Nothing else in the old place moved.
    expect(lastSeq(sales, cvA)).toBe(end);
    expect(at(buyer, cvA, before.seq).id).toBe(before.id);
    expect(at(buyer, cvA, after.seq).id).toBe(after.id);
    expect(count("conversation_messages WHERE conversation_id = ? AND kind = 'event' AND event_json LIKE '%moved%'", cvA)).toBe(1);
  });

  it('tells where it went only to somebody who reads that place', () => {
    const first = say(buyer, 'فاکتور دوازده آماده است');
    move(buyer, first.id);
    expect(at(keeper, cvA, first.seq).event).toMatchObject({ type: 'moved', userName: 'کاربر u_buyer', byName: 'کاربر u_buyer', movedTo: null });
    expect(at(sales, cvA, first.seq).event?.movedTo).toMatchObject({ conversationId: cvB, name: 'سفارش‌ها' });
  });

  it('tells where it came from only to somebody who reads that place', () => {
    const first = say(buyer, 'فاکتور دوازده آماده است');
    move(buyer, first.id);
    expect(inPlace(acc, cvB, first.id).moved).toMatchObject({ from: null, byName: 'کاربر u_buyer', writtenAtIso: first.createdAtIso });
    expect(inPlace(sales, cvB, first.id).moved?.from).toEqual({ ...PLACE_A(), seq: first.seq });
    // The answer is today's: somebody taken out of the first group is told its name no longer.
    setSpaceMemberTx(db, sales, spaceA, 'u_buyer', 'follower');
    expect(inPlace(buyer, cvB, first.id).moved?.from).toEqual({ ...PLACE_A(), seq: first.seq });
    removeSpaceMemberTx(db, sales, spaceA, 'u_buyer');
    expect(inPlace(buyer, cvB, first.id).moved?.from).toBeNull();
  });

  it('is new where it arrives and no longer where it was', () => {
    const first = say(buyer, 'فاکتور دوازده آماده است');
    expect(unread(keeper, cvA)).toBe(1);
    move(sales, first.id);
    expect(unread(keeper, cvA)).toBe(0);
    expect(unread(acc, cvB)).toBe(1);
    // Not for its writer, and not for the one who brought it and had read all that was there.
    expect(unread(buyer, cvB)).toBe(0);
    expect(unread(sales, cvB)).toBe(0);
  });

  it('leaves what the mover had not read there unread', () => {
    say(acc, 'حساب بسته شد', cvB);
    const first = say(sales, 'فاکتور دوازده آماده است');
    move(sales, first.id);
    expect(unread(sales, cvB)).toBe(1);
  });

  it('moves the mark of the people of both places, and of nobody else', () => {
    const first = say(buyer, 'فاکتور دوازده آماده است');
    const before = { keeper: talkMark(db, keeper), acc: talkMark(db, acc), owner: talkMark(db, owner) };
    move(buyer, first.id);
    expect(talkMark(db, keeper)).not.toBe(before.keeper);
    expect(talkMark(db, acc)).not.toBe(before.acc);
    expect(talkMark(db, owner)).toBe(before.owner);
  });
});

describe('who may move a message', () => {
  it('its writer, and whoever arranges the group it was written in', () => {
    const own = say(buyer, 'یک');
    expect(statusOf(() => move(buyer, own.id))).toBe('ok');
    const theirs = say(buyer, 'دو');
    expect(statusOf(() => move(sales, theirs.id))).toBe('ok');
    // Whoever runs the business arranges a group once they are in it.
    const third = say(buyer, 'سه');
    expect(statusOf(() => move(owner, third.id))).toBe(404);
    setSpaceMemberTx(db, sales, spaceA, 'u_owner', 'member');
    setSpaceMemberTx(db, sales, spaceB, 'u_owner', 'member');
    expect(statusOf(() => move(owner, third.id))).toBe('ok');
  });

  it('not another member, who learns nothing about the place asked for', () => {
    const theirs = say(buyer, 'یک');
    expect(statusOf(() => move(keeper, theirs.id, cvB))).toBe(403);
    expect(statusOf(() => move(keeper, theirs.id, cvA))).toBe(403);
    expect(texts(sales, cvA)).toEqual(['یک']);
  });

  it('nobody who does not read it, whatever their role, and nobody from another business', () => {
    const m = say(buyer, 'یک');
    for (const who of [acc, owner, stranger]) expect(statusOf(() => move(who, m.id))).toBe(404);
    expect(statusOf(() => move(buyer, 'msg_nope'))).toBe(404);
    expect(texts(sales, cvA)).toEqual(['یک']);
  });

  it('not somebody who only follows the group, even for their own message', () => {
    const own = say(buyer, 'یک');
    setSpaceMemberTx(db, sales, spaceA, 'u_buyer', 'follower');
    expect(statusOf(() => move(buyer, own.id))).toBe(403);
  });

  it('nobody once the group is closed', () => {
    const own = say(buyer, 'یک');
    archiveSpaceTx(db, sales, spaceA);
    expect(statusOf(() => move(buyer, own.id))).toBe(409);
    expect(statusOf(() => move(sales, own.id))).toBe(409);
  });

  it('only its writer in a conversation of a few colleagues', () => {
    const m = say(sales, 'قیمت تازه', dm);
    expect(statusOf(() => move(buyer, m.id, cvA))).toBe(403);
    expect(statusOf(() => move(sales, m.id, cvA))).toBe('ok');
  });

  it('not a message that was taken back, and not a line the program wrote', () => {
    const gone = say(buyer, 'یک');
    removeMessageTx(db, buyer, gone.id);
    expect(statusOf(() => move(buyer, gone.id))).toBe(409);
    setSpaceMemberTx(db, sales, spaceA, 'u_acc', 'member');
    const line = page(sales, cvA).find((m) => m.kind === 'event')!;
    expect(line.event?.type).toBe('added');
    expect(statusOf(() => move(sales, line.id))).toBe(404);
  });
});

describe('where a message may be moved', () => {
  it('only to a conversation the mover reads', () => {
    const own = say(keeper, 'یک');
    for (const to of [cvB, dm, 'dm_other', 'cv_nope', conversationIdOfRecord('party', 'pty_mine'), '', null, 7, undefined]) {
      expect(statusOf(() => move(keeper, own.id, to))).toBe(404);
    }
    expect(texts(sales, cvA)).toEqual(['یک']);
  });

  it('only where the mover may write', () => {
    const own = say(buyer, 'یک');
    setSpaceMemberTx(db, sales, spaceB, 'u_buyer', 'follower');
    expect(statusOf(() => move(buyer, own.id))).toBe(403);
    setSpaceMemberTx(db, sales, spaceB, 'u_buyer', 'member');
    archiveSpaceTx(db, sales, spaceB);
    expect(statusOf(() => move(buyer, own.id))).toBe(409);
    expect(texts(sales, cvA)).toEqual(['یک']);
  });

  it('only where its writer can follow it', () => {
    const theirs = say(keeper, 'قفسهٔ سه خالی است');
    expect(statusOf(() => move(sales, theirs.id, cvB))).toBe(409);
    expect(statusOf(() => move(sales, theirs.id, dm))).toBe(409);
    expect(texts(sales, cvA)).toEqual(['قفسهٔ سه خالی است']);
    setSpaceMemberTx(db, sales, spaceB, 'u_keeper', 'follower');
    expect(statusOf(() => move(sales, theirs.id, cvB))).toBe('ok');
  });

  it('anywhere the mover writes, once the writer\'s account is off', () => {
    const theirs = say(keeper, 'قفسهٔ سه خالی است');
    turnOff('u_keeper');
    expect(statusOf(() => move(sales, theirs.id, cvB))).toBe('ok');
    expect(inPlace(acc, cvB, theirs.id)).toMatchObject({ body: 'قفسهٔ سه خالی است', authorName: 'کاربر u_keeper' });
  });

  it('leaves it where it is when that is the place asked for, and when the same move is asked twice', () => {
    const own = say(buyer, 'یک');
    expect(move(buyer, own.id, cvA)).toMatchObject({ id: own.id, seq: own.seq });
    expect(move(buyer, own.id, cvA).moved).toBeUndefined();
    const moved = move(buyer, own.id);
    const end = lastSeq(sales, cvB);
    expect(move(buyer, own.id)).toMatchObject({ id: own.id, seq: moved.seq });
    expect(lastSeq(sales, cvB)).toBe(end);
    expect(count("conversation_messages WHERE conversation_id = ? AND kind = 'event' AND event_json LIKE '%moved%'", cvA)).toBe(1);
    expect(count("conversation_messages WHERE conversation_id = ? AND kind = 'event' AND event_json LIKE '%moved%'", cvB)).toBe(0);
  });

  it('into a conversation of a few colleagues, for its people', () => {
    const own = say(sales, 'قیمت تازه');
    const moved = move(sales, own.id, dm);
    expect(inPlace(buyer, dm, own.id)).toMatchObject({ body: 'قیمت تازه', seq: moved.seq });
    expect(inPlace(buyer, dm, own.id).moved?.from).toEqual({ ...PLACE_A(), seq: own.seq });
    expect(at(keeper, cvA, own.seq).event?.movedTo).toBeNull();
    expect(at(buyer, cvA, own.seq).event?.movedTo).toMatchObject({ conversationId: dm, kind: 'direct', name: 'کاربر u_sales', seq: moved.seq });
  });

  it('out of a conversation of a few colleagues, whose name is told to its people alone', () => {
    const own = say(sales, 'قیمت تازه', dm);
    move(sales, own.id, cvA);
    expect(inPlace(keeper, cvA, own.id).moved?.from).toBeNull();
    expect(inPlace(buyer, cvA, own.id).moved?.from).toMatchObject({ conversationId: dm, kind: 'direct', spaceId: null, name: 'کاربر u_sales' });
    expect(inPlace(buyer, cvA, own.id).moved?.from?.people.map((p) => p.userId).sort()).toEqual(['u_buyer', 'u_sales']);
    expect(inPlace(sales, cvA, own.id).moved?.from?.name).toBe('کاربر u_buyer');
  });
});

describe('moving a message to the conversation of a record', () => {
  const rc = conversationIdOfRecord('party', 'pty_mine');

  it('starts that conversation, for the ones who may see the record', () => {
    const own = say(sales, 'مشتری من زنگ زد');
    const moved = move(sales, own.id, rc);
    expect(moved).toMatchObject({ id: own.id, seq: 1, body: 'مشتری من زنگ زد' });
    expect(inPlace(acc, rc, own.id).moved).toMatchObject({ from: null, byName: 'کاربر u_sales' });
    expect(statusOf(() => readConversation(db, keeper, rc))).toBe(404);
    expect(at(buyer, cvA, own.seq).event?.movedTo).toBeNull();
    expect(at(sales, cvA, own.seq).event?.movedTo).toMatchObject({ conversationId: rc, kind: 'record', name: 'مشتری من', record: { type: 'party', id: 'pty_mine' }, seq: 1 });
  });

  it('tells the mover and the writer of that conversation from then on', () => {
    setSpaceMemberTx(db, sales, spaceA, 'u_acc', 'member');
    const theirs = say(acc, 'مشتری من بدهی دارد');
    move(sales, theirs.id, rc);
    expect(listConversations(db, sales).some((c) => c.id === rc)).toBe(true);
    expect(listConversations(db, acc).some((c) => c.id === rc)).toBe(true);
    expect(unread(acc, rc)).toBe(0);
  });

  it('not for a writer who may not see the record, and not by a mover who may not', () => {
    const theirs = say(buyer, 'مشتری من زنگ زد');
    expect(statusOf(() => move(sales, theirs.id, rc))).toBe(409);
    expect(statusOf(() => move(buyer, theirs.id, rc))).toBe(404);
    expect(count("conversations WHERE id = ?", rc)).toBe(0);
  });
});

describe('what a moved message carries', () => {
  it('its files, handed to whoever reads the new place and no longer to the rest', () => {
    const fileId = upload(buyer, cvA, 'bar.png');
    const own = say(buyer, '', cvA, { fileIds: [fileId] });
    expect(openFile(db, keeper, fileId).file.name).toBe('bar.png');
    move(buyer, own.id);
    expect(inPlace(acc, cvB, own.id).files.map((f) => f.name)).toEqual(['bar.png']);
    expect(openFile(db, acc, fileId).file.name).toBe('bar.png');
    expect(statusOf(() => openFile(db, keeper, fileId))).toBe(404);
    expect(at(keeper, cvA, own.seq).files).toEqual([]);
  });

  it('the names of the people it names who read the new place, and of no others', () => {
    const own = say(sales, 'ببینید', cvA, { mentionUserIds: ['u_keeper', 'u_buyer'] });
    expect(move(sales, own.id).mentionUserIds).toEqual(['u_buyer']);
    expect(listConversations(db, buyer).find((c) => c.id === cvB)?.mentions).toBe(1);
  });

  it('no answer to a message of the old place, while an answer to it stays with the line', () => {
    const first = say(sales, 'کی می‌رسد؟');
    const answer = say(buyer, 'فردا', cvA, { replyToSeq: first.seq });
    const later = say(sales, 'خوب است', cvA, { replyToSeq: answer.seq });
    expect(move(buyer, answer.id).replyToSeq).toBeNull();
    expect(at(sales, cvA, later.seq).replyToSeq).toBe(answer.seq);
    // The line is not a message to answer.
    expect(statusOf(() => say(sales, 'و بعد؟', cvA, { replyToSeq: answer.seq }))).toBe(400);
  });

  it('no reaction and no pin of the old place', () => {
    const own = say(buyer, 'نشانی غرفه');
    setReactionTx(db, keeper, own.id, { emoji: REACTIONS[0], on: true });
    setPinTx(db, sales, own.id, { on: true });
    const moved = move(buyer, own.id);
    expect(moved).toMatchObject({ reactions: [], pinned: false });
    expect(listPins(db, keeper, cvA)).toEqual([]);
    expect(listPins(db, acc, cvB)).toEqual([]);
    expect(count('conversation_reactions WHERE message_id = ?', own.id)).toBe(0);
  });

  it('the bookmark of whoever reads the new place; for the rest it shows nothing', () => {
    const own = say(buyer, 'نشانی غرفه');
    setBookmarkTx(db, sales, own.id, { on: true });
    setBookmarkTx(db, keeper, own.id, { on: true });
    move(buyer, own.id);
    expect(listBookmarks(db, sales).map((b) => [b.message.id, b.conversationId])).toEqual([[own.id, cvB]]);
    expect(inPlace(sales, cvB, own.id).bookmarked).toBe(true);
    expect(listBookmarks(db, keeper)).toEqual([]);
    const keptIn = db.prepare('SELECT conversation_id FROM conversation_bookmarks WHERE message_id = ?').all(own.id) as Array<{ conversation_id: string }>;
    expect(keptIn.map((row) => row.conversation_id)).toEqual([cvB, cvB]);
  });

  it('its words for a search, found by whoever reads the new place and no longer by the rest', () => {
    const own = say(buyer, 'نشانی غرفهٔ تازه');
    const found = (who: TeamActor) => searchConversations(db, who, { q: 'غرفه' }).hits.map((hit) => [hit.message.id, hit.conversationId]);
    expect(found(keeper)).toEqual([[own.id, cvA]]);
    move(buyer, own.id);
    expect(found(acc)).toEqual([[own.id, cvB]]);
    expect(found(keeper)).toEqual([]);
  });

  it('what it said before, for whoever reads the place where that was said', () => {
    const own = say(buyer, 'بار پنجشنبه می‌رسد');
    editMessageTx(db, buyer, own.id, { body: 'بار جمعه می‌رسد' });
    move(buyer, own.id);
    const earlier = (who: TeamActor) => messageRevisions(db, who, own.id).map((r) => r.body);
    // The accountant never read the first group: for them the message is as it was brought.
    expect(inPlace(acc, cvB, own.id)).toMatchObject({ body: 'بار جمعه می‌رسد', edited: false });
    expect(earlier(acc)).toEqual([]);
    expect(inPlace(sales, cvB, own.id).edited).toBe(true);
    expect(earlier(sales)).toEqual(['بار پنجشنبه می‌رسد']);
    // What is changed in the new place is the new place's.
    editMessageTx(db, buyer, own.id, { body: 'بار شنبه می‌رسد' });
    expect(inPlace(acc, cvB, own.id)).toMatchObject({ body: 'بار شنبه می‌رسد', edited: true });
    expect(earlier(acc)).toEqual(['بار جمعه می‌رسد']);
    expect(earlier(sales)).toEqual(['بار پنجشنبه می‌رسد', 'بار جمعه می‌رسد']);
    expect(statusOf(() => messageRevisions(db, keeper, own.id))).toBe(404);
  });

  it('what it said before it was moved, also when that was kept before moving was possible', () => {
    const own = say(buyer, 'بار جمعه می‌رسد');
    db.prepare(
      "INSERT INTO conversation_message_revisions (id, business_id, message_id, body, reason, replaced_at_iso) VALUES ('rev_old', ?, ?, 'بار پنجشنبه می‌رسد', 'edit', ?)"
    ).run(BIZ, own.id, NOW);
    db.prepare('UPDATE conversation_messages SET edited_at_iso = ? WHERE id = ?').run(NOW, own.id);
    expect(messageRevisions(db, keeper, own.id).map((r) => r.body)).toEqual(['بار پنجشنبه می‌رسد']);
    move(buyer, own.id);
    expect(messageRevisions(db, acc, own.id)).toEqual([]);
    expect(messageRevisions(db, sales, own.id).map((r) => r.body)).toEqual(['بار پنجشنبه می‌رسد']);
  });
});

describe('a message sent again from a weak connection after it was moved', () => {
  it('is answered with the line in its place, and is not written a second time', () => {
    const own = say(buyer, 'یک', cvA, { clientKey: 'k-1' });
    move(buyer, own.id);
    const again = say(buyer, 'یک', cvA, { clientKey: 'k-1' });
    expect(again).toMatchObject({ kind: 'event', seq: own.seq });
    expect(texts(sales, cvA)).toEqual([]);
    // The same key is free again in the place it went to.
    expect(statusOf(() => say(buyer, 'دو', cvB, { clientKey: 'k-1' }))).toBe('ok');
    expect(texts(sales, cvB)).toEqual(['یک', 'دو']);
  });
});

describe('a message moved more than once', () => {
  it('leaves a line in each place, and each line leads to where the message is now', () => {
    const own = say(buyer, 'فاکتور دوازده آماده است');
    writtenLongAgo(own.id);
    // So that its number is another one in each of the three places.
    say(sales, 'یک', cvB);
    say(sales, 'دو', cvB);
    say(sales, 'سه', dm);
    const inB = move(buyer, own.id);
    const inDm = move(sales, own.id, dm);
    expect([own.seq, inB.seq, inDm.seq]).toEqual([1, 3, 2]);
    expect(inDm.moved).toMatchObject({ from: { ...PLACE_B(), seq: inB.seq }, byUserId: 'u_sales', writtenAtIso: LONG_AGO });
    // Every place it was in is kept with it, in order.
    const kept = JSON.parse((db.prepare('SELECT moved_json FROM conversation_messages WHERE id = ?').get(own.id) as { moved_json: string }).moved_json);
    expect(kept.writtenAtIso).toBe(LONG_AGO);
    expect(kept.steps.map((s: { from: string; fromSeq: number; byUserId: string }) => [s.from, s.fromSeq, s.byUserId])).toEqual([
      [cvA, own.seq, 'u_buyer'],
      [cvB, inB.seq, 'u_sales'],
    ]);
    expect(at(sales, cvA, own.seq).event?.movedTo).toMatchObject({ conversationId: dm, seq: inDm.seq });
    expect(at(sales, cvB, inB.seq).event?.movedTo).toMatchObject({ conversationId: dm, seq: inDm.seq });
    expect(at(keeper, cvA, own.seq).event?.movedTo).toBeNull();
    expect(at(acc, cvB, inB.seq).event?.movedTo).toBeNull();
    expect(at(acc, cvB, inB.seq).createdAtIso).toBe(inB.createdAtIso);
  });

  it('keeps each thing it said with the place it said it in', () => {
    const own = say(buyer, 'بار پنجشنبه می‌رسد');
    editMessageTx(db, buyer, own.id, { body: 'بار جمعه می‌رسد' });
    move(buyer, own.id);
    editMessageTx(db, buyer, own.id, { body: 'بار شنبه می‌رسد' });
    move(buyer, own.id, dm);
    const earlier = (who: TeamActor) => messageRevisions(db, who, own.id).map((r) => r.body);
    expect(earlier(sales)).toEqual(['بار پنجشنبه می‌رسد', 'بار جمعه می‌رسد']);
    // Out of the first group, its writer is given what the message said in the second, and no longer what it said in the first.
    removeSpaceMemberTx(db, sales, spaceA, 'u_buyer');
    expect(earlier(buyer)).toEqual(['بار جمعه می‌رسد']);
    expect(inPlace(buyer, dm, own.id).edited).toBe(true);
    removeSpaceMemberTx(db, sales, spaceB, 'u_buyer');
    expect(earlier(buyer)).toEqual([]);
    expect(inPlace(buyer, dm, own.id)).toMatchObject({ body: 'بار شنبه می‌رسد', edited: false });
  });

  it('can come back, to the end of the place it left, where the old line then leads', () => {
    const own = say(buyer, 'فاکتور دوازده آماده است');
    writtenLongAgo(own.id);
    say(sales, 'دیدم');
    move(buyer, own.id);
    const back = move(buyer, own.id, cvA);
    expect(back.seq).toBe(lastSeq(sales, cvA));
    expect(back.seq).toBeGreaterThan(own.seq);
    expect(at(keeper, cvA, own.seq).event?.movedTo).toMatchObject({ conversationId: cvA, seq: back.seq });
    expect(inPlace(keeper, cvA, own.id).moved).toMatchObject({ from: null, writtenAtIso: LONG_AGO });
    expect(texts(keeper, cvA)).toEqual(['دیدم', 'فاکتور دوازده آماده است']);
  });
});

describe('a backup after a move', () => {
  const tablesOf = (maker: TeamActor): Record<string, { columns: string[]; rows: unknown[][] }> =>
    JSON.parse(gunzipSync(createBackup(db, { businessId: BIZ, userId: maker.userId })).toString('utf8')).tables;
  const column = (tables: ReturnType<typeof tablesOf>, table: string, name: string): unknown[] => {
    const col = tables[table].columns.indexOf(name);
    return tables[table].rows.map((row) => row[col]);
  };

  it('holds the message with its new place, and nothing of what it said among a few colleagues unless its maker is one of them', () => {
    const own = say(sales, 'قیمت دوازده', dm);
    editMessageTx(db, sales, own.id, { body: 'قیمت سیزده' });
    move(sales, own.id, cvA);
    setSpaceMemberTx(db, sales, spaceA, 'u_owner', 'member');
    const ofOwner = tablesOf(owner);
    expect(column(ofOwner, 'conversation_messages', 'id')).toContain(own.id);
    expect(column(ofOwner, 'conversation_messages', 'conversation_id')).not.toContain(dm);
    expect(column(ofOwner, 'conversation_message_revisions', 'body')).not.toContain('قیمت دوازده');
    const ofBuyer = tablesOf(buyer);
    expect(column(ofBuyer, 'conversation_messages', 'conversation_id')).toContain(dm);
    expect(column(ofBuyer, 'conversation_message_revisions', 'body')).toContain('قیمت دوازده');
  });
});

describe('the places offered for a message', () => {
  const offered = (who: TeamActor, id: string) => movePlaces(db, who, id).map((p) => [p.kind, p.name]);

  it('are the conversations the mover writes in, the groups by name, without the one it is in', () => {
    const own = say(buyer, 'یک');
    // In the order of the Persian alphabet, where پ comes before س, and not in the order the letters are stored in.
    createSpaceTx(db, buyer, { name: 'پخش', kind: 'project', memberUserIds: [] });
    createSpaceTx(db, buyer, { name: 'آمار', kind: 'project', memberUserIds: [] });
    say(owner, 'سلام', conversationIdOfRecord('party', 'pty_sup'));
    say(buyer, 'سلام', conversationIdOfRecord('party', 'pty_sup'));
    expect(offered(buyer, own.id)).toEqual([
      ['space', 'آمار'], ['space', 'پخش'], ['space', 'سفارش‌ها'], ['direct', 'کاربر u_sales'], ['record', 'تأمین‌کننده'],
    ]);
    expect(movePlaces(db, buyer, own.id)[2]).toEqual(PLACE_B());
  });

  it('leave out a closed group and one the mover only follows', () => {
    const own = say(buyer, 'یک');
    setSpaceMemberTx(db, sales, spaceB, 'u_buyer', 'follower');
    expect(offered(buyer, own.id)).toEqual([['direct', 'کاربر u_sales']]);
    setSpaceMemberTx(db, sales, spaceB, 'u_buyer', 'member');
    archiveSpaceTx(db, sales, spaceB);
    expect(offered(buyer, own.id)).toEqual([['direct', 'کاربر u_sales']]);
  });

  it('are only those its writer reads, when somebody else moves it', () => {
    const theirs = say(keeper, 'قفسهٔ سه خالی است');
    expect(offered(sales, theirs.id)).toEqual([]);
    createSpaceTx(db, sales, { name: 'انبار', kind: 'project', memberUserIds: ['u_keeper'] });
    expect(offered(sales, theirs.id)).toEqual([['space', 'انبار']]);
    turnOff('u_keeper');
    expect(offered(sales, theirs.id)).toEqual([['space', 'انبار'], ['space', 'سفارش‌ها'], ['direct', 'کاربر u_buyer']]);
  });

  it('are refused to whoever may not move the message', () => {
    const theirs = say(buyer, 'یک');
    expect(statusOf(() => movePlaces(db, keeper, theirs.id))).toBe(403);
    expect(statusOf(() => movePlaces(db, acc, theirs.id))).toBe(404);
    expect(statusOf(() => movePlaces(db, stranger, theirs.id))).toBe(404);
    archiveSpaceTx(db, sales, spaceA);
    expect(statusOf(() => movePlaces(db, buyer, theirs.id))).toBe(409);
  });
});

describe('a program brought up to date', () => {
  it('keeps the messages and the earlier words it had, with room for where each was said', () => {
    const old = new DatabaseSync(':memory:');
    const upTo = MIGRATIONS.findIndex((m) => m.name === '070_moved_messages');
    expect(upTo).toBeGreaterThan(0);
    runMigrations(old, MIGRATIONS.slice(0, upTo));
    old.prepare(
      "INSERT INTO conversation_messages (id, business_id, conversation_id, seq, kind, author_user_id, body, created_at_iso) VALUES ('msg_1', 'biz_old', 'cv_1', 1, 'text', 'u_1', 'سلام', ?)"
    ).run(NOW);
    old.prepare(
      "INSERT INTO conversation_message_revisions (id, business_id, message_id, body, reason, replaced_at_iso) VALUES ('rev_1', 'biz_old', 'msg_1', 'سلا', 'edit', ?)"
    ).run(NOW);
    runMigrations(old);
    expect(old.prepare("SELECT body, moved_json FROM conversation_messages WHERE id = 'msg_1'").get()).toEqual({ body: 'سلام', moved_json: null });
    expect(old.prepare("SELECT body, conversation_id FROM conversation_message_revisions WHERE id = 'rev_1'").get()).toEqual({ body: 'سلا', conversation_id: null });
  });
});
