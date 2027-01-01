import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { addDaysIso, isIsoDate, JALALI_MONTH_NAMES, jalaliDateLabel, jalaliLongLabel, jalaliMonthLength, jalaliToIsoDate, toJalali, todayIsoDate } from '../../engine/jalali.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';
import { readTypedDate, type TypedDate } from '../../lib/typedDate.ts';
import type { TypedInputProps } from './TypedNumberInput.tsx';

interface DateInputProps extends Omit<TypedInputProps, 'required'> {
  /** The stored day as YYYY-MM-DD; '' when there is none. */
  value: string;
  /** Gets '' when the field is empty or what is typed is not a day, and the reason is then on screen. */
  onChange: (iso: string) => void;
  /** The first and last day that make sense here, as YYYY-MM-DD. */
  min?: string;
  max?: string;
}

const FIELD =
  'w-full px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]';
const shown = (iso: string) => (isIsoDate(iso) ? jalaliDateLabel(iso) : '');

/**
 * The one way a day is asked for (DSN-04): typed or picked in the Persian calendar, kept as an ISO day. The browser's own
 * date field is Gregorian and made the year 1020 out of «1405». The English interface keeps that field.
 */
export function DateInput({
  label, ariaLabel, placeholder, disabled, onFocus, className = FIELD, labelClassName = 'block text-xs text-[var(--text-secondary)]',
  value, onChange, min, max,
}: DateInputProps) {
  const { t, lang } = useI18n();
  const today = todayIsoDate();
  const [text, setText] = useState(() => shown(value));
  const [left, setLeft] = useState(false);
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const lastValue = useRef(value);
  const id = useId();
  const errorId = `${id}-problem`;
  const name = ariaLabel ?? (typeof label === 'string' ? label : '');

  // The form changed the day itself (it was cleared, another record was opened).
  useLayoutEffect(() => {
    if (value === lastValue.current) return;
    lastValue.current = value;
    setText(shown(value));
    setLeft(false);
  }, [value]);

  const read = (typed: string): TypedDate => {
    const result = readTypedDate(typed, today);
    if (result.iso && min && result.iso < min) return { iso: null, problem: [`از ${shown(min)} به بعد بنویسید.`, `Not before ${min}.`] };
    if (result.iso && max && result.iso > max) return { iso: null, problem: [`تا ${shown(max)} بنویسید.`, `Not after ${max}.`] };
    return result;
  };
  // A day that came from the form is shown as it is; the limits are for what the person writes.
  const refusal = text === shown(value) ? undefined : read(text).problem;
  const problem = refusal && t(...refusal);
  const shownProblem = left ? problem : undefined;

  useLayoutEffect(() => {
    input.current?.setCustomValidity(problem ?? '');
  }, [problem]);

  const give = (iso: string) => {
    if (iso === lastValue.current) return;
    lastValue.current = iso;
    onChange(iso);
  };
  const pick = (iso: string) => {
    setText(shown(iso));
    setLeft(false);
    setOpen(false);
    give(iso);
    input.current?.focus();
  };

  const field = lang === 'en' ? (
    <input
      id={id} type="date" aria-label={ariaLabel} disabled={disabled} min={min} max={max} value={value} onFocus={onFocus}
      onChange={(event) => onChange(event.target.value)} className={className}
    />
  ) : (
    <>
      <span className="relative block">
        <input
          ref={input}
          id={id}
          type="text"
          inputMode="text"
          autoComplete="off"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-invalid={shownProblem ? true : undefined}
          aria-describedby={shownProblem ? errorId : undefined}
          data-number-problem={problem ? '' : undefined}
          placeholder={placeholder ?? shown(today)}
          title={isIsoDate(value) ? jalaliLongLabel(value) : undefined}
          value={text}
          onChange={(event) => {
            const typed = event.target.value;
            const result = read(typed);
            setText(typed);
            if (!result.problem) setLeft(false);
            give(result.iso ?? '');
          }}
          onFocus={(event) => {
            event.target.select();
            onFocus?.();
          }}
          onBlur={() => {
            setLeft(true);
            const result = read(text);
            if (!result.problem) setText(shown(result.iso ?? ''));
          }}
          className={`${className} tabular-nums`}
          style={{ paddingInlineEnd: 40, ...(shownProblem ? { borderColor: 'var(--status-danger)' } : {}) }}
        />
        <button
          type="button"
          disabled={disabled}
          aria-label={name ? `تقویم ${name}` : 'تقویم'}
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
          className="absolute inset-y-0 end-0 w-10 flex items-center justify-center text-[var(--text-secondary)] cursor-pointer disabled:opacity-40"
        >
          <CalendarDays className="w-4 h-4" aria-hidden />
        </button>
      </span>
      {shownProblem && (
        <span id={errorId} role="alert" className="block mt-1 text-[12px] text-[var(--status-danger)]">{shownProblem}</span>
      )}
      {open && (
        <MonthPicker
          start={isIsoDate(value) ? value : today}
          chosen={value} today={today} min={min} max={max} beside={input} onPick={pick}
          onClose={(back) => {
            setOpen(false);
            if (back) input.current?.focus();
          }}
        />
      )}
    </>
  );
  // The reason and the calendar stand outside the label, so the field keeps its own name.
  return label === undefined ? <span className="block">{field}</span> : <div className={labelClassName}><label htmlFor={id} className="block mb-1">{label}</label>{field}</div>;
}

