import { useState } from 'react';
import { DatabaseBackup, Download } from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';
import { downloadBackup, type RestoredBusiness } from '../lib/backup.ts';
import { RestoreBackupForm } from './RestoreBackupForm.tsx';

/** The owner takes the whole business away in one file, or brings one in next to the open business. */
export function BackupSection({
  token,
  onRestored,
}: {
  token: string;
  onRestored: (business: RestoredBusiness) => Promise<void>;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = async () => {
    setBusy(true);
    setDone(false);
    setError(null);
    try {
      await downloadBackup(token);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('فایل ساخته نشد.', 'The file was not made.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="soft-card p-5 space-y-4">
      <div className="flex items-center gap-2">
        <DatabaseBackup className="w-5 h-5 text-[var(--brand-primary)]" aria-hidden="true" />
        <h2 className="text-base font-semibold">{t('پشتیبان و بازگردانی', 'Backup and restore')}</h2>
      </div>
      <p className="text-sm text-[var(--text-secondary)]">
        {t(
          'همهٔ اطلاعات این کسب‌وکار در یک فایل ذخیره می‌شود. هر کس فایل را داشته باشد حساب‌ها را می‌بیند؛ آن را جای امنی بیرون از این کامپیوتر نگه دارید. رمزها، گفتگوی همکاران با دستیار و فایل‌های فرستاده‌شده در گفت‌وگوها (عکس، صدا، سند) در فایل نیست.',
          'Everything in this business goes into one file. Whoever has it can read the accounts, so keep it somewhere safe off this computer. Passwords, your team’s chats with the assistant, and files sent in conversations (pictures, recordings, documents) are not in it.'
        )}
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void download()}
        className="inline-flex items-center gap-2 min-h-[44px] px-5 rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
      >
        <Download className="w-4 h-4" aria-hidden="true" />
        <span>{t('دریافت فایل پشتیبان', 'Download backup file')}</span>
      </button>
      {done && <p role="status" className="text-xs text-[var(--status-success)]">{t('فایل در پوشهٔ دانلود ذخیره شد.', 'Saved to your downloads folder.')}</p>}
      {error && <div role="alert" className="text-sm text-[var(--status-danger)]">{error}</div>}

      <details className="pt-3 border-t border-[var(--border-hairline)]">
        <summary className="min-h-[44px] flex items-center text-sm font-medium cursor-pointer">
          {t('بازگردانی کسب‌وکار از فایل پشتیبان', 'Restore a business from a backup file')}
        </summary>
        <p className="text-xs text-[var(--text-secondary)] mb-3">
          {t(
            'کسب‌وکارِ داخل فایل کنار کسب‌وکار فعلی اضافه می‌شود. اگر همان کسب‌وکار اینجا باشد، چیزی عوض نمی‌شود.',
            'The business in the file is added next to this one. If it is already here, nothing changes.'
          )}
        </p>
        <RestoreBackupForm token={token} onRestored={onRestored} />
      </details>
    </section>
  );
}
