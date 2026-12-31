// The dates the company calendar knows without being told: Nigerian public
// holidays, the fasting periods, and the trading dates a food business plans
// around (Valentine's, Customer Service Week, Black Friday and the like).
//
// Nothing here is a table of years. Every date is worked out for the year
// asked for, so the calendar does not run out:
//  - fixed dates are a month and a day;
//  - "the 3rd Sunday of June" style dates are counted;
//  - Easter is computed, and Lent, Good Friday and Easter Monday hang off it;
//  - Islamic dates are read from the Umm al-Qura calendar that ships with the
//    browser. They are the expected dates: in Nigeria the day is confirmed by
//    the moon sighting and can land a day either side, so they are marked
//    `tentative` and the screen says so. An admin can add the confirmed date.
//
// All dates are YYYY-MM-DD strings (see src/lib/dates.ts for why).

import { addDays } from './dates';

export type CalendarKind = 'holiday' | 'observance' | 'event' | 'company' | 'birthday';

export interface CalendarEntry {
  id: string;
  kind: CalendarKind;
  title: string;
  /** First day, YYYY-MM-DD. */
  start: string;
  /** Last day, inclusive. Equal to `start` for a single day. */
  end: string;
  /** One line on what the date is. */
  note?: string;
  /** Expected, to be confirmed (moon sighting). */
  tentative?: boolean;
  /** Where the entry opens, if it has a page of its own. */
  href?: string;
  /** A row of calendar_events: can be edited by those allowed to. */
  customId?: string;
}

export const KIND_LABEL: Record<CalendarKind, string> = {
  holiday: 'Public holiday',
  observance: 'Recognised date',
  event: 'Booked event',
  company: 'Company date',
  birthday: 'Birthday',
};

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const DAY_MS = 86_400_000;

/** Day of the week of a YYYY-MM-DD date: 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** The nth (1-based) given weekday of a month. `month` is 1-12. */
export function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  const first = weekdayOf(iso(year, month, 1));
  const day = 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  return iso(year, month, day);
}

/** Easter Sunday in the Gregorian calendar (the "anonymous" algorithm). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(year, month, day);
}

// ── Islamic calendar ─────────────────────────────────────────────────────────

let hijriFormat: Intl.DateTimeFormat | null | undefined;

function hijri(): Intl.DateTimeFormat | null {
  if (hijriFormat !== undefined) return hijriFormat;
  try {
    const f = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
      day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'UTC',
    });
    // A runtime without the calendar silently falls back to Gregorian.
    hijriFormat = f.resolvedOptions().calendar === 'islamic-umalqura' ? f : null;
  } catch {
    hijriFormat = null;
  }
  return hijriFormat;
}

function hijriOf(date: string): { month: number; day: number } | null {
  const f = hijri();
  if (!f) return null;
  let month = 0;
  let day = 0;
  for (const p of f.formatToParts(new Date(`${date}T00:00:00Z`))) {
    if (p.type === 'month') month = Number(p.value);
    if (p.type === 'day') day = Number(p.value);
  }
  return month && day ? { month, day } : null;
}

/**
 * Every Gregorian date in `year` that is the given Islamic month and day. The
 * Islamic year is about 11 days shorter, so now and then a date falls twice in
 * one Gregorian year (Ramadan begins twice in 2030).
 */
export function islamicDatesIn(year: number, month: number, day: number): string[] {
  const out: string[] = [];
  if (!hijri()) return out;
  for (let date = iso(year, 1, 1); date.startsWith(String(year)); date = addDays(date, 1)) {
    const h = hijriOf(date);
    if (h && h.month === month && h.day === day) out.push(date);
  }
  return out;
}

/** The last day of the Islamic month that `firstDay` opens (29 or 30 days long). */
function islamicMonthEnd(firstDay: string): string {
  const month = hijriOf(firstDay)?.month;
  let last = firstDay;
  for (let i = 1; i <= 30; i++) {
    const next = addDays(firstDay, i);
    if (hijriOf(next)?.month !== month) break;
    last = next;
  }
  return last;
}

// ── The built-in dates ───────────────────────────────────────────────────────

const MOON = 'Expected date. The day is confirmed by the moon sighting and can move by a day.';
const WEEKEND = ' Falls on a weekend: the government usually declares the next working day a holiday.';

const cache = new Map<number, CalendarEntry[]>();

