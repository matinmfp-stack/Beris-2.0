import type { UserAccount } from '../engine/types.ts';
import { jalaliDateLabel, toIsoDateString } from '../engine/jalali.ts';
import { toPersianDigits } from '../engine/persian.ts';
import { safeReadJson } from './http.ts';

export interface RestoredBusiness {
  token: string;
  user: UserAccount;
  restored: {
    businessName: string;
    backupCreatedAtIso: string;
    counts: { invoices: number; parties: number; products: number; journalEntries: number };
  };
}

/** Saves the answer as a file. An error answer is thrown, never saved as if it were the file. */
export async function downloadFile(url: string, token: string, fallbackName: string): Promise<void> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) await safeReadJson(res, 'فایل ساخته نشد. دوباره امتحان کنید.');
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const objectUrl = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = name;
  link.click();
  URL.revokeObjectURL(objectUrl);
}

export const downloadBackup = (token: string): Promise<void> => downloadFile('/api/backup/full', token, 'beris-backup.json.gz');

export async function restoreBackup(file: File, password: string, token?: string): Promise<RestoredBusiness> {
  const body = new FormData();
  body.set('file', file);
  body.set('password', password);
  const res = await fetch('/api/backup/restore', { method: 'POST', body, headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (res.status === 413) throw new Error('فایل پشتیبان از ۱۰۰ مگابایت بزرگ‌تر است.');
  return safeReadJson<RestoredBusiness>(res, 'بازگردانی انجام نشد و چیزی وارد نشد.');
}

export function restoredNotice({ restored }: RestoredBusiness): string {
  const { counts } = restored;
  const date = jalaliDateLabel(toIsoDateString(new Date(restored.backupCreatedAtIso)));
  return toPersianDigits(
    `«${restored.businessName}» از پشتیبان ${date} برگشت: ${counts.invoices} فاکتور، ${counts.parties} طرف‌حساب، ${counts.products} کالا و ${counts.journalEntries} سند. برای همکاران رمز تازه بگذارید.`
  );
}
