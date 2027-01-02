import { createPersianMatcher, formatNumberFa } from '../engine/persian.ts';
import { DIRECT_MAX_PEOPLE, type ConversationPerson, type ConversationSummary } from '../types/conversations.ts';

/** One conversation a person has with colleagues, as the list shows it. */
export interface DirectRow {
  id: string;
  /** The other people's names: a conversation is never called by the name of whoever reads it. */
  title: string;
  about: string;
  unread: number;
  mentions: number;
  /** Its people whose account is on: the ones who can be named in a message. */
  working: ConversationPerson[];
}

/** The conversations with colleagues out of everything a person reads, in the server's order, cut down by a name. */
export function directRows(list: readonly ConversationSummary[], myUserId: string, typed = ''): DirectRow[] {
  const word = typed.trim();
  const matches = word ? createPersianMatcher(word) : () => true;
  return list
    .filter((c) => c.kind === 'direct')
    .map((c) => {
      const others = c.people.filter((p) => p.userId !== myUserId);
      const alone = others.length === 1;
      return {
        id: c.id,
        title: others.map((p) => p.name).join('، ') || 'گفت‌وگو',
        about: alone ? (others[0].active ? 'گفت‌وگوی دو نفره' : 'حساب این همکار غیرفعال است') : `گفت‌وگوی ${formatNumberFa(c.people.length)} نفره`,
        unread: c.unread,
        mentions: c.mentions,
        working: c.people.filter((p) => p.active),
      };
    })
    .filter((row) => matches(row.title));
}

/** Why a conversation cannot start with these colleagues; nothing when it can. */
export function newDirectProblem(chosenUserIds: readonly string[]): string | null {
  if (chosenUserIds.length === 0) return 'همکاری را برای گفت‌وگو انتخاب کنید.';
  if (chosenUserIds.length + 1 > DIRECT_MAX_PEOPLE) return `برای بیش از ${formatNumberFa(DIRECT_MAX_PEOPLE - 1)} همکار یک گروه بسازید.`;
  return null;
}
