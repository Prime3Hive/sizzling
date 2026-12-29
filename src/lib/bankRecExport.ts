// Bank reconciliation statement as a PDF (real text, via jspdf) and as an
// Excel workbook. Both libraries are loaded only when an export is asked for.

import type { jsPDF } from 'jspdf';
import { formatDate, formatDateTime } from '@/lib/dates';
import { logExport } from '@/lib/exportLog';
import { loadJsPdf, loadXlsx, warmExport } from '@/lib/exportLibs';
import { saveFile, savePdf } from '@/lib/saveFile';

export interface BankRecExportItem {
  date: string;
  description: string;
  reference?: string | null;
  /** Signed kobo from the bank account's point of view: money in is positive. */
  amountMinor: number;
  note?: string | null;
}

export interface BankRecExportData {
  bankName: string;
  accountNumber: string;
  accountName: string;
  ledgerAccountCode: string;
  monthStart: string;
  monthEnd: string;
  openingMinor: number;
  clearedInMinor: number;
  clearedOutMinor: number;
  closingMinor: number;
  ledgerBalanceMinor: number;
  ledgerOutstandingMinor: number;
  ledgerOutstandingCount: number;
  statementOutstandingMinor: number;
  statementOutstandingCount: number;
  differenceMinor: number;
  /** Ledger lines not on the statement. */
  ledgerOutstanding: BankRecExportItem[];
  /** Statement lines not in the ledger. */
  statementOutstanding: BankRecExportItem[];
  /** When the reconciliation was completed, if it was. */
  completedAt?: string | null;
  note?: string | null;
}

