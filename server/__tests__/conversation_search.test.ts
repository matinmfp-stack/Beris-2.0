import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { searchKey } from '../../src/lib/messageSearch.ts';
import { conversationIdOfRecord, conversationIdOfSpace, SEARCH_MAX } from '../../src/types/conversations.ts';
import { MIGRATIONS, runMigrations } from '../migrations.ts';
import { completeUploadTx, putChunkTx, startUploadTx } from '../services/conversationFiles.ts';
import {
  editMessageTx,
  listConversations,
  openDirectConversationTx,
  postMessageTx,
  readConversation,
  removeMessageTx,
  searchConversations,
  setBookmarkTx,
  talkMark,
} from '../services/conversationService.ts';
import { archiveSpaceTx, createSpaceTx, removeSpaceMemberTx, setSpaceMemberTx } from '../services/spaceService.ts';
import { addMember, makeTeamDb, NOW, statusOf, type TeamActor } from './helpers/teamFixture.ts';

/**
 * Searching what was said. A person finds only what they read now: who reads what is settled before
 * any text is looked at, and asked again at every search, so somebody who is taken out of a group or
 * loses a customer stops finding its words at once. Nothing of a conversation the asker does not read
 * is ever told, not even that the words are there.
 */
let db: DatabaseSync;
let owner: TeamActor, sales: TeamActor, sales2: TeamActor, buyer: TeamActor, keeper: TeamActor, acc: TeamActor, stranger: TeamActor;
let spaceId: string;
let cv: string;
const party = conversationIdOfRecord('party', 'pty_mine');

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
  sales2 = addMember(db, { id: 'u_other_sales', role: 'sales' });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  keeper = addMember(db, { id: 'u_keeper', role: 'warehouse' });
  acc = addMember(db, { id: 'u_acc', role: 'accountant' });
  db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  stranger = { userId: 'u_x', businessId: 'biz_x', name: 'بیگانه', role: 'owner' };
  spaceId = createSpaceTx(db, sales, { name: 'نمایشگاه پاییز', kind: 'project', memberUserIds: ['u_buyer'] }).id;
  cv = conversationIdOfSpace(spaceId);
});

const everyone = () => [owner, sales, sales2, buyer, keeper, acc];
const say = (by: TeamActor, body: string, where = cv, more: Record<string, unknown> = {}) => postMessageTx(db, by, where, { body, ...more });
const find = (asker: TeamActor, q: unknown, more: Record<string, unknown> = {}) => searchConversations(db, asker, { q, ...more });
const texts = (asker: TeamActor, q: unknown, more: Record<string, unknown> = {}) => find(asker, q, more).hits.map((hit) => hit.message.body);
const whoFinds = (q: string) => everyone().filter((who) => find(who, q).hits.length > 0).map((who) => who.userId);
/** Puts a message at a moment of its own, so "newest first" is not left to the clock of the test. */
const at = (messageId: string, iso: string) => db.prepare('UPDATE conversation_messages SET created_at_iso = ? WHERE id = ?').run(iso, messageId);
const keyOf = (messageId: string): string => (db.prepare('SELECT search_text FROM conversation_messages WHERE id = ?').get(messageId) as { search_text: string }).search_text;

