// SMS: the parts that need no network. Phone numbers, how long a message is,
// the fields a message can carry, and reading numbers out of pasted text or a
// spreadsheet.
//
// normalisePhone and smsLength say the same as fn_sms_phone and
// fn_sms_segments in supabase/migrations/20261229200000_sms.sql. The database
// has the last word; these are so the screen can answer while someone types.

// ── Phone numbers ────────────────────────────────────────────────────────────

const PHONE_RUN = /(?:\+|00)?\d[\d\s().-]{7,}\d/g;

function readNumber(raw: string): string | null {
  const intl = /^(\+|00)/.test(raw);
  let d = raw.replace(/\D/g, '');
  if (raw.startsWith('00')) d = d.slice(2);
  if (/^2340[789][01]\d{8}$/.test(d)) d = `234${d.slice(4)}`;
  if (/^234[789][01]\d{8}$/.test(d)) return d;
  if (!intl && /^0[789][01]\d{8}$/.test(d)) return `234${d.slice(1)}`;
  if (!intl && /^[789][01]\d{8}$/.test(d)) return `234${d}`;
  if (intl && !d.startsWith('234') && /^[1-9]\d{7,14}$/.test(d)) return d;
  return null;
}

/** Every number in a piece of text, in the order written. */
export function phonesIn(text: unknown): { phone: string; written: string }[] {
  const out: { phone: string; written: string }[] = [];
  for (const m of String(text ?? '').matchAll(PHONE_RUN)) {
    const phone = readNumber(m[0]);
    if (phone) out.push({ phone, written: m[0] });
  }
  return out;
}

/**
 * A number as the provider wants it (2348031234567), or null when a text
 * cannot go to it. Nigerian mobiles may be written 0803…, 803…, 234803… or
 * +234 803…; a number from another country needs its + or 00. Where a field
 * holds more than a number ('0803 123 4567 (office)', or two numbers), the
 * first one that reads is used.
 */
export function normalisePhone(input: unknown): string | null {
  return phonesIn(input)[0]?.phone ?? null;
}

/** 2348031234567 as people read it: 0803 123 4567. Other countries keep their +. */
export function displayPhone(phone: string | null | undefined): string {
  const p = String(phone ?? '');
  if (/^234\d{10}$/.test(p)) return `0${p.slice(3, 6)} ${p.slice(6, 9)} ${p.slice(9)}`;
  return p ? `+${p}` : '';
}

// ── Length ───────────────────────────────────────────────────────────────────

// What fits 160 to a page. Termii's documentation says "special characters"
// cut a page to 70 and names ; ^ { } \ [ ~ ] | € ' and // among them, so those
// are left out of this set even though phones treat some of them as ordinary.
const PLAIN = new Set('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&()*+,-./0123456789:<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà');

export interface SmsLength {
  /** Characters in the message. */
  chars: number;
  /** What it is billed as: one page, or several joined up. */
  pages: number;
  /** Characters left before another page starts. */
  left: number;
  /** True when a special character has cut a page to 70. */
  unicode: boolean;
  /** Those characters, each once, for "₦ and ' make this cost more". */
  costly: string[];
}

export function smsLength(text: string): SmsLength {
  const t = text ?? '';
  const costly = [...new Set(Array.from(t).filter((c) => !PLAIN.has(c)))];
  if (t.includes('//')) costly.push('//');
  const unicode = costly.length > 0;
  const n = Array.from(t).length;
  const [single, joined] = unicode ? [70, 67] : [160, 153];
  const pages = n === 0 ? 0 : n <= single ? 1 : Math.ceil(n / joined);
  const left = pages <= 1 ? single - n : pages * joined - n;
  return { chars: n, pages, left, unicode, costly };
}

/** The longest a message may be: six pages of plain text. */
export const SMS_MAX_CHARS = 918;

/** The longest a WhatsApp message prepared here may be. */
export const WHATSAPP_MAX_CHARS = 4000;

