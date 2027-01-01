import { useEffect, useRef, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useFocusTrap } from './GlassPrimitives.tsx';

/** One question over whatever is open. Escape and the first button go back; nothing is done without the second. */
export function QuestionDialog({
  title,
  children,
  backLabel,
  proceedLabel,
  onBack,
  onProceed,
}: {
  title: string;
  children: ReactNode;
  backLabel: string;
  proceedLabel: string;
  onBack: () => void;
  onProceed: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const onBackRef = useRef(onBack);
  useEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);
  useFocusTrap(panelRef, true);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    backRef.current?.focus();
    // Ahead of the form underneath, which closes itself on the same key.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onBackRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      before?.focus();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div ref={panelRef} role="alertdialog" aria-modal="true" aria-label={title} className="soft-card w-full max-w-md p-5 space-y-4 border border-[var(--status-warning)]/40">
        <div className="flex items-center gap-2 text-[var(--status-warning)] font-bold text-sm">
          <AlertTriangle className="w-5 h-5 shrink-0" />
          <span>{title}</span>
        </div>
        <p className="text-sm text-[var(--text-primary)] leading-relaxed">{children}</p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            ref={backRef}
            type="button"
            onClick={onBack}
            className="min-h-[44px] px-4 rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer"
          >
            {backLabel}
          </button>
          <button
            type="button"
            onClick={onProceed}
            className="min-h-[44px] px-4 rounded-full bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer"
          >
            {proceedLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
