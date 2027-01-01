import type { IslandPresence } from '../../os/capsuleTypes.ts';
import type { IslandPrefs } from '../useIslandMemory.ts';

const LEVELS: ReadonlyArray<readonly [level: IslandPresence, fa: string, en: string, aboutFa: string, aboutEn: string]> = [
  [0, 'کم', 'Low', 'فقط جواب کار خود شما و خطاها. بقیه در زنگولهٔ پایین می‌ماند.', 'Only the results of your own work and errors. The rest stays in the bell below.'],
  [1, 'معمول', 'Usual', 'کار در جریان، تصمیم‌های منتظر شما و موعدهای همین امروز.', 'Running work, decisions that wait for you and what is due today.'],
  [2, 'کامل', 'Full', 'همهٔ بالا، به‌اضافهٔ خبر هر صفحه، مانند کالای رو به اتمام.', 'All of that, and the news of each page, such as goods running out.'],
];

export function IslandCustomize({ isEn, prefs, setPrefs }: { isEn: boolean; prefs: IslandPrefs; setPrefs: (change: Partial<IslandPrefs>) => void }) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const current = LEVELS[prefs.presence];
  const reminders = !prefs.hiddenKinds.includes('reminder');
  return (
    <div className="isl-stack">
      <div className="isl-levels" role="group" aria-label={tr('میزان حضور', 'How much to show')}>
        {LEVELS.map(([level, fa, en]) => (
          <button key={level} type="button" aria-pressed={level === prefs.presence} onClick={() => setPrefs({ presence: level })}>
            {tr(fa, en)}
          </button>
        ))}
      </div>
      <p className="isl-text">{tr(current[3], current[4])}</p>
      <div>
        <Switch on={prefs.hover} label={tr('باز شدن با موس', 'Open with the mouse')} onChange={(hover) => setPrefs({ hover })} />
        <Switch
          on={reminders}
          label={tr('یادآورهای من', 'My reminders')}
          onChange={(on) =>
            setPrefs({ hiddenKinds: on ? prefs.hiddenKinds.filter((kind) => kind !== 'reminder') : [...prefs.hiddenKinds, 'reminder'] })
          }
        />
      </div>
    </div>
  );
}

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} className="isl-switch" onClick={() => onChange(!on)}>
      <span>{label}</span>
      <span className="isl-switch-track" aria-hidden="true"><i /></span>
    </button>
  );
}
