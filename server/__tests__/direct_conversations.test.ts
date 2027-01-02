import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { createBackup } from '../services/backupService.ts';
import { completeUploadTx, openFile, putChunkTx, startUploadTx } from '../services/conversationFiles.ts';
import {
  editMessageTx,
  listConversations,
  markConversationReadTx,
  messageRevisions,
  openDirectConversationTx,
  postMessageTx,
  readConversation,
  removeMessageTx,
  talkMark,
} from '../services/conversationService.ts';
import { DATA_CLASS } from '../services/dataClasses.ts';
import { DIRECT_MAX_PEOPLE } from '../services/directConversations.ts';
import { addMember, BIZ, makeTeamDb, NOW, statusOf, type TeamActor } from './helpers/teamFixture.ts';

/**
 * What two or a few colleagues write to each other is read by them and by nobody else: not by whoever
 * runs the business, not by their manager, and not by whoever makes a backup.
 */
let db: DatabaseSync;
let owner: TeamActor, sales: TeamActor, buyer: TeamActor, keeper: TeamActor, acc: TeamActor, stranger: TeamActor;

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
});

const open = (by: TeamActor, userIds: unknown) => openDirectConversationTx(db, by, { userIds });
const texts = (asker: TeamActor, id: string) => readConversation(db, asker, id).messages.map((m) => m.body);
const turnOff = (userId: string) => db.prepare('UPDATE user_policies SET active = 0 WHERE user_id = ?').run(userId);
const png = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
};