describe('the words a message is found by', () => {
  it('finds a message by a piece of its text, and says where it was said', () => {
    const m = say(sales, 'بار غرفه فردا صبح می‌رسد');
    say(buyer, 'فاکتور را فرستادم');
    const page = find(buyer, 'غرفه');
    expect(page.next).toBeNull();
    expect(page.hits).toHaveLength(1);
    expect(page.hits[0]).toMatchObject({ conversationId: cv, kind: 'space', spaceId, people: [] });
    expect(page.hits[0].record).toBeUndefined();
    // The message itself is what the conversation gives this reader, no more and no less.
    expect(page.hits[0].message).toEqual(readConversation(db, buyer, cv).messages.find((x) => x.id === m.id));
  });

  it('gives the newest first', () => {
    at(say(sales, 'غرفه یک').id, '2026-12-20T08:00:00.000Z');
    at(say(sales, 'غرفه سه').id, '2026-12-22T08:00:00.000Z');
    at(say(sales, 'غرفه دو').id, '2026-12-21T08:00:00.000Z');
    expect(texts(sales, 'غرفه')).toEqual(['غرفه سه', 'غرفه دو', 'غرفه یک']);
  });

  it.each([
    ['كتاب', 'the Arabic kaf'],
    ['علي', 'the Arabic yeh'],
    ['میرسد', 'no half-space'],
    ['می رسد', 'a space for the half-space'],
    ['می‌رسد', 'the half-space itself'],
    ['کتابهای علی', 'words joined and parted another way'],
    ['1234', 'Latin digits'],
    ['۱۲۳۴', 'Persian digits'],
    ['١٢٣٤', 'Arabic digits'],
    ['report.pdf', 'small Latin letters'],
    ['REPORT', 'capital Latin letters'],
    ['مهر', 'no vowel marks'],
  ])('does not mind how it is typed: %s (%s)', (typed) => {
    say(sales, 'کتاب‌های علی می‌رسد، فاکتور ۱۲۳۴ با مُهر در Report.PDF');
    expect(texts(buyer, typed)).toHaveLength(1);
  });

  it('takes % and _ as letters like any other', () => {
    say(sales, 'تخفیف ۱۰۰% دادیم');
    say(sales, 'تخفیف ۱۰۰۰ تومان');
    say(sales, 'کد a_b');
    say(sales, 'کد axb');
    expect(texts(buyer, '۱۰۰%')).toEqual(['تخفیف ۱۰۰% دادیم']);
    expect(texts(buyer, 'a_b')).toEqual(['کد a_b']);
    expect(texts(buyer, '%%')).toEqual([]);
  });

  it.each([['ب'], [''], ['   '], ['\u200c\u200c'], [42], [undefined], [null], [['غرفه']], ['غ'.repeat(SEARCH_MAX + 1)]])(
    'asks for two letters at least, and not a page of them: %j',
    (typed) => {
      say(sales, 'بار غرفه فردا می‌رسد');
      expect(statusOf(() => find(sales, typed))).toBe(400);
    }
  );

  it('finds a changed message by what it says now, never by what it said', () => {
    const m = say(sales, 'قیمت هر کارتن دویست');
    editMessageTx(db, sales, m.id, { body: 'قیمت هر کارتن سیصد' });
    expect(texts(buyer, 'دویست')).toEqual([]);
    expect(texts(buyer, 'سیصد')).toEqual(['قیمت هر کارتن سیصد']);
  });

  it('never finds a message that was taken back, and keeps none of its words to look in', () => {
    const m = say(sales, 'رمز گاوصندوق چهار صفر است');
    expect(keyOf(m.id)).not.toBe('');
    removeMessageTx(db, sales, m.id);
    expect(texts(sales, 'گاوصندوق')).toEqual([]);
    expect(texts(buyer, 'گاوصندوق')).toEqual([]);
    expect(keyOf(m.id)).toBe('');
  });

  it('finds a message by the name of a file it carries, also after its words are changed', () => {
    const upload = (name: string): string => {
      const bytes = new Uint8Array(300);
      bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const begun = startUploadTx(db, sales, cv, { name, size: bytes.length });
      putChunkTx(db, sales, begun.id, 0, bytes);
      return completeUploadTx(db, sales, begun.id).id;
    };
    const onlyFile = say(sales, '', cv, { fileIds: [upload('نقشهٔ غرفه.png')] });
    expect(find(buyer, 'نقشه غرفه').hits.map((hit) => hit.message.id)).toEqual([onlyFile.id]);
    const withWords = say(sales, 'این را ببینید', cv, { fileIds: [upload('فهرست قیمت.png')] });
    editMessageTx(db, sales, withWords.id, { body: 'این را حتماً ببینید' });
    expect(find(buyer, 'فهرست قیمت').hits.map((hit) => hit.message.id)).toEqual([withWords.id]);
    expect(find(buyer, 'حتما ببینید').hits.map((hit) => hit.message.id)).toEqual([withWords.id]);
    // A file that waits to be sent belongs to no message yet, and is found by nobody.
    upload('پیش‌نویس قرارداد.png');
    expect(find(sales, 'قرارداد').hits).toEqual([]);
  });

  it('does not find a recording by the name the program gave its file', () => {
    const bytes = new Uint8Array(300);
    bytes.set([0x1a, 0x45, 0xdf, 0xa3]);
    const begun = startUploadTx(db, sales, cv, { name: 'voice-message.webm', size: bytes.length, voice: true, durationMs: 4000 });
    putChunkTx(db, sales, begun.id, 0, bytes);
    const recording = say(sales, '', cv, { fileIds: [completeUploadTx(db, sales, begun.id).id] });
    expect(recording.files[0]).toMatchObject({ kind: 'audio', durationMs: 4000 });
    expect(find(buyer, 'voice').hits).toEqual([]);
    expect(find(buyer, 'webm').hits).toEqual([]);
    expect(keyOf(recording.id)).toBe('');
  });

  it('does not find what the program itself wrote in the group', () => {
    setSpaceMemberTx(db, sales, spaceId, 'u_acc', 'member');
    expect(readConversation(db, sales, cv).messages.some((m) => m.kind === 'event')).toBe(true);
    expect(find(sales, 'u_acc').hits).toEqual([]);
    expect(find(sales, 'کاربر').hits).toEqual([]);
  });

  it('is kept under one key, so what was stored before is still found (a change here needs the stored keys made again)', () => {
    expect(searchKey('كتاب‌هاي  ١٢٣ Report.PDF مُهر')).toBe('کتابهای123report.pdfمهر');
  });
});

