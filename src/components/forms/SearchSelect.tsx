import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { normalizePersianText, toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';

export interface SelectOption {
  id: string;
  name: string;
  /** Shown beside the name, to tell two alike apart or to help choose: a phone number, what is in stock. */
  hint?: string;
  /** Also found by these, without being shown: a code, a barcode. */
  keywords?: string;
  /** Options of one group come together, in the order the groups are first met. */
  group?: string;
}

/** Goods and people as the list finds them: by name, by code or barcode, by phone. */
export const productOption = (p: { id: string; name: string; sku?: string; barcode?: string }): SelectOption => ({ id: p.id, name: p.name, keywords: `${p.sku ?? ''} ${p.barcode ?? ''}` });
export const partyOption = (p: { id: string; name: string; phone?: string }): SelectOption => ({ id: p.id, name: p.name, keywords: p.phone });

/** Up to this many, the browser's own list is quicker than typing, and on a phone better. */
const SHORT_LIST = 15;
const SHOWN = 50;
const FIELD = 'w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]';

/** Every word typed has to be somewhere in the option; names that begin with the text come first. */
function search(index: ReadonlyArray<{ option: SelectOption; name: string; text: string; group: number }>, typed: string): SelectOption[] {
  const query = normalizePersianText(typed);
  const words = query.split(' ').filter(Boolean);
  const rank = (name: string) => (name.startsWith(query) ? 0 : name.includes(` ${query}`) ? 1 : 2);
  return index
    .filter((entry) => words.every((word) => entry.text.includes(word)))
    .map((entry) => ({ option: entry.option, order: entry.group * 3 + (words.length ? rank(entry.name) : 0) }))
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.option);
}

/**
 * Choosing one from a list that may be long. A short list is the ordinary `<select>`; a long one is searched by typing.
 * Only a person chooses: half a name picks nothing, and a name that two share waits for a press (FIN-14).
 */
export function SearchSelect({
  id,
  ariaLabel,
  options,
  value,
  onChange,
  placeholder,
  disabled = false,
  onFocus,
  className = FIELD,
}: {
  id?: string;
  ariaLabel: string;
  options: readonly SelectOption[];
  value: string;
  onChange: (id: string) => void;
  /** What an empty field says. Where «nobody» is an answer, give it as an option with an empty id. */
  placeholder: string;
  disabled?: boolean;
  onFocus?: () => void;
  className?: string;
}) {
  if (options.length > SHORT_LIST) {
    return <LongSelect {...{ id, ariaLabel, options, value, onChange, placeholder, disabled, onFocus, className }} />;
  }
  const groups = [...new Set(options.map((o) => o.group))];
  const draw = (list: readonly SelectOption[]): ReactNode => list.map((o) => <option key={o.id} value={o.id}>{o.name}</option>);
  return (
    <select id={id} aria-label={ariaLabel} value={value} disabled={disabled} onFocus={onFocus} onChange={(e) => onChange(e.target.value)} className={className}>
      {!value && !options.some((o) => !o.id) && <option value="">{placeholder}</option>}
      {groups.length > 1
        ? groups.map((group) => <optgroup key={group ?? ''} label={group ?? ''}>{draw(options.filter((o) => o.group === group))}</optgroup>)
        : draw(options)}
    </select>
  );
}

