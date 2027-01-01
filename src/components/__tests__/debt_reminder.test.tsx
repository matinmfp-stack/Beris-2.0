// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Party, PartyBalanceSummary } from '../../engine/types.ts';
import { DebtReminder } from '../DebtReminder.tsx';

afterEach(cleanup);

const party = (id: string, name: string) => ({ id, name, phone: '09120000000', type: 'customer' }) as Party;
const owes = (currentRial: number, lateRial = 0) =>
  ({
    netReceivableRial: currentRial + lateRial, maxOverdueDays: lateRial > 0 ? 12 : 0,
    aging: { currentRial, days1To30Rial: lateRial, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0 },
  }) as unknown as PartyBalanceSummary;
const text = () => (screen.getByRole('textbox') as HTMLTextAreaElement).value;

describe('SAL-24, FIN-25: a reminder of a debt', () => {
  it('is not offered for somebody who owes nothing, above all not when we owe them', () => {
    const { rerender } = render(<DebtReminder party={party('p', 'پخش نمونه')} balance={owes(-118_000_000)} onSave={vi.fn()} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(/به شما بدهی ندارد/)).toBeTruthy();
    rerender(<DebtReminder party={party('p', 'پخش نمونه')} balance={owes(0)} onSave={vi.fn()} />);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('speaks of a passed due date only when one has passed, and then of that part', () => {
    const { rerender } = render(<DebtReminder party={party('p', 'الف')} balance={owes(50_000_000)} onSave={vi.fn()} />);
    expect((screen.getByRole('button', { name: 'قاطع' }) as HTMLButtonElement).disabled).toBe(true);
    expect(text()).toContain('۵٬۰۰۰٬۰۰۰ تومان');
    rerender(<DebtReminder party={party('p', 'الف')} balance={owes(50_000_000, 20_000_000)} onSave={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'قاطع' }));
    expect(text()).toContain('سررسید گذشته');
    expect(text()).toContain('۲٬۰۰۰٬۰۰۰ تومان');
  });

  it('never carries the words written for one party over to the next', () => {
    const { rerender } = render(<DebtReminder party={party('a', 'الف')} balance={owes(10_000_000)} onSave={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'الف عزیز، بدهی شما' } });
    rerender(<DebtReminder party={party('b', 'ب')} balance={owes(10_000_000)} onSave={vi.fn()} />);
    expect(text()).not.toContain('الف عزیز');
  });

  it('says that the person sends it, and saves the words as they stand', async () => {
    const save = vi.fn(async () => {});
    render(<DebtReminder party={party('p', 'الف')} balance={owes(10_000_000)} onSave={save} />);
    expect(screen.getByText(/بریس خودش پیام نمی‌فرستد/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /ارسال/ })).toBeNull();
    const words = text();
    expect(screen.getByRole('link', { name: 'باز کردن در پیامک' }).getAttribute('href')).toBe(`sms:09120000000?body=${encodeURIComponent(words)}`);
    fireEvent.click(screen.getByRole('button', { name: 'ثبت و کپی متن' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('sms', 'رسمی', words));
  });
});
