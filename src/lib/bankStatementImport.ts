// Reading a bank statement export (CSV or Excel) into statement lines.
//
// Everything here is pure except readStatementFile, which loads `xlsx` on
// demand for Excel files. Money is integer kobo. Dates are YYYY-MM-DD strings
// and are read day first, because that is how Nigerian banks write them:
// 05/12/2026 is 5 December.

export interface ParsedLine {
  /** Position in the file, starting at 1 for the first data row. */
  lineNo: number;
  date: string;
  valueDate: string | null;
  narration: string;
  debitMinor: number;
  creditMinor: number;
  balanceMinor: number | null;
  reference: string | null;
  paymentId: string | null;
}

export interface KeyedLine extends ParsedLine {
  dedupeKey: string;
}

export interface ColumnMapping {
  date: number | null;
  valueDate: number | null;
  narration: number | null;
  debit: number | null;
  credit: number | null;
  /** One signed amount column, used when debit and credit are not separate. */
  amount: number | null;
  /** A DR/CR marker column that gives the direction of an unsigned amount. */
  drcr: number | null;
  balance: number | null;
  reference: number | null;
  paymentId: number | null;
}

export const EMPTY_MAPPING: ColumnMapping = {
  date: null, valueDate: null, narration: null, debit: null, credit: null,
  amount: null, drcr: null, balance: null, reference: null, paymentId: null,
};

export interface RowError { row: number; reason: string }

const pad = (n: number) => String(n).padStart(2, '0');

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8,
  september: 9, october: 10, november: 11, december: 12,
};

function validYmd(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 100) y += 2000;
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > last) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** An Excel date serial (days since 30 Dec 1899) as YYYY-MM-DD. */
function fromExcelSerial(n: number): string | null {
  if (!Number.isFinite(n) || n < 32874 || n > 73415) return null; // 1990 to 2100
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/**
 * A statement date as YYYY-MM-DD, or null. Accepts 22-Dec-2026, 22 Dec 2026,
 * 22/12/2026, 22-12-26, 22.12.2026, 2026-12-22, an Excel serial number, and
 * any of those followed by a time. Numeric dates are always day first.
 */
export function parseStatementDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return fromExcelSerial(value);
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    return validYmd(value.getFullYear(), value.getMonth() + 1, value.getDate());
  }
  const s = String(value).trim();
  if (s === '') return null;

  // ISO, with or without a time.
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (m) return validYmd(Number(m[1]), Number(m[2]), Number(m[3]));

  // Day, month name, year.
  m = /^(\d{1,2})[\s\-/.]+([A-Za-z]{3,9})[\s\-/.,]+(\d{2}|\d{4})(?:\s.*)?$/.exec(s);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    return mon ? validYmd(Number(m[3]), mon, Number(m[1])) : null;
  }

  // Day, month, year as numbers.
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:\s.*)?$/.exec(s);
  if (m) return validYmd(Number(m[3]), Number(m[2]), Number(m[1]));

  // A serial that arrived as text.
  if (/^\d{5}(\.\d+)?$/.test(s)) return fromExcelSerial(Number(s));
  return null;
}

/**
 * An amount as signed kobo, or null when the cell holds no number.
 * Handles 1,234.56, (1,234.56), -1,234.56, 1,234.56 DR, ₦ and NGN.
 * A trailing DR makes the amount negative; CR leaves it positive.
 */
export function parseAmount(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) : null;
  let s = String(value).replace(/[\u00A0\u200B-\u200F\uFEFF]/g, '').replace(/₦|NGN|N(?=\d)/gi, '').trim();
  if (s === '' || s === '-' || s === '--') return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  const tail = /\s*(DR|CR|D|C)\.?$/i.exec(s);
  if (tail) {
    if (/^d/i.test(tail[1])) negative = true;
    s = s.slice(0, tail.index);
  }
  s = s.replace(/\s+/g, '');
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1); }
  else if (s.endsWith('-')) { negative = !negative; s = s.slice(0, -1); }
  else if (s.startsWith('+')) s = s.slice(1);
  s = s.replace(/,/g, '');
  if (!/^\d*\.?\d+$|^\d+\.$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const kobo = Number(whole || '0') * 100 + Math.round(Number(`0.${frac || '0'}`) * 100);
  if (!Number.isFinite(kobo)) return null;
  return negative ? -kobo : kobo;
}

// ── Column detection ─────────────────────────────────────────────────────────

const norm = (h: unknown) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

type Field = keyof ColumnMapping;

