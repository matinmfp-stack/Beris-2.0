import { useEffect, useState } from 'react';
import { fetchApiJson, mutateApiJson } from '../../lib/apiClient.ts';
import { bookmarkPlace } from '../../lib/bookmarkView.ts';
import { dayWords, messageLine, timeWords } from '../../lib/conversationView.ts';
import type { BookmarkedMessage } from '../../types/conversations.ts';
import { GlassSheet } from '../os/GlassPrimitives.tsx';

const QUIET_BUTTON = 'min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-4 text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-50';
const NOTE = 'text-[13px] leading-6 text-[var(--text-secondary)]';
const said = (err: unknown): string => (err instanceof Error && err.message ? err.message : 'انجام نشد. دوباره تلاش کنید.');

/**
 * The messages a person kept for themselves, wherever they were said. The list is asked from the
 * server each time it is opened: it answers only for the asker, and only with conversations they
 * still read.
 */
export function MyBookmarksSheet({
  open,
  onClose,
  token,
  myUserId,
  groupName,
  onOpenTalk,
  onLetGo,
}: {
  open: boolean;
  onClose: () => void;
  token: string;
  myUserId: string;
  /** The name of a group the page knows; nothing for one it does not. */
  groupName: (spaceId: string | null) => string | null;
  /** Open the conversation a kept message was said in. */
  onOpenTalk: (kept: BookmarkedMessage) => void;
  /** A bookmark was let go: a conversation on screen may still show its sign. */
  onLetGo: () => void;
}) {
  const [list, setList] = useState<BookmarkedMessage[] | null>(null);
  const [problem, setProblem] = useState<{ text: string; again: boolean } | null>(null);
  const [asked, setAsked] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setList(null);
    setProblem(null);
    fetchApiJson<{ bookmarks: BookmarkedMessage[] }>({ url: '/api/conversations/bookmarks', token, signal: controller.signal })
      .then((got) => {
        if (!controller.signal.aborted) setList(got.bookmarks ?? []);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setProblem({ text: said(err), again: true });
      });
    return () => controller.abort();
  }, [open, token, asked]);

  const letGo = async (kept: BookmarkedMessage) => {
    setBusyId(kept.message.id);
    try {
      await mutateApiJson({ url: `/api/conversations/messages/${kept.message.id}/bookmark`, method: 'PUT', token, body: { on: false } });
      setList((now) => (now ?? []).filter((b) => b.message.id !== kept.message.id));
      setProblem(null);
      onLetGo();
    } catch (err) {
      setProblem({ text: said(err), again: false });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <GlassSheet open={open} title="نشانک‌های من" subtitle="فقط خودتان این فهرست را می‌بینید." onClose={onClose}>
      <div className="space-y-3">
        {problem && (
          <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-3 text-[13px] text-[var(--status-danger)]">
            <span role="alert">{problem.text}</span>
            {problem.again && (
              <button type="button" onClick={() => setAsked((n) => n + 1)} className={QUIET_BUTTON}>
                تلاش دوباره
              </button>
            )}
          </div>
        )}
        {list === null && !problem && <p className={NOTE}>کمی صبر کنید…</p>}
        {list !== null && list.length === 0 && (
          <div className="space-y-1">
            <p className="text-[14px] font-semibold">هنوز پیامی را نشانک نکرده‌اید.</p>
            <p className={NOTE}>دکمهٔ «نشانک» روی هر پیام، آن را فقط برای خودتان نگه می‌دارد تا بعد زود پیدایش کنید.</p>
          </div>
        )}
        {list !== null && list.length > 0 && (
          <ul aria-label="پیام‌های نشانک‌شده" className="space-y-2">
            {list.map((kept) => {
              const m = kept.message;
              const place = bookmarkPlace(kept, myUserId, groupName(kept.spaceId));
              return (
                <li key={m.id} className="space-y-1 rounded-2xl bg-[var(--bg-surface-muted)] px-3.5 py-3">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 truncate text-[14px] font-semibold">{place.title}</span>
                    {place.about && <span className="shrink-0 rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[12px] text-[var(--text-secondary)]">{place.about}</span>}
                  </div>
                  <div className="text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">
                    {`${m.mine ? 'شما' : m.authorName || 'یک همکار'}، ${dayWords(m.createdAtIso)}، ساعت ${timeWords(m.createdAtIso)}`}
                  </div>
                  <div className="whitespace-pre-wrap break-words text-[14px] leading-6">{m.body.trim() || messageLine(m)}</div>
                  <div className="flex flex-wrap gap-2 pt-1.5">
                    <button type="button" onClick={() => onOpenTalk(kept)} className={QUIET_BUTTON}>
                      باز کردن گفت‌وگو
                    </button>
                    <button type="button" disabled={busyId === m.id} onClick={() => void letGo(kept)} className={`${QUIET_BUTTON} border-transparent text-[var(--text-secondary)]`}>
                      برداشتن نشانک
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </GlassSheet>
  );
}
