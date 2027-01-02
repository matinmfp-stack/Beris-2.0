import { formatNumberFa } from '../../engine/persian.ts';

/** How many messages wait for the person in one conversation, with an «@» when they were named; nothing when none wait. */
export function TalkBadge({ unread, mentions }: { unread: number; mentions: number }) {
  if (unread <= 0) return null;
  const count = formatNumberFa(unread);
  return (
    <span
      role="img"
      aria-label={mentions > 0 ? `${count} پیام تازه، از شما نام برده‌اند` : `${count} پیام تازه`}
      className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--brand-primary)] px-1.5 text-[12px] font-semibold leading-none text-white tabular-nums"
    >
      {`${mentions > 0 ? '@ ' : ''}${unread > 99 ? `${formatNumberFa(99)}+` : count}`}
    </span>
  );
}

/** One conversation as a list shows it: its name, a line about it, and what is new. */
export interface TalkRowView {
  id: string;
  title: string;
  about: string;
  unread: number;
  mentions: number;
}

/** Conversations one under the other; the one open beside the list is marked. */
export function TalkRows<Row extends TalkRowView>({
  label,
  rows,
  chosenId,
  onPick,
}: {
  label?: string;
  rows: readonly Row[];
  chosenId: string | null;
  onPick: (row: Row) => void;
}) {
  return (
    <ul aria-label={label} className="space-y-0.5">
      {rows.map((row) => {
        const isChosen = chosenId === row.id;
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
            <TalkBadge unread={row.unread} mentions={row.mentions} />
          </li>
        );
      })}
    </ul>
  );
}
