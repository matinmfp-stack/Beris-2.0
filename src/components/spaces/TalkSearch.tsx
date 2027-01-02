import { useEffect, useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { fetchApiJson } from '../../lib/apiClient.ts';
import { bookmarkPlace } from '../../lib/bookmarkView.ts';
import { dayWords, messageLine, timeWords } from '../../lib/conversationView.ts';
import { foundIn, searchKey, type FoundPiece } from '../../lib/messageSearch.ts';
import { SEARCH_MIN, type MessageSearchPage, type PlacedMessage } from '../../types/conversations.ts';
import { GlassSheet } from '../os/GlassPrimitives.tsx';

const QUIET_BUTTON = 'min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-4 text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-50';
const NOTE = 'text-[13px] leading-6 text-[var(--text-secondary)]';
const MARK = 'rounded bg-[var(--brand-primary)]/20 px-0.5 font-semibold text-[var(--text-primary)]';
/** How long the typing has to rest before the server is asked. */
const REST_MS = 300;
/** How much of a message with no marked piece is shown. */
const PLAIN_MAX = 160;
const said = (err: unknown): string => (err instanceof Error && err.message ? err.message : 'انجام نشد. دوباره تلاش کنید.');
const enough = (text: string): boolean => Array.from(searchKey(text)).length >= SEARCH_MIN;

const Piece = ({ piece }: { piece: FoundPiece }) => (
  <>
    {piece.before}
    <mark className={MARK}>{piece.match}</mark>
    {piece.after}
  </>
);

/** One found message: its words with the found piece marked, or the file whose name was found. */
function FoundText({ hit, words }: { hit: PlacedMessage; words: string }) {
  const m = hit.message;
  const inBody = foundIn(m.body, words);
  const inFile = inBody ? null : (m.files.map((f) => foundIn(f.name, words, { before: 60, after: 60 })).find((piece) => piece !== null) ?? null);
  const plain = m.body.trim().replace(/\s+/g, ' ');
  return (
    <>
      {(inBody || plain || !inFile) && (
        <div className="break-words text-[14px] leading-6">
          {inBody ? <Piece piece={inBody} /> : plain ? (plain.length > PLAIN_MAX ? `${plain.slice(0, PLAIN_MAX)}…` : plain) : messageLine(m)}
        </div>
      )}
      {inFile && (
        <div className="break-words text-[13px] leading-6 text-[var(--text-secondary)]">
          {'فایل: '}
          <Piece piece={inFile} />
        </div>
      )}
    </>
  );
}

/**
 * Searching what was said, in the conversations the reader reads. The server decides what may be
 * found and answers only for the asker; this asks it once the typing rests, shows the answer to the
 * words that stand in the box, and marks the found piece.
 */
export function TalkSearchSheet({
  open,
  onClose,
  token,
  myUserId,
  groupName,
  here,
  onOpenTalk,
}: {
  open: boolean;
  onClose: () => void;
  token: string;
  myUserId: string;
  /** The name of a group the page knows; nothing for one it does not. */
  groupName: (spaceId: string | null) => string | null;
  /** The conversation that is open behind the search, if the search can be narrowed to it. */
  here: { id: string; title: string } | null;
  /** Open the conversation a found message was said in, on that message. */
  onOpenTalk: (hit: PlacedMessage) => void;
}) {
  const [text, setText] = useState('');
  const [onlyHere, setOnlyHere] = useState(false);
  const [page, setPage] = useState<MessageSearchPage | null>(null);
  /** The words the shown answer belongs to: what is marked in it. */
  const [answered, setAnswered] = useState('');
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState<{ text: string; again: boolean } | null>(null);
  const [asked, setAsked] = useState(0);
  const [moreBusy, setMoreBusy] = useState(false);
  const boxRef = useRef<HTMLInputElement | null>(null);
  const whereName = useId();
  const inId = onlyHere && here ? here.id : null;
  const address = (words: string, before?: string) =>
    `/api/conversations/search?q=${encodeURIComponent(words)}${inId ? `&in=${encodeURIComponent(inId)}` : ''}${before ? `&before=${encodeURIComponent(before)}` : ''}`;

  useEffect(() => {
    if (open) boxRef.current?.focus();
  }, [open]);

  // The conversation behind the search is gone: look everywhere again.
  useEffect(() => {
    if (!here) setOnlyHere(false);
  }, [here]);

  useEffect(() => {
    if (!open) return;
    setPage(null);
    setProblem(null);
    if (!enough(text)) {
      setLooking(false);
      return;
    }
    setLooking(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchApiJson<MessageSearchPage>({ url: address(text), token, signal: controller.signal })
        .then((got) => {
          if (controller.signal.aborted) return;
          setPage({ hits: got.hits ?? [], next: got.next ?? null });
          setAnswered(text);
          setLooking(false);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setProblem({ text: said(err), again: true });
          setLooking(false);
        });
    }, REST_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, text, inId, token, asked]); // eslint-disable-line react-hooks/exhaustive-deps

  const more = async () => {
    if (!page?.next || moreBusy) return;
    setMoreBusy(true);
    try {
      const got = await fetchApiJson<MessageSearchPage>({ url: address(answered, page.next), token });
      setPage((now) => (now ? { hits: [...now.hits, ...(got.hits ?? [])], next: got.next ?? null } : now));
      setProblem(null);
    } catch (err) {
      setProblem({ text: said(err), again: false });
    } finally {
      setMoreBusy(false);
    }
  };

  return (
    <GlassSheet open={open} title="جست‌وجو در گفت‌وگوها" subtitle="فقط در گفت‌وگوهایی می‌گردد که خودتان می‌خوانید." onClose={onClose}>
      <div className="space-y-3">
        <form role="search" onSubmit={(e) => e.preventDefault()} className="space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" aria-hidden />
            <input
              ref={boxRef}
              type="search"
              aria-label="واژه‌ای که دنبالش هستید"
              placeholder="مثلاً: چک برگشتی"
              value={text}
              onChange={(e) => setText(e.target.value)}
              enterKeyHint="search"
              autoComplete="off"
              className="min-h-11 w-full rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] ps-10 pe-4 text-[14px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
            />
          </div>
          {here && (
            <div role="radiogroup" aria-label="کجا بگردد" className="flex flex-wrap gap-2">
              {[
                { only: false, label: 'همهٔ گفت‌وگوها' },
                { only: true, label: `فقط «${here.title}»` },
              ].map((choice) => (
                <label
                  key={String(choice.only)}
                  className={`inline-flex min-h-11 max-w-full cursor-pointer items-center rounded-full border px-4 text-[13px] font-medium ${
                    onlyHere === choice.only ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)]/10 text-[var(--text-primary)]' : 'border-[var(--border-control)] text-[var(--text-secondary)]'
                  } has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--brand-primary)]`}
                >
                  <input type="radio" name={whereName} checked={onlyHere === choice.only} onChange={() => setOnlyHere(choice.only)} className="sr-only" />
                  <span className="truncate">{choice.label}</span>
                </label>
              ))}
            </div>
          )}
        </form>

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
        {!enough(text) && <p className={NOTE}>دست‌کم دو حرف بنویسید. متن پیام‌ها و نام فایل‌ها گشته می‌شود.</p>}
        {looking && <p className={NOTE}>در حال جست‌وجو…</p>}
        {page !== null && page.hits.length === 0 && (
          <div className="space-y-1">
            <p className="text-[14px] font-semibold">چیزی پیدا نشد.</p>
            <p className={NOTE}>واژهٔ دیگری یا کوتاه‌تری بنویسید.</p>
          </div>
        )}
        {page !== null && page.hits.length > 0 && (
          <>
            <ul aria-label="پیام‌های پیداشده" className="space-y-2">
              {page.hits.map((hit) => {
                const m = hit.message;
                const place = bookmarkPlace(hit, myUserId, groupName(hit.spaceId));
                return (
                  <li key={m.id} className="space-y-1 rounded-2xl bg-[var(--bg-surface-muted)] px-3.5 py-3">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 truncate text-[14px] font-semibold">{place.title}</span>
                      {place.about && <span className="shrink-0 rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[12px] text-[var(--text-secondary)]">{place.about}</span>}
                    </div>
                    <div className="text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">
                      {`${m.mine ? 'شما' : m.authorName || 'یک همکار'}، ${dayWords(m.createdAtIso)}، ساعت ${timeWords(m.createdAtIso)}`}
                    </div>
                    <FoundText hit={hit} words={answered} />
                    <div className="pt-1.5">
                      <button type="button" onClick={() => onOpenTalk(hit)} className={QUIET_BUTTON}>
                        رفتن به پیام
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
            {page.next && (
              <button type="button" disabled={moreBusy} onClick={() => void more()} className={`${QUIET_BUTTON} w-full`}>
                نتیجه‌های بیشتر
              </button>
            )}
          </>
        )}
      </div>
    </GlassSheet>
  );
}
