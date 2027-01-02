import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useFocusTrap } from './GlassPrimitives.tsx';
import { QuestionDialog } from './QuestionDialog.tsx';

const FIRST_FIELD = 'input:not([disabled]):not([type="hidden"]):not([type="file"]), select:not([disabled]), textarea:not([disabled])';
/** On a phone a focused field opens the keyboard over the form, so there the form itself takes the focus. */
export const hasKeyboard = () => typeof window.matchMedia !== 'function' || window.matchMedia('(pointer: fine)').matches;

interface FormDialog {
  /** For the element that is the dialog, next to its `aria-label`. */
  dialogProps: { role: 'dialog'; 'aria-modal': true; tabIndex: -1 };
  /** For the cross, the cancel button and the scrim: asks first when something was written. */
  requestClose: () => void;
  /** Drawn beside the dialog. */
  leaveQuestion: ReactNode;
}

/**
 * What every form in a dialog owes the person in front of it: the keyboard goes into it, stays there and returns to
 * where it was, and Escape or a click outside does not throw away what they wrote (DSN-12, SAL-17).
 * `busy`: the form is being saved; it then waits for the answer.
 */
export function useFormDialog({
  open,
  panelRef,
  onClose,
  busy = false,
  reading = false,
  kept = false,
}: {
  open: boolean;
  panelRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  busy?: boolean;
  /** For reading, not for writing: it closes without a question and no field is entered at once. */
  reading?: boolean;
  /** What was written is kept somewhere it can be taken up again, so closing loses nothing and asks nothing. */
  kept?: boolean;
}): FormDialog {
  const [asking, setAsking] = useState(false);
  const written = useRef(false);
  // Where the keyboard was when the dialog opened is read as it opens, before anything inside takes the focus:
  // a search field that enters itself runs before this hook's own effect, and the place to return to was lost.
  const wasOpen = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  if (open && !wasOpen.current) opener.current = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
  wasOpen.current = open;

  useFocusTrap(panelRef, open);

  useEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const now = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const before = opener.current && !panel.contains(opener.current) && opener.current.isConnected ? opener.current : now;
    written.current = false;
    const onWrite = () => {
      written.current = true;
    };
    panel.addEventListener('input', onWrite);
    panel.addEventListener('change', onWrite);
    if (!panel.contains(now)) {
      ((!reading && hasKeyboard() && panel.querySelector<HTMLElement>(FIRST_FIELD)) || panel).focus({ preventScroll: true });
    }
    return () => {
      panel.removeEventListener('input', onWrite);
      panel.removeEventListener('change', onWrite);
      setAsking(false);
      before?.focus({ preventScroll: true });
    };
  }, [open, panelRef, reading]);

  const requestClose = useCallback(() => {
    if (busy) return;
    if (written.current && !reading && !kept) setAsking(true);
    else onClose();
  }, [busy, reading, kept, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) requestClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, requestClose]);

  return {
    dialogProps: { role: 'dialog', 'aria-modal': true, tabIndex: -1 },
    requestClose,
    leaveQuestion: open && asking && (
      <QuestionDialog
        title="این فرم هنوز ثبت نشده است"
        backLabel="ادامهٔ نوشتن"
        proceedLabel="بستن بدون ثبت"
        onBack={() => setAsking(false)}
        onProceed={onClose}
      >
        اگر آن را ببندید، آنچه نوشته‌اید پاک می‌شود.
      </QuestionDialog>
    ),
  };
}