function LongSelect({ id, ariaLabel, options, value, onChange, placeholder, disabled, onFocus, className }: Parameters<typeof SearchSelect>[0]) {
  const { t } = useI18n();
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  /** null: closed, the field shows what is chosen. */
  const [typed, setTyped] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [notPicked, setNotPicked] = useState('');
  const open = typed !== null;
  const chosen = options.find((o) => o.id === value)?.name ?? '';

  const index = useMemo(() => {
    if (!open) return [];
    const groups = [...new Set(options.map((o) => o.group))];
    return options.map((option) => ({
      option,
      name: normalizePersianText(option.name),
      text: normalizePersianText(`${option.name} ${option.hint ?? ''} ${option.keywords ?? ''}`),
      group: groups.indexOf(option.group),
    }));
  }, [open, options]);
  // Opened without typing, the whole list is there, not only what carries the chosen name.
  const found = useMemo(() => (typed === null ? [] : search(index, typed === chosen ? '' : typed)), [index, typed, chosen]);
  const shown = found.slice(0, SHOWN);

  useEffect(() => {
    if (open) list.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [at]);

  const show = (text: string) => {
    setTyped(text);
    setAt(0);
    setNotPicked('');
  };
  const pick = (option: SelectOption) => {
    setTyped(null);
    setNotPicked('');
    if (option.id !== value) onChange(option.id);
  };
  const leave = () => {
    if (typed === null) return;
    const text = normalizePersianText(typed);
    const same = text ? index.filter((entry) => entry.name === text) : [];
    if (same.length === 1) return pick(same[0].option);
    setTyped(null);
    setNotPicked(text && typed !== chosen ? typed.trim() : '');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) show(chosen);
      else setAt((was) => Math.max(0, Math.min(shown.length - 1, was + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (!open) {
      return;
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (shown[at]) pick(shown[at]);
    } else if (event.key === 'Escape') {
      // Only the list closes, not the form it stands in.
      event.stopPropagation();
      setTyped(null);
    }
  };

  return (
    <span className="relative block flex-1 min-w-0">
      <input
        id={id}
        type="text"
        role="combobox"
        autoComplete="off"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={open && shown[at] ? `${listId}-${at}` : undefined}
        placeholder={placeholder}
        value={typed ?? chosen}
        disabled={disabled}
        onFocus={(event) => {
          event.target.select();
          onFocus?.();
        }}
        onClick={() => !open && show(chosen)}
        onChange={(event) => show(event.target.value)}
        onBlur={leave}
        onKeyDown={onKeyDown}
        className={`${className} pe-8`}
      />
      <ChevronDown aria-hidden className="absolute end-2.5 bottom-2.5 w-4 h-4 text-[var(--text-secondary)] pointer-events-none" />
      {open && (
        <div
          ref={list}
          // Kept from the field's blur and from a label around it, which would open the list again.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => event.preventDefault()}
          className="absolute z-30 inset-x-0 top-full mt-1 max-h-64 overflow-y-auto overscroll-contain rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] p-1 text-sm text-[var(--text-primary)]"
          style={{ boxShadow: 'var(--shadow-floating)' }}
        >
          <div id={listId} role="listbox" aria-label={ariaLabel}>
            {shown.map((option, i) => (
              <div key={option.id} role="presentation">
                {option.group && option.group !== shown[i - 1]?.group && (
                  <div aria-hidden className="px-2.5 pt-2 pb-1 text-[12px] text-[var(--text-secondary)]">{option.group}</div>
                )}
                <div
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === at}
                  onPointerMove={() => at !== i && setAt(i)}
                  onClick={() => pick(option)}
                  className={`min-h-[40px] px-2.5 py-2 rounded-lg flex items-center justify-between gap-3 cursor-pointer ${i === at ? 'bg-[var(--brand-primary-soft)]' : ''}`}
                >
                  <span className={option.id === value ? 'font-semibold' : undefined}>{option.name}</span>
                  {option.hint && <small className="text-[12px] text-[var(--text-secondary)] shrink-0 tabular-nums">{option.hint}</small>}
                </div>
              </div>
            ))}
          </div>
          {found.length === 0 && <p className="px-2.5 py-2 text-xs text-[var(--text-secondary)]">{t('چیزی با این نام پیدا نشد.', 'Nothing with this name.')}</p>}
          {found.length > SHOWN && (
            <p className="px-2.5 py-2 text-[12px] text-[var(--text-secondary)]">
              {t(`${toPersianDigits(found.length - SHOWN)} مورد دیگر؛ بخشی از نام را بنویسید.`, `${found.length - SHOWN} more; type part of the name.`)}
            </p>
          )}
        </div>
      )}
      {notPicked && (
        <span role="status" className="block mt-1 text-[12px] text-[var(--status-warning)]">
          {t(`«${notPicked}» از فهرست انتخاب نشد.`, `“${notPicked}” was not chosen from the list.`)}
        </span>
      )}
    </span>
  );
}
