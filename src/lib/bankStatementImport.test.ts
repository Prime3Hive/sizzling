import { describe, it, expect } from 'vitest';
import {
  parseStatementDate, parseAmount, detectColumns, findHeaderRow, buildLines,
  withDedupeKeys, parseCsv, mappingProblems, fileKind, EMPTY_MAPPING,
} from './bankStatementImport';

describe('parseStatementDate', () => {
  it('reads the formats Nigerian banks export', () => {
    expect(parseStatementDate('22-Dec-2026')).toBe('2026-12-22');
    expect(parseStatementDate('22 Dec 2026')).toBe('2026-12-22');
    expect(parseStatementDate('22-DEC-26')).toBe('2026-12-22');
    expect(parseStatementDate('22/12/2026')).toBe('2026-12-22');
    expect(parseStatementDate('22-12-2026')).toBe('2026-12-22');
    expect(parseStatementDate('22.12.26')).toBe('2026-12-22');
    expect(parseStatementDate('2026-12-22')).toBe('2026-12-22');
    expect(parseStatementDate('2026-12-22T09:15:00')).toBe('2026-12-22');
    expect(parseStatementDate('22/12/2026 14:03:11')).toBe('2026-12-22');
    expect(parseStatementDate('1 September 2026')).toBe('2026-09-01');
  });

  it('is day first, never month first', () => {
    expect(parseStatementDate('05/12/2026')).toBe('2026-12-05');
    expect(parseStatementDate('5/1/2026')).toBe('2026-01-05');
  });

  it('reads Excel serial numbers', () => {
    expect(parseStatementDate(46378)).toBe('2026-12-22');
    expect(parseStatementDate('46378')).toBe('2026-12-22');
    expect(parseStatementDate(46378.75)).toBe('2026-12-22');
  });

  it('refuses what is not a date', () => {
    expect(parseStatementDate('')).toBeNull();
    expect(parseStatementDate(null)).toBeNull();
    expect(parseStatementDate('Opening Balance')).toBeNull();
    expect(parseStatementDate('31/02/2026')).toBeNull();
    expect(parseStatementDate('13/13/2026')).toBeNull();
    expect(parseStatementDate(12)).toBeNull();
  });
});

describe('parseAmount', () => {
  it('reads grouped, signed and bracketed amounts as kobo', () => {
    expect(parseAmount('1,234.56')).toBe(123456);
    expect(parseAmount('-1,234.56')).toBe(-123456);
    expect(parseAmount('(1,234.56)')).toBe(-123456);
    expect(parseAmount('₦10,000,000.00')).toBe(1_000_000_000);
    expect(parseAmount('NGN 53.75')).toBe(5375);
    expect(parseAmount('50')).toBe(5000);
    expect(parseAmount('1,234.5')).toBe(123450);
    expect(parseAmount('1234.56-')).toBe(-123456);
  });

  it('reads a DR or CR suffix', () => {
    expect(parseAmount('1,000.00 DR')).toBe(-100000);
    expect(parseAmount('1,000.00CR')).toBe(100000);
  });

  it('takes numbers from Excel without drift', () => {
    expect(parseAmount(53.75)).toBe(5375);
    expect(parseAmount(0.1 + 0.2)).toBe(30);
    expect(parseAmount(-10.07)).toBe(-1007);
  });

  it('returns null for blanks and words', () => {
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('-')).toBeNull();
    expect(parseAmount(null)).toBeNull();
    expect(parseAmount('n/a')).toBeNull();
  });
});

