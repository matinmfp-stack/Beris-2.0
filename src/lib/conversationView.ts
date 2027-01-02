import { addDaysIso, jalaliLongLabel, todayIsoDate } from '../engine/jalali.ts';
import { formatNumberFa, toPersianDigits } from '../engine/persian.ts';
import type { ConversationEvent, ConversationMessage, MessageReaction, MovedHere, TalkPlace } from '../types/conversations.ts';
import { fileWords } from './messageFiles.ts';

/** How a conversation is laid out for reading. Nothing here decides who may see what; the server did. */

const SOMEBODY = 'یک همکار';

/** What happened to the group itself, as one plain line. */
export function eventWords(event: ConversationEvent): string {
  const who = event.userName || SOMEBODY;
  const by = event.byName || SOMEBODY;
  switch (event.type) {
    case 'joined':
      return `${who} به گروه پیوست`;
    case 'added':
      return `${by}، ${who} را به گروه افزود`;
    case 'left':
      return `${who} از گروه بیرون رفت`;
    case 'removed':
      return `${by}، ${who} را از گروه برداشت`;
    case 'closed':
      return `${by} گروه را بست`;
    case 'reopened':
      return `${by} گروه را دوباره باز کرد`;
    case 'moved': {
      // The line left where a message was. Where it went is said only when the server named the place for this reader.
      const whose = event.userId !== null && event.userId === event.byUserId ? 'خود' : who;
      return `${by} پیام ${whose} را به ${event.movedTo ? `«${event.movedTo.name}»` : 'گفت‌وگوی دیگری'} برد`;
    }
    default:
      return '';
  }
}

/**
 * Said on a message that was brought from another conversation: where from (named only when the
 * server named it for this reader), who brought it when that was not its writer, and when it was written.
 */
export function movedWords(moved: MovedHere, authorUserId: string | null, now: Date = new Date()): string {
  const place = moved.from ? `«${moved.from.name}»` : 'گفت‌وگوی دیگری';
  const brought = moved.byUserId === authorUserId ? `از ${place} آورده شد` : `${moved.byName || SOMEBODY} از ${place} آورد`;
  return `${brought}؛ نوشته‌شده ${dayWords(moved.writtenAtIso, now)} ساعت ${timeWords(moved.writtenAtIso)}`;
}

/** What kind of place a conversation is, in a word or two, for a list that mixes them. */
export function placeAbout(place: TalkPlace): string {
  if (place.kind === 'record') return place.record?.what ?? 'سند';
  if (place.kind === 'direct') return place.people.length > 2 ? 'گفت‌وگوی چند همکار' : 'گفت‌وگو با همکار';
  return 'گروه';
}

/** The few words of a conversation that depend on what it belongs to: a group, a few colleagues, one record. */
export interface TalkWords {
  /** The name of the part that holds what was said. */
  log: string;
  /** Said while nothing has been written. */
  empty: string;
  /** The name of the list of people who can be named in a message. */
  names: string;
}

export const GROUP_TALK_WORDS: TalkWords = { log: 'گفت‌وگوی گروه', empty: 'هنوز چیزی در این گروه گفته نشده است.', names: 'همکاران گروه' };
export const DIRECT_TALK_WORDS: TalkWords = { log: 'گفت‌وگو با همکار', empty: 'هنوز چیزی در این گفت‌وگو گفته نشده است.', names: 'افراد این گفت‌وگو' };
/** `what` is the server's word for the kind of record: customer, invoice, goods, task. */
export const recordTalkWords = (what: string): TalkWords => ({
  log: `گفت‌وگوی این ${what}`,
  empty: `هنوز کسی دربارهٔ این ${what} چیزی ننوشته است.`,
  names: `همکارانی که این ${what} را می‌بینند`,
});

/** The day of a message as people say it, taken as the day is in Tehran. */
export function dayWords(iso: string, now: Date = new Date()): string {
  const day = todayIsoDate(new Date(iso));
  const today = todayIsoDate(now);
  if (day === today) return 'امروز';
  if (day === addDaysIso(today, -1)) return 'دیروز';
  return jalaliLongLabel(day);
}

let tehranClock: Intl.DateTimeFormat | null = null;
/** Hour and minute in Tehran, in Persian digits. */
export function timeWords(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  tehranClock ??= new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return toPersianDigits(tehranClock.format(at));
}

export interface MessageRowView {
  message: ConversationMessage;
  /** Set on the first message of a day. */
  day: string | null;
  /** False for a message right after another by the same writer, so the name is said once. */
  showAuthor: boolean;
}

