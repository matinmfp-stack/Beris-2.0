// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthGate } from '../AuthGate.tsx';
import { BackupSection } from '../BackupSection.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const RESTORED = {
  token: 't',
  user: { id: 'u', businessId: 'b', name: 'م', role: 'owner' },
  restored: { businessName: 'فروشگاه', backupCreatedAtIso: '2026-12-01T10:00:00.000Z', counts: { invoices: 12, parties: 3, products: 4, journalEntries: 20 } },
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const fill = () => {
  fireEvent.change(screen.getByLabelText('فایل پشتیبان'), { target: { files: [new File(['x'], 'beris-backup.json.gz')] } });
  fireEvent.change(screen.getByLabelText('رمز تازهٔ مالک (حداقل ۶ کاراکتر)'), { target: { value: 'restored-1' } });
  // jsdom does not count a file set by a test as filled in, so a click would be held back by `required`.
  fireEvent.submit(screen.getByRole('button', { name: 'بازگردانی و ورود' }).closest('form')!);
};

it('an empty installation can start from a backup, and says what came back', async () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json(RESTORED));
  vi.stubGlobal('fetch', fetchMock);
  const onSignedIn = vi.fn(async () => {});
  render(<AuthGate businesses={[]} hasBusinesses={false} registrationOpen onSignedIn={onSignedIn} />);
  fireEvent.click(screen.getByRole('button', { name: 'بازگردانی از فایل پشتیبان' }));
  fill();
  await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('/api/backup/restore');
  expect((init.body as FormData).get('password')).toBe('restored-1');
  const [, , info] = onSignedIn.mock.calls[0] as unknown as [string, unknown, { registered: boolean; notice: string }];
  // A restored business is already set up, so the first-run questions do not follow.
  expect(info.registered).toBe(false);
  expect(info.notice).toMatch(/فروشگاه.*۱۲ فاکتور/);
});

it('shows why a file was refused and stays where it is', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'این فایل، پشتیبان بریس نیست.' }, 400)));
  const onSignedIn = vi.fn(async () => {});
  render(<AuthGate businesses={[]} hasBusinesses={false} registrationOpen onSignedIn={onSignedIn} />);
  fireEvent.click(screen.getByRole('button', { name: 'بازگردانی از فایل پشتیبان' }));
  fill();
  expect((await screen.findByRole('alert')).textContent).toContain('پشتیبان بریس نیست');
  expect(onSignedIn).not.toHaveBeenCalled();
});

it('is not offered to a stranger once the installation is taken', () => {
  render(<AuthGate businesses={[{ id: 'a', name: 'الف' }]} hasBusinesses registrationOpen={false} onSignedIn={async () => {}} />);
  expect(screen.queryByRole('button', { name: 'بازگردانی از فایل پشتیبان' })).toBeNull();
});

it('a failed download is reported, never saved as if it were a backup', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'نشست شما پایان یافته است.' }, 401)));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(<BackupSection token="t" onRestored={async () => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'دریافت فایل پشتیبان' }));
  expect((await screen.findByRole('alert')).textContent).toContain('نشست شما پایان');
  expect(click).not.toHaveBeenCalled();
});

it('says what is not in the file, so nobody counts on it for the files of conversations', () => {
  render(<BackupSection token="t" onRestored={async () => {}} />);
  expect(screen.getByText(/فایل‌های فرستاده‌شده در گفت‌وگوها .* در فایل نیست/)).toBeTruthy();
});
