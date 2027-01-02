import { ChevronDown, Pin } from 'lucide-react';
import { formatNumberFa } from '../../engine/persian.ts';
import { REACTION_NAMES, dayWords, messageLine, pinnedCountWords, reactionWords, timeWords } from '../../lib/conversationView.ts';
import { REACTIONS, type ConversationMessage, type MessageReaction, type PinnedMessage } from '../../types/conversations.ts';

// `min-h-7` keeps the chip small on a phone too, where every button is otherwise made 44px tall.
const CHIP = 'relative inline-flex h-7 min-h-7 items-center gap-1 rounded-full border px-2 text-[13px] leading-none tabular-nums';
const CHIP_MINE = 'border-[var(--brand-primary)] bg-[var(--brand-primary-soft)] text-[var(--text-primary)]';
const CHIP_OTHERS = 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]';
const SMALL_ACT =
  'inline-flex min-h-11 cursor-pointer items-center rounded-full px-2 text-[12px] font-medium text-[var(--brand-primary)] hover:bg-[var(--bg-surface-muted)] sm:min-h-8';

/**
 * What readers answered under a message. Whoever writes in the conversation presses one to join it or
 * to take their own back; somebody who only reads sees them and has nothing to press.
 */
export function ReactionChips({
  reactions,
  mine,
  onToggle,
}: {
  reactions: readonly MessageReaction[];
  /** The message is the reader's own, so the chips sit on its side. */
  mine: boolean;
  onToggle?: (reaction: MessageReaction) => void;
}) {
  if (reactions.length === 0) return null;
  return (
    <div role="group" aria-label="واکنش‌های این پیام" className={`mt-1 flex flex-wrap gap-1.5 px-1 ${mine ? 'justify-end' : ''}`}>
      {reactions.map((r) => {
        const words = reactionWords(r);
        const look = `${CHIP} ${r.mine ? CHIP_MINE : CHIP_OTHERS}`;
        const inside = (
          <>
            <span aria-hidden className="text-[15px]">{r.emoji}</span>
            <span aria-hidden>{formatNumberFa(r.count)}</span>
          </>
        );
        return onToggle ? (
          // The chip is small; the area that takes a finger is as tall as any other button.
          <button key={r.emoji} type="button" aria-label={words} aria-pressed={r.mine} title={words} onClick={() => onToggle(r)} className={`${look} cursor-pointer after:absolute after:inset-x-0 after:-inset-y-2`}>
            {inside}
          </button>
        ) : (
          <span key={r.emoji} role="img" aria-label={words} title={words} className={look}>
            {inside}
          </span>
        );
      })}
    </div>
  );
}

/** The reactions the app offers, in a row. The ones that are already the reader's are shown pressed. */
export function ReactionPicker({
  mine,
  own,
  onPick,
  onClose,
}: {
  mine: boolean;
  own: readonly string[];
  onPick: (emoji: string) => void;
  onClose: () => void;
}) {
  return (
    <div className={`flex basis-full ${mine ? 'justify-end' : ''}`}>
      <div
        role="group"
        aria-label="واکنش‌ها"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
        }}
        className="flex flex-wrap gap-0.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5 shadow-sm">
        {REACTIONS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            aria-label={REACTION_NAMES[emoji]}
            title={REACTION_NAMES[emoji]}
            aria-pressed={own.includes(emoji)}
            onClick={() => onPick(emoji)}
            className={`inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-[20px] leading-none hover:bg-[var(--bg-surface-muted)] sm:size-9 sm:text-[18px] ${
              own.includes(emoji) ? 'bg-[var(--brand-primary-soft)]' : ''
            }`}
          >
            {emoji}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The pinned messages of a conversation, above it: one line with the newest while closed, all of
 * them when opened. Every reader sees them; only somebody who writes here can take a pin off.
 */
export function PinnedBar({
  pins,
  open,
  onOpen,
  myUserId,
  mayUnpin,
  isOnScreen,
  onGoTo,
  onUnpin,
}: {
  pins: readonly PinnedMessage[];
  open: boolean;
  onOpen: (open: boolean) => void;
  myUserId: string;
  mayUnpin: boolean;
  /** Whether the message is among the ones the reader has in front of them. */
  isOnScreen: (message: ConversationMessage) => boolean;
  onGoTo: (message: ConversationMessage) => void;
  onUnpin: (message: ConversationMessage) => void;
}) {
  if (pins.length === 0) return null;
  return (
    <div className="rounded-2xl bg-[var(--bg-surface-muted)]">
      <button
        type="button"
        aria-expanded={open}
        aria-label={pinnedCountWords(pins.length)}
        onClick={() => onOpen(!open)}
        className="flex min-h-11 w-full cursor-pointer items-center gap-2 px-3 text-start text-[13px] leading-5"
      >
        <Pin className="size-4 shrink-0 text-[var(--brand-primary)]" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{messageLine(pins[0].message)}</span>
        {pins.length > 1 && (
          <span className="shrink-0 rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[12px] tabular-nums text-[var(--text-secondary)]">{formatNumberFa(pins.length)}</span>
        )}
        <ChevronDown className={`size-4 shrink-0 text-[var(--text-secondary)] transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && (
        <ul aria-label="پیام‌های سنجاق‌شده" className="max-h-[40dvh] space-y-1 overflow-y-auto overscroll-contain px-2 pb-2">
          {pins.map(({ message: m, pinnedByUserId, pinnedByName }) => (
            <li key={m.id} className="rounded-xl bg-[var(--bg-surface)] px-3 py-2">
              <div className="text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">
                {`${m.mine ? 'شما' : m.authorName || 'یک همکار'}، ${dayWords(m.createdAtIso)}، ساعت ${timeWords(m.createdAtIso)}`}
              </div>
              <div className="whitespace-pre-wrap break-words text-[14px] leading-6">{m.body.trim() || messageLine(m)}</div>
              <div className="flex flex-wrap items-center gap-x-2 text-[12px] leading-5 text-[var(--text-secondary)]">
                <span className="me-auto">{`سنجاق از ${pinnedByUserId === myUserId ? 'شما' : pinnedByName || 'یک همکار'}`}</span>
                {isOnScreen(m) && (
                  <button type="button" onClick={() => onGoTo(m)} className={SMALL_ACT}>
                    رفتن به پیام
                  </button>
                )}
                {mayUnpin && (
                  <button type="button" onClick={() => onUnpin(m)} className={SMALL_ACT}>
                    برداشتن سنجاق
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
