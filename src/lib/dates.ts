// One place for calendar dates and how they are shown.
//
// The business runs on Africa/Lagos time (UTC+1, no daylight saving). A
// calendar date is a YYYY-MM-DD string and is never passed through
// `toISOString()`, which converts to UTC first: local midnight on 1 December
// becomes 30 November, which is how "This Month" came to start a day early.

export const APP_TIME_ZONE = 'Africa/Lagos';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number) => String(n).padStart(2, '0');

const lagosParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: APP_TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function partsInLagos(d: Date) {
  const out: Record<string, string> = {};
  for (const p of lagosParts.formatToParts(d)) out[p.type] = p.value;
  return { y: Number(out.year), m: Number(out.month), d: Number(out.day), hh: out.hour, mm: out.minute };
}

/** The Lagos calendar date of an instant, as YYYY-MM-DD. */
export function lagosDate(instant: Date = new Date()): string {
  const p = partsInLagos(instant);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

/** Today's date in Lagos, as YYYY-MM-DD. */
export const todayLagos = (): string => lagosDate(new Date());

/**
 * YYYY-MM-DD from a Date that stands for a calendar day, such as the value a
 * date picker returns (local midnight). Reads the local year, month and day.
 */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A YYYY-MM-DD string as a Date at local midnight, for date pickers. */
export function parseYmd(s: string): Date {
  const m = YMD.exec(s);
  if (!m) return new Date(NaN);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

// Calendar arithmetic is done on UTC fields so no timezone can shift a day.
const toUtc = (s: string): Date => {
  const m = YMD.exec(s);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : new Date(NaN);
};
const fromUtc = (d: Date): string => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** Add whole days to a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUtc(d);
}

/** First day of the month that is `offset` months from the month of `date`. */
export function monthStart(date: string, offset = 0): string {
  const d = toUtc(date);
  return fromUtc(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)));
}

/** Last day of the month that is `offset` months from the month of `date`. */
export function monthEnd(date: string, offset = 0): string {
  const d = toUtc(date);
  return fromUtc(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset + 1, 0)));
}

/** Monday of the week `date` falls in. Weeks run Monday to Sunday. */
export function weekStart(date: string): string {
  const dow = toUtc(date).getUTCDay(); // 0 = Sunday
  return addDays(date, -(dow === 0 ? 6 : dow - 1));
}

export type PeriodKey =
  | 'today' | 'current-week' | 'current-month' | 'last-month'
  | 'current-quarter' | 'current-year' | 'last-year' | 'last-30-days';

export interface DateRange { start: string; end: string }

/** A named reporting period as inclusive Lagos calendar dates. */
export function periodRange(key: PeriodKey, today: string = todayLagos()): DateRange {
  const year = Number(today.slice(0, 4));
  switch (key) {
    case 'today':
      return { start: today, end: today };
    case 'current-week': {
      const start = weekStart(today);
      return { start, end: addDays(start, 6) };
    }
    case 'last-month':
      return { start: monthStart(today, -1), end: monthEnd(today, -1) };
    case 'current-quarter': {
      const monthIndex = Number(today.slice(5, 7)) - 1;
      const first = `${year}-${pad(Math.floor(monthIndex / 3) * 3 + 1)}-01`;
      return { start: first, end: monthEnd(first, 2) };
    }
    case 'current-year':
      return { start: `${year}-01-01`, end: `${year}-12-31` };
    case 'last-year':
      return { start: `${year - 1}-01-01`, end: `${year - 1}-12-31` };
    case 'last-30-days':
      return { start: addDays(today, -29), end: today };
    case 'current-month':
    default:
      return { start: monthStart(today), end: monthEnd(today) };
  }
}

type DateInput = string | number | Date | null | undefined;

/** Year, month, day to show for a value: date-only strings are taken as they are. */
function displayParts(value: DateInput): { y: number; m: number; d: number; hh: string; mm: string } | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const m = YMD.exec(value);
    if (m) return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), hh: '00', mm: '00' };
  }
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return null;
  return partsInLagos(d);
}

// The display formats below are the portal's only ones (DEV-28). They match what
// the en-NG locale prints, written out by hand so every device shows the same
// text whatever locale data its browser ships.
//   short date   1 Jan 2027
//   long date    Friday, 1 January 2027
//   range        31 Aug – 7 Sep 2026
//   month        Oct 2026

const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The short date: 1 Jan 2027. */
export function formatDate(value: DateInput, fallback = '—'): string {
  const p = displayParts(value);
  return p ? `${p.d} ${MONTHS[p.m - 1]} ${p.y}` : fallback;
}

/** Date and time in Lagos: 1 Jan 2027, 14:05. */
export function formatDateTime(value: DateInput, fallback = '—'): string {
  const p = displayParts(value);
  return p ? `${p.d} ${MONTHS[p.m - 1]} ${p.y}, ${p.hh}:${p.mm}` : fallback;
}

/** The long date: Friday, 1 January 2027. */
export function formatLongDate(value: DateInput, fallback = '—'): string {
  const p = displayParts(value);
  if (!p) return fallback;
  const weekday = WEEKDAYS[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()];
  return `${weekday}, ${p.d} ${MONTHS_LONG[p.m - 1]} ${p.y}`;
}

/** A month: Oct 2026. */
export function formatMonth(value: DateInput, fallback = '—'): string {
  const p = displayParts(value);
  return p ? `${MONTHS[p.m - 1]} ${p.y}` : fallback;
}

/**
 * A period: 31 Aug – 7 Sep 2026. The year is written once when both ends share
 * it, and the month once when they share that too (3 – 9 Dec 2026).
 */
export function formatRange(start: DateInput, end: DateInput): string {
  const a = displayParts(start);
  const b = displayParts(end);
  if (!a || !b) return `${formatDate(start)} – ${formatDate(end)}`;
  if (a.y !== b.y) return `${formatDate(start)} – ${formatDate(end)}`;
  if (a.m !== b.m) return `${a.d} ${MONTHS[a.m - 1]} – ${formatDate(end)}`;
  if (a.d !== b.d) return `${a.d} – ${formatDate(end)}`;
  return formatDate(end);
}