export function withDays(messages: readonly ConversationMessage[], now: Date = new Date()): MessageRowView[] {
  let lastDay = '';
  let lastAuthor: string | null = null;
  return messages.map((message) => {
    const day = todayIsoDate(new Date(message.createdAtIso));
    const newDay = day !== lastDay;
    const isEvent = message.kind === 'event';
    const showAuthor = !isEvent && (newDay || message.authorUserId !== lastAuthor);
    lastDay = day;
    // What the group says itself breaks a run: the next message says its writer again.
    lastAuthor = isEvent ? null : message.authorUserId;
    return { message, day: newDay ? dayWords(message.createdAtIso, now) : null, showAuthor };
  });
}

/** What is on the screen plus what just arrived: one message per number, in order; the newer copy wins. */
export function mergeMessages(have: readonly ConversationMessage[], more: readonly ConversationMessage[]): ConversationMessage[] {
  const bySeq = new Map<number, ConversationMessage>();
  for (const m of have) bySeq.set(m.seq, m);
  for (const m of more) bySeq.set(m.seq, m);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

export interface TalkTotals {
  /** Conversations this person reads. */
  groups: number;
  unread: number;
  mentions: number;
}

/** What is new in all of a person's conversations together: what the menu and the phone bar count. */
export function talkTotals(list: ReadonlyArray<{ unread: number; mentions: number }>): TalkTotals {
  return list.reduce<TalkTotals>(
    (sum, c) => ({ groups: sum.groups + 1, unread: sum.unread + c.unread, mentions: sum.mentions + c.mentions }),
    { groups: 0, unread: 0, mentions: 0 }
  );
}

/** The first message of somebody else after the last one this person saw. */
export function firstNewSeq(messages: readonly ConversationMessage[], lastReadSeq: number): number | null {
  const first = messages.find((m) => m.seq > lastReadSeq && m.kind === 'text' && !m.mine && !m.removed);
  return first ? first.seq : null;
}

/** A message in one line: its text, or what it carries when it is only a file. */
export const messageLine = (m: Pick<ConversationMessage, 'body' | 'files'>): string => m.body.replace(/\s+/g, ' ').trim() || fileWords(m.files);

/** What each reaction the app offers is called, for the hint under the pointer and for somebody who hears the screen. */
export const REACTION_NAMES: Readonly<Record<string, string>> = {
  '👍': 'پسندیدم',
  '✅': 'انجام شد',
  '🙏': 'سپاس',
  '❤️': 'دوست داشتم',
  '😂': 'خنده‌دار بود',
  '👀': 'دیدم',
};

/** One reaction in words: what it is, how many made it, and who. */
export function reactionWords(r: MessageReaction): string {
  const who = r.names.filter(Boolean).join('، ');
  return `${REACTION_NAMES[r.emoji] ?? r.emoji}، ${formatNumberFa(r.count)} نفر${who ? `: ${who}` : ''}`;
}

export const pinnedCountWords = (count: number): string => (count === 1 ? 'یک پیام سنجاق‌شده' : `${formatNumberFa(count)} پیام سنجاق‌شده`);

const REPLY_CHARS = 80;
/** A short line of the message that another one answers. */
export function replyPreview(messages: readonly ConversationMessage[], seq: number): { authorName: string; body: string } {
  const target = messages.find((m) => m.seq === seq);
  if (!target) return { authorName: '', body: 'پیامی پیش‌تر' };
  if (target.removed) return { authorName: target.authorName, body: 'پیام برداشته‌شده' };
  // The line left where a message was: the only thing the program says that a message can have answered.
  if (target.kind === 'event') return { authorName: target.authorName, body: 'پیامی که به گفت‌وگوی دیگری برده شد' };
  const line = messageLine(target);
  return { authorName: target.authorName, body: line.length > REPLY_CHARS ? `${line.slice(0, REPLY_CHARS)}…` : line };
}

/** Of the people picked while writing, the ones whose «@name» is still in the text. */
export function mentionIdsIn(text: string, picked: ReadonlyArray<{ userId: string; name: string }>): string[] {
  return Array.from(new Set(picked.filter((p) => p.name && text.includes(`@${p.name}`)).map((p) => p.userId)));
}

/** True when the last thing typed is a lone «@»: the person is asking for the list of names. */
export const asksForName = (text: string): boolean => /(^|\s)@$/.test(text);

/** What is typed with a picked name put at its end. A «@» typed to ask for the list is not doubled. */
export function withName(text: string, name: string): string {
  const base = asksForName(text) ? text.slice(0, -1) : text;
  const gap = base && !/\s$/.test(base) ? ' ' : '';
  return `${base}${gap}@${name} `;
}
