import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '../../types/conversations.ts';
import { DIRECT_TALK_WORDS, GROUP_TALK_WORDS, recordTalkWords } from '../conversationView.ts';
import { recordNews, recordRows } from '../recordTalk.ts';

const summary = (over: Partial<ConversationSummary>): ConversationSummary => ({
  id: 'x', kind: 'space', spaceId: 'sp1', people: [], lastSeq: 0, lastReadSeq: 0, unread: 0, mentions: 0, lastMessageAtIso: null, mayPost: true, ...over,
});
const record = (type: 'party' | 'invoice' | 'product' | 'task', id: string, label: string, what: string, over: Partial<ConversationSummary> = {}) =>
  summary({ id: `rc_${type}_${id}`, kind: 'record', spaceId: null, record: { type, id, label, what }, ...over });

const LIST = [
  summary({ id: 'cv_sp1' }),
  summary({ id: 'dm_1', kind: 'direct', spaceId: null }),
  record('party', 'p1', 'فروشگاه امید', 'مشتری', { unread: 3, mentions: 1 }),
  record('invoice', 'i1', 'فاکتور فروش ۱۲، فروشگاه امید', 'فاکتور'),
  // What the server could not name is not a row: nothing is made up for it.
  summary({ id: 'rc_task_t1', kind: 'record', spaceId: null }),
];

describe('the rows of record conversations', () => {
  it('are the record conversations only, named by the record, with the kind of thing under the name', () => {
    expect(recordRows(LIST)).toEqual([
      { id: 'rc_party_p1', title: 'فروشگاه امید', about: 'مشتری', unread: 3, mentions: 1, record: { type: 'party', id: 'p1' } },
      { id: 'rc_invoice_i1', title: 'فاکتور فروش ۱۲، فروشگاه امید', about: 'فاکتور', unread: 0, mentions: 0, record: { type: 'invoice', id: 'i1' } },
    ]);
  });

  it('are cut down by a word of the name, or by the kind of thing', () => {
    expect(recordRows(LIST, 'اميد').map((row) => row.id)).toEqual(['rc_party_p1', 'rc_invoice_i1']);
    expect(recordRows(LIST, 'فاکتور').map((row) => row.id)).toEqual(['rc_invoice_i1']);
    expect(recordRows(LIST, 'مشتری').map((row) => row.id)).toEqual(['rc_party_p1']);
    expect(recordRows(LIST, 'چیزی که نیست')).toEqual([]);
  });
});

describe('what is new about one record', () => {
  it('is what the list says of its conversation', () => {
    expect(recordNews(LIST, 'party', 'p1')).toEqual({ unread: 3, mentions: 1 });
  });

  it('is nothing for a record the person is not told about', () => {
    expect(recordNews(LIST, 'party', 'p2')).toEqual({ unread: 0, mentions: 0 });
    expect(recordNews(LIST, 'product', 'p1')).toEqual({ unread: 0, mentions: 0 });
  });
});

describe('the words of a conversation', () => {
  it('differ by what the conversation belongs to', () => {
    expect(GROUP_TALK_WORDS).toEqual({ log: 'گفت‌وگوی گروه', empty: 'هنوز چیزی در این گروه گفته نشده است.', names: 'همکاران گروه' });
    expect(DIRECT_TALK_WORDS).toEqual({ log: 'گفت‌وگو با همکار', empty: 'هنوز چیزی در این گفت‌وگو گفته نشده است.', names: 'افراد این گفت‌وگو' });
    expect(recordTalkWords('مشتری')).toEqual({
      log: 'گفت‌وگوی این مشتری',
      empty: 'هنوز کسی دربارهٔ این مشتری چیزی ننوشته است.',
      names: 'همکارانی که این مشتری را می‌بینند',
    });
  });
});