describe('who finds what', () => {
  it('a group: its people, and nobody else of the business, whatever their role', () => {
    say(sales, 'کلید انبار پیش نگهبان است');
    expect(whoFinds('کلید انبار')).toEqual(['u_sales', 'u_buyer']);
  });

  it('a person taken out of the group stops finding at once, and finds again when they are back', () => {
    say(sales, 'کلید انبار پیش نگهبان است');
    removeSpaceMemberTx(db, sales, spaceId, 'u_buyer');
    expect(whoFinds('کلید انبار')).toEqual(['u_sales']);
    setSpaceMemberTx(db, sales, spaceId, 'u_buyer', 'member');
    expect(whoFinds('کلید انبار')).toEqual(['u_sales', 'u_buyer']);
  });

  it('a follower finds what they may read', () => {
    say(sales, 'کلید انبار پیش نگهبان است');
    setSpaceMemberTx(db, sales, spaceId, 'u_acc', 'follower');
    expect(whoFinds('کلید انبار')).toEqual(['u_sales', 'u_buyer', 'u_acc']);
  });

  it('the people of a closed group still find what was said in it', () => {
    say(sales, 'کلید انبار پیش نگهبان است');
    archiveSpaceTx(db, sales, spaceId);
    expect(whoFinds('کلید انبار')).toEqual(['u_sales', 'u_buyer']);
  });

  it('a conversation between colleagues: they alone, not even whoever runs the business', () => {
    const dm = openDirectConversationTx(db, sales, { userIds: ['u_buyer'] }).id;
    say(sales, 'حقوق این ماه دیر می‌شود', dm);
    expect(whoFinds('حقوق این ماه')).toEqual(['u_sales', 'u_buyer']);
    const hit = find(buyer, 'حقوق').hits[0];
    expect(hit).toMatchObject({ conversationId: dm, kind: 'direct', spaceId: null });
    expect(hit.people.map((p) => p.userId).sort()).toEqual(['u_buyer', 'u_sales']);
  });

  it('what is said about a customer: whoever may see the customer, told of it or not', () => {
    say(sales, 'چک این مشتری برگشت خورد', party);
    // The accountant never wrote there and is not told of it; the customer is theirs to see, so its words are theirs to find.
    expect(listConversations(db, acc).some((c) => c.id === party)).toBe(false);
    expect(whoFinds('برگشت خورد')).toEqual(['u_owner', 'u_sales', 'u_acc']);
    expect(find(acc, 'برگشت خورد').hits[0]).toMatchObject({
      conversationId: party, kind: 'record', spaceId: null, people: [], record: { type: 'party', id: 'pty_mine', what: 'مشتری' },
    });
  });

  it('follows the customer: given to another seller, the first stops finding and the second starts', () => {
    say(sales, 'چک این مشتری برگشت خورد', party);
    db.prepare("UPDATE parties SET assigned_salesperson_id = 'u_other_sales' WHERE id = 'pty_mine'").run();
    expect(whoFinds('برگشت خورد')).toEqual(['u_owner', 'u_other_sales', 'u_acc']);
  });

  it('gives each asker their own places and no other, in one search', () => {
    const dm = openDirectConversationTx(db, sales, { userIds: ['u_buyer'] }).id;
    const second = conversationIdOfSpace(createSpaceTx(db, acc, { name: 'بستن حساب‌ها', kind: 'project', memberUserIds: ['u_owner'] }).id);
    say(sales, 'نشانی تازه در گروه');
    say(buyer, 'نشانی تازه بین دو نفر', dm);
    say(sales, 'نشانی تازهٔ مشتری', party);
    say(acc, 'نشانی تازهٔ بانک', second);
    const places = (who: TeamActor) => find(who, 'نشانی تازه').hits.map((hit) => hit.conversationId).sort();
    expect(places(sales)).toEqual([cv, dm, party].sort());
    expect(places(buyer)).toEqual([cv, dm].sort());
    expect(places(acc)).toEqual([second, party].sort());
    expect(places(owner)).toEqual([second, party].sort());
    expect(places(keeper)).toEqual([]);
    expect(places(sales2)).toEqual([]);
  });

  it('looks exactly where the conversation itself opens: nowhere that cannot be read, and nowhere less', () => {
    const between = openDirectConversationTx(db, sales, { userIds: ['u_buyer'] }).id;
    const others = openDirectConversationTx(db, acc, { userIds: ['u_owner', 'u_keeper'] }).id;
    const closedSpace = createSpaceTx(db, acc, { name: 'بستن حساب‌ها', kind: 'project', memberUserIds: ['u_keeper'] }).id;
    const closed = conversationIdOfSpace(closedSpace);
    setSpaceMemberTx(db, sales, spaceId, 'u_acc', 'follower');
    const records = [party, conversationIdOfRecord('party', 'pty_other'), conversationIdOfRecord('party', 'pty_sup'), conversationIdOfRecord('product', 'prd_x')];
    say(sales, 'واژهٔ یکتا در گروه');
    say(acc, 'واژهٔ یکتا در گروهِ بسته', closed);
    archiveSpaceTx(db, acc, closedSpace);
    say(buyer, 'واژهٔ یکتا بین دو نفر', between);
    say(keeper, 'واژهٔ یکتا بین سه نفر', others);
    for (const id of records) say(owner, 'واژهٔ یکتا دربارهٔ یک سند', id);
    const places = [cv, closed, between, others, ...records];
    let read = 0;
    for (const who of everyone()) {
      const found = new Set(find(who, 'واژه یکتا', { limit: 50 }).hits.map((hit) => hit.conversationId));
      for (const id of places) {
        const reads = statusOf(() => readConversation(db, who, id)) === 'ok';
        if (reads) read += 1;
        expect(found.has(id), `${who.userId} in ${id}`).toBe(reads);
        expect(statusOf(() => find(who, 'واژه یکتا', { conversationId: id })) === 'ok', `${who.userId} asks for ${id}`).toBe(reads);
      }
    }
    // The fixture is a real mix: some read, some do not.
    expect(read).toBeGreaterThan(places.length);
    expect(read).toBeLessThan(places.length * everyone().length);
  });

  it('an account that is off finds nothing', () => {
    say(sales, 'کلید انبار پیش نگهبان است');
    db.prepare('UPDATE user_policies SET active = 0 WHERE user_id = ?').run('u_buyer');
    expect(find(buyer, 'کلید انبار').hits).toEqual([]);
    expect(statusOf(() => find(buyer, 'کلید انبار', { conversationId: cv }))).toBe(404);
  });

  it('another business never finds these words, by any door', () => {
    say(sales, 'کلید انبار پیش نگهبان است');
    say(sales, 'کلید انبار مشتری', party);
    expect(find(stranger, 'کلید انبار')).toEqual({ hits: [], next: null });
    expect(statusOf(() => find(stranger, 'کلید انبار', { conversationId: cv }))).toBe(404);
    expect(statusOf(() => find(stranger, 'کلید انبار', { conversationId: party }))).toBe(404);
  });
});

