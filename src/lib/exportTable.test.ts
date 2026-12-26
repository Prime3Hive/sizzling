import { describe, expect, it } from 'vitest';
import { buildCsv, csvField, CSV_BOM, pdfSafe, shapeTable, slugify, type ExportTableSpec } from './exportTable';

interface Row { date: string; who: string | null; amount: number; qty?: number; kind?: 'heading' | 'total' }

const spec = (rows: Row[], extra: Partial<ExportTableSpec<Row>> = {}): ExportTableSpec<Row> => ({
  title: 'Payments received',
  subtitle: '01 Dec 2026 to 31 Dec 2026, all types',
  columns: [
    { header: 'Date', value: (r) => r.date, kind: 'date' },
    { header: 'Customer', value: (r) => r.who },
    { header: 'Amount (NGN)', value: (r) => r.amount, kind: 'money' },
  ],
  rows,
  ...extra,
});

describe('csvField', () => {
  it('leaves plain text alone', () => {
    expect(csvField('Mama Put')).toBe('Mama Put');
    expect(csvField(1234.5)).toBe('1234.5');
  });

  it('quotes commas, quotes and line breaks', () => {
    expect(csvField('Ade, Bola')).toBe('"Ade, Bola"');
    expect(csvField('The "Big" order')).toBe('"The ""Big"" order"');
    expect(csvField('line one\nline two')).toBe('"line one\nline two"');
    expect(csvField('a\r\nb')).toBe('"a\r\nb"');
  });

  it('quotes outer spaces so they survive', () => {
    expect(csvField(' padded ')).toBe('" padded "');
  });

  it('disarms text a spreadsheet would run as a formula', () => {
    expect(csvField('=SUM(A1:A9)')).toBe("'=SUM(A1:A9)");
    expect(csvField('+2348012345678')).toBe("'+2348012345678");
    expect(csvField('@cmd')).toBe("'@cmd");
    expect(csvField('-refund, see note')).toBe('"\'-refund, see note"');
  });

  it('does not touch negative numbers', () => {
    expect(csvField(-500)).toBe('-500');
  });

  it('keeps the naira sign', () => {
    expect(csvField('₦1,500.00')).toBe('"₦1,500.00"');
  });
});

