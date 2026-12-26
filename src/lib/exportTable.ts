// One export path for every table and report: PDF, Excel and CSV from the same
// column definitions, so a figure reads the same in all three.
//
// The shaping (shapeTable) and the CSV builder (buildCsv) are pure and unit
// tested. jsPDF and xlsx are large, so they are only fetched, with a dynamic
// import(), when someone asks for that format.

import { formatDate, todayLagos } from '@/lib/dates';

export type ExportKind = 'text' | 'money' | 'number' | 'date';
export type ExportFormat = 'pdf' | 'xlsx' | 'csv';
type Raw = string | number | Date | null | undefined;

export interface ExportColumn<T> {
  /** Column heading. Money columns should say the currency, e.g. "Amount (NGN)". */
  header: string;
  /** The raw value for this row: a number for money, an ISO date for dates. */
  value: (row: T) => Raw;
  /** How to print it. Default 'text'. */
  kind?: ExportKind;
  /** Default: right for money and numbers, left for the rest. */
  align?: 'left' | 'right';
  /** Relative width in the PDF. Default: sized from the content. */
  width?: number;
}

export interface ExportTableSpec<T> {
  /** Shown as the heading and used for the file name. */
  title: string;
  /** The filters or period in words, e.g. "01 Dec 2026 to 31 Dec 2026, invoice payments". */
  subtitle?: string;
  columns: ExportColumn<T>[];
  rows: T[];
  /** Optional closing row (totals), one raw value per column. */
  footer?: Raw[];
  /** Bold rows: 'heading' for a section title, 'total' for a subtotal. */
  rowStyle?: (row: T) => 'heading' | 'total' | undefined;
  /** File name without extension. Default: the title, lower case, plus today's date. */
  fileName?: string;
}

export interface ShapedCell {
  /** What a person reads: "1,234.50", "11 Dec 2026". */
  text: string;
  /** The typed value for a spreadsheet: a number for money and numbers, else the text. */
  value: string | number;
  kind: ExportKind;
  align: 'left' | 'right';
}

export interface ShapedTable {
  title: string;
  subtitle?: string;
  headers: string[];
  aligns: ('left' | 'right')[];
  kinds: ExportKind[];
  rows: ShapedCell[][];
  styles: ('heading' | 'total' | undefined)[];
  footer?: ShapedCell[];
  fileName: string;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const groupMoney = (n: number) =>
  n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function shapeCell(raw: Raw, kind: ExportKind, align: 'left' | 'right'): ShapedCell {
  if (raw === null || raw === undefined || raw === '') return { text: '', value: '', kind, align };
  if (kind === 'money' || kind === 'number') {
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n)) return { text: String(raw), value: String(raw), kind: 'text', align };
    if (kind === 'money') {
      const v = round2(n);
      return { text: groupMoney(v), value: v, kind, align };
    }
    return { text: n.toLocaleString('en-NG', { maximumFractionDigits: 4 }), value: n, kind, align };
  }
  if (kind === 'date') {
    const text = formatDate(raw as string | Date, '');
    // Not a date (a "Total" label in a footer, say): keep the words.
    if (!text && typeof raw === 'string') return { text: raw, value: raw, kind: 'text', align };
    return { text, value: text, kind, align };
  }
  const text = raw instanceof Date ? formatDate(raw, '') : String(raw);
  return { text, value: text, kind, align };
}

/** "Payments received" -> "payments-received". */
export function slugify(title: string): string {
  return title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'export';
}

/** Turn column definitions and rows into plain cells, ready for any format. */
export function shapeTable<T>(spec: ExportTableSpec<T>, today: string = todayLagos()): ShapedTable {
  const kinds = spec.columns.map((c) => c.kind ?? 'text');
  const aligns = spec.columns.map((c, i) =>
    c.align ?? (kinds[i] === 'money' || kinds[i] === 'number' ? 'right' : 'left'));
  return {
    title: spec.title,
    subtitle: spec.subtitle || undefined,
    headers: spec.columns.map((c) => c.header),
    aligns,
    kinds,
    rows: spec.rows.map((row) => spec.columns.map((c, i) => shapeCell(c.value(row), kinds[i], aligns[i]))),
    styles: spec.rows.map((row) => spec.rowStyle?.(row)),
    footer: spec.footer
      ? spec.columns.map((_, i) => {
          const raw = spec.footer![i];
          // A label in a money column (e.g. "Total") stays text.
          const kind = typeof raw === 'string' && kinds[i] !== 'date' && !Number.isFinite(Number(raw)) ? 'text' : kinds[i];
          return shapeCell(raw, kind, aligns[i]);
        })
      : undefined,
    fileName: spec.fileName ?? `${slugify(spec.title)}_${today}`,
  };
}

