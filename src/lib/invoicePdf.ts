// Invoice and quotation as a real PDF: text, not a picture of the screen.
//
// The page is worked out first as a list of drawing instructions (text, boxes,
// lines) by `layoutInvoicePdf`, which needs nothing from the browser except a
// way to measure text. `buildInvoicePdf` then replays that list onto jsPDF.
// Column widths, wrapping, page breaks and totals can therefore be tested
// without a browser.
//
// jsPDF's built-in Helvetica has no naira sign, so amounts are plain grouped
// numbers under an "NGN" heading.

import { plural } from '@/lib/utils';
import type { jsPDF } from 'jspdf';
import type { Invoice, InvoiceItem } from '@/types/invoices';
import { formatDate } from './dates';
import { loadJsPdf } from './exportLibs';
import { savePdf } from './saveFile';
import { DEFAULT_SELLER, type SellerDetails } from './company';
import {
  invoiceSummaryRows, lineDiscountLabel, storedInvoiceTotals,
  type StoredInvoiceTotals, type SummaryRow,
} from './invoiceTotals';

// ── Geometry (millimetres, A4 portrait) ──────────────────────────────────────
export const PAGE_W = 210;
export const PAGE_H = 297;
export const MARGIN = 14;
export const CONTENT_W = PAGE_W - MARGIN * 2;
const FOOTER_H = 14;
/** Lowest y content may reach. */
export const BOTTOM = PAGE_H - FOOTER_H - 4;
const CONT_TOP = 22; // where content starts on a continuation page
const PT = 0.3528;   // one point in mm

export type FontStyle = 'normal' | 'bold' | 'italic';
export type RGB = [number, number, number];
/** Width of `text` in mm at `size` points. */
export type Measure = (text: string, size: number, style?: FontStyle) => number;

export type PdfOp =
  | { kind: 'text'; x: number; y: number; text: string; size: number; style: FontStyle; color: RGB; align?: 'left' | 'right' | 'center'; angle?: number }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill: RGB }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; color: RGB; width: number }
  | { kind: 'logo'; x: number; y: number; w: number; h: number };

export interface PdfColumn {
  key: 'n' | 'description' | 'qty' | 'unit' | 'price' | 'discount' | 'amount';
  header: string;
  w: number;
  x: number;
  align: 'left' | 'right';
}

export interface PdfLayout {
  pages: PdfOp[][];
  columns: PdfColumn[];
  totals: StoredInvoiceTotals;
  summary: SummaryRow[];
}

const INK: RGB = [17, 24, 39];
const GREY: RGB = [100, 116, 139];
const LIGHT: RGB = [229, 231, 235];
const FILL: RGB = [243, 244, 246];
const BRAND: RGB = [185, 28, 28];
const RED: RGB = [220, 38, 38];
const GREEN: RGB = [22, 128, 61];

/** Helvetica is WinAnsi: swap what it cannot draw for something it can. */
export const pdfText = (v: unknown): string =>
  String(v ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '  ')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u20A6/g, 'NGN ')
    .replace(/[\u2022\u25CF\u00B7]/g, '-')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\n\x20-\xFF]/g, '');

/** 1234567 kobo as "12,345.67". */
export const pdfMoney = (minor: number): string =>
  (minor / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const pdfQty = (n: unknown): string => {
  const v = Number(n) || 0;
  return v.toLocaleString('en-NG', { maximumFractionDigits: 2 });
};

/** A rough text measurer for tests and anywhere jsPDF is not at hand. */
export const approxMeasure: Measure = (text, size, style) =>
  text.length * size * PT * (style === 'bold' ? 0.56 : 0.5);

/** Break text into lines no wider than `maxWidth`. Long words are split. */
export function wrapText(text: string, maxWidth: number, size: number, style: FontStyle, measure: Measure): string[] {
  const out: string[] = [];
  for (const para of pdfText(text).split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) { out.push(''); continue; }
    let line = '';
    for (let word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate, size, style) <= maxWidth) { line = candidate; continue; }
      if (line) { out.push(line); line = ''; }
      // A single word wider than the column: cut it.
      while (measure(word, size, style) > maxWidth && word.length > 1) {
        let cut = word.length - 1;
        while (cut > 1 && measure(word.slice(0, cut), size, style) > maxWidth) cut--;
        out.push(word.slice(0, cut));
        word = word.slice(cut);
      }
      line = word;
    }
    if (line) out.push(line);
  }
  return out;
}

