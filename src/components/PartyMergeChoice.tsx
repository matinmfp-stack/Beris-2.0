import { useState } from 'react';
import { jalaliDateLabel } from '../engine/jalali.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type { PartyMergePreview } from '../engine/types.ts';
import { useAsyncAction } from './enterprise/useAsyncAction.ts';

interface PartyMergeChoiceProps {
  partyIds: readonly [string, string];
  onPreview: (firstId: string, secondId: string) => Promise<PartyMergePreview>;
  onMerge: (keepId: string, goneId: string) => Promise<void>;
}

type MergeFile = PartyMergePreview['files'][number];
const documentsFa = (file: MergeFile) => file.documents.map((d) => `${toPersianDigits(d.count)} ${d.kindFa}`).join('، ');

/** Merging two files cannot be undone: it shows what would move and the person chooses which file stays. */
export function PartyMergeChoice({ partyIds, onPreview, onMerge }: PartyMergeChoiceProps) {
  const [preview, setPreview] = useState<PartyMergePreview | null>(null);
  const [keepId, setKeepId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { run, isBusy } = useAsyncAction();
  const busy = isBusy('merge');

  const attempt = async (task: () => Promise<void>) => {
    setError(null);
    try {
      await run('merge', task);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'انجام نشد. دوباره تلاش کنید.');
    }
  };
  const problem = error && (
    <p role="alert" className="w-full text-[var(--status-danger)]">
      {error}
    </p>
  );

  const keep = preview?.files.find((f) => f.id === keepId);
  const gone = preview?.files.find((f) => f.id !== keepId);
  if (!preview || !keep || !gone) {
    return (
      <>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void attempt(async () => {
              const found = await onPreview(...partyIds);
              setPreview(found);
              setKeepId(found.suggestedPrimaryId);
            })
          }
          className="px-3 py-1 rounded-full bg-[var(--brand-primary)] text-white font-medium cursor-pointer disabled:opacity-50"
        >
          ادغام در یک پرونده
        </button>
        {problem}
      </>
    );
  }

  return (
    <fieldset disabled={busy} className="w-full space-y-2 border-t border-[var(--border-hairline)] pt-2.5">
      <legend className="sr-only">ادغام دو پرونده</legend>
      <p className="font-semibold">کدام پرونده بماند؟</p>
      {preview.files.map((file) => (
        <label key={file.id} className="flex items-start gap-2 cursor-pointer">
          <input type="radio" name={`merge-${partyIds.join('-')}`} checked={file.id === keepId} onChange={() => setKeepId(file.id)} className="mt-0.5" />
          <span>
            <strong>{file.name}</strong> — {documentsFa(file) || 'بدون سند'}، از {jalaliDateLabel(file.createdAt.slice(0, 10))}
          </span>
        </label>
      ))}
      <p className="leading-6 text-[var(--text-secondary)]">
        {gone.documents.length > 0
          ? `${documentsFa(gone)} از «${gone.name}» به «${keep.name}» می‌رود.`
          : `«${gone.name}» سندی برای جابه‌جایی ندارد.`}{' '}
        نام روی فاکتورهای قطعی همان می‌ماند. تلفن، سقف اعتبار، مهلت و تخفیف از پروندهٔ «{keep.name}» است. پروندهٔ «{gone.name}» حذف می‌شود و
        برگشت ندارد.
      </p>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => void attempt(() => onMerge(keep.id, gone.id))}
          className="min-h-[34px] px-3 rounded-full bg-[var(--brand-primary)] text-white font-semibold cursor-pointer disabled:opacity-50"
        >
          بله، ادغام شود
        </button>
        <button
          type="button"
          autoFocus
          onClick={() => setPreview(null)}
          className="min-h-[34px] px-3 rounded-full border border-[var(--border-hairline)] font-medium cursor-pointer disabled:opacity-50"
        >
          انصراف
        </button>
      </div>
      {problem}
    </fieldset>
  );
}
