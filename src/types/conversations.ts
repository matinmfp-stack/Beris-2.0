/**
 * What people say to each other at work. A conversation belongs to a work group; whoever may read the
 * group reads it. It is not the audit log and not an accounting record: a message can be changed or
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
  /** What was sent with the message. Nothing once the message is taken back. */
  files: MessageFile[];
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

/** The conversation of a few colleagues has an id that begins with this; a group's begins with `cv_`. */
export const DIRECT_PREFIX = 'dm_';
export const isDirectConversation = (conversationId: string): boolean => conversationId.startsWith(DIRECT_PREFIX);
/** The most people one such conversation holds, the person who starts it included. A larger circle is a group. */
export const DIRECT_MAX_PEOPLE = 12;

export interface ConversationPerson {
  userId: string;
  name: string;
  /** False when the account is off: what is written waits for them. */
  active: boolean;
}

/** One conversation this person may read, with what is new in it for them. */
export interface ConversationSummary {
  id: string;
  kind: 'space' | 'direct';
  /** The group it belongs to. A direct conversation has none. */
  spaceId: string | null;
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
