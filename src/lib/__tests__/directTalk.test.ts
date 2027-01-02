import { describe, expect, it } from 'vitest';
import { DIRECT_MAX_PEOPLE, type ConversationPerson, type ConversationSummary } from '../../types/conversations.ts';
import { directRows, newDirectProblem } from '../directTalk.ts';

const p = (userId: string, name: string, active = true): ConversationPerson => ({ userId, name, active });
const direct = (id: string, people: ConversationPerson[], over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: `dm_${id}`, kind: 'direct', spaceId: null, people, lastSeq: 0, lastReadSeq: 0, unread: 0, mentions: 0, lastMessageAtIso: null, mayPost: true, ...over,
});
const ofGroup: ConversationSummary = {
  id: 'cv_sp1', kind: 'space', spaceId: 'sp1', people: [], lastSeq: 3, lastReadSeq: 0, unread: 3, mentions: 0, lastMessageAtIso: null, mayPost: true,
};
const ME = p('me', 'من');

describe('the conversations a person has with colleagues', () => {
  it('leaves the groups out and keeps the order the server gave', () => {
    const rows = directRows([direct('b', [ME, p('u3', 'سارا')]), ofGroup, direct('a', [p('u2', 'رضا'), ME])], 'me');
    expect(rows.map((r) => r.id)).toEqual(['dm_b', 'dm_a']);
  });

  it('names each by the other people, never by the person reading', () => {
    const [two, three] = directRows([direct('a', [ME, p('u2', 'رضا')]), direct('b', [p('u2', 'رضا'), ME, p('u3', 'سارا')])], 'me');
    expect(two.title).toBe('رضا');
    expect(three.title).toBe('رضا، سارا');
  });

  it('says how many people are in it', () => {
    const [two, three] = directRows([direct('a', [ME, p('u2', 'رضا')]), direct('b', [ME, p('u2', 'رضا'), p('u3', 'سارا')])], 'me');
    expect(two.about).toBe('گفت‌وگوی دو نفره');
    expect(three.about).toBe('گفت‌وگوی ۳ نفره');
  });

  it('says so when the only other person no longer works here', () => {
    const [row] = directRows([direct('a', [ME, p('u2', 'رضا', false)])], 'me');
    expect(row.about).toBe('حساب این همکار غیرفعال است');
    // With several people the conversation goes on; it is not called dead for one of them.
    const [many] = directRows([direct('b', [ME, p('u2', 'رضا', false), p('u3', 'سارا')])], 'me');
    expect(many.about).toBe('گفت‌وگوی ۳ نفره');
  });

  it('gives the people who can be named: the ones whose account is on', () => {
    const [row] = directRows([direct('b', [ME, p('u2', 'رضا', false), p('u3', 'سارا')])], 'me');
    expect(row.working.map((w) => w.userId)).toEqual(['me', 'u3']);
  });

  it('carries what is new', () => {
    const [row] = directRows([direct('a', [ME, p('u2', 'رضا')], { unread: 4, mentions: 1 })], 'me');
    expect(row).toMatchObject({ unread: 4, mentions: 1 });
  });

  it('is cut down by a name, whatever the spelling of its letters', () => {
    const list = [direct('a', [ME, p('u2', 'رضا کریمی')]), direct('b', [ME, p('u3', 'سارا')])];
    expect(directRows(list, 'me', 'كريمي').map((r) => r.id)).toEqual(['dm_a']);
    expect(directRows(list, 'me', '  ').length).toBe(2);
    expect(directRows(list, 'me', 'نیست')).toEqual([]);
  });
});

describe('what is chosen before a conversation starts', () => {
  it('needs somebody', () => {
    expect(newDirectProblem([])).toBe('همکاری را برای گفت‌وگو انتخاب کنید.');
  });

  it('takes as many as the server takes, and sends a larger circle to a group', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `u${i}`);
    expect(newDirectProblem(ids(1))).toBeNull();
    expect(newDirectProblem(ids(DIRECT_MAX_PEOPLE - 1))).toBeNull();
    expect(newDirectProblem(ids(DIRECT_MAX_PEOPLE))).toBe('برای بیش از ۱۱ همکار یک گروه بسازید.');
  });
});
