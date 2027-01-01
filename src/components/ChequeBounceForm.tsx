import { useState } from 'react';
import { jalaliDateLabel, todayIsoDate } from '../engine/jalali.ts';
import type { CheckRecord } from '../engine/types.ts';
import { chequeBouncedQuestion } from './chequeWords.ts';
import { fieldClass, Labeled, LabeledForm } from './LabeledForm.tsx';

export interface ChequeBounce {
  reason: string;
  dateIso: string;
}

/** A bounce puts a debt back on someone's account, so it says what will happen and asks why and when first. */
export function ChequeBounceForm({
  check,
  disabled,
  onConfirm,
}: {
  check: CheckRecord;
  disabled: boolean;
  onConfirm: (bounce: ChequeBounce) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [dateIso, setDateIso] = useState(todayIsoDate());

  if (!open) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="w-full disabled:opacity-50 min-h-[40px] rounded-full border border-[var(--status-danger)] text-[var(--status-danger)] text-xs font-medium cursor-pointer"
      >
        ثبت برگشت خوردن چک
      </button>
    );
  }
  return (
    <LabeledForm
      name="ثبت برگشت چک"
      submitLabel="بله، برگشت خورد"
      busy={disabled}
      className="p-3 rounded-xl bg-[var(--bg-canvas)] space-y-3 text-xs"
      onCancel={() => setOpen(false)}
      onSubmit={() => {
        if (reason.trim().length < 3) return 'دلیل برگشت چک را بنویسید.';
        if (!dateIso) return 'تاریخ برگشت چک را انتخاب کنید.';
        return onConfirm({ reason: reason.trim(), dateIso });
      }}
    >
      <p className="leading-relaxed">{chequeBouncedQuestion(check)}</p>
      <Labeled label="دلیل برگشت">
        <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثلاً کسری موجودی" className={fieldClass} />
      </Labeled>
      <Labeled label="تاریخ برگشت" hint={dateIso ? jalaliDateLabel(dateIso) : undefined}>
        <input type="date" min={check.issueDateIso} max={todayIsoDate()} value={dateIso} onChange={(e) => setDateIso(e.target.value)} className={fieldClass} />
      </Labeled>
    </LabeledForm>
  );
}