// jsPDF's built-in Helvetica has no naira glyph, so amounts are plain grouped
// numbers under an "NGN" heading, the same as the payroll register.
const money = (minor: number) =>
  (minor / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthTitle = (monthStart: string) => `${MONTHS[Number(monthStart.slice(5, 7)) - 1]} ${monthStart.slice(0, 4)}`;

/** The rows of the summary, shared by the PDF, the workbook and the screen. */
export function bankRecSummaryRows(d: BankRecExportData): Array<{ label: string; minor: number; strong?: boolean }> {
  return [
    { label: `Opening balance per statement, ${formatDate(d.monthStart)}`, minor: d.openingMinor },
    { label: 'Add: cleared in', minor: d.clearedInMinor },
    { label: 'Less: cleared out', minor: -d.clearedOutMinor },
    { label: `Closing balance per statement, ${formatDate(d.monthEnd)}`, minor: d.closingMinor, strong: true },
    { label: `In the books, not yet on the statement (${d.ledgerOutstandingCount})`, minor: d.ledgerOutstandingMinor },
    { label: 'Adjusted statement balance', minor: d.closingMinor + d.ledgerOutstandingMinor, strong: true },
    { label: `Balance per ledger, account ${d.ledgerAccountCode}`, minor: d.ledgerBalanceMinor, strong: true },
    { label: `On the statement, not yet in the books (${d.statementOutstandingCount})`, minor: d.statementOutstandingMinor },
    { label: 'Adjusted ledger balance', minor: d.ledgerBalanceMinor + d.statementOutstandingMinor, strong: true },
    { label: 'Difference', minor: d.differenceMinor, strong: true },
  ];
}

const fileStem = (d: BankRecExportData) =>
  `Bank_Reconciliation_${d.bankName.replace(/[^A-Za-z0-9]+/g, '_')}_${d.monthStart.slice(0, 7)}`;

function fit(doc: jsPDF, text: string, width: number): string {
  if (doc.getTextWidth(text) <= width) return text;
  let t = text;
  while (t.length > 1 && doc.getTextWidth(`${t}...`) > width) t = t.slice(0, -1);
  return `${t}...`;
}

// Helvetica is WinAnsi: anything outside it prints as garbage, so narrations
// are reduced to plain Latin text.
const plain = (s: string) => s.replace(/₦/g, 'NGN ').replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ').replace(/\s+/g, ' ').trim();

export async function exportBankRecPdf(d: BankRecExportData): Promise<void> {
  warmExport('pdf');
  await logExport(`Bank reconciliation: ${d.bankName} ${d.accountNumber}, ${monthTitle(d.monthStart)}`, 'pdf');
  const { jsPDF } = await loadJsPdf();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const mx = 14;
  const right = pageW - mx;
  const generated = formatDateTime(new Date());
  let pageNo = 0;
  let y = 0;

  const header = () => {
    pageNo += 1;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(234, 88, 12);
    doc.text('Sizzling Spices Ltd.', mx, 15);
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text('BANK RECONCILIATION STATEMENT', mx, 22);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(plain(`${d.bankName} ${d.accountNumber}  |  ${d.accountName}  |  ${monthTitle(d.monthStart)}`), mx, 27.5);
    doc.text(`Generated: ${generated}`, right, 15, { align: 'right' });
    doc.text(d.completedAt ? `Completed: ${formatDate(d.completedAt)}` : 'Draft, not completed', right, 20, { align: 'right' });
    doc.setDrawColor(234, 88, 12);
    doc.setLineWidth(0.4);
    doc.line(mx, 30.5, right, 30.5);
    y = 38;
  };
  const footer = () => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(150, 163, 175);
    doc.text('CONFIDENTIAL. Amounts in NGN.', mx, pageH - 7);
    doc.text(`Page ${pageNo}`, right, pageH - 7, { align: 'right' });
  };
  const need = (h: number) => {
    if (y + h <= pageH - 14) return;
    footer();
    doc.addPage();
    header();
  };

  header();

  // Summary
  for (const row of bankRecSummaryRows(d)) {
    need(7);
    if (row.strong) {
      doc.setFillColor(248, 250, 252);
      doc.rect(mx, y - 4.6, right - mx, 6.6, 'F');
    }
    doc.setFont('helvetica', row.strong ? 'bold' : 'normal');
    doc.setFontSize(9.5);
    if (row.label === 'Difference' && row.minor !== 0) doc.setTextColor(220, 38, 38);
    else doc.setTextColor(30, 41, 59);
    doc.text(row.label, mx + 2, y);
    doc.text(money(row.minor), right - 2, y, { align: 'right' });
    y += 6.8;
  }
  if (d.note) {
    need(10);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    const wrapped = doc.splitTextToSize(plain(`Note: ${d.note}`), right - mx - 4) as string[];
    doc.text(wrapped, mx + 2, y + 1);
    y += wrapped.length * 4 + 3;
  }

  // Outstanding lists
  const cols = [
    { header: 'Date', width: 24, align: 'left' as const },
    { header: 'Details', width: 0, align: 'left' as const },
    { header: 'Reference', width: 34, align: 'left' as const },
    { header: 'Amount (NGN)', width: 30, align: 'right' as const },
  ];
  cols[1].width = right - mx - cols[0].width - cols[2].width - cols[3].width;
  const xOf = (i: number) => mx + cols.slice(0, i).reduce((t, c) => t + c.width, 0);

  const table = (title: string, items: BankRecExportItem[], count: number, total: number) => {
    need(22);
    y += 5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(title, mx, y);
    y += 5;
    const head = () => {
      doc.setFillColor(234, 88, 12);
      doc.rect(mx, y - 4.4, right - mx, 6, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(255, 255, 255);
      cols.forEach((c, i) => doc.text(c.header, c.align === 'right' ? xOf(i) + c.width - 1.5 : xOf(i) + 1.5, y, { align: c.align }));
      y += 6;
    };
    head();
    if (!items.length) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text('None.', mx + 1.5, y);
      y += 6;
      return;
    }
    items.forEach((it, idx) => {
      if (y + 6 > pageH - 14) { footer(); doc.addPage(); header(); head(); }
      if (idx % 2 === 1) { doc.setFillColor(248, 250, 252); doc.rect(mx, y - 4.2, right - mx, 5.6, 'F'); }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(30, 41, 59);
      const details = plain(it.note ? `${it.description} (${it.note})` : it.description);
      doc.text(formatDate(it.date), xOf(0) + 1.5, y);
      doc.text(fit(doc, details || '-', cols[1].width - 3), xOf(1) + 1.5, y);
      doc.text(fit(doc, plain(it.reference ?? '') || '-', cols[2].width - 3), xOf(2) + 1.5, y);
      doc.text(money(it.amountMinor), xOf(3) + cols[3].width - 1.5, y, { align: 'right' });
      y += 5.6;
    });
    need(8);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.2);
    doc.line(mx, y - 3.6, right, y - 3.6);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(count > items.length ? `Total of all ${count} items (first ${items.length} listed)` : `Total, ${count} item${count === 1 ? '' : 's'}`, xOf(1) + 1.5, y);
    doc.text(money(total), xOf(3) + cols[3].width - 1.5, y, { align: 'right' });
    y += 6;
  };

  table('In the books, not yet on the statement', d.ledgerOutstanding, d.ledgerOutstandingCount, d.ledgerOutstandingMinor);
  table('On the statement, not yet in the books', d.statementOutstanding, d.statementOutstandingCount, d.statementOutstandingMinor);

  need(26);
  y += 12;
  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.2);
  doc.line(mx, y, mx + 60, y);
  doc.line(right - 60, y, right, y);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('Prepared by', mx, y + 4);
  doc.text('Reviewed by', right - 60, y + 4);

  footer();
  savePdf(doc, `${fileStem(d)}.pdf`);
}