/** Tested in order, so the specific names win over the loose ones. */
const HEADER_TESTS: Array<[Field, RegExp]> = [
  ['valueDate', /^(value|val|effective) ?(date|dt)$/],
  ['date', /^(date|trans(action)?s? ?date|tran ?date|txn ?date|post(ing|ed)? ?date|entry ?date|trans(action)? ?time|date ?time|create(d)? ?time|date posted)$/],
  ['paymentId', /^(payment ?id|pay ?id|session ?id|transaction ?id|trans(action)? ?id|txn ?id|tran ?id|instrument ?id)$/],
  ['reference', /^(ref|reference|reference ?(no|number)|ref ?(no|number)|trans(action)? ?ref(erence)?( ?(no|number))?|doc(ument)? ?(no|number)|cheque ?(no|number)|instrument ?(no|number)|rrn|stan)$/],
  ['debit', /^(debit|debits|dr|debit ?amount|withdrawal|withdrawals|money ?out|paid ?out|pay ?out|debit ngn)$/],
  ['credit', /^(credit|credits|cr|credit ?amount|deposit|deposits|lodg(e)?ment|lodg(e)?ments|money ?in|paid ?in|pay ?in|credit ngn)$/],
  ['balance', /^(balance|bal|running ?balance|closing ?balance|book ?balance|available ?balance|current ?balance|balance ngn)$/],
  ['drcr', /^(dr ?cr|cr ?dr|type|trans(action)? ?type|txn ?type|d c|debit credit|indicator)$/],
  ['amount', /^(amount|amt|trans(action)? ?amount|txn ?amount|amount ngn|value)$/],
  ['narration', /^(narration|narrative|description|details|transaction ?details|trans(action)? ?description|remarks?|particulars|memo|transaction|trans(action)? ?narration|descr)$/],
];

/** Guess which column holds which field from the header row. */
export function detectColumns(headers: unknown[]): ColumnMapping {
  const out: ColumnMapping = { ...EMPTY_MAPPING };
  const taken = new Set<number>();
  for (const [field, re] of HEADER_TESTS) {
    for (let i = 0; i < headers.length; i++) {
      if (taken.has(i) || out[field] !== null) continue;
      if (re.test(norm(headers[i]))) { out[field] = i; taken.add(i); }
    }
  }
  // Separate debit and credit columns make a signed column and a marker moot.
  if (out.debit !== null && out.credit !== null) { out.amount = null; out.drcr = null; }
  return out;
}

/** How many header names a row holds. Used to find the header row. */
function headerScore(row: unknown[]): number {
  let n = 0;
  for (const cell of row) {
    const h = norm(cell);
    if (h && HEADER_TESTS.some(([, re]) => re.test(h))) n++;
  }
  return n;
}

/**
 * Index of the header row. Bank exports open with the account name, period
 * and so on, so the header is the first of the top 40 rows that names at
 * least three known columns. Returns 0 when nothing qualifies.
 */
export function findHeaderRow(rows: unknown[][]): number {
  const limit = Math.min(rows.length, 40);
  for (let i = 0; i < limit; i++) if (headerScore(rows[i] ?? []) >= 3) return i;
  return 0;
}

/** What is still missing before the mapping can be used. Empty when ready. */
export function mappingProblems(m: ColumnMapping): string[] {
  const out: string[] = [];
  if (m.date === null) out.push('Choose the date column.');
  if (m.narration === null) out.push('Choose the narration column.');
  const split = m.debit !== null || m.credit !== null;
  if (!split && m.amount === null) out.push('Choose the debit and credit columns, or one amount column.');
  return out;
}

// ── Rows to lines ────────────────────────────────────────────────────────────

const text = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();
const cell = (row: unknown[], i: number | null): unknown => (i === null ? undefined : row[i]);

export interface BuildOptions {
  /** For a single signed amount column: what a positive number means. Default credit. */
  positiveIs?: 'credit' | 'debit';
}

/**
 * Turn data rows into statement lines. Rows with no date or no amount
 * (opening balance rows, totals, blank lines) are skipped without an error;
 * a row with a date and an amount that cannot be read is reported.
 */
