// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DateInput } from '../forms/DateInput.tsx';

afterEach(cleanup);

function open(start = '2027-01-01', over: Partial<Parameters<typeof DateInput>[0]> = {}) {
  const onChange = vi.fn();
  function Form() {
    const [value, setValue] = useState(start);
    return <DateInput label="تاریخ سند" value={value} onChange={(iso) => { setValue(iso); onChange(iso); }} {...over} />;
  }
  render(<Form />);
  return onChange;
}
const field = () => screen.getByLabelText('تاریخ سند') as HTMLInputElement;
const type = (value: string) => { fireEvent.change(field(), { target: { value } }); fireEvent.blur(field()); };

describe('DSN-04: dates are asked for in the Persian calendar', () => {
  it('shows the stored day in the Persian calendar and keeps what is typed as the same day', () => {
    const onChange = open();
    expect(field().value).toBe('۱۴۰۵/۱۰/۱۱');
    // The browser's own field made the year 1020 of this.
    type('1405/10/20');
    expect(onChange).toHaveBeenLastCalledWith('2027-01-10');
    expect(field().value).toBe('۱۴۰۵/۱۰/۲۰');
  });

  it('leaves a date that is not in the calendar on screen with the reason, and gives the form none', () => {
    const onChange = open();
    type('1405/12/30');
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(field().value).toBe('1405/12/30');
    expect(screen.getByRole('alert').textContent).toBe('این تاریخ در تقویم نیست.');
    expect(field().validity.valid).toBe(false);
  });

  it('refuses a day outside the allowed days and names the limit', () => {
    const onChange = open('2027-01-01', { min: '2026-12-22', max: '2027-01-01' });
    type('1405/10/12');
    expect(screen.getByRole('alert').textContent).toContain('۱۴۰۵/۱۰/۱۱');
    expect(onChange).toHaveBeenLastCalledWith('');
    type('1405/09/30');
    expect(screen.getByRole('alert').textContent).toContain('۱۴۰۵/۱۰/۰۱');
  });

  it('follows the form when it changes the date itself', () => {
    const { rerender } = render(<DateInput ariaLabel="روز" value="2027-01-01" onChange={() => {}} />);
    rerender(<DateInput ariaLabel="روز" value="" onChange={() => {}} />);
    expect((screen.getByLabelText('روز') as HTMLInputElement).value).toBe('');
  });

  it('has a calendar that the keyboard can use: left is the next day, as the row runs from the right', () => {
    const onChange = open();
    fireEvent.click(screen.getByRole('button', { name: 'تقویم تاریخ سند' }));
    expect(screen.getByText('دی ۱۴۰۵')).toBeTruthy();
    const day = () => screen.getByRole('button', { name: 'جمعه ۱۱ دی ۱۴۰۵' });
    expect(day().getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(day(), { key: 'ArrowLeft' });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('شنبه ۱۲ دی ۱۴۰۵');
    fireEvent.keyDown(document.activeElement!, { key: 'PageDown' });
    expect(screen.getByText('بهمن ۱۴۰۵')).toBeTruthy();
    fireEvent.click(document.activeElement!);
    expect(onChange).toHaveBeenLastCalledWith('2027-02-01');
    expect(screen.queryByText('بهمن ۱۴۰۵')).toBeNull();
    expect(field().value).toBe('۱۴۰۵/۱۱/۱۲');
  });

  it('does not offer days outside the limits in the calendar', () => {
    open('2027-01-01', { max: '2027-01-01' });
    fireEvent.click(screen.getByRole('button', { name: 'تقویم تاریخ سند' }));
    expect((screen.getByRole('button', { name: 'شنبه ۱۲ دی ۱۴۰۵' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('no form asks with the Gregorian field of the browser', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const wrong = (fs.readdirSync(root, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.tsx') && !/__tests__|prototype|forms\/DateInput/.test(f))
      .filter((f) => /type="date"/.test(fs.readFileSync(path.join(root, f), 'utf8')));
    expect(wrong).toEqual([]);
  });
});