/** Public holidays and recognised dates that start in `year`. */
export function builtInDates(year: number): CalendarEntry[] {
  const hit = cache.get(year);
  if (hit) return hit;

  const out: CalendarEntry[] = [];
  const add = (
    kind: 'holiday' | 'observance', key: string, title: string, start: string,
    opts: { end?: string; note?: string; tentative?: boolean } = {},
  ) => {
    let note = opts.note;
    if (kind === 'holiday' && !opts.end && !opts.tentative && [0, 6].includes(weekdayOf(start))) {
      note = `${note ?? ''}${WEEKEND}`.trim();
    }
    out.push({
      id: `${kind}:${key}:${start}`, kind, title, start, end: opts.end ?? start,
      note, tentative: opts.tentative,
    });
  };

  const easter = easterSunday(year);

  // Public holidays in Nigeria.
  add('holiday', 'new-year', 'New Year’s Day', iso(year, 1, 1));
  add('holiday', 'good-friday', 'Good Friday', addDays(easter, -2));
  add('holiday', 'easter-monday', 'Easter Monday', addDays(easter, 1));
  add('holiday', 'workers-day', 'Workers’ Day', iso(year, 5, 1));
  add('holiday', 'democracy-day', 'Democracy Day', iso(year, 6, 12));
  add('holiday', 'independence-day', 'Independence Day', iso(year, 10, 1));
  add('holiday', 'christmas', 'Christmas Day', iso(year, 12, 25));
  add('holiday', 'boxing-day', 'Boxing Day', iso(year, 12, 26));
  for (const d of islamicDatesIn(year, 10, 1)) {
    add('holiday', 'eid-al-fitr', 'Eid al-Fitr (Sallah)', d, {
      end: addDays(d, 1), tentative: true, note: `End of Ramadan. Two days of holiday. ${MOON}`,
    });
  }
  for (const d of islamicDatesIn(year, 12, 10)) {
    add('holiday', 'eid-al-adha', 'Eid al-Adha (Sallah)', d, {
      end: addDays(d, 1), tentative: true, note: `Festival of sacrifice. Two days of holiday. ${MOON}`,
    });
  }
  for (const d of islamicDatesIn(year, 3, 12)) {
    add('holiday', 'maulud', 'Eid-el-Maulud', d, {
      tentative: true, note: `Birthday of the Prophet Muhammad. ${MOON}`,
    });
  }

  // Fasting periods.
  for (const d of islamicDatesIn(year, 9, 1)) {
    add('observance', 'ramadan', 'Ramadan', d, {
      end: islamicMonthEnd(d), tentative: true,
      note: `Muslim month of fasting, dawn to sunset. Orders move to the evening meal (iftar). ${MOON}`,
    });
  }
  add('observance', 'lent', 'Lent', addDays(easter, -46), {
    end: addDays(easter, -1),
    note: 'Christian fasting period, from Ash Wednesday to the day before Easter.',
  });

  // Religious dates that are not public holidays.
  add('observance', 'palm-sunday', 'Palm Sunday', addDays(easter, -7));
  add('observance', 'easter', 'Easter Sunday', easter);
  for (const d of islamicDatesIn(year, 12, 9)) {
    add('observance', 'arafat', 'Day of Arafat', d, { tentative: true, note: `The day before Eid al-Adha. ${MOON}` });
  }
  for (const d of islamicDatesIn(year, 1, 1)) {
    add('observance', 'islamic-new-year', 'Islamic New Year', d, { tentative: true, note: MOON });
  }
  add('observance', 'christmas-eve', 'Christmas Eve', iso(year, 12, 24));
  add('observance', 'new-years-eve', 'New Year’s Eve', iso(year, 12, 31), { note: 'Crossover night.' });

  // Trading and customer dates.
  add('observance', 'valentines', 'Valentine’s Day', iso(year, 2, 14));
  add('observance', 'womens-day', 'International Women’s Day', iso(year, 3, 8));
  add('observance', 'mothering-sunday', 'Mothering Sunday', addDays(easter, -21), {
    note: 'The fourth Sunday of Lent, kept as Mother’s Day by most churches in Nigeria.',
  });
  add('observance', 'mothers-day', 'Mother’s Day', nthWeekday(year, 5, 0, 2), {
    note: 'The second Sunday of May, the international date.',
  });
  add('observance', 'childrens-day', 'Children’s Day', iso(year, 5, 27));
  add('observance', 'food-safety-day', 'World Food Safety Day', iso(year, 6, 7));
  add('observance', 'fathers-day', 'Father’s Day', nthWeekday(year, 6, 0, 3));
  add('observance', 'jollof-day', 'World Jollof Rice Day', iso(year, 8, 22));
  const csw = nthWeekday(year, 10, 1, 1);
  add('observance', 'customer-service-week', 'Customer Service Week', csw, {
    end: addDays(csw, 4), note: 'The first full week of October, Monday to Friday.',
  });
  add('observance', 'teachers-day', 'World Teachers’ Day', iso(year, 10, 5));
  add('observance', 'food-day', 'World Food Day', iso(year, 10, 16));
  add('observance', 'chefs-day', 'International Chefs Day', iso(year, 10, 20));
  const blackFriday = addDays(nthWeekday(year, 11, 4, 4), 1);
  add('observance', 'black-friday', 'Black Friday', blackFriday, {
    note: 'The Friday after the fourth Thursday of November. Many sellers run offers all week.',
  });
  add('observance', 'cyber-monday', 'Cyber Monday', addDays(blackFriday, 3));
  add('observance', 'armed-forces-day', 'Armed Forces Remembrance Day', iso(year, 1, 15));

  out.sort(byStart);
  cache.set(year, out);
  return out;
}