describe('starting a conversation with colleagues', () => {
  it('makes one conversation for the same people, whoever asks and in whatever order', () => {
    const first = open(sales, ['u_buyer']);
    expect(first.id).toMatch(/^dm_/);
    expect(first).toMatchObject({ kind: 'direct', spaceId: null, lastSeq: 0, unread: 0, mayPost: true });
    expect(first.people.map((p) => p.userId).sort()).toEqual(['u_buyer', 'u_sales']);
    expect(first.people.find((p) => p.userId === 'u_buyer')).toMatchObject({ name: 'کاربر u_buyer', active: true });
    expect(open(buyer, ['u_sales']).id).toBe(first.id);
    expect(open(sales, ['u_buyer', 'u_sales', 'u_buyer']).id).toBe(first.id);
    expect((db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE kind = 'direct'").get() as { n: number }).n).toBe(1);
  });

  it('keeps three people apart from two of them', () => {
    const two = open(sales, ['u_buyer']);
    const three = open(sales, ['u_buyer', 'u_keeper']);
    expect(three.id).not.toBe(two.id);
    expect(open(keeper, ['u_sales', 'u_buyer']).id).toBe(three.id);
    expect(three.people).toHaveLength(3);
  });

  it('needs somebody else, who works in this business now', () => {
    expect(statusOf(() => open(sales, []))).toBe(400);
    expect(statusOf(() => open(sales, ['u_sales']))).toBe(400);
    expect(statusOf(() => open(sales, 'u_buyer'))).toBe(400);
    expect(statusOf(() => open(sales, ['u_x']))).toBe(400);
    expect(statusOf(() => open(sales, ['u_nobody']))).toBe(400);
    turnOff('u_keeper');
    expect(statusOf(() => open(sales, ['u_keeper']))).toBe(400);
    expect((db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE kind = 'direct'").get() as { n: number }).n).toBe(0);
  });

  it('is for a few people: more than that is a group', () => {
    for (let i = 0; i < DIRECT_MAX_PEOPLE; i++) addMember(db, { id: `u_more${i}`, role: 'sales' });
    const many = Array.from({ length: DIRECT_MAX_PEOPLE }, (_, i) => `u_more${i}`);
    expect(statusOf(() => open(sales, many))).toBe(400);
    expect(open(sales, many.slice(0, DIRECT_MAX_PEOPLE - 1)).people).toHaveLength(DIRECT_MAX_PEOPLE);
  });

  it('is not for somebody whose account is off, or of another business', () => {
    turnOff('u_sales');
    expect(statusOf(() => open(sales, ['u_buyer']))).toBe(403);
    expect(statusOf(() => open(stranger, ['u_buyer']))).toBe(400);
  });
});

describe('who reads a direct conversation', () => {
  let dm: string;
  beforeEach(() => {
    dm = open(sales, ['u_buyer']).id;
    postMessageTx(db, sales, dm, { body: 'قیمت تازه را فرستادم' });
  });

  it('is read and written by its people', () => {
    postMessageTx(db, buyer, dm, { body: 'رسید' });
    expect(texts(sales, dm)).toEqual(['قیمت تازه را فرستادم', 'رسید']);
    expect(readConversation(db, buyer, dm)).toMatchObject({ conversationId: dm, mayPost: true, lastSeq: 2 });
  });

  it('is not there for anybody else: the owner, a manager, another colleague, another business', () => {
    for (const other of [owner, acc, keeper, stranger]) {
      expect(statusOf(() => readConversation(db, other, dm))).toBe(404);
      expect(statusOf(() => postMessageTx(db, other, dm, { body: 'من هم هستم' }))).toBe(404);
      expect(statusOf(() => markConversationReadTx(db, other, dm, 1))).toBe(404);
      expect(listConversations(db, other).some((c) => c.id === dm)).toBe(false);
    }
    const message = readConversation(db, sales, dm).messages[0];
    editMessageTx(db, sales, message.id, { body: 'قیمت تازه را فرستادم، نگاه کن' });
    for (const other of [owner, acc, stranger]) {
      expect(statusOf(() => messageRevisions(db, other, message.id))).toBe(404);
      expect(statusOf(() => editMessageTx(db, other, message.id, { body: 'x' }))).toBe(404);
      expect(statusOf(() => removeMessageTx(db, other, message.id))).toBe(404);
    }
    expect(texts(buyer, dm)).toEqual(['قیمت تازه را فرستادم، نگاه کن']);
  });

  it('answers the same for a conversation that is not there and one that is not yours', () => {
    const said = (id: string): string => {
      try {
        readConversation(db, owner, id);
        return 'read';
      } catch (err) {
        return `${(err as { status?: number }).status} ${(err as Error).message}`;
      }
    };
    expect(said(dm)).toBe(said('dm_00000000-0000-0000-0000-000000000000'));
  });

  it('is lost at once by a person whose account is turned off, and kept by the other', () => {
    turnOff('u_buyer');
    expect(statusOf(() => readConversation(db, buyer, dm))).toBe(404);
    expect(listConversations(db, buyer)).toEqual([]);
    expect(texts(sales, dm)).toEqual(['قیمت تازه را فرستادم']);
    postMessageTx(db, sales, dm, { body: 'هر وقت برگشتی ببین' });
    const mine = listConversations(db, sales).find((c) => c.id === dm)!;
    expect(mine.people.find((p) => p.userId === 'u_buyer')).toMatchObject({ active: false });
  });

  it('counts what is new for the other person, and names only its own people', () => {
    const forBuyer = () => listConversations(db, buyer).find((c) => c.id === dm)!;
    expect(forBuyer()).toMatchObject({ kind: 'direct', spaceId: null, unread: 1, mentions: 0, lastSeq: 1, lastReadSeq: 0 });
    postMessageTx(db, sales, dm, { body: '@کاربر u_buyer ببین', mentionUserIds: ['u_buyer'] });
    expect(forBuyer()).toMatchObject({ unread: 2, mentions: 1 });
    expect(listConversations(db, sales).find((c) => c.id === dm)).toMatchObject({ unread: 0 });
    markConversationReadTx(db, buyer, dm, 2);
    expect(forBuyer()).toMatchObject({ unread: 0, mentions: 0, lastReadSeq: 2 });
    expect(statusOf(() => postMessageTx(db, sales, dm, { body: 'x', mentionUserIds: ['u_keeper'] }))).toBe(400);
    // Somebody whose account is off is not told of anything, so is not named either.
    turnOff('u_buyer');
    expect(statusOf(() => postMessageTx(db, sales, dm, { body: 'x', mentionUserIds: ['u_buyer'] }))).toBe(400);
  });

  it('moves the mark of its people only', () => {
    const before = { buyer: talkMark(db, buyer), owner: talkMark(db, owner), keeper: talkMark(db, keeper) };
    postMessageTx(db, sales, dm, { body: 'یک چیز دیگر' });
    expect(talkMark(db, buyer)).not.toBe(before.buyer);
    expect(talkMark(db, owner)).toBe(before.owner);
    expect(talkMark(db, keeper)).toBe(before.keeper);
  });

  it('hands its files to its people only', () => {
    const ticket = startUploadTx(db, sales, dm, { name: 'price.png', size: 300, clientKey: 'k1' });
    putChunkTx(db, sales, ticket.id, 0, png(300));
    const file = completeUploadTx(db, sales, ticket.id);
    postMessageTx(db, sales, dm, { body: '', fileIds: [file.id] });
    expect(openFile(db, buyer, file.id).file.name).toBe('price.png');
    for (const other of [owner, acc, keeper, stranger]) {
      expect(statusOf(() => openFile(db, other, file.id))).toBe(404);
      expect(statusOf(() => startUploadTx(db, other, dm, { name: 'a.png', size: 10, clientKey: 'k2' }))).toBe(404);
    }
  });
});

describe('a backup and direct conversations', () => {
  const tablesOf = (maker: TeamActor): Record<string, { columns: string[]; rows: unknown[][] }> =>
    JSON.parse(gunzipSync(createBackup(db, { businessId: BIZ, userId: maker.userId })).toString('utf8')).tables;
  const column = (tables: ReturnType<typeof tablesOf>, table: string, name: string): unknown[] => {
    const at = tables[table].columns.indexOf(name);
    return tables[table].rows.map((row) => row[at]);
  };

  it('holds only those of whoever makes it', () => {
    const theirs = open(sales, ['u_buyer']).id;
    const first = postMessageTx(db, sales, theirs, { body: 'بین خودمان بماند' });
    editMessageTx(db, sales, first.id, { body: 'بین خودمان بماند، لطفاً' });
    const ticket = startUploadTx(db, sales, theirs, { name: 'private.png', size: 300, clientKey: 'k1' });
    putChunkTx(db, sales, ticket.id, 0, png(300));
    postMessageTx(db, sales, theirs, { body: '', fileIds: [completeUploadTx(db, sales, ticket.id).id] });
    markConversationReadTx(db, buyer, theirs, 2);
    const mine = open(owner, ['u_sales']).id;
    postMessageTx(db, owner, mine, { body: 'گزارش هفته را بفرست' });

    const tables = tablesOf(owner);
    expect(column(tables, 'conversations', 'id')).toEqual([mine]);
    expect(column(tables, 'conversation_messages', 'body')).toEqual(['گزارش هفته را بفرست']);
    expect(column(tables, 'conversation_members', 'conversation_id')).toEqual([mine, mine]);
    expect(column(tables, 'conversation_message_revisions', 'body')).toEqual([]);
    expect(column(tables, 'conversation_reads', 'conversation_id').filter((id) => id === theirs)).toEqual([]);
    expect(column(tables, 'collab_files', 'name')).toEqual([]);
    expect(JSON.stringify(tables)).not.toContain('بین خودمان بماند');
    expect(JSON.stringify(tables)).not.toContain('private.png');

    // One of its people gets it whole.
    const own = tablesOf(sales);
    expect(column(own, 'conversations', 'id').sort()).toEqual([mine, theirs].sort());
    expect(column(own, 'conversation_messages', 'body')).toContain('بین خودمان بماند، لطفاً');
    expect(column(own, 'conversation_message_revisions', 'body')).toEqual(['بین خودمان بماند']);
    expect(column(own, 'collab_files', 'name')).toEqual(['private.png']);
  });
});

describe('where the people of a conversation are kept', () => {
  it('is a table with a kind, like every other', () => {
    expect(DATA_CLASS.conversation_members).toBe('shared_team');
  });
});