/** The line table's columns. They always fill the content width exactly. */
export function invoiceColumns(hasDiscount: boolean, isEvent = false): PdfColumn[] {
  const spec: [PdfColumn['key'], string, number, 'left' | 'right'][] = hasDiscount
    ? [['n', '#', 8, 'left'], ['description', isEvent ? 'PACKAGE / SERVICE' : 'DESCRIPTION', 62, 'left'], ['qty', 'QTY', 15, 'right'],
       ['unit', 'UNIT', 15, 'left'], ['price', 'UNIT PRICE', 28, 'right'], ['discount', 'DISCOUNT', 24, 'right'], ['amount', 'AMOUNT (NGN)', 30, 'right']]
    : [['n', '#', 8, 'left'], ['description', isEvent ? 'PACKAGE / SERVICE' : 'DESCRIPTION', 80, 'left'], ['qty', 'QTY', 16, 'right'],
       ['unit', 'UNIT', 16, 'left'], ['price', 'UNIT PRICE', 30, 'right'], ['amount', 'AMOUNT (NGN)', 32, 'right']];
  let x = MARGIN;
  return spec.map(([key, header, w, align]) => {
    const col = { key, header, w, x, align };
    x += w;
    return col;
  });
}

const termsLabel = (days: unknown): string => {
  const d = Math.max(0, Math.round(Number(days) || 0));
  return d === 0 ? 'Due on receipt' : plural(d, 'day');
};

interface RowLine { text: string; size: number; style: FontStyle; color: RGB }

/**
 * Work out every page of the document.
 * `hasLogo` leaves room for the logo and records where it goes.
 */