// ── Company dates kept in the database ───────────────────────────────────────

export type CustomCategory = 'company' | 'holiday' | 'observance';

export interface CalendarEventRow {
  id: string;
  title: string;
  starts_on: string;
  ends_on: string;
  category: CustomCategory;
  repeats_yearly: boolean;
  note: string | null;
}

/** The same month and day in another year; 29 Feb is kept on 28 Feb in common years. */
function inYear(date: string, year: number): string {
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return iso(year, m, m === 2 && d === 29 && !leap ? 28 : d);
}

/** A saved date as calendar entries: once, or once for each year asked for. */
export function expandCustom(rows: CalendarEventRow[], years: number[]): CalendarEntry[] {
  const out: CalendarEntry[] = [];
  for (const r of rows) {
    const length = Math.max(0, daysBetween(r.starts_on, r.ends_on));
    const firstYear = Number(r.starts_on.slice(0, 4));
    const starts = r.repeats_yearly
      ? years.filter((y) => y >= firstYear).map((y) => inYear(r.starts_on, y))
      : [r.starts_on];
    for (const start of starts) {
      out.push({
        id: `custom:${r.id}:${start}`, kind: r.category, title: r.title, start, end: addDays(start, length),
        note: r.note ?? undefined, customId: r.id,
      });
    }
  }
  return out;
}

// ── Reading a list of entries ────────────────────────────────────────────────

const KIND_ORDER: CalendarKind[] = ['holiday', 'event', 'company', 'observance', 'birthday'];

export function byStart(a: CalendarEntry, b: CalendarEntry): number {
  return a.start.localeCompare(b.start)
    || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
    || a.title.localeCompare(b.title);
}

export const covers = (e: CalendarEntry, date: string): boolean => e.start <= date && date <= e.end;

export const overlaps = (e: CalendarEntry, start: string, end: string): boolean => e.start <= end && e.end >= start;

/**
 * A date an admin has saved replaces the built-in one of the same name that
 * year: when the moon sighting moves Eid, the confirmed date is added and the
 * expected one is not shown beside it.
 */
export function mergeEntries(builtIn: CalendarEntry[], custom: CalendarEntry[]): CalendarEntry[] {
  const key = (e: CalendarEntry) => `${e.title.trim().toLowerCase().replace(/[’']/g, '').replace(/\s*\(.*\)$/, '')}`;
  const near = (a: CalendarEntry, b: CalendarEntry) => Math.abs(daysBetween(a.start, b.start)) <= 45;
  const kept = builtIn.filter((b) => !custom.some((c) => key(c) === key(b) && near(b, c)));
  return [...kept, ...custom].sort(byStart);
}

/** "Today", "Tomorrow", "In 5 days", "In 3 weeks"; "Now" while a period is running. */
export function whenLabel(e: CalendarEntry, today: string): string {
  if (covers(e, today)) return e.start === e.end ? 'Today' : 'Now';
  const days = daysBetween(today, e.start);
  if (days < 0) return 'Past';
  if (days === 1) return 'Tomorrow';
  if (days < 14) return `In ${days} days`;
  if (days < 60) return `In ${Math.round(days / 7)} weeks`;
  return `In ${Math.round(days / 30.44)} months`;
}