export async function exportBankRecExcel(d: BankRecExportData): Promise<void> {
  warmExport('xlsx');
  await logExport(`Bank reconciliation: ${d.bankName} ${d.accountNumber}, ${monthTitle(d.monthStart)}`, 'xlsx');
  const XLSX = await loadXlsx();
  const naira = (minor: number) => minor / 100;

  const summary: Array<Array<string | number>> = [
    ['Sizzling Spices Ltd.'],
    ['Bank reconciliation statement'],
    [`${d.bankName} ${d.accountNumber}`, d.accountName],
    ['Month', monthTitle(d.monthStart)],
    ['Status', d.completedAt ? `Completed ${formatDate(d.completedAt)}` : 'Draft, not completed'],
    [],
    ['', 'Amount (NGN)'],
    ...bankRecSummaryRows(d).map((r) => [r.label, naira(r.minor)]),
  ];
  if (d.note) summary.push([], ['Note', d.note]);

  const items = (list: BankRecExportItem[]) => [
    ['Date', 'Details', 'Reference', 'Note', 'Amount (NGN)'],
    ...list.map((i) => [formatDate(i.date), i.description, i.reference ?? '', i.note ?? '', naira(i.amountMinor)]),
  ];

  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.aoa_to_sheet(summary);
  ws1['!cols'] = [{ wch: 58 }, { wch: 22 }];
  XLSX.utils.book_append_sheet(wb, ws1, 'Summary');
  const ws2 = XLSX.utils.aoa_to_sheet(items(d.ledgerOutstanding));
  ws2['!cols'] = [{ wch: 13 }, { wch: 60 }, { wch: 24 }, { wch: 24 }, { wch: 18 }];
  XLSX.utils.book_append_sheet(wb, ws2, 'In books not on statement');
  const ws3 = XLSX.utils.aoa_to_sheet(items(d.statementOutstanding));
  ws3['!cols'] = ws2['!cols'];
  XLSX.utils.book_append_sheet(wb, ws3, 'On statement not in books');

  for (const ws of [ws1, ws2, ws3]) {
    const ref = ws['!ref'];
    if (!ref) continue;
    const range = XLSX.utils.decode_range(ref);
    for (let r = range.s.r; r <= range.e.r; r++) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (cell && cell.t === 'n') cell.z = '#,##0.00';
      }
    }
  }

  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  saveFile(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${fileStem(d)}.xlsx`);
}
