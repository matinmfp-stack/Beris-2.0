// The line beside the page name that says whether the person is inside their working hours.
import { describe, expect, it } from 'vitest';
import { shiftWordsFa } from '../policies.ts';

const shift = (startTime: string, endTime: string, daysOfWeek = [0, 1, 2, 3, 4, 5, 6]) => ({ startTime, endTime, daysOfWeek, timezone: 'Asia/Tehran' });

describe('the words for working hours', () => {
  it('say where the person stands first, and the hours in Persian digits after it', () => {
    expect(shiftWordsFa(shift('08:00', '17:00'), true)).toBe('در شیفت (۸:۰۰ تا ۱۷:۰۰)');
    expect(shiftWordsFa(shift('08:30', '17:00'), false)).toBe('خارج از شیفت (۸:۳۰ تا ۱۷:۰۰)');
  });

  it('say nothing of hours that cover every day from midnight to midnight: that is no limit', () => {
    expect(shiftWordsFa(shift('00:00', '23:59'), true)).toBe('');
    expect(shiftWordsFa(shift('00:00', '24:00'), true)).toBe('');
    // The same hours on some days only are a limit.
    expect(shiftWordsFa(shift('00:00', '23:59', [0, 1, 2]), false)).toBe('خارج از شیفت (۰:۰۰ تا ۲۳:۵۹)');
  });

  it('never begin or end with a number, so the separating dot of the bar is not read as a zero', () => {
    for (const words of [shiftWordsFa(shift('08:00', '17:00'), true), shiftWordsFa(shift('22:00', '06:00'), false)]) {
      expect(words).not.toMatch(/^[۰-۹0-9]|[۰-۹0-9]$/);
    }
  });
});