describe('detectColumns', () => {
  it('finds separate debit and credit columns', () => {
    const m = detectColumns(['Trans Date', 'Value Date', 'Reference', 'Narration', 'Debit', 'Credit', 'Balance', 'Payment ID']);
    expect(m).toMatchObject({
      date: 0, valueDate: 1, reference: 2, narration: 3, debit: 4, credit: 5, balance: 6, paymentId: 7,
      amount: null, drcr: null,
    });
    expect(mappingProblems(m)).toEqual([]);
  });

  it('finds a single signed amount column', () => {
    const m = detectColumns(['Date', 'Description', 'Amount', 'Balance']);
    expect(m).toMatchObject({ date: 0, narration: 1, amount: 2, balance: 3, debit: null, credit: null });
    expect(mappingProblems(m)).toEqual([]);
  });

  it('finds an amount with a DR/CR marker', () => {
    const m = detectColumns(['Posting Date', 'Details', 'Amount', 'DR/CR', 'Session ID']);
    expect(m).toMatchObject({ date: 0, narration: 1, amount: 2, drcr: 3, paymentId: 4 });
  });

  it('says what is missing', () => {
    expect(mappingProblems(EMPTY_MAPPING)).toHaveLength(3);
  });
});

describe('findHeaderRow', () => {
  it('skips the preamble a bank puts above the table', () => {
    const rows = [
      ['SIZZLING SPICES LTD'], ['Account number', '1015041015'], ['Period', '01/01/2026 to 31/12/2026'], [],
      ['Trans Date', 'Narration', 'Debit', 'Credit', 'Balance'],
      ['02/01/2026', 'NIP CHARGE', '53.75', '', '100.00'],
    ];
    expect(findHeaderRow(rows)).toBe(4);
  });
});

describe('buildLines', () => {
  const split = detectColumns(['Date', 'Value Date', 'Narration', 'Debit', 'Credit', 'Balance', 'Reference', 'Payment ID']);

  it('reads separate debit and credit columns', () => {
    const { lines, errors, skipped } = buildLines([
      ['', '', 'Opening Balance', '', '', '1,000.00', '', ''],
      ['22-Dec-2026', '22-Dec-2026', 'NIP CHARGE  FOR TRF', '53.75', '', '946.25', 'R1', 'P1'],
      ['22/12/2026', '23/12/2026', 'TRF FRM ADA OBI', '', '25,000.00', '25,946.25', '', ''],
      ['', '', '', '', '', '', '', ''],
      ['', '', 'Total', '53.75', '25,000.00', '', '', ''],
    ], split);
    expect(errors).toEqual([]);
    expect(skipped).toBe(3);
    expect(lines).toEqual([
      { lineNo: 1, date: '2026-12-22', valueDate: '2026-12-22', narration: 'NIP CHARGE FOR TRF',
        debitMinor: 5375, creditMinor: 0, balanceMinor: 94625, reference: 'R1', paymentId: 'P1' },
      { lineNo: 2, date: '2026-12-22', valueDate: '2026-12-23', narration: 'TRF FRM ADA OBI',
        debitMinor: 0, creditMinor: 2500000, balanceMinor: 2594625, reference: null, paymentId: null },
    ]);
  });

  it('reads one signed amount column', () => {
    const m = detectColumns(['Date', 'Description', 'Amount']);
    const { lines } = buildLines([
      ['05/12/2026', 'STAMP DUTY', '-50.00'],
      ['05/12/2026', 'POS SETTLEMENT', '120,500.00'],
      ['06/12/2026', 'CHEQUE', '(2,000.00)'],
    ], m);
    expect(lines.map((l) => [l.debitMinor, l.creditMinor])).toEqual([[5000, 0], [0, 12050000], [200000, 0]]);
  });

  it('can treat a positive amount as money out', () => {
    const m = detectColumns(['Date', 'Description', 'Amount']);
    const { lines } = buildLines([['05/12/2026', 'X', '50.00']], m, { positiveIs: 'debit' });
    expect(lines[0]).toMatchObject({ debitMinor: 5000, creditMinor: 0 });
  });

  it('lets a DR/CR marker decide the side of an unsigned amount', () => {
    const m = detectColumns(['Date', 'Details', 'Amount', 'DR/CR']);
    const { lines } = buildLines([
      ['05/12/2026', 'A', '50.00', 'DR'],
      ['05/12/2026', 'B', '70.00', 'CR'],
    ], m);
    expect(lines.map((l) => [l.debitMinor, l.creditMinor])).toEqual([[5000, 0], [0, 7000]]);
  });

  it('reports a row whose date cannot be read', () => {
    const { lines, errors } = buildLines([['soon', '', 'X', '5.00', '', '', '', '']], split);
    expect(lines).toEqual([]);
    expect(errors).toEqual([{ row: 1, reason: 'The date "soon" could not be read.' }]);
  });
});

