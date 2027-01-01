// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MoneyInput } from '../forms/MoneyInput.tsx';
import { QuantityInput } from '../forms/QuantityInput.tsx';
import { goToUnreadNumber } from '../forms/TypedNumberInput.tsx';

afterEach(cleanup);

function setup(kind: 'money' | 'quantity', start: number | null, min?: number) {
  const seen = vi.fn();
  function Form() {
    const [value, setValue] = useState<number | null>(start);
    const change = (next: number | null) => { seen(next); setValue(next); };
    return (
      <form data-testid="form">
        {kind === 'money'
          ? <MoneyInput label="مبلغ" valueRial={value} onChange={change} />
          : <QuantityInput label="تعداد" unit="عدد" min={min} value={value} onChange={change} />}
        <button type="button" onClick={() => setValue(70)}>پر کن</button>
      </form>
    );
  }
  render(<Form />);
  return { seen, field: screen.getByRole('textbox') as HTMLInputElement };
}
/** One key press, as the browser reports it. */
const press = (field: HTMLInputElement, value: string, inputType = 'insertText') =>
  fireEvent.input(field, { target: { value }, inputType });

describe('DSN-10, DSN-11: money and quantity fields', () => {
  it('selects what is there on focus, so typing 5 over 1 gives 5 and not 15', () => {
    const { field, seen } = setup('quantity', 1, 1);
    field.focus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 1]);
    press(field, '5');
    expect(seen).toHaveBeenLastCalledWith(5);
    press(field, '', 'deleteContentBackward');
    expect(seen).toHaveBeenLastCalledWith(null);
    expect(field.value).toBe('');
  });

  it('takes toman and gives rial, with separators while typing', () => {
    const { field, seen } = setup('money', null);
    expect(screen.getByLabelText('مبلغ (تومان)')).toBe(field);
    for (const text of ['۱', '۱۲', '۱۲۵', '۱۲۵۰']) press(field, text);
    expect(seen).toHaveBeenLastCalledWith(12_500);
    expect(field.value).toBe('۱٬۲۵۰');
    press(field, '۱٬۲۵', 'deleteContentBackward');
    expect(field.value).toBe('۱۲۵');
    expect(seen).toHaveBeenLastCalledWith(1_250);
  });

  it('keeps a refused text on screen, says why after leaving the field, and gives the form null', () => {
    const { field, seen } = setup('quantity', 1, 1);
    press(field, '2');
    press(field, '2.');
    press(field, '2.5');
    expect(seen).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(field);
    expect(field.value).toBe('2.5');
    expect(screen.getByRole('alert').textContent).toContain('عدد صحیح');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect((screen.getByTestId('form') as HTMLFormElement).checkValidity()).toBe(false);
    expect(goToUnreadNumber(screen.getByTestId('form'))).toBe(true);
    press(field, '2');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(goToUnreadNumber(screen.getByTestId('form'))).toBe(false);
  });

  it('does not raise a number that is too small, and does not read a doubtful paste', () => {
    const { field, seen } = setup('quantity', 1, 1);
    press(field, '0');
    fireEvent.blur(field);
    expect(field.value).toBe('0');
    expect(screen.getByRole('alert').textContent).toContain('دست‌کم ۱');
    expect(seen).toHaveBeenLastCalledWith(null);
    press(field, '۱٬۲۵', 'insertFromPaste');
    expect(field.value).toBe('۱٬۲۵');
    fireEvent.blur(field);
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('shows the number the form sets, and the rial inside a toman exactly', () => {
    const { field } = setup('money', 123_456);
    expect(field.value).toBe('۱۲٬۳۴۵٫۶');
    fireEvent.click(screen.getByRole('button', { name: 'پر کن' }));
    expect(field.value).toBe('۷');
  });

  it('is a text field, so the mouse wheel cannot change it', () => {
    const { field } = setup('money', 500_000);
    expect(field.type).toBe('text');
    expect(field.inputMode).toBe('decimal');
  });
});