describe('searching one conversation', () => {
  it('gives what was said there and nowhere else', () => {
    const dm = openDirectConversationTx(db, sales, { userIds: ['u_buyer'] }).id;
    say(sales, 'نشانی تازه در گروه');
    say(buyer, 'نشانی تازه بین دو نفر', dm);
    expect(texts(sales, 'نشانی تازه', { conversationId: dm })).toEqual(['نشانی تازه بین دو نفر']);
    expect(texts(sales, 'نشانی تازه', { conversationId: cv })).toEqual(['نشانی تازه در گروه']);
  });

  it('answers as the conversation itself does to somebody who does not read it, and tells nothing', () => {
    const dm = openDirectConversationTx(db, sales, { userIds: ['u_buyer'] }).id;
    say(sales, 'کلید انبار پیش نگهبان است');
    say(sales, 'کلید انبار بین دو نفر', dm);
    say(sales, 'کلید انبار مشتری', party);
    for (const [who, id] of [[acc, cv], [owner, cv], [keeper, cv], [owner, dm], [acc, dm], [sales2, party], [buyer, party]] as const) {
      const read = statusOf(() => readConversation(db, who, id));
      expect(read).not.toBe('ok');
      expect(statusOf(() => find(who, 'کلید انبار', { conversationId: id }))).toBe(read);
    }
    expect(statusOf(() => find(sales, 'کلید انبار', { conversationId: 'cv_nothing' }))).toBe(404);
    expect(statusOf(() => find(sales, 'کلید انبار', { conversationId: 42 }))).toBe(404);
  });
});

