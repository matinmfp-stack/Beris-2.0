import { useEffect, useState } from 'react';

/** The attribute of the island's own element, so its calendar field is not taken for a form of the page. */
export const ISLAND_ROOT_ATTRIBUTE = 'data-island-root';

const NOT_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

function textField(target: unknown): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  if (target instanceof HTMLInputElement) return NOT_TEXT.has(target.type) ? null : target;
  return target instanceof HTMLTextAreaElement || target.isContentEditable ? target : null;
}

/**
 * Whether the person is in the middle of writing, in the page (`outside`) or in the island itself (`inside`).
 * Sending a request ends the writing, even while the caret still stands in the field, until the next letter.
 */
export function useIslandBusy(requestSent: boolean): { outside: boolean; inside: boolean } {
  const [field, setField] = useState<HTMLElement | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    const come = () => setField(textField(document.activeElement));
    const leave = (event: FocusEvent) => {
      // Going from one field to the next is still writing.
      if (textField(event.relatedTarget)) return;
      setField(null);
      setSent(false);
    };
    const write = () => setSent(false);
    come();
    document.addEventListener('focusin', come);
    document.addEventListener('focusout', leave);
    document.addEventListener('input', write);
    return () => {
      document.removeEventListener('focusin', come);
      document.removeEventListener('focusout', leave);
      document.removeEventListener('input', write);
    };
  }, []);

  useEffect(() => {
    if (requestSent) setSent(true);
  }, [requestSent]);

  // A form that closes with the caret in it does not always say so.
  const live = field?.isConnected ? field : null;
  const inside = Boolean(live?.closest(`[${ISLAND_ROOT_ATTRIBUTE}]`));
  return { outside: live !== null && !inside && !sent, inside };
}
