import { describe, expect, it } from 'vitest';
import type { ConversationEvent, ConversationMessage } from '../../types/conversations.ts';
import {
  asksForName, dayWords, eventWords, firstNewSeq, mentionIdsIn, mergeMessages, movedWords, placeAbout, replyPreview, talkTotals, timeWords, withDays, withName,
} from '../conversationView.ts';

const message = (seq: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${seq}`, seq, kind: 'text', authorUserId: 'u2', authorName: 'سارا', body: `پیام ${seq}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: false,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const event = (type: ConversationEvent['type'], over: Partial<ConversationEvent> = {}): ConversationEvent => ({
  type, userId: 'u2', userName: 'سارا', byUserId: 'u1', byName: 'رضا', ...over,
});

describe('what the group itself says', () => {
  it('words each thing that happened to the group', () => {
    expect(eventWords(event('joined', { byUserId: 'u2', byName: 'سارا' }))).toBe('سارا به گروه پیوست');
    expect(eventWords(event('added'))).toBe('رضا، سارا را به گروه افزود');
    expect(eventWords(event('left', { byUserId: 'u2', byName: 'سارا' }))).toBe('سارا از گروه بیرون رفت');
    expect(eventWords(event('removed'))).toBe('رضا، سارا را از گروه برداشت');
    expect(eventWords(event('closed', { userId: null, userName: '' }))).toBe('رضا گروه را بست');
    expect(eventWords(event('reopened', { userId: null, userName: '' }))).toBe('رضا گروه را دوباره باز کرد');
  });

  it('still reads when a name is gone', () => {
    expect(eventWords(event('added', { userName: '', byName: '' }))).toBe('یک همکار، یک همکار را به گروه افزود');
  });

  it('words the line left where a message was taken from, naming the other place only when the server did', () => {
    const there = { conversationId: 'cv_b', kind: 'space' as const, spaceId: 'b', people: [], name: 'سفارش‌ها', seq: 7 };
    expect(eventWords(event('moved', { movedTo: there }))).toBe('رضا پیام سارا را به «سفارش‌ها» برد');
    expect(eventWords(event('moved', { movedTo: null }))).toBe('رضا پیام سارا را به گفت‌وگوی دیگری برد');
    expect(eventWords(event('moved'))).toBe('رضا پیام سارا را به گفت‌وگوی دیگری برد');
    // Somebody who moved their own message is named once.
    expect(eventWords(event('moved', { byUserId: 'u2', byName: 'سارا', movedTo: there }))).toBe('سارا پیام خود را به «سفارش‌ها» برد');
    expect(eventWords(event('moved', { byUserId: 'u2', byName: 'سارا', movedTo: null }))).toBe('سارا پیام خود را به گفت‌وگوی دیگری برد');
    expect(eventWords(event('moved', { userName: '', byName: '', movedTo: null }))).toBe('یک همکار پیام یک همکار را به گفت‌وگوی دیگری برد');
  });
});

describe('a message that was brought from another conversation', () => {
  // Tehran is three and a half hours ahead of UTC.
  const now = new Date('2026-12-22T10:00:00.000Z');
  const from = { conversationId: 'cv_a', kind: 'space' as const, spaceId: 'a', people: [], name: 'نمایشگاه پاییز', seq: 4 };
  const moved = { from, byUserId: 'u2', byName: 'سارا', movedAtIso: '2026-12-22T09:00:00.000Z', writtenAtIso: '2026-12-21T06:50:00.000Z' };

  it('says where from and when it was written', () => {
    expect(movedWords(moved, 'u2', now)).toBe('از «نمایشگاه پاییز» آورده شد؛ نوشته‌شده دیروز ساعت ۱۰:۲۰');
  });

  it('names the place only when the server did', () => {
    expect(movedWords({ ...moved, from: null }, 'u2', now)).toBe('از گفت‌وگوی دیگری آورده شد؛ نوشته‌شده دیروز ساعت ۱۰:۲۰');
  });

  it('says who brought it when that was not its writer', () => {
    expect(movedWords(moved, 'u3', now)).toBe('سارا از «نمایشگاه پاییز» آورد؛ نوشته‌شده دیروز ساعت ۱۰:۲۰');
    expect(movedWords({ ...moved, from: null, byName: '' }, 'u3', now)).toBe('یک همکار از گفت‌وگوی دیگری آورد؛ نوشته‌شده دیروز ساعت ۱۰:۲۰');
  });

  it('gives the date of an older message', () => {
    expect(movedWords({ ...moved, writtenAtIso: '2026-12-10T06:50:00.000Z' }, 'u2', now)).toMatch(/^از «نمایشگاه پاییز» آورده شد؛ نوشته‌شده .+ آذر ۱۴۰۵ ساعت ۱۰:۲۰$/);
  });

  it('says what kind of place a conversation is', () => {
    const person = (userId: string, name: string) => ({ userId, name, active: true });
    expect(placeAbout(from)).toBe('گروه');
    expect(placeAbout({ conversationId: 'dm_1', kind: 'direct', spaceId: null, people: [person('me', 'من'), person('u2', 'رضا')], name: 'رضا' })).toBe('گفت‌وگو با همکار');
    expect(
      placeAbout({ conversationId: 'dm_2', kind: 'direct', spaceId: null, people: [person('me', 'من'), person('u2', 'رضا'), person('u3', 'نیما')], name: 'رضا، نیما' })
    ).toBe('گفت‌وگوی چند همکار');
    expect(
      placeAbout({ conversationId: 'rc_party_p1', kind: 'record', spaceId: null, record: { type: 'party', id: 'p1', label: 'فروشگاه نمونه', what: 'مشتری' }, people: [], name: 'فروشگاه نمونه' })
    ).toBe('مشتری');
  });
});

describe('the day and the hour of a message', () => {
  // Tehran is three and a half hours ahead of UTC.
  const now = new Date('2026-12-22T10:00:00.000Z');

  it('says today and yesterday, and the date before that', () => {
    expect(dayWords('2026-12-22T06:00:00.000Z', now)).toBe('امروز');
    expect(dayWords('2026-12-21T06:00:00.000Z', now)).toBe('دیروز');
    expect(dayWords('2026-12-10T06:00:00.000Z', now)).toMatch(/آذر ۱۴۰۵$/);
  });

  it('takes the day as it is in Tehran, not in UTC', () => {
    // 21:00 UTC on the 21st is already half past midnight of the 22nd in Tehran.
    expect(dayWords('2026-12-21T21:00:00.000Z', now)).toBe('امروز');
    expect(timeWords('2026-12-21T21:00:00.000Z')).toBe('۰۰:۳۰');
    expect(timeWords('2026-12-22T10:35:00.000Z')).toBe('۱۴:۰۵');
  });

  it('shows a day once, and a writer\'s name once for messages that follow each other', () => {
    const rows = withDays(
      [
        message(1, { createdAtIso: '2026-12-21T06:00:00.000Z' }),
        message(2, { createdAtIso: '2026-12-21T06:01:00.000Z' }),
        message(3, { createdAtIso: '2026-12-22T06:00:00.000Z' }),
        message(4, { createdAtIso: '2026-12-22T06:01:00.000Z', authorUserId: 'u3', authorName: 'نیما' }),
        message(5, { createdAtIso: '2026-12-22T06:02:00.000Z', kind: 'event', authorUserId: 'u3', event: event('closed') }),
        message(6, { createdAtIso: '2026-12-22T06:03:00.000Z', authorUserId: 'u3', authorName: 'نیما' }),
      ],
      now
    );
    expect(rows.map((r) => r.day)).toEqual(['دیروز', null, 'امروز', null, null, null]);
    expect(rows.map((r) => r.showAuthor)).toEqual([true, false, true, true, false, true]);
  });
});

describe('keeping what is loaded in step with what arrives', () => {
  it('adds new messages, replaces changed ones, and keeps the order', () => {
    const have = [message(1), message(2), message(3)];
    const merged = mergeMessages(have, [message(3, { body: 'تغییر کرد', edited: true }), message(4), message(2, { removed: true, body: '' })]);
    expect(merged.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(merged[1].removed).toBe(true);
    expect(merged[2].body).toBe('تغییر کرد');
    expect(have[2].body).toBe('پیام 3');
  });

  it('finds the first message of somebody else that the person has not seen', () => {
    const list = [message(1), message(2, { mine: true, authorUserId: 'me' }), message(3, { kind: 'event' }), message(4), message(5)];
    expect(firstNewSeq(list, 1)).toBe(4);
    expect(firstNewSeq(list, 0)).toBe(1);
    expect(firstNewSeq(list, 5)).toBeNull();
    expect(firstNewSeq([message(1, { removed: true, body: '' })], 0)).toBeNull();
  });
});

describe('answering and naming', () => {
  it('gives a short line of the message that is answered', () => {
    const list = [message(1, { body: 'ا'.repeat(200) }), message(2, { removed: true, body: '' })];
    expect(replyPreview(list, 1)).toEqual({ authorName: 'سارا', body: `${'ا'.repeat(80)}…` });
    expect(replyPreview(list, 2)).toEqual({ authorName: 'سارا', body: 'پیام برداشته‌شده' });
    // One that is not loaded on the screen is still said to be an answer.
    expect(replyPreview(list, 9)).toEqual({ authorName: '', body: 'پیامی پیش‌تر' });
    // A message that is only a file is named by what it carries; with words, the words are quoted.
    const picture = { id: 'f1', name: 'بار.png', size: 10, mime: 'image/png', kind: 'image' as const, durationMs: null };
    const withFiles = [message(1, { body: '', files: [picture] }), message(2, { body: 'ببینید', files: [picture] }), message(3, { body: '', files: [picture, picture] })];
    expect(replyPreview(withFiles, 1).body).toBe('عکس');
    expect(replyPreview(withFiles, 2).body).toBe('ببینید');
    expect(replyPreview(withFiles, 3).body).toBe('۲ فایل');
  });

  it('says so when the message it answers was taken to another conversation', () => {
    const gone = message(1, { kind: 'event', body: '', authorUserId: 'u2', authorName: 'سارا', event: event('moved', { byUserId: 'u2', byName: 'سارا', movedTo: null }) });
    expect(replyPreview([gone, message(2, { replyToSeq: 1 })], 1)).toEqual({ authorName: 'سارا', body: 'پیامی که به گفت‌وگوی دیگری برده شد' });
  });

  it('puts a picked name at the end of what is typed', () => {
    expect(withName('', 'سارا')).toBe('@سارا ');
    expect(withName('سلام', 'سارا')).toBe('سلام @سارا ');
    expect(withName('سلام ', 'سارا')).toBe('سلام @سارا ');
    // The sign that was typed to ask for the list is not doubled.
    expect(withName('سلام @', 'سارا')).toBe('سلام @سارا ');
    expect(withName('@', 'سارا')).toBe('@سارا ');
  });

  it('takes a lone sign at the end as asking for the list of names', () => {
    expect(asksForName('@')).toBe(true);
    expect(asksForName('سلام @')).toBe(true);
    expect(asksForName('a@')).toBe(false);
    expect(asksForName('سلام @سارا')).toBe(false);
    expect(asksForName('')).toBe(false);
  });

  it('names only the people whose name is still in the text', () => {
    const picked = [{ userId: 'u2', name: 'سارا' }, { userId: 'u3', name: 'نیما رضایی' }];
    expect(mentionIdsIn('@سارا این را ببین', picked)).toEqual(['u2']);
    expect(mentionIdsIn('@سارا و @نیما رضایی ببینید', picked)).toEqual(['u2', 'u3']);
    expect(mentionIdsIn('سارا این را ببین', picked)).toEqual([]);
    expect(mentionIdsIn('@سارا @سارا', [picked[0], picked[0]])).toEqual(['u2']);
  });
});

describe('what is new in all of a person\'s conversations', () => {
  const one = (unread: number, mentions = 0) => ({ unread, mentions });

  it('adds up the groups, the new messages and the times the person was named', () => {
    expect(talkTotals([])).toEqual({ groups: 0, unread: 0, mentions: 0 });
    expect(talkTotals([one(3, 1), one(0), one(2)])).toEqual({ groups: 3, unread: 5, mentions: 1 });
  });
});