export function layoutInvoicePdf(
  invoice: Invoice,
  items: InvoiceItem[],
  seller: SellerDetails,
  measure: Measure,
  opts: { hasLogo?: boolean } = {},
): PdfLayout {
  const isEvent = invoice.invoice_type === 'event';
  const isQuote = invoice.status === 'quotation';
  const cancelled = invoice.status === 'cancelled';
  // A cancelled document keeps the title it had: an invoice if it was issued.
  const docTitle = isQuote || (cancelled && !invoice.invoice_number) ? 'QUOTATION' : 'INVOICE';
  const number = invoice.invoice_number ?? invoice.quotation_number;
  const accent: RGB = isEvent ? [124, 58, 237] : [29, 78, 216];

  const totals = storedInvoiceTotals(invoice, items);
  const summary = invoiceSummaryRows(invoice, totals);
  const hasDiscount = totals.lines.some((l) => l.discountMinor > 0);
  const columns = invoiceColumns(hasDiscount, isEvent);
  const col = (k: PdfColumn['key']) => columns.find((c) => c.key === k)!;

  const pages: PdfOp[][] = [];
  let ops: PdfOp[] = [];
  let y = 0;
  let inTable = false;

  const text = (t: string, x: number, yy: number, size: number, style: FontStyle = 'normal', color: RGB = INK, align: 'left' | 'right' | 'center' = 'left') =>
    ops.push({ kind: 'text', x, y: yy, text: pdfText(t), size, style, color, align });
  const rule = (yy: number, color: RGB = LIGHT, width = 0.3, x1 = MARGIN, x2 = PAGE_W - MARGIN) =>
    ops.push({ kind: 'line', x1, y1: yy, x2, y2: yy, color, width });

  const startPage = () => {
    ops = [];
    pages.push(ops);
    if (cancelled) {
      ops.push({ kind: 'text', x: PAGE_W / 2, y: PAGE_H / 2 + 20, text: 'CANCELLED', size: 64, style: 'bold', color: [254, 226, 226], align: 'center', angle: 35 });
    }
  };

  const tableHead = () => {
    ops.push({ kind: 'rect', x: MARGIN, y, w: CONTENT_W, h: 7, fill: FILL });
    for (const c of columns) {
      text(c.header, c.align === 'right' ? c.x + c.w - 2 : c.x + 2, y + 4.7, 7, 'bold', GREY, c.align);
    }
    y += 7;
  };

  const newPage = () => {
    startPage();
    text(seller.name, MARGIN, 13, 10, 'bold', BRAND);
    text(`${docTitle} ${number} (continued)`, PAGE_W - MARGIN, 13, 8.5, 'normal', GREY, 'right');
    rule(16.5);
    y = CONT_TOP;
    if (inTable) tableHead();
  };

  /** Start a new page unless `h` more millimetres fit on this one. */
  const ensure = (h: number) => { if (y + h > BOTTOM) newPage(); };

  // ── First page header ──────────────────────────────────────────────────────
  startPage();
  const LOGO = 20;
  const leftX = opts.hasLogo ? MARGIN + LOGO + 4 : MARGIN;
  if (opts.hasLogo) ops.push({ kind: 'logo', x: MARGIN, y: 12, w: LOGO, h: LOGO });
  const leftW = 112 - leftX;

  let ly = 18.5;
  text(seller.name, leftX, ly, 16, 'bold', BRAND);
  ly += 4.6;
  if (seller.tagline) { text(wrapText(seller.tagline, leftW, 8, 'italic', measure)[0], leftX, ly, 8, 'italic', GREY); ly += 4; }
  for (const l of wrapText(seller.address, leftW, 8, 'normal', measure).slice(0, 3)) { text(l, leftX, ly, 8, 'normal', GREY); ly += 3.7; }
  const contact = [seller.phone, seller.email].filter(Boolean).join('  |  ');
  for (const l of wrapText(contact, leftW, 8, 'normal', measure).slice(0, 2)) { text(l, leftX, ly, 8, 'normal', GREY); ly += 3.7; }
  const ids = [seller.tin && `TIN: ${seller.tin}`, seller.rcNumber && `RC: ${seller.rcNumber}`].filter(Boolean).join('   ');
  if (ids) { text(ids, leftX, ly + 0.3, 8.5, 'bold', INK); ly += 4; }

  const RX = PAGE_W - MARGIN;
  let ry = 20;
  text(docTitle, RX, ry, 20, 'bold', accent, 'right');
  ry += 6;
  text(`No. ${number}`, RX, ry, 10, 'bold', INK, 'right');
  ry += 4.5;
  if (invoice.invoice_number && invoice.quotation_number) {
    text(`Quotation ref: ${invoice.quotation_number}`, RX, ry, 8, 'normal', GREY, 'right');
    ry += 4;
  }
  if (cancelled) { text('CANCELLED', RX, ry + 0.5, 10, 'bold', RED, 'right'); ry += 4.5; }

  y = Math.max(ly, ry, opts.hasLogo ? 12 + LOGO : 0) + 3;
  rule(y, LIGHT, 0.6);
  y += 7;

  // ── Bill to + details ──────────────────────────────────────────────────────
  const blockTop = y;
  text('BILL TO', MARGIN, y, 7.5, 'bold', GREY);
  let by = y + 5;
  for (const l of wrapText(invoice.customer_name, 88, 10.5, 'bold', measure)) { text(l, MARGIN, by, 10.5, 'bold'); by += 4.8; }
  const billLines = [invoice.customer_email, invoice.customer_phone, invoice.customer_address,
    invoice.customer_tin ? `TIN: ${invoice.customer_tin}` : null].filter(Boolean) as string[];
  for (const raw of billLines) {
    for (const l of wrapText(raw, 88, 9, 'normal', measure)) { text(l, MARGIN, by, 9, 'normal', [55, 65, 81]); by += 4.3; }
  }

  const DX = 112;
  text('DETAILS', DX, blockTop, 7.5, 'bold', GREY);
  let dy = blockTop + 5;
  const pair = (label: string, value: string, color: RGB = INK, style: FontStyle = 'normal') => {
    text(label, DX, dy, 8.5, 'normal', GREY);
    text(value, DX + 32, dy, 9, style, color);
    dy += 4.6;
  };
  pair('Issue date', formatDate(invoice.issue_date));
  if (isQuote) {
    if (invoice.valid_until) pair('Valid until', formatDate(invoice.valid_until));
    pair('Payment terms', termsLabel(invoice.payment_terms_days));
  } else {
    if (invoice.converted_at) pair('Invoice date', formatDate(invoice.converted_at));
    if (invoice.due_date) pair('Due date', formatDate(invoice.due_date), INK, 'bold');
    pair('Payment terms', termsLabel(invoice.payment_terms_days));
    if (!cancelled) {
      const paid = invoice.payment_status === 'paid';
      pair('Payment', paid ? 'Paid' : invoice.payment_status === 'partial' ? 'Part paid' : 'Unpaid', paid ? GREEN : INK, 'bold');
    }
  }
  y = Math.max(by, dy) + 2;

  // ── Event details ──────────────────────────────────────────────────────────
  const eventPairs: [string, string][] = [];
  if (isEvent) {
    if (invoice.event_name) eventPairs.push(['Event', invoice.event_name]);
    if (invoice.event_date) eventPairs.push(['Date', formatDate(invoice.event_date)]);
    if (invoice.event_venue) eventPairs.push(['Venue', invoice.event_venue]);
    if (invoice.number_of_guests != null) eventPairs.push(['Guests', Number(invoice.number_of_guests).toLocaleString('en-NG')]);
  }
  if (eventPairs.length) {
    rule(y);
    y += 6;
    text('EVENT DETAILS', MARGIN, y, 7.5, 'bold', GREY);
    y += 5;
    for (const [label, value] of eventPairs) {
      const lines = wrapText(value, CONTENT_W - 24, 9, 'normal', measure);
      text(label, MARGIN, y, 8.5, 'normal', GREY);
      for (const l of lines) { text(l, MARGIN + 24, y, 9); y += 4.4; }
    }
    y += 1.5;
  }

  // ── Line table ─────────────────────────────────────────────────────────────
  y += 3;
  ensure(7 + 12);
  inTable = true;
  tableHead();

  const descW = col('description').w - 4;
  const LH = 4.4;
  const SUB_LH = 3.7;
  const PAD = 2.2;

  const drawRow = (
    n: string,
    lines: RowLine[],
    cells: Partial<Record<PdfColumn['key'], string>>,
    tint?: RGB,
  ) => {
    const lh = (l: RowLine) => (l.size >= 9 ? LH : SUB_LH);
    const height = PAD * 2 + lines.reduce((s, l) => s + lh(l), 0);
    // Keep a row together when it fits on a page of its own.
    if (y + height > BOTTOM && height <= BOTTOM - CONT_TOP - 7) newPage();
    if (tint && y + height <= BOTTOM) ops.push({ kind: 'rect', x: MARGIN, y, w: CONTENT_W, h: height, fill: tint });
    y += PAD;
    lines.forEach((line, i) => {
      if (y + lh(line) > BOTTOM) { newPage(); y += PAD; }
      const base = y + lh(line) - 1.1;
      if (i === 0) {
        text(n, col('n').x + 2, base, 9, 'normal', GREY);
        for (const c of columns) {
          const v = cells[c.key];
          if (v == null || c.key === 'n' || c.key === 'description') continue;
          text(v, c.align === 'right' ? c.x + c.w - 2 : c.x + 2, base, 9, c.key === 'amount' ? 'bold' : 'normal',
            c.key === 'discount' ? RED : INK, c.align);
        }
      }
      text(line.text, col('description').x + 2, base, line.size, line.style, line.color);
      y += lh(line);
    });
    y += PAD;
    rule(y, LIGHT, 0.2);
  };

  items.forEach((item, idx) => {
    const t = totals.lines[idx];
    const lines: RowLine[] = wrapText(item.description, descW, 9, 'bold', measure)
      .map((tx) => ({ text: tx, size: 9, style: 'bold' as FontStyle, color: INK }));
    if (lines.length === 0) lines.push({ text: '', size: 9, style: 'bold', color: INK });
    if (t.lineType !== 'item') {
      lines.push({ text: t.lineType === 'delivery' ? 'Delivery charge' : 'Packaging charge', size: 7.8, style: 'italic', color: GREY });
    }
    const discLabel = lineDiscountLabel(item);
    if (t.discountMinor > 0 && item.discount_type !== 'amount' && discLabel) {
      lines.push({ text: `${discLabel} discount`, size: 7.8, style: 'normal', color: RED });
    }
    for (const sub of String(item.item_details ?? '').split('\n').map((s) => s.trim()).filter(Boolean)) {
      wrapText(`- ${sub.replace(/^[-\u2022\u00B7]\s*/, '')}`, descW, 7.8, 'normal', measure)
        .forEach((tx) => lines.push({ text: tx, size: 7.8, style: 'normal', color: GREY }));
    }
    drawRow(String(idx + 1), lines, {
      qty: pdfQty(item.quantity),
      unit: pdfText(item.unit ?? ''),
      price: pdfMoney(Math.round((Number(item.unit_price) || 0) * 100)),
      discount: t.discountMinor > 0 ? `-${pdfMoney(t.discountMinor)}` : '',
      amount: pdfMoney(t.netMinor),
    });
  });

  if (isEvent && invoice.waiter_required && totals.waiterMinor > 0) {
    const lines: RowLine[] = [{ text: 'Waiter service', size: 9, style: 'bold', color: INK }];
    if (invoice.number_of_waiters != null && invoice.cost_per_waiter != null) {
      lines.push({
        text: `${invoice.number_of_waiters} waiter${invoice.number_of_waiters === 1 ? '' : 's'} at ${pdfMoney(Math.round(Number(invoice.cost_per_waiter) * 100))} each. No VAT.`,
        size: 7.8, style: 'normal', color: GREY,
      });
    }
    drawRow('', lines, {
      qty: invoice.number_of_waiters != null ? String(invoice.number_of_waiters) : '',
      unit: 'waiter',
      price: invoice.cost_per_waiter != null ? pdfMoney(Math.round(Number(invoice.cost_per_waiter) * 100)) : '',
      discount: '',
      amount: pdfMoney(totals.waiterMinor),
    }, [249, 250, 251]);
  }
  inTable = false;

  // ── Totals, with the VAT summary beside them ───────────────────────────────
  const ROW_H = 5.4;
  const totalsH = summary.reduce((s, r) => s + ROW_H + (r.note ? 3.2 : 0) + (r.kind === 'total' ? 3 : 0), 0) + 4;
  const vatRate = `${Number((Number(invoice.tax_percent) || 0).toFixed(2))}%`;
  const vatLines: [string, string][] = [
    ['Amount subject to VAT', pdfMoney(totals.taxableMinor)],
    [`VAT at ${vatRate}`, pdfMoney(totals.taxMinor)],
  ];
  if (totals.waiterMinor > 0) vatLines.push(['Not subject to VAT', pdfMoney(totals.waiterMinor)]);
  const vatH = 9 + vatLines.length * 4.6;
  y += 5;
  ensure(Math.max(totalsH, vatH) + 2);
  const blockY = y;

  // VAT summary (left)
  const VW = 78;
  ops.push({ kind: 'rect', x: MARGIN, y: blockY, w: VW, h: vatH, fill: [249, 250, 251] });
  text('VAT SUMMARY (NGN)', MARGIN + 3, blockY + 5, 7.5, 'bold', GREY);
  let vy = blockY + 10.5;
  for (const [label, value] of vatLines) {
    text(label, MARGIN + 3, vy, 8.5, 'normal', GREY);
    text(value, MARGIN + VW - 3, vy, 8.5, 'normal', INK, 'right');
    vy += 4.6;
  }

  // Totals (right)
  const TX = PAGE_W - MARGIN - 82;
  let ty = blockY + 4;
  for (const r of summary) {
    if (r.kind === 'total') {
      rule(ty - 2.6, INK, 0.5, TX, RX);
      ty += 2.4;
      text('Total (NGN)', TX, ty, 11, 'bold');
      text(pdfMoney(r.minor), RX, ty, 11, 'bold', accent, 'right');
      ty += ROW_H + 0.6;
      continue;
    }
    const color: RGB = r.kind === 'discount' ? RED : r.kind === 'paid' ? GREEN : r.kind === 'balance' ? INK : [55, 65, 81];
    const style: FontStyle = r.kind === 'balance' ? 'bold' : 'normal';
    text(r.label, TX, ty, 9, style, r.kind === 'normal' ? GREY : color);
    text(r.minor < 0 ? `-${pdfMoney(-r.minor)}` : pdfMoney(r.minor), RX, ty, 9, style, color, 'right');
    ty += ROW_H;
    if (r.note) { text(r.note, TX, ty - 1.6, 7, 'italic', GREY); ty += 3.2; }
  }
  y = Math.max(vy, ty) + 4;

  // ── Bank details ───────────────────────────────────────────────────────────
  if (invoice.bank_name || invoice.account_number || invoice.account_name) {
    ensure(19);
    text('PAYMENT ACCOUNT', MARGIN, y, 7.5, 'bold', GREY);
    y += 3;
    ops.push({ kind: 'rect', x: MARGIN, y, w: CONTENT_W, h: 14, fill: [248, 250, 252] });
    const third = CONTENT_W / 3;
    const cell = (i: number, label: string, value: string | null, bold = false) => {
      if (!value) return;
      const x = MARGIN + 4 + third * i;
      text(label, x, y + 5, 7.5, 'normal', GREY);
      text(wrapText(value, third - 6, 10, 'bold', measure)[0] ?? '', x, y + 10.3, bold ? 11 : 10, 'bold');
    };
    cell(0, 'Bank', invoice.bank_name);
    cell(1, 'Account number', invoice.account_number, true);
    cell(2, 'Account name', invoice.account_name);
    y += 14 + 6;
  }

  // ── Notes and terms ────────────────────────────────────────────────────────
  const prose = (title: string, body: string | null) => {
    if (!body || !body.trim()) return;
    ensure(12);
    text(title, MARGIN, y, 7.5, 'bold', GREY);
    y += 4.6;
    for (const l of wrapText(body, CONTENT_W, 8.5, 'normal', measure)) {
      ensure(4.2);
      text(l, MARGIN, y, 8.5, 'normal', [75, 85, 99]);
      y += 4;
    }
    y += 3;
  };
  prose('NOTES', invoice.notes);
  prose('TERMS', invoice.terms);

  // ── Footers, once the page count is known ──────────────────────────────────
  pages.forEach((p, i) => {
    const fy = PAGE_H - FOOTER_H;
    p.push({ kind: 'line', x1: MARGIN, y1: fy, x2: PAGE_W - MARGIN, y2: fy, color: LIGHT, width: 0.3 });
    p.push({ kind: 'text', x: MARGIN, y: fy + 5, text: pdfText(`Thank you for your business.  ${seller.name}  |  ${seller.phone}`), size: 7.5, style: 'normal', color: GREY, align: 'left' });
    p.push({ kind: 'text', x: PAGE_W - MARGIN, y: fy + 5, text: `Page ${i + 1} of ${pages.length}`, size: 7.5, style: 'normal', color: GREY, align: 'right' });
  });

  return { pages, columns, totals, summary };
}

