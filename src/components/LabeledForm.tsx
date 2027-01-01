import { useState, type FormEvent, type ReactNode } from 'react';
import { parseTomanToRial } from '../engine/money.ts';
import { goToUnreadNumber } from './forms/TypedNumberInput.tsx';

export const fieldClass =
  'w-full min-h-[40px] px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)]';
export const primaryButton =
  'min-h-[40px] px-4 py-2 rounded-xl bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50';
export const quietButton =
  'min-h-[36px] px-3 rounded-full border border-[var(--border-hairline)] text-xs font-medium text-[var(--brand-primary)] cursor-pointer disabled:opacity-50';

export function Labeled({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="block text-[var(--text-secondary)]">{label}</span>
      {children}
      {hint && <span className="block text-[12px] text-[var(--text-secondary)]">{hint}</span>}
    </label>
  );
}

/** A form that says what is missing beside its button and sends nothing until every part can be read. */
export function LabeledForm({
  name,
  className,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
  children,
}: {
  name: string;
  className?: string;
  submitLabel: string;
  busy: boolean;
  /** Returns what is wrong, or sends the request; a refusal is shown beside the button. */
  onSubmit: () => string | Promise<void>;
  onCancel?: () => void;
  children: ReactNode;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setProblem(null);
    if (goToUnreadNumber(e.currentTarget as HTMLFormElement)) return;
    const result = onSubmit();
    setProblem(typeof result === 'string' ? result : null);
    if (typeof result === 'string') return;
    setSending(true);
    try {
      await result;
    } catch (err) {
      setProblem(err instanceof Error && err.message ? err.message : 'انجام نشد. دوباره تلاش کنید.');
    } finally {
      setSending(false);
    }
  };
  return (
    <form aria-label={name} onSubmit={submit} className={className}>
      {children}
      {problem && (
        <p role="alert" className="text-xs text-[var(--status-danger)]">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy || sending} className={primaryButton}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" disabled={busy || sending} onClick={onCancel} className={quietButton}>
            انصراف
          </button>
        )}
      </div>
    </form>
  );
}

export const amountProblem = (what: string) => `${what} را به تومان و با عدد صحیح وارد کنید؛ اعشار و علامت منفی پذیرفته نیست.`;
/** An optional amount: an empty field means nothing was paid, an unreadable one is still a mistake. */
export const optionalRial = (text: string) => (text.trim() ? parseTomanToRial(text) : 0);
