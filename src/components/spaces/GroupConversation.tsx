import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, AtSign, Bookmark, BookmarkMinus, Check, FolderInput, Mic, Paperclip, Pencil, Pin, PinOff, Reply, SmilePlus, Trash2, X } from 'lucide-react';
import { formatNumberFa } from '../../engine/persian.ts';
import { createIdempotencyKey, fetchApiJson, mutateApiJson } from '../../lib/apiClient.ts';
import {
  GROUP_TALK_WORDS,
  asksForName,
  eventWords,
  firstNewSeq,
  mentionIdsIn,
  mergeMessages,
  movedWords,
  replyPreview,
  timeWords,
  withDays,
  withName,
  type TalkWords,
} from '../../lib/conversationView.ts';
import { FileUrls } from '../../lib/fileUpload.ts';
import { durationWords } from '../../lib/messageFiles.ts';
import { canRecordAudio } from '../../lib/voiceInput.ts';
import {
  FILE_ACCEPT,
  MESSAGE_MAX_CHARS,
  VOICE_MAX_MS,
  type ConversationEvent,
  type ConversationMessage,
  type ConversationPage,
  type MessageRevision,
  type PinnedMessage,
  type TalkPlace,
} from '../../types/conversations.ts';
import { ConfirmAction } from '../os/ConfirmAction.tsx';
import { MessageFiles } from './MessageFiles.tsx';
import { PinnedBar, ReactionChips, ReactionPicker } from './MessageMarks.tsx';
import { MoveMessageSheet } from './MoveMessage.tsx';
import { OutgoingFiles } from './OutgoingFiles.tsx';
import { useOutgoingFiles } from './useOutgoingFiles.ts';
import { useVoiceRecorder } from './useVoiceRecorder.ts';

const said = (err: unknown): string => (err instanceof Error && err.message ? err.message : 'انجام نشد. دوباره تلاش کنید.');

const ACT =
  'inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)] disabled:opacity-50 sm:min-h-8 sm:min-w-8 sm:px-2';
const ROUND =
  'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full disabled:cursor-default disabled:opacity-40';
const LINE = 'flex items-center gap-2 rounded-2xl bg-[var(--bg-surface-muted)] px-3 py-1.5 text-[12px] leading-5';
/** A few words that lead somewhere, inside a line of small text; the place to touch is larger than the words. */
const WAY = 'relative shrink-0 cursor-pointer font-medium underline decoration-dotted underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3.5';
const RING = 'ring-2 ring-[var(--brand-primary)] ring-offset-2 ring-offset-[var(--bg-surface)]';

/** How many messages are brought on each side of a message the reader is taken to. */
const AROUND = 25;

interface Person {
  userId: string;
  name: string;
}

/** A wish to be taken to one message: its place in the conversation, and a number that is new with every wish. */
export interface MessageWish {
  seq: number;
  stamp: number;
}

export interface GroupConversationProps {
  token: string;
  conversationId: string;
  myUserId: string;
  /** The people of the group, to name one of them in a message. */
  people: readonly Person[];
  /** The person's own mark from the server's pulse. When it moves, something was said and it is loaded. */
  talk?: string;
  /** Told once the server knows the person has read further, so a list beside this can drop its count. */
  onRead?: () => void;
  /** Why this person has no box to write in, when they only read. */
  readOnlyWhy?: string;
  /** Height of the part that scrolls. */
  logClassName?: string;
  /** The words that differ between a group, a few colleagues and a record; a group's when not given. */
  words?: TalkWords;
  /** The message to open on, or to go to: the part of the conversation around it is brought when it is not on screen. */
  goTo?: MessageWish | null;
  /** This person arranges the conversation (a group's manager): they may take other people's messages elsewhere too. The server decides again. */
  mayMoveOthers?: boolean;
  /** Opens another conversation on one message, where the page around this one can; without it nothing leads out of here. */
  onGoElsewhere?: (place: TalkPlace & { seq: number }) => void;
}

/**
 * The conversation of one work group: what was said, and a box to say more. Who may read and write
 * was decided by the server; this only shows what it answered and follows `mayPost`.
 */