const WEEK = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];
/** Without it (an older browser) the calendar is an ordinary fixed panel. */
const HAS_TOP_LAYER = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;
const WIDTH = 288;

/** The week starts on Saturday and runs from the right, so the left arrow is the next day. */
function MonthPicker({ start, chosen, today, min, max, beside, onPick, onClose }: {
  start: string; chosen: string; today: string; min?: string; max?: string;
  beside: RefObject<HTMLInputElement | null>; onPick: (iso: string) => void; onClose: (backToField: boolean) => void;
}) {
  // The day under the keyboard never leaves the allowed days, so it can always hold the focus.
  const within = (iso: string) => (min && iso < min ? min : max && iso > max ? max : iso);
  const [at, setDay] = useState(() => within(start));
  const setAt = (iso: string) => setDay(within(iso));
  const panel = useRef<HTMLDivElement>(null);
  const { jy, jm, jd } = toJalali(at);
  const length = jalaliMonthLength(jy, jm);
  const first = jalaliToIsoDate(jy, jm, 1);
  // getUTCDay counts from Sunday; here Saturday is 0.
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 1) % 7;
  const column = (lead + jd - 1) % 7;
  const allowed = (iso: string) => !(min && iso < min) && !(max && iso > max);

  const inMonth = (months: number) => {
    const index = jy * 12 + (jm - 1) + months;
    const year = Math.floor(index / 12);
    const month = (index % 12) + 1;
    return jalaliToIsoDate(year, month, Math.min(jd, jalaliMonthLength(year, month)));
  };

  // The top layer of the browser: above every form and never cut off by a list that scrolls.
  useLayoutEffect(() => {
    const el = panel.current;
    const box = beside.current?.getBoundingClientRect();
    if (!el || !box) return;
    el.showPopover?.();
    // A month takes up to six weeks; the place is chosen for the month that is open, and the panel then stays there.
    const height = el.offsetHeight;
    const below = box.bottom + 6 + height <= window.innerHeight;
    el.style.top = `${Math.max(8, below ? box.bottom + 6 : box.top - 6 - height)}px`;
    el.style.left = `${Math.max(8, Math.min(box.right - WIDTH, window.innerWidth - WIDTH - 8))}px`;
  }, [beside]);

  useEffect(() => {
    panel.current?.querySelector<HTMLButtonElement>('[data-at]')?.focus();
  }, [at]);

  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const away = (event: Event) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !beside.current?.parentElement?.contains(target)) latest.current(false);
    };
    const moved = (event: Event) => {
      if (!panel.current?.contains(event.target as Node)) latest.current(false);
    };
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('scroll', moved, true);
    window.addEventListener('resize', moved);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      window.removeEventListener('scroll', moved, true);
      window.removeEventListener('resize', moved);
    };
  }, [beside]);

  const onKeyDown = (event: KeyboardEvent) => {
    const go: Record<string, () => string> = {
      ArrowLeft: () => addDaysIso(at, 1),
      ArrowRight: () => addDaysIso(at, -1),
      ArrowDown: () => addDaysIso(at, 7),
      ArrowUp: () => addDaysIso(at, -7),
      Home: () => addDaysIso(at, -column),
      End: () => addDaysIso(at, 6 - column),
      PageDown: () => inMonth(event.shiftKey ? 12 : 1),
      PageUp: () => inMonth(event.shiftKey ? -12 : -1),
    };
    if (event.key === 'Escape') {
      // Only the calendar closes, not the form it stands over.
      event.stopPropagation();
      onClose(true);
    } else if (go[event.key]) {
      event.preventDefault();
      setAt(go[event.key]());
    }
  };
  const step = 'w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer';

  return (
    <div
      ref={panel}
      popover={HAS_TOP_LAYER ? 'manual' : undefined}
      role="dialog"
      aria-label="انتخاب روز"
      dir="rtl"
      onKeyDown={onKeyDown}
      className="fixed z-[100] m-0 p-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] text-[var(--text-primary)] text-xs"
      style={{ width: WIDTH, inset: 'auto', boxShadow: 'var(--shadow-floating)' }}
    >
      <div className="flex items-center justify-between">
        <button type="button" aria-label="ماه قبل" onClick={() => setAt(inMonth(-1))} className={step}><ChevronRight className="w-4 h-4" aria-hidden /></button>
        <strong aria-live="polite" className="text-sm">{`${JALALI_MONTH_NAMES[jm - 1]} ${toPersianDigits(jy)}`}</strong>
        <button type="button" aria-label="ماه بعد" onClick={() => setAt(inMonth(1))} className={step}><ChevronLeft className="w-4 h-4" aria-hidden /></button>
      </div>
      <div className="grid grid-cols-7 content-start text-center mt-1" style={{ minHeight: 241 }}>
        {WEEK.map((day) => <span key={day} aria-hidden className="py-1 text-[var(--text-secondary)]">{day}</span>)}
        {Array.from({ length }, (_, index) => {
          const iso = jalaliToIsoDate(jy, jm, index + 1);
          const current = iso === at;
          return (
            <button
              key={iso}
              type="button"
              disabled={!allowed(iso)}
              aria-label={jalaliLongLabel(iso)}
              aria-pressed={iso === chosen}
              aria-current={iso === today ? 'date' : undefined}
              data-at={current ? '' : undefined}
              tabIndex={current ? 0 : -1}
              onClick={() => onPick(iso)}
              style={index === 0 ? { gridColumnStart: lead + 1 } : undefined}
              className={`h-9 rounded-full tabular-nums cursor-pointer disabled:opacity-30 disabled:cursor-default ${
                iso === chosen
                  ? 'bg-[var(--brand-primary)] text-white font-bold'
                  : `hover:bg-[var(--bg-surface-muted)] ${iso === today ? 'font-bold text-[var(--brand-primary)]' : (lead + index) % 7 === 6 ? 'text-[var(--text-secondary)]' : ''}`
              }`}
            >
              {toPersianDigits(index + 1)}
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between mt-1">
        <button type="button" onClick={() => setAt(inMonth(-12))} className="min-h-[32px] px-2 rounded-full text-[var(--text-secondary)] cursor-pointer">سال قبل</button>
        <button type="button" disabled={!allowed(today)} onClick={() => onPick(today)} className="min-h-[32px] px-3 rounded-full font-semibold text-[var(--brand-primary)] cursor-pointer disabled:opacity-30">امروز</button>
        <button type="button" onClick={() => setAt(inMonth(12))} className="min-h-[32px] px-2 rounded-full text-[var(--text-secondary)] cursor-pointer">سال بعد</button>
      </div>
    </div>
  );
}
