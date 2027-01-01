import { CheckCircle2, Circle } from 'lucide-react';
import { stageTimeLabel } from '../../engine/documentStages.ts';
import type { DocumentStage } from '../../engine/types.ts';

/** «تهیه، تأیید، ثبت» of one document, each with who and when. Only what has happened carries a tick. */
export function DocumentStages({ stages }: { stages: DocumentStage[] }) {
  return (
    <ol aria-label="تهیه، تأیید و ثبت" className="space-y-3">
      {stages.map((stage) => {
        const Icon = stage.done ? CheckCircle2 : Circle;
        return (
          <li key={stage.id} data-done={stage.done} className="flex items-start gap-2.5 text-xs">
            <Icon
              className={`w-4 h-4 mt-0.5 shrink-0 ${stage.done ? 'text-[var(--status-success)]' : 'text-[var(--text-secondary)]'}`}
              aria-label={stage.done ? 'انجام شده' : 'انجام نشده'}
            />
            <div className="min-w-0 leading-relaxed">
              <span className="font-semibold text-[var(--text-primary)]">{stage.titleFa}</span>
              {stage.by && <span className="text-[var(--text-primary)]">: {stage.by}</span>}
              {(stage.atIso && stage.done) || stage.refFa ? (
                <div className="text-[var(--text-secondary)] tabular-nums">
                  {stage.done && stage.atIso && <span className="whitespace-nowrap">{stageTimeLabel(stage.atIso)}</span>}
                  {stage.done && stage.atIso && stage.refFa && ' · '}
                  {stage.refFa && <span className="whitespace-nowrap">{stage.refFa}</span>}
                </div>
              ) : null}
              {stage.note && <div className="text-[var(--text-secondary)]">{stage.note}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
