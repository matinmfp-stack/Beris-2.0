import { useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { fieldClass, Labeled, LabeledForm, quietButton } from './LabeledForm.tsx';

/** Takes a posted document back. It says what will happen and keeps the reason; the document itself stays. */
export function ReverseWithReason({
  what,
  onReverse,
  label = `برگرداندن ${what}`,
  buttonText,
  submitLabel,
  note,
  buttonClass = quietButton,
}: {
  what: string;
  onReverse: (reason: string) => Promise<void>;
  label?: string;
  buttonText?: string;
  submitLabel?: string;
  /** What changes when it is taken back. */
  note?: string;
  buttonClass?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} aria-label={label} className={buttonClass}>
        {buttonText ?? t('برگرداندن', 'Reverse')}
      </button>
    );
  }
  return (
    <LabeledForm
      name={label}
      submitLabel={submitLabel ?? t('بله، برگردانده شود', 'Yes, reverse it')}
      busy={false}
      className="w-full p-3 rounded-2xl bg-[var(--bg-surface-muted)] space-y-3 text-xs"
      onCancel={() => setOpen(false)}
      onSubmit={() =>
        reason.trim().length < 3
          ? t('دلیل را بنویسید.', 'Write the reason.')
          : onReverse(reason.trim()).then(() => {
              setOpen(false);
              setReason('');
            })
      }
    >
      <p className="leading-relaxed">
        {note ??
          t(
            'سندی برعکس آن به تاریخ امروز ثبت می‌شود و اثرش از حساب‌ها برداشته می‌شود. خود سند پاک نمی‌شود.',
            'An opposite entry is posted today and its effect leaves the accounts. The document itself stays.'
          )}
      </p>
      <Labeled label={t('دلیل', 'Reason')}>
        <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('مثلاً دو بار ثبت شده بود', 'For example: recorded twice')} className={fieldClass} />
      </Labeled>
    </LabeledForm>
  );
}
