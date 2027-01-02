import { describe, expect, it } from 'vitest';
import type { BookmarkedMessage, ConversationMessage } from '../../types/conversations.ts';
import { bookmarkPlace, summaryOfBookmark } from '../bookmarkView.ts';

const message: ConversationMessage = {
  id: 'm1', seq: 1, kind: 'text', authorUserId: 'u2', authorName: 'رضا', body: 'سلام', removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: true,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false,
};
const kept = (over: Partial<BookmarkedMessage>): BookmarkedMessage => ({
  conversationId: 'cv_sp1', kind: 'space', spaceId: 'sp1', people: [], message, savedAtIso: '2026-12-23T08:00:00.000Z', ...over,
});
const person = (userId: string, name: string, active = true) => ({ userId, name, active });

describe('where a kept message was said', () => {
  it('is the group by its name', () => {
    expect(bookmarkPlace(kept({}), 'me', 'فروش پاییز')).toEqual({ title: 'فروش پاییز', about: 'گروه' });
  });

  it('makes no name up for a group the page does not know', () => {
    expect(bookmarkPlace(kept({}), 'me', null)).toEqual({ title: 'یک گروه', about: 'گروه' });
  });

  it('is the other people of a conversation with colleagues, never the reader', () => {
    const two = kept({ conversationId: 'dm_1', kind: 'direct', spaceId: null, people: [person('me', 'من'), person('u2', 'رضا')] });
    expect(bookmarkPlace(two, 'me', null)).toEqual({ title: 'رضا', about: 'گفت‌وگوی دو نفره' });
    const three = kept({ conversationId: 'dm_2', kind: 'direct', spaceId: null, people: [person('me', 'من'), person('u2', 'رضا'), person('u3', 'سارا')] });
    expect(bookmarkPlace(three, 'me', null)).toEqual({ title: 'رضا، سارا', about: 'گفت‌وگوی ۳ نفره' });
  });

  it('is the record by its own name and kind', () => {
    const about = kept({ conversationId: 'rc_party_p1', kind: 'record', spaceId: null, record: { type: 'party', id: 'p1', label: 'فروشگاه امید', what: 'مشتری' } });
    expect(bookmarkPlace(about, 'me', null)).toEqual({ title: 'فروشگاه امید', about: 'مشتری' });
  });
});

describe('a kept message as a conversation the page can open', () => {
  it('carries what the server said of the place and counts nothing as new', () => {
    const about = kept({ conversationId: 'rc_party_p1', kind: 'record', spaceId: null, record: { type: 'party', id: 'p1', label: 'فروشگاه امید', what: 'مشتری' } });
    expect(summaryOfBookmark(about)).toMatchObject({
      id: 'rc_party_p1', kind: 'record', spaceId: null, record: { type: 'party', id: 'p1', label: 'فروشگاه امید', what: 'مشتری' }, people: [], unread: 0, mentions: 0,
    });
    const two = kept({ conversationId: 'dm_1', kind: 'direct', spaceId: null, people: [person('me', 'من'), person('u2', 'رضا')] });
    expect(summaryOfBookmark(two)).toMatchObject({ id: 'dm_1', kind: 'direct', people: [person('me', 'من'), person('u2', 'رضا')] });
    expect(summaryOfBookmark(two).record).toBeUndefined();
  });
});
