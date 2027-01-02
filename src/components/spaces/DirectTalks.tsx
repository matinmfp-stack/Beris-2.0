import { useEffect, useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { roleLabelFa } from '../../engine/auditText.ts';
import { createPersianMatcher, formatNumberFa } from '../../engine/persian.ts';
import { newDirectProblem, type DirectRow } from '../../lib/directTalk.ts';
import type { SpaceColleague } from '../../types/spaces.ts';
import { GlassSheet } from '../os/GlassPrimitives.tsx';

const QUIET_BUTTON = 'min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-4 text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-50';
const MAIN_BUTTON = 'min-h-11 cursor-pointer rounded-full bg-[var(--brand-primary)] px-5 text-[13px] font-semibold text-white disabled:opacity-50';
/** With more colleagues than this, the sheet has a box to find one by name. */
const SEARCH_FROM = 8;

/**
 * What a person writes with one or a few colleagues, outside any group: the list under the groups and the
 * button that starts one. Only its own people ever get it from the server; this shows what came.
 */
export function DirectTalkList({
  rows,
  chosenId,
  mayStart,
  onPick,
  onStart,
}: {
  rows: readonly DirectRow[];
  /** The one that is open beside the list. */
  chosenId: string | null;
  /** There is somebody to start a conversation with. */
  mayStart: boolean;
  onPick: (row: DirectRow) => void;
  onStart: () => void;
}) {
  return (
    <section aria-label="گفت‌وگو با همکاران" className="soft-card space-y-1 p-2">
      <div className="flex items-center justify-between gap-3 px-3 pt-1">
        <h3 className="text-[13px] font-semibold text-[var(--text-secondary)]">گفت‌وگو با همکاران</h3>
        {mayStart && (
          <button type="button" onClick={onStart} className={`${QUIET_BUTTON} inline-flex items-center gap-1.5`}>
            <Plus className="size-4" aria-hidden />
            <span>گفت‌وگو با همکار</span>
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="px-3 py-4 text-[13px] leading-6 text-[var(--text-secondary)]">هنوز با همکاری گفت‌وگو نکرده‌اید.</p>
      ) : (
        <ul aria-label="گفت‌وگوهای من با همکاران" className="space-y-0.5">
          {rows.map((row) => {
            const isChosen = chosenId === row.id;
            const count = row.unread > 0 ? formatNumberFa(row.unread) : null;
            return (
              <li
                key={row.id}
                aria-current={isChosen ? 'true' : undefined}
                onClick={() => onPick(row)}
                className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors ${
                  isChosen ? 'bg-[var(--brand-primary-soft)]' : 'hover:bg-[var(--bg-surface-muted)]'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onPick(row);
                    }}
                    className="block max-w-full cursor-pointer truncate text-start text-[14px] font-semibold"
                  >
                    {row.title}
                  </button>
                  <div className="truncate text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">{row.about}</div>
                </div>
                {count && (
                  <span
                    role="img"
                    aria-label={row.mentions > 0 ? `${count} پیام تازه، از شما نام برده‌اند` : `${count} پیام تازه`}
                    className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--brand-primary)] px-1.5 text-[12px] font-semibold leading-none text-white tabular-nums"
                  >
                    {`${row.mentions > 0 ? '@ ' : ''}${row.unread > 99 ? `${formatNumberFa(99)}+` : count}`}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Who to talk with: one colleague or a few. The server gives back the conversation these people already have, if any. */
export function NewDirectSheet({
  open,
  colleagues,
  onClose,
  onStart,
}: {
  open: boolean;
  /** Everybody the person can talk with: working colleagues, without the person themselves. */
  colleagues: readonly SpaceColleague[];
  onClose: () => void;
  /** Asks the server for the conversation; a refusal is thrown and said here. */
  onStart: (userIds: string[]) => Promise<void>;
}) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Every opening starts clean: a choice left from last time would start a conversation nobody meant.
  useEffect(() => {
    if (!open) return;
    setChosen([]);
    setTyped('');
    setProblem(null);
  }, [open]);

  const shown = useMemo(() => {
    const word = typed.trim();
    if (!word) return colleagues;
    const matches = createPersianMatcher(word);
    return colleagues.filter((c) => matches(c.name));
  }, [colleagues, typed]);

  const start = async () => {
    if (busy) return;
    const reason = newDirectProblem(chosen);
    if (reason) return setProblem(reason);
    setBusy(true);
    setProblem(null);
    try {
      await onStart(chosen);
    } catch (err) {
      setProblem(err instanceof Error && err.message ? err.message : 'انجام نشد. دوباره تلاش کنید.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <GlassSheet
      open={open}
      title="گفت‌وگو با همکار"
      subtitle="فقط خودِ شما و کسانی که انتخاب می‌کنید این گفت‌وگو را می‌بینید."
      onClose={onClose}
      footer={
        <button type="button" disabled={busy || chosen.length === 0} onClick={() => void start()} className={`${MAIN_BUTTON} w-full`}>
          شروع گفت‌وگو
        </button>
      }
    >
      <div className="space-y-3 text-[13px]">
        {colleagues.length > SEARCH_FROM && (
          <label className="relative block">
            <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-tertiary)]" aria-hidden />
            <input
              type="search"
              aria-label="جست‌وجوی همکار"
              placeholder="نام همکار"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="min-h-11 w-full rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] ps-10 pe-4 text-[14px] outline-none focus:border-[var(--brand-primary)]"
            />
          </label>
        )}
        <div role="group" aria-label="با چه کسی؟" className="space-y-1.5">
          <div className="text-[var(--text-secondary)]">با چه کسی؟ یک یا چند همکار را انتخاب کنید.</div>
          <div className="max-h-[46dvh] space-y-0.5 overflow-y-auto rounded-2xl border border-[var(--border-hairline)] p-1">
            {shown.length === 0 && <p className="p-4 text-center text-[var(--text-secondary)]">همکاری با این نام پیدا نشد.</p>}
            {shown.map((c) => {
              const picked = chosen.includes(c.userId);
              return (
                <label key={c.userId} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2.5 hover:bg-[var(--bg-surface-muted)]">
                  <input
                    type="checkbox"
                    aria-label={`${c.name}، ${roleLabelFa(c.role)}`}
                    checked={picked}
                    onChange={() => {
                      setProblem(null);
                      setChosen(picked ? chosen.filter((id) => id !== c.userId) : [...chosen, c.userId]);
                    }}
                    className="size-4 accent-[var(--brand-primary)]"
                  />
                  <span className="min-w-0 flex-1 truncate text-[14px]">{c.name}</span>
                  <span className="shrink-0 text-[12px] text-[var(--text-secondary)]">{roleLabelFa(c.role)}</span>
                </label>
              );
            })}
          </div>
        </div>
        {problem && <p role="alert" className="text-[13px] leading-6 text-[var(--status-danger)]">{problem}</p>}
      </div>
    </GlassSheet>
  );
}
