import { describe, expect, it } from 'vitest';
import {
  builtInDates, easterSunday, expandCustom, islamicDatesIn, mergeEntries, nthWeekday, whenLabel,
  type CalendarEventRow,
} from './calendarDates';

const find = (year: number, title: string) => builtInDates(year).filter((e) => e.title === title);

describe('counted dates', () => {
  it('finds Easter', () => {
    expect(easterSunday(2025)).toBe('2025-04-20');
    expect(easterSunday(2026)).toBe('2026-04-05');
    expect(easterSunday(2027)).toBe('2027-03-28');
  });

  it('finds the nth weekday of a month', () => {
    expect(nthWeekday(2026, 6, 0, 3)).toBe('2026-06-21'); // 3rd Sunday of June
    expect(nthWeekday(2026, 11, 4, 4)).toBe('2026-11-26'); // 4th Thursday of November
  });
});

describe('built-in dates', () => {
  it('puts Black Friday after the fourth Thursday of November', () => {
    expect(find(2025, 'Black Friday')[0].start).toBe('2025-11-28');
    expect(find(2026, 'Black Friday')[0].start).toBe('2026-11-27');
    expect(find(2027, 'Black Friday')[0].start).toBe('2027-11-26');
  });

  it('runs Customer Service Week Monday to Friday in the first full week of October', () => {
    expect(find(2025, 'Customer Service Week')[0]).toMatchObject({ start: '2025-10-06', end: '2025-10-10' });
    expect(find(2026, 'Customer Service Week')[0]).toMatchObject({ start: '2026-10-05', end: '2026-10-09' });
    expect(find(2027, 'Customer Service Week')[0]).toMatchObject({ start: '2027-10-04', end: '2027-10-08' });
  });

  it('runs Lent from Ash Wednesday to Holy Saturday', () => {
    expect(find(2026, 'Lent')[0]).toMatchObject({ start: '2026-02-18', end: '2026-04-04' });
    expect(find(2027, 'Lent')[0]).toMatchObject({ start: '2027-02-10', end: '2027-03-27' });
  });

  it('hangs Good Friday and Easter Monday off Easter', () => {
    expect(find(2027, 'Good Friday')[0].start).toBe('2027-03-26');
    expect(find(2027, 'Easter Monday')[0].start).toBe('2027-03-29');
  });

  it('gives the expected Islamic dates and marks them as expected', () => {
    expect(islamicDatesIn(2026, 10, 1)).toEqual(['2026-03-20']);
    const ramadan = find(2027, 'Ramadan')[0];
    expect(ramadan).toMatchObject({ start: '2027-02-08', end: '2027-03-08', tentative: true });
    expect(find(2027, 'Eid al-Fitr (Sallah)')[0]).toMatchObject({ start: '2027-03-09', end: '2027-03-10', tentative: true });
    expect(find(2027, 'Eid al-Adha (Sallah)')[0].start).toBe('2027-05-16');
  });

  it('shows Ramadan twice in a year it begins twice', () => {
    expect(find(2030, 'Ramadan')).toHaveLength(2);
  });

  it('says so when a fixed holiday lands on a weekend', () => {
    // 1 May 2027 is a Saturday; 1 Jan 2027 is a Friday.
    expect(find(2027, 'Workers’ Day')[0].note).toMatch(/weekend/);
    expect(find(2027, 'New Year’s Day')[0].note).toBeUndefined();
  });

  it('has no two entries with the same id', () => {
    const ids = builtInDates(2030).map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('company dates', () => {
  const row = (over: Partial<CalendarEventRow>): CalendarEventRow => ({
    id: 'a', title: 'Founders’ Day', starts_on: '2026-07-10', ends_on: '2026-07-11',
    category: 'company', repeats_yearly: false, note: null, ...over,
  });

  it('keeps a one-off date in its own year', () => {
    expect(expandCustom([row({})], [2026, 2027])).toHaveLength(1);
  });

  it('repeats a yearly date from the year it starts, keeping its length', () => {
    const out = expandCustom([row({ repeats_yearly: true })], [2025, 2026, 2027]);
    expect(out.map((e) => [e.start, e.end])).toEqual([['2026-07-10', '2026-07-11'], ['2027-07-10', '2027-07-11']]);
  });

  it('lets a confirmed date replace the expected one of the same name', () => {
    const confirmed = expandCustom([row({
      id: 'b', title: 'Eid al-Fitr', starts_on: '2027-03-10', ends_on: '2027-03-11', category: 'holiday',
    })], [2027]);
    const fitr = mergeEntries(builtInDates(2027), confirmed).filter((e) => e.title.startsWith('Eid al-Fitr'));
    expect(fitr).toHaveLength(1);
    expect(fitr[0]).toMatchObject({ start: '2027-03-10', customId: 'b' });
  });
});

describe('whenLabel', () => {
  const lent = builtInDates(2027).find((e) => e.title === 'Lent')!;
  it('counts down, and says Now inside a period', () => {
    expect(whenLabel(lent, '2027-02-09')).toBe('Tomorrow');
    expect(whenLabel(lent, '2027-02-20')).toBe('Now');
    expect(whenLabel(lent, '2027-01-31')).toBe('In 10 days');
    expect(whenLabel(lent, '2027-04-01')).toBe('Past');
  });
});