describe('withDedupeKeys', () => {
  const line = (over: Partial<Parameters<typeof withDedupeKeys>[1][number]> = {}) => ({
    lineNo: 1, date: '2026-12-22', valueDate: null, narration: 'STAMP DUTY', debitMinor: 5000, creditMinor: 0,
    balanceMinor: null, reference: null, paymentId: null, ...over,
  });

  it('keeps identical lines on the same day apart', () => {
    const keys = withDedupeKeys('acc', [line(), line(), line()]).map((l) => l.dedupeKey);
    expect(new Set(keys).size).toBe(3);
  });

  it('gives the same keys when the same file is read again', () => {
    const file = [line(), line(), line({ narration: 'SMS ALERT' })];
    expect(withDedupeKeys('acc', file).map((l) => l.dedupeKey))
      .toEqual(withDedupeKeys('acc', file).map((l) => l.dedupeKey));
  });

  it('ignores case and spacing in the narration', () => {
    const [a] = withDedupeKeys('acc', [line({ narration: 'Stamp  Duty ' })]);
    const [b] = withDedupeKeys('acc', [line()]);
    expect(a.dedupeKey).toBe(b.dedupeKey);
  });

  it('separates accounts, dates, amounts and references', () => {
    const base = withDedupeKeys('acc', [line()])[0].dedupeKey;
    expect(withDedupeKeys('other', [line()])[0].dedupeKey).not.toBe(base);
    expect(withDedupeKeys('acc', [line({ date: '2026-12-23' })])[0].dedupeKey).not.toBe(base);
    expect(withDedupeKeys('acc', [line({ debitMinor: 5001 })])[0].dedupeKey).not.toBe(base);
    expect(withDedupeKeys('acc', [line({ reference: 'R9' })])[0].dedupeKey).not.toBe(base);
    expect(withDedupeKeys('acc', [line({ debitMinor: 0, creditMinor: 5000 })])[0].dedupeKey).not.toBe(base);
  });

  it('keys on the payment ID when there is one', () => {
    const [a] = withDedupeKeys('acc', [line({ paymentId: 'abc123', narration: 'ONE' })]);
    const [b] = withDedupeKeys('acc', [line({ paymentId: 'ABC123', narration: 'TWO', date: '2026-12-25' })]);
    expect(a.dedupeKey).toBe('p:ABC123:-5000:0');
    expect(b.dedupeKey).toBe(a.dedupeKey);
  });

  it('keeps a transfer and the charge that shares its payment ID', () => {
    const keys = withDedupeKeys('acc', [
      line({ paymentId: 'S1', debitMinor: 2_000_000 }),
      line({ paymentId: 'S1', debitMinor: 5375 }),
      line({ paymentId: 'S1', debitMinor: 403 }),
    ]).map((l) => l.dedupeKey);
    expect(new Set(keys).size).toBe(3);
  });
});

describe('parseCsv', () => {
  it('handles quotes, commas in cells and CRLF', () => {
    expect(parseCsv('Date,Narration,Debit\r\n22/12/2026,"TRF, ""ADA"" OBI","1,000.00"\r\n'))
      .toEqual([['Date', 'Narration', 'Debit'], ['22/12/2026', 'TRF, "ADA" OBI', '1,000.00']]);
  });

  it('detects semicolons and tabs', () => {
    expect(parseCsv('a;b;c\n1;2;3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('strips a byte order mark', () => {
    expect(parseCsv('\uFEFFDate,Amount\n')[0]).toEqual(['Date', 'Amount']);
  });
});

describe('fileKind', () => {
  it('knows what can be read', () => {
    expect(fileKind('Statement.CSV')).toBe('csv');
    expect(fileKind('jan.xlsx')).toBe('excel');
    expect(fileKind('jan.pdf')).toBe('pdf');
    expect(fileKind('jan.docx')).toBe('unknown');
  });
});
