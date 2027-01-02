/**
 * What people say to each other at work. A conversation belongs to a work group (whoever may read the
 * group reads it), to a few colleagues (only they read it), or to one record (whoever may see the
 * record reads it). It is not the audit log and not an accounting record: a message can be changed or
 * taken back by its writer, and nothing said here posts money or stock.
 */
export const MESSAGE_MAX_CHARS = 4000;

/** The largest file a message carries, how it travels (in pieces, so a broken connection loses one piece), and how many go with one message. */
export const FILE_MAX_BYTES = 25 * 1024 * 1024;
export const FILE_CHUNK_BYTES = 256 * 1024;
export const MESSAGE_MAX_FILES = 10;
/** The longest recording made in the conversation, and the shortest that holds anything. */
export const VOICE_MAX_MS = 10 * 60 * 1000;
export const VOICE_MIN_MS = 600;
/** What the file picker offers. The server decides again from the bytes of each file. */
export const FILE_ACCEPT =
  'image/*,.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.wav,.ogg,.oga,.opus,.mp3,.webm,.weba,.m4a,.mp4,.m4v,.mov,.pdf,.docx,.xlsx,.pptx,.doc,.xls,.ppt,.txt,.csv';

/** Decided by the server from the bytes of the file, never from what the sender called it. */
export type MessageFileKind = 'image' | 'audio' | 'video' | 'file';

export interface MessageFile {
  id: string;
  name: string;
  size: number;
  mime: string;
  kind: MessageFileKind;
  /** Of a recording, as its sender measured it. */
  durationMs: number | null;
}

/** A file on its way to the server: which pieces have arrived, so sending goes on from where it stopped. */
export interface UploadTicket {
  id: string;
  chunkBytes: number;
  chunkCount: number;
  /** Numbers of the pieces the server holds, from 0. */
  have: number[];
  /** All of it arrived and was accepted; it can go with a message. */
  ready: boolean;
}

export interface NewUpload {
  name: unknown;
  size: unknown;
  /** A recording made in the app, to be played in place. */
  voice?: unknown;
  durationMs?: unknown;
  /** Made once by the sender's device for each file, so asking again starts no second one. */
  clientKey?: unknown;
}

/**
 * Things that happened in a conversation and are said in it by the program: to the group itself, so
 * nobody joins or leaves unseen, and `moved`, the line left where a message was taken from.
 */
export const CONVERSATION_EVENT_TYPES = ['joined', 'added', 'left', 'removed', 'closed', 'reopened', 'moved'] as const;
export type ConversationEventType = (typeof CONVERSATION_EVENT_TYPES)[number];

export interface ConversationPerson {
  userId: string;
  name: string;
  /** False when the account is off: what is written waits for them. */
  active: boolean;
}

/** The kinds of record that have a conversation of their own. */
export const RECORD_TYPES = ['party', 'invoice', 'product', 'task'] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
export interface RecordRef {
  type: RecordType;
  id: string;
}

/** A conversation, as somebody who reads it now may name it. It is never made for anybody else. */
export interface TalkPlace {
  conversationId: string;
  kind: 'space' | 'direct' | 'record';
  spaceId: string | null;
  record?: RecordRef & { label: string; what: string };
  /** The people of a direct conversation; empty otherwise. */
  people: ConversationPerson[];
  /** Ready to say: the group's name, the record's, or the other people of a direct conversation. */
  name: string;
}

export interface ConversationEvent {
  type: ConversationEventType;
  /** Whom it is about (for closed and reopened: nobody; for moved: the writer of the message). */
  userId: string | null;
  userName: string;
  /** Who did it. */
  byUserId: string | null;
  byName: string;
  /**
   * Only on `moved`: where the message is now and its number there, for somebody who reads that
   * conversation. Nothing for anybody else, who is told only that it was moved.
   */
  movedTo?: (TalkPlace & { seq: number }) | null;
}

/** On a message that was brought from another conversation. */
export interface MovedHere {
  /**
   * Where it was brought from, with the number of the line left there, for somebody who reads that
   * conversation now. Nothing for anybody else.
   */
  from: (TalkPlace & { seq: number }) | null;
  byUserId: string;
  byName: string;
  movedAtIso: string;
  /** When its writer wrote it. */
  writtenAtIso: string;
}

/** The reactions the app offers, in the order it shows them. Nothing else is taken. */
export const REACTIONS = ['👍', '✅', '🙏', '❤️', '😂', '👀'] as const;
/** The most messages pinned in one conversation at a time. */
export const PINS_MAX = 20;

