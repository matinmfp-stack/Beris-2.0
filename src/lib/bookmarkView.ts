import type { ConversationSummary, PlacedMessage, TalkPlace } from '../types/conversations.ts';
import { directRows } from './directTalk.ts';

/** How a message is shown in a list that gathers messages of many conversations: the ones a person kept, the ones a search found. The server decided what is in it. */

/** A conversation as the server named it beside a message: enough to open it. */
export type PlaceToOpen = Pick<TalkPlace, 'conversationId' | 'kind' | 'spaceId' | 'record' | 'people'>;

/**
 * The conversation of a kept message in the shape the page's lists take, so it can be opened even when
 * the list of conversations does not hold it. Nothing is counted as new, and no right to write is made up.
 */
export function summaryOfBookmark(kept: PlaceToOpen): ConversationSummary {
  return {
    id: kept.conversationId,
    kind: kept.kind,
    spaceId: kept.spaceId,
    ...(kept.record ? { record: kept.record } : {}),
    people: kept.people,
    lastSeq: 0,
    lastReadSeq: 0,
    unread: 0,
    mentions: 0,
    lastMessageAtIso: null,
    mayPost: false,
  };
}

/** Where a kept message was said: the place by its own name, and what kind of place it is. */
export function bookmarkPlace(kept: PlacedMessage, myUserId: string, groupName: string | null): { title: string; about: string } {
  if (kept.kind === 'direct') {
    const [row] = directRows([summaryOfBookmark(kept)], myUserId);
    return { title: row.title, about: row.about };
  }
  if (kept.kind === 'record') return { title: kept.record?.label ?? 'گفت‌وگو', about: kept.record?.what ?? '' };
  return { title: groupName ?? 'یک گروه', about: 'گروه' };
}
