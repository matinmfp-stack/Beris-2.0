import { X } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { toPersianDigits } from '../../../engine/persian.ts';
import { getLocalDateKey, type IslandPersonalEvent } from '../islandCompanion.ts';
import { parsePlanInput, planTimeMs, type IslandPlans } from '../useIslandMemory.ts';

const DAY_MS = 86_400_000;
const dayFromNow = (days: number) => getLocalDateKey(new Date(Date.now() + days * DAY_MS));

/** Today's plans and the coming ones, and one line to note another. Kept on this device, for this person. */
export function IslandCalendar({ isEn, plans }: { isEn: boolean; plans: IslandPlans }) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const [text, setText] = useState('');
  const [tomorrow, setTomorrow] = useState(false);
  const fieldId = useId();
  const today = dayFromNow(0);

  const shown = plans.plans
    .filter((plan) => plan.dateKey >= today || !plan.done)
    .sort(
      (a, b) =>
        Number(a.done ?? false) - Number(b.done ?? false) ||
        a.dateKey.localeCompare(b.dateKey) ||
        (a.time ?? '99').localeCompare(b.time ?? '99')
    );

  const when = (plan: IslandPersonalEvent): string => {
    const time = plan.time ? (isEn ? plan.time : toPersianDigits(plan.time)) : '';
    if (plan.dateKey === today) return time;
    const day =
      plan.dateKey === dayFromNow(1)
        ? tr('فردا', 'Tomorrow')
        : new Intl.DateTimeFormat(isEn ? 'en-US' : 'fa-IR-u-ca-persian', { day: 'numeric', month: 'short' }).format(
            new Date(`${plan.dateKey}T12:00:00`)
          );
    return time ? `${day} ${time}` : day;
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    const noted = parsePlanInput(text);
    if (!noted) return;
    let day = dayFromNow(tomorrow ? 1 : 0);
    // «۹:۰۰», written at ten, can only mean tomorrow; the row says so.
    if (!tomorrow && noted.time && planTimeMs({ id: '', createdAtIso: '', dateKey: day, ...noted }) <= Date.now()) day = dayFromNow(1);
    plans.add(noted.title, day, noted.time);
    setText('');
    setTomorrow(false);
  };

  return (
    <div className="isl-stack">
      {shown.length > 0 ? (
        <ul className="isl-plans">
          {shown.map((plan) => (
            <li key={plan.id} className="isl-plan" data-done={plan.done || undefined}>
              <button type="button" className="isl-plan-main" aria-pressed={plan.done ?? false} onClick={() => plans.toggle(plan.id)}>
                <span className="isl-dot" aria-hidden="true" />
                <span className="isl-cut">{plan.title}</span>
                <span className="isl-value">{when(plan)}</span>
              </button>
              {plan.done && (
                <button type="button" className="isl-plan-remove" aria-label={tr(`حذف ${plan.title}`, `Remove ${plan.title}`)} onClick={() => plans.remove(plan.id)}>
                  <X size={16} aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="isl-text">{tr('یادآوری برای امروز ندارید.', 'No reminders for today.')}</p>
      )}
      <form className="isl-row" onSubmit={add}>
        <label htmlFor={fieldId} className="sr-only">{tr('یادآور تازه', 'New reminder')}</label>
        <input
          id={fieldId}
          className="isl-field"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={tr('۱۶:۳۰ تماس با مشتری', '16:30 call the customer')}
          autoComplete="off"
          maxLength={80}
        />
        <button type="button" className="isl-btn isl-fit" aria-pressed={tomorrow} onClick={() => setTomorrow((on) => !on)}>
          {tomorrow ? tr('فردا', 'Tomorrow') : tr('امروز', 'Today')}
        </button>
        <button type="submit" className="isl-btn isl-primary isl-fit">{tr('افزودن', 'Add')}</button>
      </form>
    </div>
  );
}
