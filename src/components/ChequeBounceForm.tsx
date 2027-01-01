import { useState } from 'react';
import { todayIsoDate } from '../engine/jalali.ts';
import type { CheckRecord } from '../engine/types.ts';
import { chequeBouncedQuestion, chequeReturnedQuestion } from './chequeWords.ts';
import { fieldClass, Labeled, LabeledForm } from './LabeledForm.tsx';
import { DateInput } from './forms/DateInput.tsx';

export interface ChequeBounce {
  reason: string;
  dateIso: string;
}

interface ChequeEventProps {
  check: CheckRecord;
  disabled: boolean;
  onConfirm: (event: ChequeBounce) => Promise<void>;
}

/** A bounce puts a debt back on someone's account, so it says what will happen and asks why and when first. */
export function ChequeBounceForm(props: ChequeEventProps) {
  return (
    <ChequeEventForm
      {...props}
      button="ثبت برگشت خوردن چک"
      name="ثبت برگشت چک"
      submitLabel="بله، برگشت خورد"
      event="برگشت"
      example="مثلاً کسری موجودی"
      question={chequeBouncedQuestion(props.check)}
      danger
    />
  );
}

/** The paper goes back to the person who wrote it: theirs from us, or ours from them. */
export function ChequeReturnForm(props: ChequeEventProps) {
  const receivable = props.check.direction === 'receivable';
  const button = receivable ? 'پس‌دادن چک به صادرکننده' : 'پس‌گرفتن چک از گیرنده';
  return (
    <ChequeEventForm
      {...props}
      button={button}
      name={button}
      submitLabel={receivable ? 'بله، پس داده شد' : 'بله، پس گرفته شد'}
      event={receivable ? 'پس‌دادن' : 'پس‌گرفتن'}
      example="مثلاً نقد پرداخت شد"
      question={chequeReturnedQuestion(props.check)}
    />
  );
}

function ChequeEventForm({
  check, disabled, onConfirm, button, name, submitLabel, event, example, question, danger = false,
}: ChequeEventProps & {
  button: string;
  name: string;
  submitLabel: string;
  /** What happened to the cheque, as it is said after «دلیل» and «تاریخ». */
  event: string;
  example: string;
  question: string;
  danger?: boolean;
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
        className={`w-full disabled:opacity-50 min-h-[40px] rounded-full border text-xs font-medium cursor-pointer ${
          danger ? 'border-[var(--status-danger)] text-[var(--status-danger)]' : 'border-[var(--border-hairline)]'
        }`}
      >
        {button}
      </button>
    );
  }
  return (
    <LabeledForm
      name={name}
      submitLabel={submitLabel}
      busy={disabled}
      className="p-3 rounded-xl bg-[var(--bg-canvas)] space-y-3 text-xs"
      onCancel={() => setOpen(false)}
      onSubmit={() => {
        if (reason.trim().length < 3) return `دلیل ${event} چک را بنویسید.`;
        if (!dateIso) return `تاریخ ${event} چک را انتخاب کنید.`;
        return onConfirm({ reason: reason.trim(), dateIso });
      }}
    >
      <p className="leading-relaxed">{question}</p>
      <Labeled label={`دلیل ${event}`}>
        <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={example} className={fieldClass} />
      </Labeled>
      <DateInput label={`تاریخ ${event}`} min={check.issueDateIso} max={todayIsoDate()} value={dateIso} onChange={setDateIso} className={fieldClass} />
    </LabeledForm>
  );
}