// ── CSV ──────────────────────────────────────────────────────────────────────

/** Excel only reads UTF-8 (and so ₦) correctly when the file starts with this. */
export const CSV_BOM = '\uFEFF';

/**
 * One CSV field. Quoted when it holds a comma, quote, line break or outer
 * space; inner quotes are doubled. Text that a spreadsheet would run as a
 * formula (starts with = + - @, tab or return) gets a leading apostrophe.
 */
export function csvField(value: string | number, isText = typeof value === 'string'): string {
  let s = String(value);
  if (isText && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The whole file as text: BOM, title, subtitle, blank line, header, rows, footer. CRLF line ends. */
export function buildCsv(table: ShapedTable): string {
  const lines: string[] = [];
  lines.push(csvField(table.title));
  if (table.subtitle) lines.push(csvField(table.subtitle));
  lines.push('');
  lines.push(table.headers.map((h) => csvField(h)).join(','));
  const line = (cells: ShapedCell[]) => cells.map((c) => {
    // Money goes out as a plain 2-decimal number so a spreadsheet can add it up.
    if (c.kind === 'money' && typeof c.value === 'number') return c.value.toFixed(2);
    if (typeof c.value === 'number') return String(c.value);
    return csvField(c.text, true);
  }).join(',');
  table.rows.forEach((r) => lines.push(line(r)));
  if (table.footer) lines.push(line(table.footer));
  return CSV_BOM + lines.join('\r\n') + '\r\n';
}

// ── Download ─────────────────────────────────────────────────────────────────

function download(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser a moment to start the download before the URL goes away.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportCsv<T>(spec: ExportTableSpec<T>): void {
  const table = shapeTable(spec);
  download(new Blob([buildCsv(table)], { type: 'text/csv;charset=utf-8' }), `${table.fileName}.csv`);
}

// ── Excel ────────────────────────────────────────────────────────────────────

export async function exportXlsx<T>(spec: ExportTableSpec<T>): Promise<void> {
  const table = shapeTable(spec);
  const XLSX = await import('xlsx');
  const top: (string | number)[][] = [[table.title]];
  if (table.subtitle) top.push([table.subtitle]);
  top.push([]);
  const headerRow = top.length;
  const body = [...table.rows, ...(table.footer ? [table.footer] : [])];
  const ws = XLSX.utils.aoa_to_sheet([...top, table.headers, ...body.map((r) => r.map((c) => c.value))]);
  body.forEach((r, ri) => r.forEach((c, ci) => {
    if (c.kind !== 'money' || typeof c.value !== 'number') return;
    const cell = ws[XLSX.utils.encode_cell({ r: headerRow + 1 + ri, c: ci })];
    if (cell) cell.z = '#,##0.00';
  }));
  ws['!cols'] = table.headers.map((h, ci) => ({
    wch: Math.min(48, Math.max(h.length, ...body.map((r) => r[ci].text.length), 8) + 2),
  }));
  const wb = XLSX.utils.book_new();
  // Sheet names: 31 characters at most, none of \ / ? * [ ] :
  XLSX.utils.book_append_sheet(wb, ws, table.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Export');
  const bytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  download(
    new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${table.fileName}.xlsx`,
  );
}

// ── PDF ──────────────────────────────────────────────────────────────────────

/**
 * jsPDF's built-in Helvetica is WinAnsi: it has no ₦ and no true minus sign.
 * Swap the ones this app prints and drop anything else it cannot draw.
 */
export function pdfSafe(text: string): string {
  return text
    .replace(/₦\s?/g, 'NGN ')
    .replace(/\u2212/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x09\x0A\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2026\u2022]/g, '?');
}

/** A real text PDF (selectable, searchable): the table is drawn cell by cell. */
export async function exportPdf<T>(spec: ExportTableSpec<T>): Promise<void> {
  const table = shapeTable(spec);
  const { jsPDF } = await import('jspdf');
  const landscape = table.headers.length > 5;
  const doc = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 12;
  const bottom = pageH - 14;
  const tableW = pageW - marginX * 2;
  const pad = 1.8;
  const fontSize = 8.5;
  const lineH = 3.9;

  const body = table.rows.map((r) => r.map((c) => pdfSafe(c.text)));
  const footer = table.footer?.map((c) => pdfSafe(c.text));
  const headers = table.headers.map(pdfSafe);

  // Column widths: the declared weights, or the widest cell (capped), scaled to the page.
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(fontSize);
  const natural = headers.map((h, ci) => {
    const declared = spec.columns[ci].width;
    if (declared) return declared;
    let w = doc.getTextWidth(h);
    for (const r of body) w = Math.max(w, doc.getTextWidth(r[ci]));
    if (footer) w = Math.max(w, doc.getTextWidth(footer[ci]));
    return Math.min(w, 70) + pad * 2;
  });
  const scale = tableW / natural.reduce((s, w) => s + w, 0);
  const widths = natural.map((w) => w * scale);
  const xs = widths.map((_, i) => marginX + widths.slice(0, i).reduce((s, w) => s + w, 0));

  let y = 0;
  const pageHeader = (first: boolean) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(234, 88, 12);
    doc.text('Sizzling Spices Ltd.', marginX, 14);
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(pdfSafe(table.title), marginX, 20.5);
    y = 25;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    if (table.subtitle) {
      const lines: string[] = doc.splitTextToSize(pdfSafe(table.subtitle), tableW);
      doc.text(first ? lines : lines.slice(0, 1), marginX, y);
      y += (first ? lines.length : 1) * 3.8;
    }
    y += 2;
    // Column headings
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(fontSize);
    const lines = headers.map((h, i) => doc.splitTextToSize(h, widths[i] - pad * 2) as string[]);
    const h = Math.max(...lines.map((l) => l.length)) * lineH + pad * 1.6;
    doc.setFillColor(234, 88, 12);
    doc.rect(marginX, y, tableW, h, 'F');
    doc.setTextColor(255, 255, 255);
    lines.forEach((l, i) => {
      const right = table.aligns[i] === 'right';
      doc.text(l, right ? xs[i] + widths[i] - pad : xs[i] + pad, y + pad + 2.6, { align: right ? 'right' : 'left' });
    });
    y += h;
  };

  const drawRow = (cells: string[], style: 'heading' | 'total' | undefined, stripe: boolean) => {
    doc.setFont('helvetica', style ? 'bold' : 'normal');
    doc.setFontSize(fontSize);
    const lines = cells.map((c, i) => doc.splitTextToSize(c, widths[i] - pad * 2) as string[]);
    const h = Math.max(1, ...lines.map((l) => l.length)) * lineH + pad * 1.4;
    if (y + h > bottom) {
      doc.addPage();
      pageHeader(false);
      doc.setFont('helvetica', style ? 'bold' : 'normal');
      doc.setFontSize(fontSize);
    }
    if (style === 'heading') { doc.setFillColor(241, 245, 249); doc.rect(marginX, y, tableW, h, 'F'); }
    else if (style === 'total') { doc.setFillColor(255, 237, 213); doc.rect(marginX, y, tableW, h, 'F'); }
    else if (stripe) { doc.setFillColor(250, 250, 249); doc.rect(marginX, y, tableW, h, 'F'); }
    doc.setTextColor(15, 23, 42);
    lines.forEach((l, i) => {
      if (!l.length) return;
      const right = table.aligns[i] === 'right';
      doc.text(l, right ? xs[i] + widths[i] - pad : xs[i] + pad, y + pad + 2.4, { align: right ? 'right' : 'left' });
    });
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.1);
    doc.line(marginX, y + h, marginX + tableW, y + h);
    y += h;
  };

  pageHeader(true);
  if (body.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Nothing to show for these filters.', marginX, y + 8);
  }
  body.forEach((r, i) => drawRow(r, table.styles[i], i % 2 === 1));
  if (footer) drawRow(footer, 'total', false);

  // Page numbers and the print date, once the page count is known.
  const pages = doc.getNumberOfPages();
  const stamp = `Generated ${formatDate(todayLagos())}`;
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(stamp, marginX, pageH - 7);
    doc.text(`Page ${p} of ${pages}`, pageW - marginX, pageH - 7, { align: 'right' });
  }
  doc.save(`${table.fileName}.pdf`);
}

export async function exportTable<T>(format: ExportFormat, spec: ExportTableSpec<T>): Promise<void> {
  if (format === 'csv') return exportCsv(spec);
  if (format === 'xlsx') return exportXlsx(spec);
  return exportPdf(spec);
}