export interface MessageReaction {
  emoji: string;
  count: number;
  /** The asker is one of them. */
  mine: boolean;
  /** Who reacted, in the order they did. */
  names: string[];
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
  /** What was sent with the message. Nothing once the message is taken back. */
  files: MessageFile[];
  /** What readers answered with one tap. Nothing once the message is taken back. */
  reactions: MessageReaction[];
  /** Kept at the top of the conversation for everybody who reads it. */
  pinned: boolean;
  /** Kept by the asker for themselves. Nobody else is ever told. */
  bookmarked: boolean;
  /** Only on a message that was brought here from another conversation. */
  moved?: MovedHere;
  /** When it was written; for a message that was brought here, when it was brought. */
  createdAtIso: string;
  mine: boolean;
}

/** A message pinned in a conversation, with who pinned it. */
export interface PinnedMessage {
  message: ConversationMessage;
  pinnedByUserId: string;
  pinnedByName: string;
  pinnedAtIso: string;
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

/** The conversation of a few colleagues has an id that begins with this; a group's begins with `cv_`. */
export const DIRECT_PREFIX = 'dm_';
export const isDirectConversation = (conversationId: string): boolean => conversationId.startsWith(DIRECT_PREFIX);
/** The most people one such conversation holds, the person who starts it included. A larger circle is a group. */
export const DIRECT_MAX_PEOPLE = 12;

/** The conversation of a record has an id made of this, the kind of record and the record's own id. */
export const RECORD_PREFIX = 'rc_';
export const conversationIdOfRecord = (type: RecordType, id: string): string => `${RECORD_PREFIX}${type}_${id}`;
/** Which record a conversation is about; nothing for any other conversation. */
export function recordOfConversation(conversationId: string): RecordRef | null {
  if (!conversationId.startsWith(RECORD_PREFIX)) return null;
  const rest = conversationId.slice(RECORD_PREFIX.length);
  const type = RECORD_TYPES.find((t) => rest.startsWith(`${t}_`));
  const id = type ? rest.slice(type.length + 1) : '';
  return type && id ? { type, id } : null;
}

/** What the screen asks before it opens the conversation of a record. */
export interface RecordTalkInfo {
  conversationId: string;
  /** The record as its conversation is named: the customer, the invoice with its number, the goods, the task. */
  label: string;
  /** What kind of thing it is, in a word the screen can say: customer, supplier, invoice, goods, task. */
  what: string;
  lastSeq: number;
  unread: number;
  mentions: number;
  /** The colleagues who may see the record and whose account is on: the ones who can be named. */
  people: ConversationPerson[];
}

/** One conversation this person may read, with what is new in it for them. */
export interface ConversationSummary {
  id: string;
  kind: 'space' | 'direct' | 'record';
  /** The group it belongs to. Only a group's conversation has one. */
  spaceId: string | null;
  /** The record it is about, for the conversation of a record. */
  record?: RecordRef & { label: string; what: string };
  /** The people of a direct conversation, the asker among them. Empty for a group: its people are the group's. */
  people: ConversationPerson[];
  lastSeq: number;
  lastReadSeq: number;
  /** Messages of other people after the last one seen. */
  unread: number;
  /** How many of those name this person. */
  mentions: number;
  lastMessageAtIso: string | null;
  mayPost: boolean;
}

/** A message with the conversation it was said in, as the asker may see both now. */
export interface PlacedMessage {
  conversationId: string;
  kind: ConversationSummary['kind'];
  spaceId: string | null;
  record?: RecordRef & { label: string; what: string };
  /** The people of a direct conversation; empty otherwise. */
  people: ConversationPerson[];
  message: ConversationMessage;
}

/** A message the asker kept for themselves, with where it was said. */
export interface BookmarkedMessage extends PlacedMessage {
  savedAtIso: string;
}

/** A search takes this many letters at least, and at most (spaces and half-spaces are not counted). */
export const SEARCH_MIN = 2;
export const SEARCH_MAX = 80;

/** What a search found, newest first. `next` is where to go on from; nothing when this was the last page. */
export interface MessageSearchPage {
  hits: PlacedMessage[];
  next: string | null;
}

export interface NewMessage {
  body: unknown;
  replyToSeq?: unknown;
  mentionUserIds?: unknown;
  /** Files that have fully arrived (`UploadTicket.ready`) and go with this message. With one or more, the text may be empty. */
  fileIds?: unknown;
  /** Made once by the sender's device for each message, so sending again makes no second message. */
  clientKey?: unknown;
}

export interface MessageRevision {
  body: string;
  replacedAtIso: string;
}

export const conversationIdOfSpace = (spaceId: string): string => `cv_${spaceId}`;
