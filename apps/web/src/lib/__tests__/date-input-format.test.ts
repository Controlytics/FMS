import { describe, it, expect } from 'vitest';
import {
  formatDay, formatClock, formatPattern, parseDayText, parseClockText, textToValue, valueToText, rangeProblem,
} from '../date-input-format';
import { formatDateValue, formatTimeValue } from '@/hooks/use-datetime-format';

/**
 * The text of the app's date boxes follows Config -> Date & Time (2026-12-01).
 * Locked here per format, against the SAME strings the rest of the app renders
 * (hooks/use-datetime-format.ts), so a box never disagrees with the label beside it.
 */
const FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD-MMM-YYYY', 'MMM DD, YYYY'] as const;
const DAY = { y: 2026, m: 9, d: 5 };
const EXPECTED: Record<(typeof FORMATS)[number], string> = {
  'DD/MM/YYYY': '05/09/2026',
  'MM/DD/YYYY': '09/05/2026',
  'YYYY-MM-DD': '2026-09-05',
  'DD-MMM-YYYY': '05-Sep-2026',
  'MMM DD, YYYY': 'Sep 05, 2026',
};

describe.each(FORMATS)('date format %s', (dateFormat) => {
  const f12 = { dateFormat, timeFormat: '12-hour' };
  const f24 = { dateFormat, timeFormat: '24-hour' };

  it('formats a day exactly as the app\'s formatDate does', () => {
    expect(formatDay(DAY, dateFormat)).toBe(EXPECTED[dateFormat]);
    // 06:30 UTC = noon in Kolkata, same day: the hook renders the same string.
    expect(formatDateValue(new Date('2026-09-05T06:30:00Z'), dateFormat, 'Asia/Kolkata')).toBe(EXPECTED[dateFormat]);
  });

  it('reads back what it writes, and the value form in every format', () => {
    expect(parseDayText(EXPECTED[dateFormat], dateFormat)).toEqual(DAY);
    expect(parseDayText('2026-09-05', dateFormat)).toEqual(DAY);
    expect(textToValue(EXPECTED[dateFormat], 'date', f12)).toEqual({ ok: true, value: '2026-09-05' });
  });

  it('date + time, 12- and 24-hour', () => {
    expect(valueToText('2026-09-05T21:07', 'datetime', f12)).toBe(`${EXPECTED[dateFormat]} 09:07 PM`);
    expect(valueToText('2026-09-05T21:07', 'datetime', f24)).toBe(`${EXPECTED[dateFormat]} 21:07`);
    expect(textToValue(`${EXPECTED[dateFormat]} 09:07 PM`, 'datetime', f12)).toEqual({ ok: true, value: '2026-09-05T21:07' });
    expect(textToValue(`${EXPECTED[dateFormat]} 21:07`, 'datetime', f24)).toEqual({ ok: true, value: '2026-09-05T21:07' });
    expect(textToValue('2026-09-05T21:07', 'datetime', f12)).toEqual({ ok: true, value: '2026-09-05T21:07' });
  });

  it('the placeholder names the pattern', () => {
    expect(formatPattern('date', f12)).toBe(dateFormat);
    expect(formatPattern('datetime', f12)).toBe(`${dateFormat} hh:mm AM`);
    expect(formatPattern('datetime', f24)).toBe(`${dateFormat} HH:mm`);
  });
});

describe('the clock', () => {
  it('matches formatTimeValue in both formats', () => {
    const at = new Date('2026-09-05T15:37:00Z'); // 21:07 in Kolkata
    expect(formatClock({ h: 21, mi: 7 }, '12-hour')).toBe(formatTimeValue(at, '12-hour', 'Asia/Kolkata'));
    expect(formatClock({ h: 21, mi: 7 }, '24-hour')).toBe(formatTimeValue(at, '24-hour', 'Asia/Kolkata'));
    expect(formatClock({ h: 0, mi: 5 }, '12-hour')).toBe('12:05 AM');
    expect(formatClock({ h: 12, mi: 0 }, '12-hour')).toBe('12:00 PM');
  });

  it('12-hour does not guess an ambiguous hour; 13-23 and 00 are unambiguous', () => {
    expect(parseClockText('10:30', '12-hour')).toBeNull();
    expect(parseClockText('10:30 pm', '12-hour')).toEqual({ h: 22, mi: 30 });
    expect(parseClockText('12:00 AM', '12-hour')).toEqual({ h: 0, mi: 0 });
    expect(parseClockText('13:15', '12-hour')).toEqual({ h: 13, mi: 15 });
    expect(parseClockText('10:30', '24-hour')).toEqual({ h: 10, mi: 30 });
    expect(parseClockText('13:00 PM', '24-hour')).toBeNull();
    expect(parseClockText('24:00', '24-hour')).toBeNull();
    expect(textToValue('09:07 PM', 'time', { dateFormat: 'DD/MM/YYYY', timeFormat: '12-hour' })).toEqual({ ok: true, value: '21:07' });
  });
});

describe('invalid and empty text', () => {
  const f = { dateFormat: 'DD/MM/YYYY', timeFormat: '12-hour' };
  it.each([
    ['31/02/2026', 'date'], ['05/13/2026', 'date'], ['5/9/26', 'date'], ['05/09', 'date'], ['hello', 'date'],
    ['05/09/2026', 'datetime'], ['05/09/2026 25:00', 'datetime'], ['05/09/2026 10:30', 'datetime'],
  ] as const)('%s (%s) is not a value', (text, mode) => {
    expect(textToValue(text, mode, f)).toEqual({ ok: false });
  });

  it('blank is a valid, empty value; an empty or unreadable value shows nothing', () => {
    expect(textToValue('   ', 'date', f)).toEqual({ ok: true, value: '' });
    expect(valueToText('', 'date', f)).toBe('');
    expect(valueToText('not-a-date', 'datetime', f)).toBe('');
  });

  it('month names are read in any case', () => {
    expect(parseDayText('5-sep-2026', 'DD-MMM-YYYY')).toEqual(DAY);
    expect(parseDayText('SEPT 5 2026', 'MMM DD, YYYY')).toEqual(DAY);
    expect(parseDayText('5-Xyz-2026', 'DD-MMM-YYYY')).toBeNull();
  });
});

describe('rangeProblem', () => {
  it('compares value-form strings; a date-only bound covers its whole day', () => {
    expect(rangeProblem('2026-01-10', '2026-01-10', '2026-01-31')).toBeNull();
    expect(rangeProblem('2026-01-09', '2026-01-10')).toBe('min');
    expect(rangeProblem('2026-02-01', undefined, '2026-01-31')).toBe('max');
    expect(rangeProblem('2026-01-31T23:59', undefined, '2026-01-31')).toBeNull();
    expect(rangeProblem('2026-01-15T07:00', '2026-01-15T08:00')).toBe('min');
    expect(rangeProblem('', '2026-01-10')).toBeNull();
  });
});