describe('shapeTable', () => {
  const t = shapeTable(spec([
    { date: '2026-12-11', who: 'Ade', amount: 17372676.8 },
    { date: '2026-12-12T09:30:00+01:00', who: null, amount: 0.105 },
  ]), '2026-12-25');

  it('carries headings, title and subtitle', () => {
    expect(t.headers).toEqual(['Date', 'Customer', 'Amount (NGN)']);
    expect(t.title).toBe('Payments received');
    expect(t.subtitle).toBe('01 Dec 2026 to 31 Dec 2026, all types');
  });

  it('right-aligns money and numbers by default', () => {
    expect(t.aligns).toEqual(['left', 'left', 'right']);
    const u = shapeTable(spec([], { columns: [{ header: 'Qty', value: (r) => r.qty, kind: 'number', align: 'left' }] }));
    expect(u.aligns).toEqual(['left']);
  });

  it('prints dates as dd MMM yyyy', () => {
    expect(t.rows[0][0].text).toBe('11 Dec 2026');
    expect(t.rows[1][0].text).toBe('12 Dec 2026');
  });

  it('keeps money as a number rounded to kobo, with a grouped text form', () => {
    expect(t.rows[0][2]).toMatchObject({ value: 17372676.8, text: '17,372,676.80', kind: 'money' });
    expect(t.rows[1][2]).toMatchObject({ value: 0.11, text: '0.11' });
  });

  it('turns missing values into empty cells', () => {
    expect(t.rows[1][1]).toMatchObject({ value: '', text: '' });
    const u = shapeTable(spec([{ date: '', who: 'x', amount: NaN }]));
    expect(u.rows[0][0].text).toBe('');
    expect(u.rows[0][2].text).toBe('NaN');
    expect(u.rows[0][2].kind).toBe('text');
  });

  it('builds the file name from the title and the date', () => {
    expect(t.fileName).toBe('payments-received_2026-12-25');
    expect(shapeTable(spec([], { fileName: 'custom' })).fileName).toBe('custom');
    expect(slugify('  Trial Balance: Dec/2026 ')).toBe('trial-balance-dec-2026');
    expect(slugify('₦₦')).toBe('export');
  });

  it('shapes a totals row, keeping its label as text', () => {
    const u = shapeTable(spec([{ date: '2026-12-11', who: 'Ade', amount: 10 }], { footer: ['', 'Total', 10] }));
    expect(u.footer?.map((c) => c.text)).toEqual(['', 'Total', '10.00']);
    const v = shapeTable(spec([], { footer: [null, null, 'Total'] }));
    expect(v.footer?.[2]).toMatchObject({ text: 'Total', kind: 'text' });
  });

  it('keeps a label placed under a date column', () => {
    const u = shapeTable(spec([], { footer: ['Total', null, 25] }));
    expect(u.footer?.map((c) => c.text)).toEqual(['Total', '', '25.00']);
    expect(buildCsv(u).trim().split('\r\n').pop()).toBe('Total,,25.00');
  });

  it('records row styles', () => {
    const u = shapeTable(spec(
      [{ date: '', who: 'Revenue', amount: 0, kind: 'heading' }, { date: '', who: 'Sales', amount: 5 }],
      { rowStyle: (r) => r.kind },
    ));
    expect(u.styles).toEqual(['heading', undefined]);
  });

  it('handles an empty table', () => {
    const u = shapeTable(spec([]));
    expect(u.rows).toEqual([]);
    expect(u.footer).toBeUndefined();
  });
});

describe('buildCsv', () => {
  const csv = buildCsv(shapeTable(spec(
    [
      { date: '2026-12-11', who: 'Ade, Bola & Sons', amount: 17372676.8 },
      { date: '2026-12-12', who: '=HYPERLINK("x")', amount: -250 },
      { date: '2026-12-13', who: null, amount: 1000 },
    ],
    { footer: ['', 'Total', 17373426.8] },
  ), '2026-12-25'));

  it('starts with a UTF-8 byte order mark', () => {
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
  });

  it('writes title, subtitle, a blank line, the header, rows and footer', () => {
    expect(csv.slice(1).split('\r\n')).toEqual([
      'Payments received',
      '"01 Dec 2026 to 31 Dec 2026, all types"',
      '',
      'Date,Customer,Amount (NGN)',
      '11 Dec 2026,"Ade, Bola & Sons",17372676.80',
      '12 Dec 2026,"\'=HYPERLINK(""x"")",-250.00',
      '13 Dec 2026,,1000.00',
      ',Total,17373426.80',
      '',
    ]);
  });

  it('leaves out the subtitle line when there is none', () => {
    const lines = buildCsv(shapeTable(spec([], { subtitle: undefined }))).slice(1).split('\r\n');
    expect(lines.slice(0, 3)).toEqual(['Payments received', '', 'Date,Customer,Amount (NGN)']);
  });

  it('keeps ₦ in text cells', () => {
    const out = buildCsv(shapeTable(spec([{ date: '2026-12-11', who: 'Paid ₦500 cash', amount: 500 }])));
    expect(out).toContain('Paid ₦500 cash');
  });
});

describe('pdfSafe', () => {
  it('swaps what Helvetica cannot draw', () => {
    expect(pdfSafe('₦1,500.00')).toBe('NGN 1,500.00');
    expect(pdfSafe('−₦20')).toBe('-NGN 20');
    expect(pdfSafe('Café “Lagos”')).toBe('Café "Lagos"');
    expect(pdfSafe('喜')).toBe('?');
  });
});