describe('pages of what was found', () => {
  const many = (count: number) => {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) ids.push(say(i % 2 ? sales : buyer, `بار غرفه شمارهٔ ${i}`).id);
    return ids;
  };
  const all = (asker: TeamActor, more: Record<string, unknown> = {}) => {
    const found: string[] = [];
    let before: string | null = null;
    for (let turn = 0; turn < 20; turn += 1) {
      const page = find(asker, 'غرفه', { ...more, ...(before ? { before } : {}) });
      found.push(...page.hits.map((hit) => hit.message.id));
      before = page.next;
      if (!before) break;
    }
    return found;
  };

  it('gives twenty at a time and goes on from where it stopped, with none twice and none missed', () => {
    const ids = many(45);
    ids.forEach((id, i) => at(id, new Date(Date.UTC(2026, 11, 1, 8, i)).toISOString()));
    const first = find(sales, 'غرفه');
    expect(first.hits).toHaveLength(20);
    expect(first.next).not.toBeNull();
    expect(all(sales)).toEqual([...ids].reverse());
  });

  it('keeps its place among messages written at the same moment', () => {
    const ids = many(45);
    ids.forEach((id, i) => at(id, `2026-12-0${1 + (i % 3)}T08:00:00.000Z`));
    const found = all(sales, { limit: 7 });
    expect(found).toHaveLength(45);
    expect(new Set(found).size).toBe(45);
  });

  it('gives as many as asked, up to fifty', () => {
    many(55);
    expect(find(sales, 'غرفه', { limit: 5 }).hits).toHaveLength(5);
    expect(find(sales, 'غرفه', { limit: 500 }).hits).toHaveLength(50);
    expect(find(sales, 'غرفه', { limit: 'همه' }).hits).toHaveLength(20);
    expect(find(sales, 'غرفه', { limit: 0 }).hits).toHaveLength(1);
  });

  it('says "no more" with the last page', () => {
    many(20);
    expect(find(sales, 'غرفه')).toMatchObject({ next: null });
    expect(find(sales, 'غرفه').hits).toHaveLength(20);
  });

  it.each([['دیروز'], ['2026-12-01T08:00:00.000Z'], ['|msg_1'], [42], [{}]])('refuses a place to go on from that it did not give: %j', (before) => {
    many(3);
    expect(statusOf(() => find(sales, 'غرفه', { before }))).toBe(400);
  });
});

