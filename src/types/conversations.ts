/**
 * What people say to each other at work. A conversation belongs to a work group; whoever may read the
 * group reads it. It is not the audit log and not an accounting record: a message can be changed or
 * taken back by its writer, and nothing said here posts money or stock.
 */
export const MESSAGE_MAX_CHARS = 4000;

/** Things that happened to the group itself, said in its conversation so nobody joins or leaves unseen. */
export const CONVERSATION_EVENT_TYPES = ['joined', 'added', 'left', 'removed', 'closed', 'reopened'] as const;
export type ConversationEventType = (typeof CONVERSATION_EVENT_TYPES)[number];

export interface ConversationEvent {
  type: ConversationEventType;
  /** Whom it is about (for closed and reopened: nobody). */
  userId: string | null;
  userName: string;
  /** Who did it. */
  byUserId: string | null;
  byName: string;
}

export interface ConversationMessage {
  id: string;
  /** The running number of the message in its conversation, from 1. */
  seq: number;
  kind: 'text' | 'event';
  authorUserId: string | null;
  authorName: string;
  /** Empty once the message is taken back. */
  body: string;
  removed: boolean;
  edited: boolean;
  replyToSeq: number | null;
  mentionUserIds: string[];
  event?: ConversationEvent;
  createdAtIso: string;
  mine: boolean;
}

export interface ConversationPage {
  conversationId: string;
  /** Oldest first. */
  messages: ConversationMessage[];
  lastSeq: number;
  /** The number of the last message this person has seen. */
  lastReadSeq: number;
  hasEarlier: boolean;
  mayPost: boolean;
}

/** One conversation this person may read, with what is new in it for them. */
export interface ConversationSummary {
  id: string;
  kind: 'space';
  spaceId: string;
  lastSeq: number;
  lastReadSeq: number;
  /** Messages of other people after the last one seen. */
  unread: number;
  /** How many of those name this person. */
  mentions: number;
  lastMessageAtIso: string | null;
  mayPost: boolean;
}

export interface NewMessage {
  body: unknown;
  replyToSeq?: unknown;
  mentionUserIds?: unknown;
  /** Made once by the sender's device for each message, so sending again makes no second message. */
  clientKey?: unknown;
}

export interface MessageRevision {
  body: string;
  replacedAtIso: string;
}

export const conversationIdOfSpace = (spaceId: string): string => `cv_${spaceId}`;
