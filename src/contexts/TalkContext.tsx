import { createContext, useContext } from 'react';
import type { ConversationSummary } from '../types/conversations.ts';

/** What any screen needs to open a conversation: who is signed in, and what is new for them. */
export interface TalkSession {
  token: string;
  myUserId: string;
  /** The person's own mark from the server's pulse; it moves when something is said to them. */
  talk?: string;
  /** The conversations this person is told about, with what is new in each. */
  list: readonly ConversationSummary[];
  /** Asks for the list again, after something was read. */
  refresh?: () => void;
}

/** Nothing while nobody is signed in: a screen then offers no conversation. */
export const TalkContext = createContext<TalkSession | null>(null);
export const useTalk = (): TalkSession | null => useContext(TalkContext);
