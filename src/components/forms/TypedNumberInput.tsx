import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { toAsciiDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';
import { formatTypedNumber, readTypedNumber, type TypedNumber } from '../../lib/typedNumber.ts';

export interface TypedInputProps {
  /** Shown above the field. Leave it out only where a table heading already names the field, and give `ariaLabel`. */
  label?: ReactNode;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  /** An empty field is then named as unfinished, for forms that keep their last number. */
  required?: boolean;
  onFocus?: () => void;
  /**
   * For a field in a place too narrow for a sentence (a row of an invoice): the reason a number was refused is given to
   * the form, which says it where there is room, and the field does not write it itself.
   */
  onProblem?: (problem: string | undefined) => void;
  className?: string;
  labelClassName?: string;
}

interface TypedNumberInputProps extends TypedInputProps {
  value: number | null;
  onChange: (value: number | null) => void;
  decimals?: 0 | 1;
  /** The smallest number that makes sense here. A smaller one is refused, never raised. */
  min?: number;
}

const FIELD =
  'w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]';

const countDigits = (text: string) => toAsciiDigits(text).replace(/[^\d.٫/]/g, '').length;

/**
 * The text field behind MoneyInput and QuantityInput. It is a text input, so the browser neither drops Persian digits nor
 * changes the number on the mouse wheel. What cannot be read stays on screen with the reason, and the form gets null.
 */
export function TypedNumberInput({
  label, ariaLabel, placeholder, disabled, required, onFocus, onProblem, className = FIELD, labelClassName = 'block text-xs text-[var(--text-secondary)]',
  value, onChange, decimals = 0, min,
}: TypedNumberInputProps) {
  const { t } = useI18n();
  const [text, setText] = useState(() => formatTypedNumber(value));
  const [left, setLeft] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const caretDigits = useRef<number | null>(null);
  const lastValue = useRef(value);
  const id = useId();
  const errorId = `${id}-problem`;

  // The form changed the number itself (a product was picked, the form was cleared): show that, and never the old text
  // beside the new data, not even for one frame.
  useLayoutEffect(() => {
    if (value === lastValue.current) return;
    lastValue.current = value;
    setText(formatTypedNumber(value));
    setLeft(false);
  }, [value]);

  const read = (typed: string): TypedNumber => {
    const result = readTypedNumber(typed, { decimals });
    if (required && !typed.trim()) return { value: null, problem: ['این خانه را پر کنید.', 'Fill in this field.'] };
    return result.value !== null && min !== undefined && result.value < min
      ? { value: null, problem: [`دست‌کم ${formatTypedNumber(min)} بنویسید.`, `Write at least ${min}.`] }
      : result;
  };
  const refusal = read(text).problem;
  const problem = refusal && t(...refusal);
  const shownProblem = left ? problem : undefined;

  useLayoutEffect(() => {
    input.current?.setCustomValidity(problem ?? '');
  }, [problem]);
  const tellProblem = useRef(onProblem);
  tellProblem.current = onProblem;
  useEffect(() => {
    tellProblem.current?.(shownProblem);
  }, [shownProblem]);
  // A field that goes away takes its reason with it.
  useEffect(() => () => tellProblem.current?.(undefined), []);

  // Separators come and go while typing; the caret stays after the same digit.
  useLayoutEffect(() => {
    const el = input.current;
    const digits = caretDigits.current;
    caretDigits.current = null;
    if (!el || digits === null || document.activeElement !== el) return;
    let at = 0;
    while (at < el.value.length && countDigits(el.value.slice(0, at)) < digits) at += 1;
    el.setSelectionRange(at, at);
  }, [text]);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const typed = event.target.value;
    const how = (event.nativeEvent as InputEvent).inputType ?? '';
    // While a number is being typed or shortened, the separators are this field's own; in a pasted text they have a meaning.
    const byHand = /^(insertText|insertCompositionText|delete)/.test(how);
    const result = read(byHand ? typed.replace(/٬/g, '') : typed);
    const settled = result.value !== null && !/[.٫/]$/.test(typed);
    if (settled) caretDigits.current = countDigits(typed.slice(0, event.target.selectionStart ?? typed.length));
    setText(settled ? formatTypedNumber(result.value) : byHand ? typed.replace(/٬/g, '') : typed);
    if (!result.problem) setLeft(false);
    if (result.value !== lastValue.current) {
      lastValue.current = result.value;
      onChange(result.value);
    }
  };

  const field = (
    <>
      <input
        ref={input}
        id={id}
        type="text"
        inputMode={decimals ? 'decimal' : 'numeric'}
        autoComplete="off"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={shownProblem ? true : undefined}
        aria-describedby={shownProblem && !onProblem ? errorId : undefined}
        data-number-problem={problem ? '' : undefined}
        placeholder={placeholder}
        value={text}
        onChange={handleChange}
        onFocus={(event) => {
          event.target.select();
          onFocus?.();
        }}
        onBlur={() => {
          setLeft(true);
          const result = read(text);
          if (!result.problem) setText(formatTypedNumber(result.value));
        }}
        className={`${className} tabular-nums`}
        style={shownProblem ? { borderColor: 'var(--status-danger)' } : undefined}
      />
      {shownProblem && !onProblem && (
        <span id={errorId} role="alert" className="block mt-1 text-[12px] text-[var(--status-danger)]">
          {shownProblem}
        </span>
      )}
    </>
  );
  // The reason stands outside the label, so the field keeps its own name.
  return label === undefined ? field : <div className={labelClassName}><label htmlFor={id}>{label}</label>{field}</div>;
}

/** For a form's save button: when a number in it could not be read, goes to that field and answers true. */
export function goToUnreadNumber(form: ParentNode | null): boolean {
  const field = form?.querySelector<HTMLInputElement>('input[data-number-problem]');
  if (!field) return false;
  field.blur();
  field.focus();
  return true;
}
