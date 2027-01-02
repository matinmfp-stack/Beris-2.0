import { Check, FileText, Mic, RotateCw, X } from 'lucide-react';
import { durationWords, fileSizeWords } from '../../lib/messageFiles.ts';
import type { OutgoingFile } from './useOutgoingFiles.ts';

const SMALL = 'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] sm:size-9';

/** The files picked for the message being written: what each is, how much of it has arrived, and what to do when one has not. */
export function OutgoingFiles({
  items,
  onRemove,
  onRetry,
}: {
  items: readonly OutgoingFile[];
  onRemove: (key: string) => void;
  onRetry: (key: string) => void;
}) {
  if (items.length === 0) return null;
  const sending = items.some((item) => item.state === 'sending');
  const failed = items.some((item) => item.state === 'failed');
  return (
    <div className="space-y-1">
      <ul role="list" aria-label="فایل‌های این پیام" className="flex gap-2 overflow-x-auto pb-1">
        {items.map((item) => {
          const percent = item.size > 0 ? Math.min(100, Math.floor((item.sent / item.size) * 100)) : 0;
          return (
            <li key={item.key} role="listitem" className="flex w-[min(80vw,272px)] shrink-0 items-center gap-2.5 rounded-2xl bg-[var(--bg-surface-muted)] p-2">
              {item.previewUrl ? (
                <img src={item.previewUrl} alt="" className="size-12 shrink-0 rounded-xl object-cover" />
              ) : (
                <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-surface)] text-[var(--text-secondary)]">
                  {item.voice ? <Mic className="size-5" aria-hidden /> : <FileText className="size-5" aria-hidden />}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div dir="auto" className="truncate text-[13px] font-medium">{item.name}</div>
                {item.state === 'sending' && (
                  <>
                    <div className="text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">
                      {item.sent > 0 ? `${fileSizeWords(item.sent)} از ${fileSizeWords(item.size)}` : `در راه، ${fileSizeWords(item.size)}`}
                    </div>
                    <div
                      role="progressbar"
                      aria-label={`رسیدن ${item.name}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent}
                      className="mt-0.5 h-1 overflow-hidden rounded-full bg-[var(--border-hairline)]"
                    >
                      <div className="h-full rounded-full bg-[var(--brand-primary)] transition-[width] duration-300" style={{ width: `${percent}%` }} />
                    </div>
                  </>
                )}
                {item.state === 'ready' && (
                  <div className="flex items-center gap-1 text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">
                    <Check className="size-3.5 text-[var(--status-success)]" aria-hidden />
                    <span className="font-medium text-[var(--status-success)]">آماده</span>
                    <span>{(item.voice && durationWords(item.durationMs)) || fileSizeWords(item.size)}</span>
                  </div>
                )}
                {item.state === 'failed' && (
                  <div role="alert" className="text-[12px] leading-5 text-[var(--status-danger)]">{item.problem}</div>
                )}
              </div>
              {item.state === 'failed' && item.again && (
                <button type="button" aria-label={`تلاش دوباره برای ${item.name}`} title="تلاش دوباره" onClick={() => onRetry(item.key)} className={`${SMALL} text-[var(--brand-primary)]`}>
                  <RotateCw className="size-4" aria-hidden />
                </button>
              )}
              <button type="button" aria-label={`برداشتن ${item.name}`} title="برداشتن" onClick={() => onRemove(item.key)} className={SMALL}>
                <X className="size-4" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      {(sending || failed) && (
        <p className="px-2 text-[12px] leading-5 text-[var(--text-secondary)]">
          {failed ? 'فایلی که نرسیده را دوباره بفرستید یا بردارید تا پیام فرستاده شود.' : 'پس از رسیدن فایل‌ها می‌توانید بفرستید.'}
        </p>
      )}
    </div>
  );
}