/** A link that opens this person's WhatsApp chat with the message typed in, ready to send. */
export function whatsappLink(phone: string, text: string): string {
  return `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
}

/** Swap the look-alikes word processors put in, which would triple the cost. */
export function plainText(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u00A0\u2009\u202F]/g, ' ')
    .replace(/₦\s?/g, 'NGN ');
}

// ── Fields ───────────────────────────────────────────────────────────────────

export interface SmsField {
  key: string;
  label: string;
  /** What the preview shows in its place. */
  sample: string;
  /** Only known for someone reached through an invoice. */
  invoice: boolean;
}

export const SMS_FIELDS: SmsField[] = [
  { key: 'name', label: 'Name', sample: 'Obi Foods', invoice: false },
  { key: 'invoice_number', label: 'Invoice number', sample: 'DSI-0042', invoice: true },
  { key: 'balance', label: 'Amount owed', sample: 'NGN 107,500.00', invoice: true },
  { key: 'due_date', label: 'Due date', sample: '9 Jan 2027', invoice: true },
  { key: 'event_name', label: 'Event', sample: 'Ada at 40', invoice: true },
  { key: 'event_date', label: 'Event date', sample: '16 Jan 2027', invoice: true },
];

const FIELD_RE = /\{\s*([a-z_]+)\s*\}/gi;

/** The message with sample values in place of its fields. */
export function renderSample(body: string): string {
  return (body ?? '').replace(FIELD_RE, (whole, key: string) =>
    SMS_FIELDS.find((f) => f.key === key.toLowerCase())?.sample ?? whole).trim();
}

/** Fields in the message that only an invoice can fill. */
export function invoiceFieldsIn(body: string): SmsField[] {
  const used = new Set(Array.from((body ?? '').matchAll(FIELD_RE), (m) => m[1].toLowerCase()));
  return SMS_FIELDS.filter((f) => f.invoice && used.has(f.key));
}

/** Things in curly brackets that are not fields: usually a typing slip. */
export function unknownFieldsIn(body: string): string[] {
  const known = new Set(SMS_FIELDS.map((f) => f.key));
  return [...new Set(Array.from((body ?? '').matchAll(/\{([^{}]*)\}/g), (m) => m[1].trim())
    .filter((k) => !known.has(k.toLowerCase())).map((k) => `{${k}}`))];
}

// ── Who it goes to ───────────────────────────────────────────────────────────

export type Owing = 'any' | 'owing' | 'overdue';

export type AudienceSource =
  | { kind: 'customers'; ids?: string[] }
  | { kind: 'invoiced'; owing: Owing; from?: string; to?: string }
  | { kind: 'lists'; ids: string[] }
  | { kind: 'numbers'; entries: ImportedContact[] };

export interface Audience { sources: AudienceSource[] }

// ── Importing numbers ────────────────────────────────────────────────────────

export interface ImportedContact { name: string | null; phone: string }

export interface ImportResult {
  contacts: ImportedContact[];
  /** What could not be read as a number, as it was written. */
  invalid: string[];
  /** Numbers that appeared more than once and were kept once. */
  duplicates: number;
}

function collect(pairs: { name: string | null; raw: string }[]): ImportResult {
  const seen = new Map<string, ImportedContact>();
  const invalid: string[] = [];
  let duplicates = 0;
  for (const { name, raw } of pairs) {
    const phone = normalisePhone(raw);
    if (!phone) { if (raw.trim()) invalid.push(raw.trim()); continue; }
    const had = seen.get(phone);
    if (had) { duplicates++; if (!had.name && name) had.name = name; continue; }
    seen.set(phone, { name: name?.trim() || null, phone });
  }
  return { contacts: [...seen.values()], invalid, duplicates };
}

/**
 * Numbers typed or pasted, one person to a line: "0803 123 4567",
 * "Obi Foods, 0803 123 4567" or "0803 123 4567 Obi Foods". A line of several
 * numbers is read as that many people.
 */
export function parsePasted(text: string): ImportResult {
  const pairs: { name: string | null; raw: string }[] = [];
  for (const line of (text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const found = phonesIn(line);
    if (found.length === 1) {
      const name = line.replace(found[0].written, ' ').replace(/[,;\t|:]+/g, ' ').replace(/\s+/g, ' ').trim();
      pairs.push({ name: name || null, raw: found[0].written });
    } else if (found.length > 1) {
      for (const hit of found) pairs.push({ name: null, raw: hit.written });
    } else {
      pairs.push({ name: null, raw: line });
    }
  }
  return collect(pairs);
}

/**
 * Rows from a spreadsheet or CSV. The phone column is the one where most
 * cells read as a number; the name column is the one headed "name" (or
 * "customer", "contact"), else the first column of words.
 */
export function parseSheet(rows: unknown[][]): ImportResult & { phoneColumn: number; nameColumn: number } {
  const grid = rows.map((r) => (Array.isArray(r) ? r : []).map((c) => String(c ?? '').trim())).filter((r) => r.some(Boolean));
  const width = Math.max(0, ...grid.map((r) => r.length));
  const score = (col: number) => grid.filter((r) => normalisePhone(r[col])).length;
  let phoneColumn = -1, best = 0;
  for (let c = 0; c < width; c++) { const s = score(c); if (s > best) { best = s; phoneColumn = c; } }
  if (phoneColumn < 0) return { contacts: [], invalid: [], duplicates: 0, phoneColumn: -1, nameColumn: -1 };

  const header = grid[0] ?? [];
  const hasHeader = !normalisePhone(header[phoneColumn]);
  let nameColumn = hasHeader ? header.findIndex((h, i) => i !== phoneColumn && /name|customer|contact|client/i.test(h)) : -1;
  if (nameColumn < 0) {
    const wordy = (col: number) => grid.filter((r) => /[a-z]{2}/i.test(r[col] ?? '') && !/@/.test(r[col] ?? '')).length;
    let top = 0;
    for (let c = 0; c < width; c++) { if (c === phoneColumn) continue; const w = wordy(c); if (w > top) { top = w; nameColumn = c; } }
  }
  const body = hasHeader ? grid.slice(1) : grid;
  const result = collect(body.map((r) => ({ name: nameColumn >= 0 ? r[nameColumn] || null : null, raw: r[phoneColumn] ?? '' })));
  return { ...result, phoneColumn, nameColumn };
}

// ── Time ─────────────────────────────────────────────────────────────────────

/**
 * On the promotional route MTN delivers nothing between 8pm and 8am, so a
 * message sent then arrives late or not at all.
 */
export function isQuietHour(at: Date = new Date()): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', hour12: false }).format(at)) % 24;
  return hour >= 20 || hour < 8;
}

/** "3 days before the due date", for a reminder rule. */
export function describeRule(trigger: string, days: number): string {
  const d = days === 1 ? '1 day' : `${days} days`;
  if (trigger === 'before_due') return days === 0 ? 'On the day payment is due' : `${d} before payment is due`;
  if (trigger === 'after_due') return `${d} after payment was due`;
  if (trigger === 'before_event') return days === 0 ? 'On the day of the event' : days === 1 ? 'The day before the event' : `${d} before the event`;
  return '';
}
