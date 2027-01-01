import { CalendarDays, Camera, Pause, Play, SlidersHorizontal, Timer, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { toPersianDigits } from '../../../engine/persian.ts';
import { formatClock, type IslandFace, type IslandPanel } from '../islandFace.ts';
import type { IslandPlans, IslandPrefs, IslandTimer } from '../useIslandMemory.ts';
import { IslandCalendar } from './IslandCalendar.tsx';
import { IslandCustomize } from './IslandCustomize.tsx';

export interface IslandBodyProps {
  face: IslandFace;
  isEn: boolean;
  /** Runs one of the actions named in the face. */
  act: (id: string) => void;
  openPanel: (panel: IslandPanel) => void;
  /** Absent where the person may not hand over a document. */
  onPickFile?: () => void;
  /** Work that may last for hours keeps the island's own tools at hand under it. */
  withTools: boolean;
  timer: IslandTimer;
  onStartTimer: (seconds: number) => void;
  plans: IslandPlans;
  prefs: IslandPrefs;
  setPrefs: (change: Partial<IslandPrefs>) => void;
}

/** What is under the bar when the island is open: one subject, and at most two things to do about it. */
export function IslandBody(props: IslandBodyProps) {
  const { face, isEn, act, timer, onStartTimer, withTools } = props;
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const num = (n: number) => (isEn ? String(n) : toPersianDigits(n));
  const body = face.body;

  switch (body.kind) {
    case 'calendar':
      return <IslandCalendar isEn={isEn} plans={props.plans} />;

    case 'customize':
      return <IslandCustomize isEn={isEn} prefs={props.prefs} setPrefs={props.setPrefs} />;

    case 'presets':
      return (
        <div className="isl-row">
          {[5, 15, 25, 45].map((minutes) => (
            <button key={minutes} type="button" className="isl-btn" onClick={() => onStartTimer(minutes * 60)}>
              {tr(`${num(minutes)} دقیقه`, `${minutes} min`)}
            </button>
          ))}
        </div>
      );

    case 'timer': {
      const paused = Boolean(timer.timer?.pausedAtIso);
      return (
        <div className="isl-stack">
          <div className="isl-clockrow">
            <span className="isl-clock" dir="ltr" aria-hidden="true">{formatClock(timer.remaining, isEn)}</span>
            <div className="isl-row">
              <button type="button" className="isl-btn isl-round" aria-label={tr('پنج دقیقه بیشتر', 'Five more minutes')} onClick={() => timer.add(300)}>
                <span dir="ltr">+{num(5)}</span>
              </button>
              <button type="button" className="isl-btn isl-round" aria-label={paused ? tr('ادامه', 'Resume') : tr('مکث', 'Pause')} onClick={timer.toggle}>
                {paused ? <Play size={18} fill="currentColor" aria-hidden="true" /> : <Pause size={18} fill="currentColor" aria-hidden="true" />}
              </button>
              <button type="button" className="isl-btn isl-round isl-stop" aria-label={tr('پایان زمان‌سنج', 'Stop the timer')} onClick={() => act('timer.stop')}>
                <X size={19} strokeWidth={2.2} aria-hidden="true" />
              </button>
            </div>
          </div>
          {withTools && <Tools {...props} />}
        </div>
      );
    }

    case 'tools':
      return (
        <div className="isl-stack">
          <Rows rows={body.rows} act={act} />
          <Tools {...props} withTimer />
        </div>
      );

    case 'figure':
      return (
        <div className="isl-stack">
          {(body.big || body.text) && (
            <div>
              {body.big && <div className="isl-big">{body.big}</div>}
              {body.text && <p className="isl-text">{body.text}</p>}
            </div>
          )}
          <Rows rows={body.rows} act={act} />
          {body.actions.length > 0 && (
            <div className="isl-row">
              {body.actions.map((action) => (
                <button key={action.id} type="button" className={`isl-btn${action.primary ? ' isl-primary' : ''}`} onClick={() => act(action.id)}>
                  {action.label}
                </button>
              ))}
            </div>
          )}
          {withTools && <Tools {...props} withTimer />}
        </div>
      );
  }
}

function Rows({ rows, act }: { rows?: readonly { label: string; value: string; action?: string }[]; act: (id: string) => void }) {
  if (!rows?.length) return null;
  return (
    <div className="isl-rows">
      {rows.map((row, i) => {
        const content: ReactNode = (
          <>
            <span className="isl-cut">{row.label}</span>
            <span className="isl-value">{row.value}</span>
          </>
        );
        return row.action ? (
          <button key={i} type="button" className="isl-line isl-line-button" onClick={() => act(row.action as string)}>{content}</button>
        ) : (
          <div key={i} className="isl-line">{content}</div>
        );
      })}
    </div>
  );
}

function Tools({ isEn, openPanel, onPickFile, withTimer = false }: IslandBodyProps & { withTimer?: boolean }) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const look = { size: 20, strokeWidth: 1.8, 'aria-hidden': true } as const;
  const tools: Array<[label: string, icon: ReactNode, run: () => void]> = [];
  if (withTimer) tools.push([tr('زمان‌سنج', 'Timer'), <Timer key="t" {...look} />, () => openPanel('presets')]);
  tools.push([tr('تقویم', 'Calendar'), <CalendarDays key="c" {...look} />, () => openPanel('calendar')]);
  if (onPickFile) tools.push([tr('فاکتور', 'Invoice'), <Camera key="f" {...look} />, onPickFile]);
  tools.push([tr('تنظیم', 'Settings'), <SlidersHorizontal key="s" {...look} />, () => openPanel('customize')]);
  return (
    <div className="isl-tools">
      {tools.map(([label, icon, run]) => (
        <button key={label} type="button" className="isl-tool" onClick={run}>
          <span className="isl-tool-disc">{icon}</span>
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}
