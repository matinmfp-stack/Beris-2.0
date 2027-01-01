import { useState } from 'react';
import { fieldClass, Labeled, LabeledForm, quietButton } from './LabeledForm.tsx';

/** Takes a posted document back. It says what will happen and keeps the reason; the document itself stays. */
export function ReverseWithReason({ what, onReverse }: { what: string; onReverse: (reason: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} aria-label={`برگرداندن ${what}`} className={quietButton}>
        برگرداندن
      </button>
    );
  }
  return (
    <LabeledForm
      name={`برگرداندن ${what}`}
      submitLabel="بله، برگردانده شود"
      busy={false}
      className="w-full p-3 rounded-2xl bg-[var(--bg-surface-muted)] space-y-3 text-xs"
      onCancel={() => setOpen(false)}
      onSubmit={() =>
        reason.trim().length < 3
          ? 'دلیل برگرداندن را بنویسید.'
          : onReverse(reason.trim()).then(() => {
              setOpen(false);
              setReason('');
            })
      }
    >
      <p>سندی برعکس آن به تاریخ امروز ثبت می‌شود و اثرش از حساب‌ها برداشته می‌شود. خود سند پاک نمی‌شود.</p>
      <Labeled label="دلیل برگرداندن">
        <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثلاً دو بار ثبت شده بود" className={fieldClass} />
      </Labeled>
    </LabeledForm>
  );
}
