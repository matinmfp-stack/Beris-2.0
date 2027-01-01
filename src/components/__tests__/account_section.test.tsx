// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountSection } from '../AccountSection.tsx';

afterEach(cleanup);

const open = (onChangePassword: (current: string, next: string) => Promise<void>, onSignOut = vi.fn(async () => {})) => {
  render(<AccountSection onChangePassword={onChangePassword} onSignOut={onSignOut} />);
  fireEvent.click(screen.getByRole('button', { name: 'تغییر رمز' }));
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  return { onSignOut, fill, submit: () => fireEvent.click(screen.getByRole('button', { name: 'ثبت رمز تازه' })) };
};

it('sends the current and the new password, and says what happened to other devices', async () => {
  const change = vi.fn(async () => {});
  const { fill, submit } = open(change);
  fill('رمز فعلی', 'old-pass');
  fill('رمز تازه (حداقل ۶ کاراکتر)', 'new-pass');
  fill('تکرار رمز تازه', 'new-pass');
  submit();
  await screen.findByText(/رمز عوض شد/);
  expect(change).toHaveBeenCalledWith('old-pass', 'new-pass');
  expect(screen.queryByLabelText('رمز فعلی')).toBeNull();
  // The form is gone, so the keyboard has to stay somewhere inside the sheet.
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'تغییر رمز' }));
});

it('sends nothing when the two new passwords differ, and shows a refusal from the server', async () => {
  const change = vi.fn(async () => { throw new Error('رمز فعلی درست نیست.'); });
  const { fill, submit } = open(change);
  fill('رمز فعلی', 'old-pass');
  fill('رمز تازه (حداقل ۶ کاراکتر)', 'new-pass');
  fill('تکرار رمز تازه', 'new-pasS');
  submit();
  expect((await screen.findByRole('alert')).textContent).toContain('یکسان نیست');
  expect(change).not.toHaveBeenCalled();
  fill('تکرار رمز تازه', 'new-pass');
  submit();
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('رمز فعلی درست نیست.'));
});

it('signs out', () => {
  const { onSignOut } = open(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'خروج از حساب' }));
  expect(onSignOut).toHaveBeenCalledTimes(1);
});