export function GroupConversation({
  token,
  conversationId,
  myUserId,
  people,
  talk,
  onRead,
  readOnlyWhy,
  logClassName = 'max-h-[min(58dvh,560px)] min-h-[180px]',
  words = GROUP_TALK_WORDS,
  goTo = null,
  mayMoveOthers = false,
  onGoElsewhere,
}: GroupConversationProps) {
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasEarlier, setHasEarlier] = useState(false);
  const [mayPost, setMayPost] = useState(false);
  const [newFrom, setNewFrom] = useState<number | null>(null);
  /** `again`: the screen lacks something that can be asked for again. `newest`: what did not come was the newest page itself. */
  const [problem, setProblem] = useState<{ text: string; again: boolean; newest?: boolean } | null>(null);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [editing, setEditing] = useState<ConversationMessage | null>(null);
  const [picked, setPicked] = useState<Person[]>([]);
  const [namesOpen, setNamesOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [activeSeq, setActiveSeq] = useState<number | null>(null);
  const [earlierTexts, setEarlierTexts] = useState<Record<string, MessageRevision[]>>({});
  /** Messages of others that arrived under where the reader is, while they were up at older ones. */
  const [below, setBelow] = useState(0);
  /** What is pinned here for every reader, the newest pin first, and whether the list is open. */
  const [pins, setPins] = useState<PinnedMessage[]>([]);
  const [pinsOpen, setPinsOpen] = useState(false);
  /** The message whose row of reactions is open, and the one the reader was just taken to. */
  const [pickerSeq, setPickerSeq] = useState<number | null>(null);
  const [shownSeq, setShownSeq] = useState<number | null>(null);
  /** The message whose sheet for taking it elsewhere is open. */
  const [moving, setMoving] = useState<ConversationMessage | null>(null);

  /** Files picked for the message being written; each travels as soon as it is picked. */
  const out = useOutgoingFiles(token, conversationId);
  /** Pictures and recordings of this conversation, kept only while it is open under this sign-in. */
  const urls = useMemo(() => new FileUrls(token), [token, conversationId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => urls.drop(), [urls]);

  const logRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  /** Said about a recording: why there is none, or how it ended. */
  const [voiceNote, setVoiceNote] = useState<{ text: string; bad: boolean } | null>(null);
  /** The person pressed «فرستادن پیام صوتی»: the message goes by itself once the recording has arrived. */
  const [sendWhenReady, setSendWhenReady] = useState(false);
  const voice = useVoiceRecorder({
    onRecorded: (file, durationMs, end) => {
      if (out.add([file], { voice: true, durationMs }) === 0) return;
      if (end === 'asked') setSendWhenReady(true);
      else setVoiceNote({ text: end === 'full' ? `ضبط به ${formatNumberFa(VOICE_MAX_MS / 60_000)} دقیقه رسید و پایان یافت. اگر درست است بفرستید.` : 'ضبط قطع شد. آنچه ضبط شده در ردیف است.', bad: false });
    },
    onProblem: (text) => setVoiceNote({ text, bad: true }),
  });
  const mayRecord = useMemo(() => canRecordAudio(), []);
  // The keyboard goes with the recording while the microphone is open, and back to its button afterwards.
  const recordingOpen = voice.state !== 'idle';
  const recordingRef = useRef<HTMLDivElement | null>(null);
  const micRef = useRef<HTMLButtonElement | null>(null);
  const wasRecording = useRef(false);
  useEffect(() => {
    if (recordingOpen) recordingRef.current?.focus();
    else if (wasRecording.current) micRef.current?.focus();
    wasRecording.current = recordingOpen;
  }, [recordingOpen]);

  const pickRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  // A picked file makes the box taller: it stays where it can be seen and sent from.
  const pickedFiles = out.items.length;
  useEffect(() => {
    if (pickedFiles > 0) composerRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [pickedFiles]);
  const newMarkRef = useRef<HTMLDivElement | null>(null);
  /** How far the server knows this person has read, and the last message there is. */
  const readSeq = useRef(0);
  const lastSeq = useRef(0);
  const shownTalk = useRef(talk);
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;
  /** One key for one message: sending the same thing again after a failure makes no second message. */
  const sendKey = useRef<{ print: string; key: string } | null>(null);
  const heldDraft = useRef('');
  /** Where to leave the scroll after the list changes: at the end, at the new mark, on one message, or where it was. */
  const scrollTo = useRef<'end' | 'new' | { seq: number } | null>('end');
  const fromEnd = useRef<number | null>(null);
  /**
   * An older part of the conversation is in front of the reader, and it does not reach the newest
   * message. What is said meanwhile stays below it: counted, not joined to it, and not read.
   */
  const [olderPart, setOlderPart] = useState(false);
  const olderPartRef = useRef(false);
  const setOlder = useCallback((on: boolean) => {
    olderPartRef.current = on;
    setOlderPart(on);
  }, []);
  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  /** The wish that was carried out last, so the same one is not carried out twice. */
  const doneWish = useRef<number | null>(null);

  const path = `/api/conversations/${conversationId}`;

  const markRead = useCallback(
    async (seq: number) => {
      if (seq <= readSeq.current) return;
      // A window nobody is looking at has not read anything.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const before = readSeq.current;
      readSeq.current = seq;
      try {
        await mutateApiJson({ url: `${path}/read`, method: 'POST', token, body: { seq } });
        onReadRef.current?.();
      } catch {
        // Not worth a message: it is sent again with the next thing that is loaded.
        readSeq.current = Math.min(readSeq.current, before);
      }
    },
    [path, token]
  );

  const loadPins = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const got = await fetchApiJson<{ pins: PinnedMessage[] }>({ url: `${path}/pins`, token, signal });
        if (!signal?.aborted) setPins(got.pins ?? []);
      } catch {
        // The conversation reads without them; they are asked again with the next thing that is loaded.
      }
    },
    [path, token]
  );

  const load = useCallback(
    async (first: boolean, signal?: AbortSignal, place: 'new' | 'end' = 'new') => {
      void loadPins(signal);
      try {
        const got = await fetchApiJson<ConversationPage>({ url: `${path}/messages`, token, signal });
        if (signal?.aborted) return;
        const nearEnd = stuckToEnd(logRef.current);
        const known = lastSeq.current;
        if (olderPartRef.current && !first) {
          // An older part is in front of the reader: what was said is counted and left where it is.
          lastSeq.current = got.lastSeq;
          setMayPost(got.mayPost);
          const fresh = got.messages.filter((m) => m.seq > known && m.kind === 'text' && !m.mine && !m.removed).length;
          if (fresh > 0) setBelow((n) => n + fresh);
          setProblem((now) => (now?.again ? null : now));
          return;
        }
        if (first) setOlder(false);
        setMessages((have) => {
          // Too much was said to join it to what is on screen: show the newest page alone.
          const apart = have.length > 0 && got.messages.length > 0 && got.messages[0].seq > have[have.length - 1].seq + 1;
          if (first || apart || have.length === 0) setHasEarlier(got.hasEarlier);
          return first || apart ? got.messages : mergeMessages(have, got.messages);
        });
        setMayPost(got.mayPost);
        lastSeq.current = got.lastSeq;
        readSeq.current = first ? got.lastReadSeq : Math.max(readSeq.current, got.lastReadSeq);
        if (first) {
          const mark = firstNewSeq(got.messages, got.lastReadSeq);
          setNewFrom(mark);
          // After the reader's own message the end is shown; the mark of what they had not read stays above it.
          scrollTo.current = mark === null || place === 'end' ? 'end' : 'new';
          setBelow(0);
        } else if (nearEnd) {
          scrollTo.current = 'end';
        } else {
          // The reader is up at older messages: what arrived stays unread until they come down to it.
          const fresh = got.messages.filter((m) => m.seq > known && m.kind === 'text' && !m.mine && !m.removed).length;
          if (fresh > 0) setBelow((n) => n + fresh);
        }
        setProblem((now) => (now?.again ? null : now));
        if (first || nearEnd) void markRead(got.lastSeq);
      } catch (err) {
        if (!signal?.aborted) setProblem({ text: said(err), again: true, newest: first });
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [path, token, markRead, loadPins, setOlder]
  );

  /** Brings the part of the conversation around one message and puts the reader on it. */
  const loadAround = useCallback(
    async (seq: number, signal?: AbortSignal, opening = false) => {
      if (opening) void loadPins(signal);
      try {
        const [before, after] = await Promise.all([
          fetchApiJson<ConversationPage>({ url: `${path}/messages?before=${seq + 1}&limit=${AROUND}`, token, signal }),
          fetchApiJson<ConversationPage>({ url: `${path}/messages?after=${seq}&limit=${AROUND}`, token, signal }),
        ]);
        if (signal?.aborted) return;
        // A conversation in which nothing was said yet gives an empty part, and is shown as that.
        const part = mergeMessages(before.messages, after.messages);
        const last = Math.max(before.lastSeq, after.lastSeq);
        setMessages(part);
        setHasEarlier(before.hasEarlier);
        setOlder(part.length > 0 && part[part.length - 1].seq < last);
        setMayPost(after.mayPost);
        lastSeq.current = last;
        readSeq.current = opening ? after.lastReadSeq : Math.max(readSeq.current, after.lastReadSeq);
        setNewFrom(null);
        if (opening) setBelow(0);
        scrollTo.current = { seq };
        setShownSeq(part.some((m) => m.seq === seq) ? seq : null);
        setProblem(null);
      } catch (err) {
        if (!signal?.aborted) setProblem({ text: said(err), again: opening });
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [path, token, loadPins, setOlder]
  );

  // Another group: begin again from nothing.
  useEffect(() => {
    const controller = new AbortController();
    setMessages([]);
    setLoading(true);
    setOlder(false);
    setHasEarlier(false);
    setNewFrom(null);
    setProblem(null);
    setText('');
    setReplyTo(null);
    setEditing(null);
    setPicked([]);
    setNamesOpen(false);
    setActiveSeq(null);
    setEarlierTexts({});
    setBelow(0);
    setPins([]);
    setPinsOpen(false);
    setPickerSeq(null);
    setShownSeq(null);
    sendKey.current = null;
    heldDraft.current = '';
    readSeq.current = 0;
    lastSeq.current = 0;
    const wish = goToRef.current;
    if (wish && wish.stamp !== doneWish.current) {
      doneWish.current = wish.stamp;
      void loadAround(wish.seq, controller.signal, true);
    } else {
      void load(true, controller.signal);
    }
    return () => controller.abort();
  }, [load, loadAround, setOlder]);

  // Something was said somewhere this person reads.
  useEffect(() => {
    if (talk === shownTalk.current) return;
    shownTalk.current = talk;
    void load(false);
  }, [talk, load]);

  // Coming back to the window counts as reading what arrived meanwhile.
  useEffect(() => {
    const seen = () => {
      if (document.visibilityState === 'visible' && !olderPartRef.current) void markRead(lastSeq.current);
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [markRead]);

  useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;
    if (fromEnd.current !== null) {
      log.scrollTop = log.scrollHeight - fromEnd.current;
      fromEnd.current = null;
    } else if (scrollTo.current === 'new' && newMarkRef.current) {
      log.scrollTop = Math.max(0, newMarkRef.current.offsetTop - log.clientHeight / 3);
    } else if (scrollTo.current && typeof scrollTo.current === 'object') {
      const place = log.querySelector<HTMLElement>(`[data-seq="${scrollTo.current.seq}"]`);
      if (place) {
        const top = place.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop;
        log.scrollTop = Math.max(0, top - (log.clientHeight - place.offsetHeight) / 2);
        place.focus({ preventScroll: true });
      }
      // The part reaches the newest message and that is in front of the reader too: it is read.
      if (!olderPartRef.current && stuckToEnd(log)) void markRead(lastSeq.current);
    } else if (scrollTo.current) {
      log.scrollTop = log.scrollHeight;
    }
    scrollTo.current = null;
  }, [messages]);

  /** The reader is at the newest message again, by hand or by the button: what was under them is read now. */
  const atEnd = () => {
    // The end of an older part is not the end of the conversation.
    if (olderPartRef.current) return;
    setBelow(0);
    void markRead(lastSeq.current);
  };
  const goToEnd = () => {
    // From an older part the way down is the newest page itself, opened where the unread begins.
    if (olderPartRef.current) return void load(true);
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
    atEnd();
  };

  // The box grows with what is typed, up to a few lines.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 132)}px`;
  }, [text, mayPost]);

  const rows = useMemo(() => withDays(messages), [messages]);
  const others = useMemo(() => people.filter((p) => p.userId !== myUserId), [people, myUserId]);
  const put = (more: ConversationMessage[]) => setMessages((have) => mergeMessages(have, more));

  const loadEarlier = async () => {
    const first = messages[0]?.seq;
    if (!first || busy) return;
    setBusy(true);
    try {
      const got = await fetchApiJson<ConversationPage>({ url: `${path}/messages?before=${first}`, token });
      const log = logRef.current;
      if (log) fromEnd.current = log.scrollHeight - log.scrollTop;
      setMessages((have) => mergeMessages(got.messages, have));
      setHasEarlier(got.messages.length > 0 && got.hasEarlier);
      setProblem(null);
    } catch (err) {
      setProblem({ text: said(err), again: false });
    } finally {
      setBusy(false);
    }
  };

  /** What was said after the older part that is in front of the reader, one page at a time. */
  const loadLater = async () => {
    const last = messages[messages.length - 1]?.seq;
    if (!last || busy) return;
    setBusy(true);
    try {
      const got = await fetchApiJson<ConversationPage>({ url: `${path}/messages?after=${last}`, token });
      lastSeq.current = Math.max(lastSeq.current, got.lastSeq);
      setMayPost(got.mayPost);
      setMessages((have) => mergeMessages(have, got.messages));
      setOlder((got.messages.length > 0 ? got.messages[got.messages.length - 1].seq : last) < lastSeq.current);
      setProblem(null);
    } catch (err) {
      setProblem({ text: said(err), again: false });
    } finally {
      setBusy(false);
    }
  };

  const endEdit = () => {
    setEditing(null);
    setText(heldDraft.current);
    heldDraft.current = '';
  };

  const send = async () => {
    const body = text.trim();
    const fileIds = editing ? [] : out.readyIds;
    if ((!body && fileIds.length === 0) || busy) return;
    // A file that is still travelling, or did not arrive, holds the message back: nothing goes without it unseen.
    if (!editing && (out.sending || out.blocked)) return;
    setBusy(true);
    try {
      if (editing) {
        if (body !== editing.body) {
          const done = await mutateApiJson<{ message: ConversationMessage }>({ url: `/api/conversations/messages/${editing.id}`, method: 'PATCH', token, body: { body } });
          put([done.message]);
          // What it said before has one more line now; it is asked again when opened.
          setEarlierTexts(({ [editing.id]: _gone, ...rest }) => rest);
        }
        endEdit();
      } else {
        const mentionUserIds = mentionIdsIn(body, picked);
        const message = {
          body,
          ...(replyTo !== null ? { replyToSeq: replyTo } : {}),
          ...(mentionUserIds.length > 0 ? { mentionUserIds } : {}),
          ...(fileIds.length > 0 ? { fileIds } : {}),
        };
        const print = JSON.stringify(message);
        if (sendKey.current?.print !== print) sendKey.current = { print, key: createIdempotencyKey() };
        const done = await mutateApiJson<{ message: ConversationMessage }>({ url: `${path}/messages`, method: 'POST', token, body: { ...message, clientKey: sendKey.current.key } });
        sendKey.current = null;
        const inOlderPart = olderPartRef.current;
        const apart = done.message.seq > lastSeq.current + 1;
        if (!inOlderPart) {
          lastSeq.current = Math.max(lastSeq.current, done.message.seq);
          scrollTo.current = 'end';
          setBelow(0);
          put([done.message]);
        }
        out.sentWithMessage();
        setVoiceNote(null);
        setText('');
        setReplyTo(null);
        setPicked([]);
        setNamesOpen(false);
        // An older part was in front of the reader: the message belongs at the end, so the end is shown.
        if (inOlderPart) void load(true, undefined, 'end');
        // Somebody wrote in between: bring that too before calling it read.
        else if (apart) void load(false);
        else void markRead(done.message.seq);
      }
      setProblem(null);
    } catch (err) {
      setProblem({ text: said(err), again: false });
    } finally {
      setBusy(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape' && (editing || replyTo !== null || namesOpen)) {
      e.preventDefault();
      if (namesOpen) setNamesOpen(false);
      else if (editing) endEdit();
      else setReplyTo(null);
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    // On a phone the key makes a new line; the round button sends.
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) return;
    e.preventDefault();
    void send();
  };

  const startReply = (m: ConversationMessage) => {
    setReplyTo(m.seq);
    setActiveSeq(null);
    boxRef.current?.focus();
  };

  const startEdit = (m: ConversationMessage) => {
    if (!editing) heldDraft.current = text;
    setEditing(m);
    setReplyTo(null);
    setNamesOpen(false);
    setText(m.body);
    setActiveSeq(null);
    boxRef.current?.focus();
  };

  const takeBack = async (m: ConversationMessage) => {
    const done = await mutateApiJson<{ message: ConversationMessage }>({ url: `/api/conversations/messages/${m.id}`, method: 'DELETE', token });
    put([done.message]);
    if (editing?.id === m.id) endEdit();
    if (replyTo === m.seq) setReplyTo(null);
    setActiveSeq(null);
  };

  /** The message went to another conversation: the line the server left there takes its place on this screen. */
  const afterMove = async (from: ConversationMessage) => {
    setMoving(null);
    if (editing?.id === from.id) endEdit();
    if (replyTo === from.seq) setReplyTo(null);
    setActiveSeq(null);
    void loadPins();
    // The one row that now stands where the message stood: the line, asked from the server and not made up here.
    let line: ConversationMessage[] = [];
    try {
      line = (await fetchApiJson<ConversationPage>({ url: `${path}/messages?before=${from.seq + 1}&limit=1`, token })).messages ?? [];
    } catch {
      // The message is gone from here all the same; the line comes with the next load.
    }
    setMessages((have) => mergeMessages(have.filter((h) => h.id !== from.id), line));
  };

  /** Puts a reaction, a pin or a bookmark on a message, or takes it off. The server answers with the message as it is now. */
  const mark = async (m: ConversationMessage, what: 'reaction' | 'pin' | 'bookmark', body: Record<string, unknown>) => {
    try {
      const done = await mutateApiJson<{ message: ConversationMessage }>({ url: `/api/conversations/messages/${m.id}/${what}`, method: 'PUT', token, body });
      // A pinned message from long ago is in the list of pins and not among the ones on screen: it is not brought in alone.
      setMessages((have) => (have.some((h) => h.id === done.message.id) ? mergeMessages(have, [done.message]) : have));
      if (what === 'pin') void loadPins();
      setProblem(null);
    } catch (err) {
      setProblem({ text: said(err), again: false });
    }
  };

  /** Takes the reader to one message: where it stands on screen, or with the part of the conversation around it. */
  const goToSeq = (seq: number) => {
    setPinsOpen(false);
    const place = logRef.current?.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
    if (!place) return void loadAround(seq);
    place.scrollIntoView?.({ block: 'center' });
    place.focus({ preventScroll: true });
    setShownSeq(seq);
  };
  /** The way to a message in another place, when there is one: in this conversation it is gone to here, elsewhere the page around this opens it. */
  const wayTo = (place: (TalkPlace & { seq: number }) | null | undefined): (() => void) | null => {
    if (!place) return null;
    if (place.conversationId === conversationId) return () => goToSeq(place.seq);
    return onGoElsewhere ? () => onGoElsewhere(place) : null;
  };
  // A wish from outside, for a conversation that is already open.
  useEffect(() => {
    const wish = goToRef.current;
    if (!wish || wish.stamp === doneWish.current) return;
    doneWish.current = wish.stamp;
    goToSeq(wish.seq);
  }, [goTo?.stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  // The ring around the message the reader was taken to fades by itself.
  useEffect(() => {
    if (shownSeq === null) return;
    const timer = window.setTimeout(() => setShownSeq(null), 1800);
    return () => window.clearTimeout(timer);
  }, [shownSeq]);

  const toggleEarlierTexts = async (m: ConversationMessage) => {
    if (earlierTexts[m.id]) {
      setEarlierTexts(({ [m.id]: _gone, ...rest }) => rest);
      return;
    }
    try {
      const got = await fetchApiJson<{ revisions: MessageRevision[] }>({ url: `/api/conversations/messages/${m.id}/revisions`, token });
      setEarlierTexts((have) => ({ ...have, [m.id]: got.revisions ?? [] }));
    } catch (err) {
      setProblem({ text: said(err), again: false });
    }
  };

  const pickName = (p: Person) => {
    setText((now) => withName(now, p.name).slice(0, MESSAGE_MAX_CHARS));
    setPicked((have) => (have.some((h) => h.userId === p.userId) ? have : [...have, p]));
    setNamesOpen(false);
    boxRef.current?.focus();
  };

  const bubble = (m: ConversationMessage, showAuthor: boolean) => {
    const time = timeWords(m.createdAtIso);
    const quote = m.replyToSeq !== null && !m.removed ? replyPreview(messages, m.replyToSeq) : null;
    // A reader who does not write can still keep a message for themselves; nothing is done with one that was taken back.
    const canAct = !m.removed;
    const canWrite = mayPost && !m.removed;
    const earlier = earlierTexts[m.id];
    const picking = pickerSeq === m.seq;
    const shown = activeSeq === m.seq;
    const myReactions = m.reactions.filter((r) => r.mine).map((r) => r.emoji);
    const broughtFrom = m.moved && !m.removed ? m.moved : null;
    const back = broughtFrom ? wayTo(broughtFrom.from) : null;
    return (
      <div
        key={m.seq}
        role="article"
        data-seq={m.seq}
        tabIndex={-1}
        aria-label={`پیام ${m.mine ? 'شما' : m.authorName || 'یک همکار'}، ساعت ${time}`}
        className={`group flex flex-col outline-none ${m.mine ? 'items-end' : 'items-start'} ${showAuthor ? 'mt-3' : 'mt-1'}`}
      >
        {showAuthor && !m.mine && <div className="px-3 pb-0.5 text-[12px] font-medium text-[var(--text-secondary)]">{m.authorName || 'یک همکار'}</div>}
        {/* As wide as the conversation: the bubble's limit is a share of this row, not of the bubble itself. */}
        <div className={`flex w-full flex-wrap items-center gap-x-1.5 gap-y-1 ${m.mine ? 'flex-row-reverse' : ''}`}>
          <div
            onClick={
              canAct
                ? () => {
                    setActiveSeq(shown ? null : m.seq);
                    setPickerSeq(null);
                  }
                : undefined
            }
            className={`min-w-0 max-w-[min(78%,34rem)] rounded-[18px] px-3.5 py-2 text-[14px] leading-6 ${
              m.mine ? 'bg-[var(--brand-primary)] text-white' : 'bg-[var(--bg-surface-muted)] text-[var(--text-primary)]'
            } ${m.removed ? 'opacity-70' : ''} ${shownSeq === m.seq ? RING : ''}`}
          >
            {broughtFrom && (
              <div className="mb-1 flex flex-wrap items-baseline gap-x-2 text-[12px] leading-5 tabular-nums">
                <span className="opacity-80">{movedWords(broughtFrom, m.authorUserId)}</span>
                {back && (
                  <button
                    type="button"
                    aria-label="رفتن به جای قبلی"
                    onClick={(e) => {
                      e.stopPropagation();
                      back();
                    }}
                    className={WAY}
                  >
                    جای قبلی
                  </button>
                )}
              </div>
            )}
            {quote && (
              <div className={`mb-1 rounded-e-lg border-s-[3px] px-2 py-1 text-[12px] leading-5 ${m.mine ? 'border-white/70 bg-white/15' : 'border-[var(--brand-primary)] bg-[var(--bg-surface)]'}`}>
                {quote.authorName && <div className="font-semibold">{quote.authorName}</div>}
                <div className="line-clamp-2 break-words">{quote.body}</div>
              </div>
            )}
            {m.removed ? (
              <span className="italic">این پیام برداشته شد</span>
            ) : (
              <>
                {m.files.length > 0 && <MessageFiles files={m.files} token={token} urls={urls} mine={m.mine} />}
                {m.body && <span className="whitespace-pre-wrap break-words">{m.body}</span>}
              </>
            )}
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] leading-4 tabular-nums opacity-75">
              <span>{time}</span>
              {m.pinned && (
                <span role="img" aria-label="سنجاق‌شده" title="سنجاق‌شده" className="inline-flex">
                  <Pin className="size-3.5" aria-hidden />
                </span>
              )}
              {m.bookmarked && (
                <span role="img" aria-label="نشانک شما" title="نشانک شما" className="inline-flex">
                  <Bookmark className="size-3.5 fill-current" aria-hidden />
                </span>
              )}
              {m.edited && !m.removed && (
                <button
                  type="button"
                  aria-label="تغییر کرده؛ دیدن متن پیشین"
                  aria-expanded={Boolean(earlier)}
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleEarlierTexts(m);
                  }}
                  className="relative cursor-pointer underline decoration-dotted underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3.5"
                >
                  تغییر کرده
                </button>
              )}
            </div>
            {earlier && (
              <ul aria-label="متن‌های پیشین" className={`mt-1.5 space-y-1 border-t pt-1.5 text-[12px] leading-5 ${m.mine ? 'border-white/30' : 'border-[var(--border-hairline)]'}`}>
                {earlier.length === 0 && <li>متن پیشین نگه داشته نشده است.</li>}
                {earlier.map((r, i) => (
                  <li key={i} className="whitespace-pre-wrap break-words">
                    <span className="tabular-nums opacity-75">{`${timeWords(r.replacedAtIso)}: `}</span>
                    <span>{r.body}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {canAct && (
            // Beside the bubble where there is a mouse, under it on a phone once the bubble is touched.
            <div
              onClickCapture={() => setActiveSeq(m.seq)}
              className={`basis-full flex-wrap items-center gap-0.5 sm:basis-auto sm:flex sm:flex-nowrap ${m.mine ? 'justify-end' : ''} ${
                shown
                  ? 'flex'
                  : 'hidden sm:pointer-events-none sm:opacity-0 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100 sm:group-hover:pointer-events-auto sm:group-hover:opacity-100'
              }`}
            >
              {canWrite && (
                <button type="button" title="پاسخ" onClick={() => startReply(m)} className={ACT}>
                  <Reply className="size-4" aria-hidden />
                  <span className="sm:sr-only">پاسخ</span>
                </button>
              )}
              {canWrite && (
                <button type="button" title="واکنش" aria-expanded={picking} onClick={() => setPickerSeq(picking ? null : m.seq)} className={ACT}>
                  <SmilePlus className="size-4" aria-hidden />
                  <span className="sm:sr-only">واکنش</span>
                </button>
              )}
              {canWrite && (
                <button type="button" title={m.pinned ? 'برداشتن سنجاق' : 'سنجاق، برای همهٔ خواننده‌ها'} onClick={() => void mark(m, 'pin', { on: !m.pinned })} className={ACT}>
                  {m.pinned ? <PinOff className="size-4" aria-hidden /> : <Pin className="size-4" aria-hidden />}
                  <span className="sm:sr-only">{m.pinned ? 'برداشتن سنجاق' : 'سنجاق'}</span>
                </button>
              )}
              <button type="button" title={m.bookmarked ? 'برداشتن نشانک' : 'نشانک، فقط برای خودتان'} onClick={() => void mark(m, 'bookmark', { on: !m.bookmarked })} className={ACT}>
                {m.bookmarked ? <BookmarkMinus className="size-4" aria-hidden /> : <Bookmark className="size-4" aria-hidden />}
                <span className="sm:sr-only">{m.bookmarked ? 'برداشتن نشانک' : 'نشانک'}</span>
              </button>
              {canWrite && m.mine && !recordingOpen && (
                <button type="button" title="تغییر" onClick={() => startEdit(m)} className={ACT}>
                  <Pencil className="size-4" aria-hidden />
                  <span className="sm:sr-only">تغییر</span>
                </button>
              )}
              {canWrite && (m.mine || mayMoveOthers) && (
                <button type="button" title="بردن به گفت‌وگوی دیگر" onClick={() => setMoving(m)} className={ACT}>
                  <FolderInput className="size-4" aria-hidden />
                  <span className="sm:sr-only">بردن به جای دیگر</span>
                </button>
              )}
              {canWrite && m.mine && (
                <ConfirmAction question="این پیام برداشته شود؟" confirmLabel="بله، برداشته شود" onConfirm={() => takeBack(m)} className={ACT}>
                  <Trash2 className="size-4" aria-hidden />
                  <span className="sm:sr-only">برداشتن پیام</span>
                </ConfirmAction>
              )}
            </div>
          )}
          {picking && (
            <ReactionPicker
              mine={m.mine}
              own={myReactions}
              onClose={() => setPickerSeq(null)}
              onPick={(emoji) => {
                setPickerSeq(null);
                void mark(m, 'reaction', { emoji, on: !myReactions.includes(emoji) });
              }}
            />
          )}
        </div>
        <ReactionChips reactions={m.reactions} mine={m.mine} onToggle={canWrite ? (r) => void mark(m, 'reaction', { emoji: r.emoji, on: !r.mine }) : undefined} />
        {!m.mine && !m.removed && m.mentionUserIds.includes(myUserId) && (
          <span className="mt-0.5 rounded-full bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[12px] font-medium text-[var(--brand-primary)]">از شما نام برده شد</span>
        )}
      </div>
    );
  };

  /** The line left where a message was. It keeps the message's number, so an answer or a bookmark from before still leads here. */
  const movedLine = (m: ConversationMessage, event: ConversationEvent) => {
    const onward = wayTo(event.movedTo);
    return (
      <div
        data-seq={m.seq}
        tabIndex={-1}
        className="flex flex-wrap items-baseline justify-center gap-x-2 px-4 pt-2 text-center text-[12px] leading-5 text-[var(--text-secondary)] outline-none"
      >
        <span className={shownSeq === m.seq ? `rounded-full px-2 ${RING}` : ''}>{eventWords(event)}</span>
        {onward && (
          <button type="button" onClick={onward} className={`${WAY} text-[var(--brand-primary)]`}>
            رفتن به پیام
          </button>
        )}
      </div>
    );
  };

  const answered = replyTo !== null ? replyPreview(messages, replyTo) : null;
  const left = MESSAGE_MAX_CHARS - text.length;
  const nothingToSend = editing ? !text.trim() : (!text.trim() && out.readyIds.length === 0) || out.sending || out.blocked;
  // A recording sent by its own button goes as soon as it has arrived; one that did not arrive waits for the person.
  useEffect(() => {
    if (!sendWhenReady) return;
    if (out.blocked || out.items.length === 0) return setSendWhenReady(false);
    if (out.sending || busy) return;
    setSendWhenReady(false);
    void send();
  }, [sendWhenReady, out.blocked, out.sending, out.items.length, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-2">
      {problem?.again && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-3 text-[13px] text-[var(--status-danger)]">
          <span>{problem.text}</span>
          <button
            type="button"
            onClick={() => void load(problem.newest === true || messages.length === 0)}
            className="min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-4 text-[13px] font-medium text-[var(--text-primary)]"
          >
            تلاش دوباره
          </button>
        </div>
      )}

      <PinnedBar
        pins={pins}
        open={pinsOpen}
        onOpen={setPinsOpen}
        myUserId={myUserId}
        mayUnpin={mayPost}
        onGoTo={(m) => goToSeq(m.seq)}
        onUnpin={(m) => void mark(m, 'pin', { on: false })}
      />

      <div
        ref={logRef}
        role="log"
        aria-label={words.log}
        aria-busy={loading}
        tabIndex={0}
        onScroll={() => {
          if ((below > 0 || lastSeq.current > readSeq.current) && stuckToEnd(logRef.current)) atEnd();
        }}
        className={`relative overflow-y-auto overscroll-contain rounded-2xl px-1 pb-1 outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] ${logClassName}`}
      >
        {loading && <p className="p-8 text-center text-[13px] text-[var(--text-secondary)]">گفت‌وگو می‌آید…</p>}
        {!loading && messages.length === 0 && !problem?.again && (
          <div className="space-y-1 p-8 text-center text-[14px] text-[var(--text-secondary)]">
            <p>{words.empty}</p>
            {mayPost && <p className="text-[13px]">اولین پیام را شما بنویسید.</p>}
          </div>
        )}
        {hasEarlier && (
          <div className="flex justify-center pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => void loadEarlier()}
              className="min-h-11 cursor-pointer rounded-full px-4 text-[13px] font-medium text-[var(--brand-primary)] disabled:opacity-50"
            >
              پیام‌های پیش‌تر
            </button>
          </div>
        )}
        {rows.map(({ message: m, day, showAuthor }) => (
          <div key={m.seq}>
            {day && (
              <div className="flex justify-center pt-3">
                <span className="rounded-full bg-[var(--bg-surface-muted)] px-3 py-0.5 text-[12px] text-[var(--text-secondary)] tabular-nums">{day}</span>
              </div>
            )}
            {newFrom === m.seq && (
              <div ref={newMarkRef} className="flex items-center gap-2 pt-3 text-[12px] font-medium text-[var(--brand-primary)]">
                <span className="h-px flex-1 bg-[var(--brand-primary)] opacity-40" aria-hidden />
                <span>پیام‌های تازه</span>
                <span className="h-px flex-1 bg-[var(--brand-primary)] opacity-40" aria-hidden />
              </div>
            )}
            {m.kind !== 'event' ? (
              bubble(m, showAuthor)
            ) : m.event?.type === 'moved' ? (
              movedLine(m, m.event)
            ) : (
              <p className="px-4 pt-2 text-center text-[12px] leading-5 text-[var(--text-secondary)]">{m.event ? eventWords(m.event) : ''}</p>
            )}
          </div>
        ))}
        {olderPart && (
          <div className="flex justify-center pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => void loadLater()}
              className="min-h-11 cursor-pointer rounded-full px-4 text-[13px] font-medium text-[var(--brand-primary)] disabled:opacity-50"
            >
              پیام‌های بعدی
            </button>
          </div>
        )}
        {(below > 0 || olderPart) && (
          <div className="pointer-events-none sticky bottom-2 z-10 flex justify-center pt-2">
            <button
              type="button"
              onClick={goToEnd}
              className="pointer-events-auto inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--brand-primary)] px-4 text-[13px] font-semibold text-white shadow-[0_6px_20px_rgba(0,0,0,0.22)]"
            >
              <ArrowDown className="h-4 w-4" aria-hidden />
              {below > 0 ? `${formatNumberFa(below)} پیام تازه` : 'رفتن به تازه‌ترین پیام‌ها'}
            </button>
          </div>
        )}
      </div>

      {problem && !problem.again && (
        <div role="alert" className="rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-2.5 text-[13px] leading-6 text-[var(--status-danger)]">
          {problem.text}
        </div>
      )}

      {!loading && !mayPost && !problem?.again && (
        <p className="rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-2.5 text-[13px] leading-6 text-[var(--text-secondary)]">{readOnlyWhy ?? 'این گفت‌وگو را فقط می‌خوانید.'}</p>
      )}

      {mayPost && (
        // The margin keeps it clear of the bar that floats over the foot of the page.
        <div ref={composerRef} className="scroll-mb-28 space-y-1.5">
          {editing && (
            <div role="status" aria-label="تغییر پیام" className={LINE}>
              <Pencil className="size-3.5 shrink-0 text-[var(--brand-primary)]" aria-hidden />
              <span className="min-w-0 flex-1 truncate">پیام خودتان را تغییر می‌دهید</span>
              <button type="button" aria-label="انصراف از تغییر" onClick={endEdit} className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full sm:size-8">
                <X className="size-4" aria-hidden />
              </button>
            </div>
          )}
          {answered && !editing && (
            <div role="status" aria-label="پاسخ به پیام" className={LINE}>
              <Reply className="size-3.5 shrink-0 text-[var(--brand-primary)]" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{answered.authorName ? `پاسخ به ${answered.authorName}: ${answered.body}` : `پاسخ به ${answered.body}`}</span>
              <button type="button" aria-label="انصراف از پاسخ" onClick={() => setReplyTo(null)} className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full sm:size-8">
                <X className="size-4" aria-hidden />
              </button>
            </div>
          )}
          {namesOpen && !editing && (
            <div role="listbox" aria-label={words.names} className="flex flex-wrap gap-1.5 rounded-2xl bg-[var(--bg-surface-muted)] p-2">
              {others.map((p) => (
                <button
                  key={p.userId}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => pickName(p)}
                  className="min-h-11 cursor-pointer rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium sm:min-h-9"
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}
          {!editing && out.refusals.length > 0 && (
            <div role="alert" className="rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-2 text-[13px] leading-6 text-[var(--status-danger)]">
              {out.refusals.map((line) => (
                <div key={line} dir="auto">{line}</div>
              ))}
            </div>
          )}
          {!editing && voiceNote && (
            <div role={voiceNote.bad ? 'alert' : 'status'} className={`rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-2 text-[13px] leading-6 ${voiceNote.bad ? 'text-[var(--status-danger)]' : 'text-[var(--text-secondary)]'}`}>
              {voiceNote.text}
            </div>
          )}
          {!editing && <OutgoingFiles items={out.items} onRemove={out.remove} onRetry={out.retry} />}
          {recordingOpen ? (
            <div ref={recordingRef} tabIndex={-1} role="group" aria-label="ضبط پیام صوتی" className="flex items-center gap-2 rounded-[26px] border border-[var(--status-danger)] bg-[var(--bg-surface)] p-1">
              <button type="button" aria-label="لغو ضبط" title="لغو ضبط" onClick={voice.cancel} className={`${ROUND} text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]`}>
                <Trash2 className="size-5" aria-hidden />
              </button>
              <span className="size-2.5 shrink-0 animate-pulse rounded-full bg-[var(--status-danger)]" aria-hidden />
              <span role="timer" aria-live="off" className="text-[15px] font-medium tabular-nums">{durationWords(Math.floor(voice.elapsedMs / 1000) * 1000)}</span>
              <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--text-secondary)]">{voice.state === 'asking' ? 'مرورگر اجازهٔ میکروفون می‌خواهد' : 'در حال ضبط'}</span>
              <button
                type="button"
                aria-label="فرستادن پیام صوتی"
                title="فرستادن پیام صوتی"
                disabled={voice.state !== 'recording'}
                onClick={voice.finish}
                className={`${ROUND} bg-[var(--brand-primary)] text-white`}
              >
                <ArrowUp className="size-5" aria-hidden />
              </button>
            </div>
          ) : (
          <div
            onDragOver={(e) => {
              if (!editing && e.dataTransfer?.types?.includes('Files')) e.preventDefault();
            }}
            onDrop={(e) => {
              const dropped = Array.from(e.dataTransfer?.files ?? []);
              if (editing || dropped.length === 0) return;
              e.preventDefault();
              out.add(dropped);
            }}
            className="flex items-end gap-1.5 rounded-[26px] border border-[var(--border-control)] bg-[var(--bg-surface)] p-1 focus-within:border-[var(--brand-primary)]"
          >
            {!editing && (
              <>
                <button type="button" aria-label="پیوست فایل" title="پیوست فایل" onClick={() => pickRef.current?.click()} className={`${ROUND} text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]`}>
                  <Paperclip className="size-5" aria-hidden />
                </button>
                <input
                  ref={pickRef}
                  type="file"
                  multiple
                  accept={FILE_ACCEPT}
                  aria-label="انتخاب فایل"
                  tabIndex={-1}
                  className="hidden"
                  onChange={(e) => {
                    out.add(Array.from(e.target.files ?? []));
                    // The same file can be picked again after it was taken off.
                    e.target.value = '';
                  }}
                />
                {mayRecord && (
                  <button
                    ref={micRef}
                    type="button"
                    aria-label="ضبط پیام صوتی"
                    title="ضبط پیام صوتی"
                    onClick={() => {
                      setVoiceNote(null);
                      void voice.start();
                    }}
                    className={`${ROUND} text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]`}
                  >
                    <Mic className="size-5" aria-hidden />
                  </button>
                )}
              </>
            )}
            {!editing && others.length > 0 && (
              <button
                type="button"
                aria-label="نام بردن از همکار"
                aria-expanded={namesOpen}
                onClick={() => setNamesOpen(!namesOpen)}
                className={`${ROUND} text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]`}
              >
                <AtSign className="size-5" aria-hidden />
              </button>
            )}
            <textarea
              ref={boxRef}
              rows={1}
              dir="auto"
              aria-label="پیام شما"
              placeholder="پیام…"
              maxLength={MESSAGE_MAX_CHARS}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (!editing && others.length > 0 && asksForName(e.target.value)) setNamesOpen(true);
              }}
              onKeyDown={onKey}
              onPaste={(e) => {
                // A picture copied from somewhere else goes with the message as a file.
                const pasted = Array.from(e.clipboardData?.files ?? []);
                if (editing || pasted.length === 0) return;
                e.preventDefault();
                out.add(pasted);
              }}
              className="min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-2.5 text-[14px] leading-6 outline-none placeholder:text-[var(--text-tertiary)]"
            />
            <button
              type="button"
              aria-label={editing ? 'ثبت تغییر' : 'فرستادن'}
              disabled={busy || nothingToSend}
              onClick={() => void send()}
              className={`${ROUND} bg-[var(--brand-primary)] text-white`}
            >
              {editing ? <Check className="size-5" aria-hidden /> : <ArrowUp className="size-5" aria-hidden />}
            </button>
          </div>
          )}
          {left <= 200 && <p className="px-3 text-[12px] text-[var(--text-secondary)] tabular-nums">{`${formatNumberFa(left)} نویسهٔ دیگر جا دارد`}</p>}
        </div>
      )}
      <MoveMessageSheet message={moving} token={token} onClose={() => setMoving(null)} onMoved={(from) => void afterMove(from)} />
    </div>
  );
}

/** True when the reader is at the newest message, or nothing scrolls yet. */
function stuckToEnd(log: HTMLDivElement | null): boolean {
  return !log || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
}
