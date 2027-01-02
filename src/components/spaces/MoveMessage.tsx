import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { persianMatch } from '../../engine/persian.ts';
import { fetchApiJson, mutateApiJson } from '../../lib/apiClient.ts';
import { messageLine, placeAbout } from '../../lib/conversationView.ts';
import type { ConversationMessage, TalkPlace } from '../../types/conversations.ts';
import { GlassSheet } from '../os/GlassPrimitives.tsx';

const QUIET_BUTTON = 'min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-4 text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-50';
const MAIN_BUTTON = 'min-h-11 cursor-pointer rounded-full bg-[var(--brand-primary)] px-5 text-[13px] font-semibold text-white disabled:cursor-default disabled:opacity-50';
const NOTE = 'text-[13px] leading-6 text-[var(--text-secondary)]';
const said = (err: unknown): string => (err instanceof Error && err.message ? err.message : 'انجام نشد. دوباره تلاش کنید.');

/** From this many places on, a box narrows the list by name. */
const MANY = 7;

/**
 * Taking one message to the conversation it belongs in. Where it may go is the server's answer for
 * this message and this person, asked each time the sheet opens; nothing is moved until a place is
 * picked and the move is pressed. The server decides again when it is.
 */
export function MoveMessageSheet({
  message,
  token,
  onClose,
  onMoved,
}: {
  /** The message to move; nothing while the sheet is shut. */
  message: ConversationMessage | null;
  token: string;
  onClose: () => void;
  /** The message is in its new place. */
  onMoved: (from: ConversationMessage) => void;
}) {
  return (
    <GlassSheet open={message !== null} title="بردن پیام به گفت‌وگوی دیگر" onClose={onClose}>
      {/* A part of its own for each message: nothing of the last one, not its places nor what was picked, is shown for this one. */}
      {message && <MovePlaces key={message.id} message={message} token={token} onMoved={onMoved} />}
    </GlassSheet>
  );
}

function MovePlaces({ message, token, onMoved }: { message: ConversationMessage; token: string; onMoved: (from: ConversationMessage) => void }) {
  const [places, setPlaces] = useState<TalkPlace[] | null>(null);
  const [problem, setProblem] = useState<{ text: string; again: boolean } | null>(null);
  const [asked, setAsked] = useState(0);
  const [picked, setPicked] = useState<TalkPlace | null>(null);
  const [named, setNamed] = useState('');
  const [busy, setBusy] = useState(false);
  const messageId = message.id;

  useEffect(() => {
    const controller = new AbortController();
    setPlaces(null);
    setProblem(null);
    fetchApiJson<{ places: TalkPlace[] }>({ url: `/api/conversations/messages/${messageId}/move-places`, token, signal: controller.signal })
      .then((got) => {
        if (!controller.signal.aborted) setPlaces(got.places ?? []);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setProblem({ text: said(err), again: true });
      });
    return () => controller.abort();
  }, [messageId, token, asked]);

  const shown = useMemo(() => (places ?? []).filter((p) => !named.trim() || persianMatch(p.name, named.trim())), [places, named]);

  const move = async () => {
    if (!picked) return;
    setBusy(true);
    setProblem(null);
    try {
      await mutateApiJson<{ message: ConversationMessage }>({
        url: `/api/conversations/messages/${message.id}/move`,
        method: 'POST',
        token,
        body: { toConversationId: picked.conversationId },
      });
      onMoved(message);
    } catch (err) {
      setProblem({ text: said(err), again: false });
    } finally {
      setBusy(false);
    }
  };

  const nowhere = message.mine
    ? 'گفت‌وگوی دیگری ندارید که در آن بنویسید.'
    : 'گفت‌وگویی نیست که هم شما در آن بنویسید و هم نویسندهٔ پیام آن را بخواند.';

  return (
    <div className="space-y-3">
      <div className="space-y-0.5 rounded-2xl bg-[var(--bg-surface-muted)] px-3.5 py-3">
        <div className="text-[12px] leading-5 text-[var(--text-secondary)]">{message.mine ? 'پیام شما' : `پیام ${message.authorName || 'یک همکار'}`}</div>
        <div className="line-clamp-3 whitespace-pre-wrap break-words text-[14px] leading-6">{message.body.trim() || messageLine(message)}</div>
      </div>
      <p className={NOTE}>
        خود پیام به آن‌جا می‌رود و این‌جا یک سطر می‌ماند که می‌گوید برده شد. واکنش‌ها و سنجاقش برداشته می‌شود.
        {!message.mine && ' فقط گفت‌وگوهایی آمده که نویسندهٔ پیام هم می‌خواند.'}
      </p>
      {places === null && !problem && (
        <p role="status" className={NOTE}>
          کمی صبر کنید…
        </p>
      )}
      {places !== null && places.length === 0 && <p className="text-[14px] font-semibold">{nowhere}</p>}
      {places !== null && places.length >= MANY && (
        <div className="relative">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" aria-hidden />
          <input
            type="search"
            aria-label="نام گفت‌وگو"
            placeholder="نام گروه، همکار یا مشتری"
            value={named}
            onChange={(e) => setNamed(e.target.value)}
            autoComplete="off"
            className="min-h-11 w-full rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] ps-10 pe-4 text-[14px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
          />
        </div>
      )}
      {places !== null && places.length > 0 && shown.length === 0 && <p className={NOTE}>گفت‌وگویی با این نام پیدا نشد.</p>}
      {shown.length > 0 && (
        <div role="radiogroup" aria-label="گفت‌وگوی مقصد" className="space-y-0.5">
          {shown.map((place) => {
            const isPicked = picked?.conversationId === place.conversationId;
            const about = placeAbout(place);
            const title = place.name || about;
            return (
              <button
                key={place.conversationId}
                type="button"
                role="radio"
                aria-checked={isPicked}
                aria-label={`${title}، ${about}`}
                disabled={busy}
                onClick={() => {
                  setPicked(place);
                  setProblem(null);
                }}
                className={`flex min-h-14 w-full cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5 text-start transition-colors ${
                  isPicked ? 'bg-[var(--brand-primary-soft)]' : 'hover:bg-[var(--bg-surface-muted)]'
                }`}
              >
                <span
                  aria-hidden
                  className={`flex size-5 shrink-0 items-center justify-center rounded-full border-2 ${isPicked ? 'border-[var(--brand-primary)]' : 'border-[var(--border-control)]'}`}
                >
                  {isPicked && <span className="size-2.5 rounded-full bg-[var(--brand-primary)]" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold">{title}</span>
                  <span className="block truncate text-[12px] leading-5 text-[var(--text-secondary)]">{about}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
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
      {places !== null && places.length > 0 && (
        <div className="flex justify-end pt-1">
          <button type="button" disabled={!picked || busy} onClick={() => void move()} className={MAIN_BUTTON}>
            {busy ? 'در حال بردن…' : picked ? `بردن به «${picked.name || placeAbout(picked)}»` : 'بردن پیام'}
          </button>
        </div>
      )}
    </div>
  );
}
