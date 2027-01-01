import { useId, useRef, useState, type FormEvent } from 'react';
import { KeyRound, LogOut } from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';

const FIELD = 'w-full min-h-[44px] px-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-sm';
const TILE =
  'min-h-[44px] rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50';

/** A person's own account: their password and the way out. */
export function AccountSection({
  onChangePassword,
  onSignOut,
}: {
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onSignOut: () => Promise<void>;
}) {
  const { t } = useI18n();
  const id = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (next !== repeat) {
      setError(t('رمز تازه و تکرار آن یکسان نیست.', 'The new passwords do not match.'));
      return;
    }
    setBusy(true);
    try {
      await onChangePassword(current, next);
      setCurrent('');
      setNext('');
      setRepeat('');
      setOpen(false);
      setDone(true);
      toggleRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('تغییر رمز انجام نشد.', 'The password was not changed.'));
    } finally {
      setBusy(false);
    }
  };

  const fields = [
    { key: 'current', label: t('رمز فعلی', 'Current password'), value: current, set: setCurrent, autoComplete: 'current-password' },
    { key: 'next', label: t('رمز تازه (حداقل ۶ کاراکتر)', 'New password (at least 6 characters)'), value: next, set: setNext, autoComplete: 'new-password' },
    { key: 'repeat', label: t('تکرار رمز تازه', 'Repeat the new password'), value: repeat, set: setRepeat, autoComplete: 'new-password' },
  ];

  return (
    <section aria-label={t('حساب من', 'My account')} className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <button
          ref={toggleRef}
          type="button"
          aria-expanded={open}
          onClick={() => {
            setOpen((value) => !value);
            setError(null);
            setDone(false);
          }}
          className={TILE}
        >
          <KeyRound className="w-4 h-4 text-[var(--brand-primary)]" aria-hidden="true" />
          <span>{t('تغییر رمز', 'Change password')}</span>
        </button>
        <button
          type="button"
          disabled={leaving}
          onClick={() => {
            setLeaving(true);
            void onSignOut().finally(() => setLeaving(false));
          }}
          className={TILE}
        >
          <LogOut className="w-4 h-4 text-[var(--status-danger)]" aria-hidden="true" />
          <span>{t('خروج از حساب', 'Sign out')}</span>
        </button>
      </div>
      {done && (
        <p role="status" className="text-xs text-[var(--status-success)]">
          {t('رمز عوض شد. اگر در دستگاه دیگری وارد بودید، از آن خارج شدید.', 'Password changed. Any other device was signed out.')}
        </p>
      )}
      {open && (
        <form onSubmit={submit} className="space-y-3 p-3 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
          {fields.map((field) => (
            <div key={field.key}>
              <label htmlFor={`${id}-${field.key}`} className="block text-xs text-[var(--text-secondary)] mb-1">
                {field.label}
              </label>
              <input
                id={`${id}-${field.key}`}
                type="password"
                autoComplete={field.autoComplete}
                required
                minLength={field.key === 'current' ? undefined : 6}
                value={field.value}
                onChange={(event) => field.set(event.target.value)}
                className={FIELD}
              />
            </div>
          ))}
          {error && (
            <p role="alert" className="text-xs text-[var(--status-danger)]">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {t('ثبت رمز تازه', 'Save new password')}
          </button>
        </form>
      )}
    </section>
  );
}