// ── Rendering ────────────────────────────────────────────────────────────────

/** The logo, scaled down and flattened onto white so it adds a few KB, not 74. */
async function loadLogo(): Promise<string | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) { resolve(null); return; }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, size, size);
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        const k = Math.min(size / w, size / h);
        ctx.drawImage(img, (size - w * k) / 2, (size - h * k) / 2, w * k, h * k);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = '/favicon.png';
  });
}

export interface InvoicePdfOptions {
  /** Seller details; loaded from the company profile when left out. */
  seller?: SellerDetails;
  /** A JPEG data URL, or null for no logo. Left out, the app logo is used. */
  logo?: string | null;
  fileName?: string;
  /** false leaves the text uncompressed (used by tests to read it back). */
  compress?: boolean;
}

/** Build the PDF document without saving it. */
export async function buildInvoicePdf(
  invoice: Invoice,
  items: InvoiceItem[] = invoice.items ?? [],
  opts: InvoicePdfOptions = {},
): Promise<jsPDF> {
  const [{ jsPDF: JsPDF }, logo, seller] = await Promise.all([
    loadJsPdf(),
    opts.logo === undefined ? loadLogo() : Promise.resolve(opts.logo),
    opts.seller
      ? Promise.resolve(opts.seller)
      : import('./company').then((m) => m.loadSeller()).catch(() => DEFAULT_SELLER),
  ]);

  const doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: opts.compress ?? true });
  const measure: Measure = (t, size, style = 'normal') => {
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
    return doc.getTextWidth(t);
  };
  const layout = layoutInvoicePdf(invoice, items, seller, measure, { hasLogo: !!logo });

  layout.pages.forEach((page, i) => {
    if (i > 0) doc.addPage();
    for (const op of page) {
      if (op.kind === 'text') {
        doc.setFont('helvetica', op.style);
        doc.setFontSize(op.size);
        doc.setTextColor(op.color[0], op.color[1], op.color[2]);
        doc.text(op.text, op.x, op.y, { align: op.align ?? 'left', ...(op.angle ? { angle: op.angle } : {}) });
      } else if (op.kind === 'rect') {
        doc.setFillColor(op.fill[0], op.fill[1], op.fill[2]);
        doc.rect(op.x, op.y, op.w, op.h, 'F');
      } else if (op.kind === 'line') {
        doc.setDrawColor(op.color[0], op.color[1], op.color[2]);
        doc.setLineWidth(op.width);
        doc.line(op.x1, op.y1, op.x2, op.y2);
      } else if (logo) {
        doc.addImage(logo, 'JPEG', op.x, op.y, op.w, op.h, undefined, 'FAST');
      }
    }
  });

  doc.setProperties({
    title: `${invoice.status === 'quotation' ? 'Quotation' : 'Invoice'} ${invoice.invoice_number ?? invoice.quotation_number}`,
    author: seller.name,
  });
  return doc;
}

/**
 * Download an invoice or quotation as a text PDF.
 * `items` defaults to the lines already on the invoice.
 */
export async function downloadInvoicePdf(
  invoice: Invoice,
  items: InvoiceItem[] = invoice.items ?? [],
  opts: InvoicePdfOptions = {},
): Promise<void> {
  const doc = await buildInvoicePdf(invoice, items, opts);
  savePdf(doc, opts.fileName ?? `${invoice.invoice_number ?? invoice.quotation_number}.pdf`);
}
