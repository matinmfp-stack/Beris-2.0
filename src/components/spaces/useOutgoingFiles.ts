import { useCallback, useEffect, useRef, useState } from 'react';
import { createIdempotencyKey } from '../../lib/apiClient.ts';
import { discardUpload, uploadFile, UploadError } from '../../lib/fileUpload.ts';
import { refusedBeforeSending } from '../../lib/messageFiles.ts';
import { MESSAGE_MAX_FILES, type MessageFile } from '../../types/conversations.ts';
import { toPersianDigits } from '../../engine/persian.ts';

/** One file picked for the message being written. */
export interface OutgoingFile {
  /** Made once for this file on this device; the server knows the file by it when sending starts again. */
  key: string;
  /** What the row calls it: the file's own name, or «پیام صوتی» for a recording made here. */
  name: string;
  size: number;
  /** A recording made here, and how long it is. */
  voice: boolean;
  durationMs: number | null;
  /** A picture from this device, shown small while it travels. */
  previewUrl: string | null;
  state: 'sending' | 'ready' | 'failed';
  /** Bytes the server holds. */
  sent: number;
  /** Why it did not arrive, in the server's words where it said any. */
  problem: string | null;
  /** Whether trying again may work. */
  again: boolean;
  /** What the server accepted, once all of it arrived. */
  file: MessageFile | null;
}

interface Held {
  blob: File;
  controller: AbortController;
  /** Known once the server has named the file, so it can be forgotten there too. */
  serverId: string | null;
  voice: boolean;
  durationMs?: number;
}

const TOO_MANY = `با هر پیام تا ${toPersianDigits(String(MESSAGE_MAX_FILES))} فایل فرستاده می‌شود.`;

/**
 * The files of the message being written in one conversation. Each starts travelling when it is
 * picked, one after another; leaving the conversation calls them off and has the server forget them.
 */
export function useOutgoingFiles(token: string, conversationId: string) {
  const [items, setItems] = useState<OutgoingFile[]>([]);
  /** What was refused on the spot at the last pick, one line each. */
  const [refusals, setRefusals] = useState<string[]>([]);
  const held = useRef(new Map<string, Held>());
  const queue = useRef<string[]>([]);
  const running = useRef(false);
  const where = useRef({ token, conversationId });
  where.current = { token, conversationId };
  const shown = useRef<OutgoingFile[]>([]);
  shown.current = items;

  const patch = (key: string, change: Partial<OutgoingFile>) => setItems((have) => have.map((item) => (item.key === key ? { ...item, ...change } : item)));

  const pump = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (;;) {
        const key = queue.current.shift();
        if (key === undefined) break;
        const own = held.current.get(key);
        if (!own) continue;
        try {
          const file = await uploadFile({
            ...where.current,
            file: own.blob,
            name: own.blob.name,
            clientKey: key,
            ...(own.voice ? { voice: true } : {}),
            ...(own.durationMs !== undefined ? { durationMs: own.durationMs } : {}),
            signal: own.controller.signal,
            onBegun: (id) => { own.serverId = id; },
            onProgress: (sent) => patch(key, { sent }),
          });
          if (held.current.get(key) === own) patch(key, { state: 'ready', sent: own.blob.size, file, problem: null });
        } catch (err) {
          // Taken off meanwhile: nothing to show.
          if (held.current.get(key) !== own) continue;
          if (err instanceof UploadError) patch(key, { state: 'failed', problem: err.message, again: err.again });
          else patch(key, { state: 'failed', problem: 'فایل نرسید. دوباره تلاش کنید.', again: true });
        }
      }
    } finally {
      running.current = false;
    }
  }, []);

  const add = useCallback(
    (files: readonly File[], how: { voice?: boolean; durationMs?: number } = {}) => {
      const said: string[] = [];
      const fresh: OutgoingFile[] = [];
      let room = MESSAGE_MAX_FILES - held.current.size;
      for (const blob of files) {
        const no = refusedBeforeSending(blob);
        if (no) {
          said.push(`${blob.name}: ${no}`);
          continue;
        }
        if (room <= 0) {
          if (!said.includes(TOO_MANY)) said.push(TOO_MANY);
          continue;
        }
        room--;
        const key = createIdempotencyKey();
        held.current.set(key, { blob, controller: new AbortController(), serverId: null, voice: how.voice === true, durationMs: how.durationMs });
        queue.current.push(key);
        fresh.push({
          key, name: how.voice ? 'پیام صوتی' : blob.name, size: blob.size, voice: how.voice === true, durationMs: how.durationMs ?? null,
          state: 'sending', sent: 0, problem: null, again: false, file: null,
          previewUrl: blob.type.startsWith('image/') ? URL.createObjectURL(blob) : null,
        });
      }
      setRefusals(said);
      if (fresh.length > 0) {
        setItems((have) => [...have, ...fresh]);
        void pump();
      }
      return fresh.length;
    },
    [pump]
  );

  const remove = useCallback((key: string) => {
    const own = held.current.get(key);
    if (!own) return;
    held.current.delete(key);
    queue.current = queue.current.filter((k) => k !== key);
    own.controller.abort();
    if (own.serverId) void discardUpload(where.current.token, own.serverId);
    const gone = shown.current.find((item) => item.key === key);
    if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
    setItems((have) => have.filter((item) => item.key !== key));
    setRefusals([]);
  }, []);

  const retry = useCallback(
    (key: string) => {
      const own = held.current.get(key);
      if (!own) return;
      own.controller = new AbortController();
      queue.current.push(key);
      patch(key, { state: 'sending', problem: null });
      void pump();
    },
    [pump]
  );

  /** The files went with a message: they are the conversation's now, not this box's. */
  const sentWithMessage = useCallback(() => {
    held.current.clear();
    queue.current = [];
    for (const item of shown.current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    setItems([]);
    setRefusals([]);
  }, []);

  // Another conversation, another sign-in, or the page closed: what was not sent is called off and forgotten.
  useEffect(
    () => () => {
      for (const own of held.current.values()) {
        own.controller.abort();
        if (own.serverId) void discardUpload(token, own.serverId);
      }
      held.current.clear();
      queue.current = [];
      for (const item of shown.current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      setItems([]);
      setRefusals([]);
    },
    [token, conversationId]
  );

  return {
    items,
    refusals,
    add,
    remove,
    retry,
    sentWithMessage,
    /** Something is still travelling. */
    sending: items.some((item) => item.state === 'sending'),
    /** Something did not arrive and has to be tried again or taken off. */
    blocked: items.some((item) => item.state === 'failed'),
    readyIds: items.flatMap((item) => (item.state === 'ready' && item.file ? [item.file.id] : [])),
  };
}
