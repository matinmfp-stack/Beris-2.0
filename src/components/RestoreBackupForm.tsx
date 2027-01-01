import { useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { restoreBackup, type RestoredBusiness } from '../lib/backup.ts';

const FIELD =
  'w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm';

/** Brings a backed-up business in. `token` is the signed-in owner's; an empty installation needs none. */
export function RestoreBackupForm({
  token,
  onRestored,
}: {
  token?: string;
  onRestored: (business: RestoredBusiness) => Promise<void>;
}) {
  const { t } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onRestored(await restoreBackup(file, password, token));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('بازگردانی انجام نشد.', 'Nothing was restored.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block space-y-1.5">
        <span className="text-xs text-[var(--text-secondary)]">{t('فایل پشتیبان', 'Backup file')}</span>
        <input type="file" required accept=".gz,.json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className={FIELD} />
      </label>
      <label className="block space-y-1.5">
        <span className="text-xs text-[var(--text-secondary)]">
          {t('رمز تازهٔ مالک (حداقل ۶ کاراکتر)', 'New owner password (6+ characters)')}
        </span>
        <input
          type="password"
          required
          minLength={6}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={FIELD}
        />
      </label>
      <p className="text-xs text-[var(--text-secondary)]">
        {t(
          'شمارهٔ ورود مالک همان شمارهٔ قبلی است. رمزها در پشتیبان نیست، پس برای همکاران هم باید رمز تازه بگذارید.',
          'The owner signs in with the same phone as before. Passwords are not in the backup, so set new ones for your team too.'
        )}
      </p>
      {error && <div role="alert" className="text-sm text-[var(--status-danger)]">{error}</div>}
      <button
        type="submit"
        disabled={busy}
        className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-60 disabled:cursor-default"
      >
        {busy ? t('در حال بازگردانی…', 'Restoring…') : t('بازگردانی و ورود', 'Restore and open')}
      </button>
    </form>
  );
}