export function buildLines(
  rows: unknown[][], mapping: ColumnMapping, opts: BuildOptions = {},
): { lines: ParsedLine[]; errors: RowError[]; skipped: number } {
  const lines: ParsedLine[] = [];
  const errors: RowError[] = [];
  let skipped = 0;
  const positiveIs = opts.positiveIs ?? 'credit';

  rows.forEach((row, idx) => {
    const rowNo = idx + 1;
    if (!row || row.every((c) => text(c) === '')) { skipped++; return; }

    const rawDate = cell(row, mapping.date);
    const date = parseStatementDate(rawDate);
    let debit = 0;
    let credit = 0;
    let hasAmount = false;

    if (mapping.debit !== null || mapping.credit !== null) {
      const d = parseAmount(cell(row, mapping.debit));
      const c = parseAmount(cell(row, mapping.credit));
      if (d !== null && d !== 0) { debit = Math.abs(d); hasAmount = true; }
      if (c !== null && c !== 0) { credit = Math.abs(c); hasAmount = true; }
    } else if (mapping.amount !== null) {
      const a = parseAmount(cell(row, mapping.amount));
      if (a !== null && a !== 0) {
        hasAmount = true;
        const marker = text(cell(row, mapping.drcr)).toLowerCase();
        let isCredit: boolean;
        if (/^(cr|c|credit|deposit|inflow)/.test(marker)) isCredit = true;
        else if (/^(dr|d|debit|withdrawal|outflow)/.test(marker)) isCredit = false;
        else isCredit = (a > 0) === (positiveIs === 'credit');
        if (isCredit) credit = Math.abs(a); else debit = Math.abs(a);
      }
    }

    if (!date && !hasAmount) { skipped++; return; }
    if (!date) {
      // A total or a carried-forward row: an amount with nothing in the date cell.
      if (text(rawDate) === '') { skipped++; return; }
      errors.push({ row: rowNo, reason: `The date "${text(rawDate)}" could not be read.` });
      return;
    }
    if (!hasAmount) { skipped++; return; }
    if (debit > 0 && credit > 0) {
      errors.push({ row: rowNo, reason: 'The row has both a debit and a credit.' });
      return;
    }

    const bal = parseAmount(cell(row, mapping.balance));
    lines.push({
      lineNo: lines.length + 1,
      date,
      valueDate: parseStatementDate(cell(row, mapping.valueDate)),
      narration: text(cell(row, mapping.narration)),
      debitMinor: debit,
      creditMinor: credit,
      balanceMinor: bal,
      reference: text(cell(row, mapping.reference)) || null,
      paymentId: text(cell(row, mapping.paymentId)) || null,
    });
  });

  return { lines, errors, skipped };
}

// ── Duplicate keys ───────────────────────────────────────────────────────────

/** cyrb53: a fast 53-bit string hash. Two seeds give a 106-bit key. */
function cyrb53(str: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

export const hashKey = (s: string): string => cyrb53(s, 0) + cyrb53(s, 0x9e3779b9);

const keyText = (s: string | null) => (s ?? '').toUpperCase().replace(/\s+/g, ' ').trim();

/**
 * Give every line the key the database refuses to store twice for one account.
 *
 * With a payment ID the key is the ID, the signed amount and a counter. The
 * amount is part of it because many banks give a transfer and its charge the
 * same ID; the ID alone would throw the charge away as a duplicate.
 *
 * Without a payment ID the key is a hash of account, date, amount, narration,
 * reference and a counter. The counter is the line's position among identical
 * lines in the file, so two real ₦50 charges on one day are both kept, and
 * uploading the same file again adds nothing.
 */
export function withDedupeKeys(accountId: string, lines: ParsedLine[]): KeyedLine[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const signed = l.creditMinor - l.debitMinor;
    const pid = keyText(l.paymentId);
    const base = pid
      ? `P|${pid}|${signed}`
      : `H|${accountId}|${l.date}|${signed}|${keyText(l.narration)}|${keyText(l.reference)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { ...l, dedupeKey: pid ? `p:${pid}:${signed}:${n}` : `h:${hashKey(`${base}|${n}`)}` };
  });
}

// ── Files ────────────────────────────────────────────────────────────────────

/** A small RFC 4180 reader: quoted cells, doubled quotes, line breaks in cells. */
export function parseCsv(input: string): string[][] {
  const src = input.replace(/^\uFEFF/, '');
  // The separator is whichever of comma, semicolon and tab is commonest in the first lines.
  const head = src.split(/\r?\n/).slice(0, 15).join('\n');
  const count = (ch: string) => head.split(ch).length - 1;
  const sep = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];

  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += ch;
    } else if (ch === '"' && cur === '') quoted = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      rows.push(row); row = [];
    } else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

export type StatementFileKind = 'csv' | 'excel' | 'pdf' | 'unknown';

export function fileKind(name: string): StatementFileKind {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'csv' || ext === 'txt' || ext === 'tsv') return 'csv';
  if (ext === 'xlsx' || ext === 'xls' || ext === 'xlsm') return 'excel';
  if (ext === 'pdf') return 'pdf';
  return 'unknown';
}

/**
 * Read a statement file into rows of cells. CSV is read as text so nothing
 * guesses at the dates. Excel date cells arrive as serial numbers, which
 * parseStatementDate understands.
 */
export async function readStatementFile(file: File): Promise<unknown[][]> {
  const kind = fileKind(file.name);
  if (kind === 'pdf') {
    throw new Error('PDF statements cannot be read yet. Download the statement from the bank as CSV or Excel.');
  }
  if (kind === 'csv') return parseCsv(await file.text());
  if (kind === 'excel') {
    const XLSX = await (await import('@/lib/exportLibs')).loadXlsx();
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
    const ws = wb.Sheets[wb.SheetNames[0]];
    if (!ws) return [];
    return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' }) as unknown[][];
  }
  throw new Error('Choose a CSV or Excel file.');
}