describe('what searching leaves alone', () => {
  it('marks nothing as read and moves nobody\'s screen', () => {
    say(sales, 'بار غرفه فردا می‌رسد');
    const before = { mark: talkMark(db, buyer), unread: listConversations(db, buyer).find((c) => c.id === cv)?.unread };
    expect(before.unread).toBe(1);
    find(buyer, 'غرفه');
    expect({ mark: talkMark(db, buyer), unread: listConversations(db, buyer).find((c) => c.id === cv)?.unread }).toEqual(before);
  });

  it('shows a bookmark to the one who made it and to nobody else', () => {
    const m = say(sales, 'بار غرفه فردا می‌رسد');
    setBookmarkTx(db, sales, m.id, { on: true });
    expect(find(sales, 'غرفه').hits[0].message.bookmarked).toBe(true);
    expect(find(buyer, 'غرفه').hits[0].message.bookmarked).toBe(false);
  });
});

describe('messages that were there before searching was', () => {
  it('are given their key when the program is brought up to date', () => {
    const old = new DatabaseSync(':memory:');
    const upTo = MIGRATIONS.findIndex((m) => m.name === '069_message_search_text');
    expect(upTo).toBeGreaterThan(0);
    runMigrations(old, MIGRATIONS.slice(0, upTo));
    const put = old.prepare(
      `INSERT INTO conversation_messages (id, business_id, conversation_id, seq, kind, author_user_id, body, created_at_iso, removed_at_iso)
       VALUES (?, 'biz_old', 'cv_1', ?, ?, 'u_1', ?, ?, ?)`
    );
    put.run('msg_text', 1, 'text', 'كتاب‌هاي علي ١٢٣', NOW, null);
    put.run('msg_file', 2, 'text', '', NOW, null);
    put.run('msg_gone', 3, 'text', '', NOW, NOW);
    put.run('msg_event', 4, 'event', '', NOW, null);
    const file = old.prepare(
      `INSERT INTO collab_files (id, business_id, conversation_id, message_id, position, uploader_user_id, name, size, chunk_count, status, created_at_iso)
       VALUES (?, 'biz_old', 'cv_1', ?, ?, 'u_1', ?, 10, 1, ?, ?)`
    );
    file.run('f_1', 'msg_file', 0, 'Report.PDF', 'ready', NOW);
    file.run('f_2', 'msg_file', 1, 'نقشهٔ غرفه.png', 'ready', NOW);
    file.run('f_3', 'msg_gone', 0, 'secret.png', 'ready', NOW);
    file.run('f_4', null, 0, 'waiting.png', 'ready', NOW);
    file.run('f_5', 'msg_text', 0, 'half.png', 'pending', NOW);
    old.prepare("UPDATE collab_files SET voice = 1 WHERE id = 'f_2'").run();
    runMigrations(old);
    const key = (id: string) => (old.prepare('SELECT search_text FROM conversation_messages WHERE id = ?').get(id) as { search_text: string }).search_text;
    expect(key('msg_text')).toBe('کتابهایعلی123');
    expect(key('msg_file')).toBe('report.pdf');
    expect(key('msg_gone')).toBe('');
    expect(key('msg_event')).toBe('');
    old.close();
  });
});
