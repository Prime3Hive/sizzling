import { describe, expect, it } from 'vitest';
import {
  addDays, formatDate, formatDateTime, lagosDate, monthEnd, monthStart,
  parseYmd, periodRange, weekStart, ymd,
} from './dates';

describe('lagosDate', () => {
  it('uses the Lagos day, not the UTC day, in the first hour after midnight', () => {
    // 00:30 on 1 Dec in Lagos is 23:30 on 30 Nov in UTC.
    expect(lagosDate(new Date('2026-11-30T23:30:00Z'))).toBe('2026-12-01');
  });
  it('agrees with UTC for the rest of the day', () => {
    expect(lagosDate(new Date('2026-12-25T12:00:00Z'))).toBe('2026-12-25');
  });
});

describe('periodRange', () => {
  it('runs This Month for December from the 1st to the 31st', () => {
    expect(periodRange('current-month', '2026-12-25')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
  });
  it('handles a month end that crosses the year', () => {
    expect(periodRange('last-month', '2027-01-10')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
  });
  it('handles February in a leap year', () => {
    expect(periodRange('current-month', '2028-02-10')).toEqual({ start: '2028-02-01', end: '2028-02-29' });
  });
  it('runs a week Monday to Sunday', () => {
    // 25 Dec 2026 is a Friday.
    expect(periodRange('current-week', '2026-12-25')).toEqual({ start: '2026-12-21', end: '2026-12-27' });
    expect(weekStart('2026-12-27')).toBe('2026-12-21'); // Sunday belongs to the week before
  });
  it('covers the year and the quarter', () => {
    expect(periodRange('current-year', '2026-12-25')).toEqual({ start: '2026-01-01', end: '2026-12-31' });
    expect(periodRange('current-quarter', '2026-12-25')).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(periodRange('last-30-days', '2026-12-25')).toEqual({ start: '2026-11-26', end: '2026-12-25' });
  });
});

describe('calendar arithmetic', () => {
  it('adds days across a month end', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('finds month bounds with an offset', () => {
    expect(monthStart('2026-12-25', -1)).toBe('2026-11-01');
    expect(monthEnd('2026-12-25', -1)).toBe('2026-11-30');
  });
  it('round-trips a picker date without shifting the day', () => {
    expect(ymd(parseYmd('2026-12-01'))).toBe('2026-12-01');
    expect(ymd(new Date(2026, 11, 1))).toBe('2026-12-01');
  });
});

describe('formatDate', () => {
  it('shows a date-only string as written', () => {
    expect(formatDate('2026-12-08')).toBe('08 Dec 2026');
  });
  it('shows a timestamp on its Lagos day', () => {
    expect(formatDate('2026-11-30T23:30:00Z')).toBe('01 Dec 2026');
    expect(formatDateTime('2026-11-30T23:30:00Z')).toBe('01 Dec 2026, 00:30');
  });
  it('never throws on a missing or bad value', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate('not a date')).toBe('—');
    expect(formatDate('', 'n/a')).toBe('n/a');
  });
});
