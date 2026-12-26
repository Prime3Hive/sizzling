// The portal's structured invoice export: one invoice as JSON, with the
// seller's and buyer's TIN, tax worked out per line, and totals.
//
// This is the portal's own format. It carries the data an e-invoicing
// submission to the NRS (Nigeria Revenue Service) needs, but it is not that
// service's schema and nothing here submits anything. `validation` lists what
// is missing so the gaps can be closed before the data is used elsewhere.

import type { Invoice, InvoiceItem } from '@/types/invoices';
import type { SellerDetails } from './company';
import { allocateMinor, storedInvoiceTotals, toNaira } from './invoiceTotals';

export const STRUCTURED_FORMAT = 'sizzling-portal-invoice';
export const STRUCTURED_FORMAT_VERSION = '1.0';

export type TaxCode = 'VAT' | 'NONE';

export interface StructuredLine {
  number: number;
  line_type: 'item' | 'delivery' | 'packaging' | 'service_charge' | 'waiter_service';
  description: string;
  quantity: number;
  unit: string;
  unit_price: number;
  gross_amount: number;
  /** The line's own discount. */
  line_discount: number;
  net_amount: number;
  /** This line's share of the document-level discount. */
  document_discount: number;
  taxable_amount: number;
  tax_code: TaxCode;
  tax_rate: number;
  tax_amount: number;
  /** taxable_amount + tax_amount. */
  total_amount: number;
}

export interface ValidationIssue { field: string; message: string }

export interface StructuredInvoice {
  format: typeof STRUCTURED_FORMAT;
  format_version: typeof STRUCTURED_FORMAT_VERSION;
  document: {
    kind: 'invoice' | 'quotation';
    status: string;
    number: string;
    quotation_number: string | null;
    issue_date: string;
    invoice_date: string | null;
    due_date: string | null;
    payment_terms_days: number;
    currency: 'NGN';
  };
  seller: { name: string; tin: string | null; rc_number: string | null; address: string | null; phone: string | null; email: string | null };
  buyer: { name: string; tin: string | null; address: string | null; phone: string | null; email: string | null };
  lines: StructuredLine[];
  tax_summary: { tax_code: TaxCode; tax_rate: number; taxable_amount: number; tax_amount: number }[];
  totals: {
    lines_net: number;
    document_discount: number;
    taxable_amount: number;
    non_taxable_amount: number;
    tax_amount: number;
    total: number;
    amount_paid: number;
    balance_due: number;
  };
  validation: {
    /** true when no required field is missing. */
    complete: boolean;
    missing: ValidationIssue[];
    warnings: ValidationIssue[];
  };
}

const blank = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s : null;
};

export function exportInvoiceStructured(
  invoice: Invoice,
  items: InvoiceItem[],
  seller: SellerDetails,
): StructuredInvoice {
  const t = storedInvoiceTotals(invoice, items);
  const rate = Number(invoice.tax_percent) || 0;
  const code: TaxCode = rate > 0 && t.taxMinor > 0 ? 'VAT' : 'NONE';

  // The document discount applies to item lines only, in proportion to their net.
  const itemIdx = t.lines.map((l, i) => (l.lineType === 'item' ? i : -1)).filter((i) => i >= 0);
  const discShares = allocateMinor(t.docDiscountMinor, itemIdx.map((i) => t.lines[i].netMinor));
  const docDisc = t.lines.map(() => 0);
  itemIdx.forEach((i, k) => { docDisc[i] = discShares[k]; });

  interface Draft { line: Omit<StructuredLine, 'tax_amount' | 'total_amount' | 'number'>; taxableMinor: number; taxed: boolean }
  const drafts: Draft[] = items.map((it, i) => {
    const l = t.lines[i];
    const taxable = l.netMinor - docDisc[i];
    return {
      taxableMinor: taxable,
      taxed: code === 'VAT',
      line: {
        line_type: l.lineType,
        description: (it.description ?? '').trim(),
        quantity: Number(it.quantity) || 0,
        unit: it.unit ?? '',
        unit_price: Number(it.unit_price) || 0,
        gross_amount: toNaira(l.grossMinor),
        line_discount: toNaira(l.discountMinor),
        net_amount: toNaira(l.netMinor),
        document_discount: toNaira(docDisc[i]),
        taxable_amount: toNaira(taxable),
        tax_code: code,
        tax_rate: code === 'VAT' ? rate : 0,
      },
    };
  });
  if (t.serviceChargeMinor > 0) {
    drafts.push({
      taxableMinor: t.serviceChargeMinor,
      taxed: code === 'VAT',
      line: {
        line_type: 'service_charge', description: `Service charge (${Number(invoice.service_charge_percent) || 0}%)`,
        quantity: 1, unit: 'lot', unit_price: toNaira(t.serviceChargeMinor),
        gross_amount: toNaira(t.serviceChargeMinor), line_discount: 0, net_amount: toNaira(t.serviceChargeMinor),
        document_discount: 0, taxable_amount: toNaira(t.serviceChargeMinor),
        tax_code: code, tax_rate: code === 'VAT' ? rate : 0,
      },
    });
  }
  if (t.waiterMinor > 0) {
    // Waiters are passed on at cost; the portal charges no VAT on them.
    drafts.push({
      taxableMinor: 0,
      taxed: false,
      line: {
        line_type: 'waiter_service', description: 'Waiter service',
        quantity: Number(invoice.number_of_waiters) || 1, unit: 'waiter',
        unit_price: Number(invoice.cost_per_waiter) || toNaira(t.waiterMinor),
        gross_amount: toNaira(t.waiterMinor), line_discount: 0, net_amount: toNaira(t.waiterMinor),
        document_discount: 0, taxable_amount: 0, tax_code: 'NONE', tax_rate: 0,
      },
    });
  }

  // Share the document's VAT across the taxed lines so they add up to it exactly.
  const taxedIdx = drafts.map((d, i) => (d.taxed ? i : -1)).filter((i) => i >= 0);
  const taxShares = allocateMinor(t.taxMinor, taxedIdx.map((i) => drafts[i].taxableMinor));
  const taxOf = drafts.map(() => 0);
  taxedIdx.forEach((i, k) => { taxOf[i] = taxShares[k]; });

  const lines: StructuredLine[] = drafts.map((d, i) => {
    const base = d.line.line_type === 'waiter_service' ? t.waiterMinor : d.taxableMinor;
    return { number: i + 1, ...d.line, tax_amount: toNaira(taxOf[i]), total_amount: toNaira(base + taxOf[i]) };
  });

  const taxableMinor = drafts.filter((d) => d.taxed).reduce((s, d) => s + d.taxableMinor, 0);
  const nonTaxableMinor = t.totalMinor - t.taxMinor - taxableMinor;
  const tax_summary: StructuredInvoice['tax_summary'] = [];
  if (code === 'VAT') tax_summary.push({ tax_code: 'VAT', tax_rate: rate, taxable_amount: toNaira(taxableMinor), tax_amount: toNaira(t.taxMinor) });
  if (nonTaxableMinor !== 0 || code === 'NONE') {
    tax_summary.push({ tax_code: 'NONE', tax_rate: 0, taxable_amount: toNaira(code === 'NONE' ? t.totalMinor : nonTaxableMinor), tax_amount: 0 });
  }

  const isInvoice = invoice.status !== 'quotation' && !!invoice.invoice_number;
  const number = invoice.invoice_number ?? invoice.quotation_number;

  // ── Validation ─────────────────────────────────────────────────────────────
  const missing: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const need = (ok: unknown, field: string, message: string) => { if (!ok) missing.push({ field, message }); };

  need(blank(seller.name), 'seller.name', 'Seller name is not set.');
  need(blank(seller.tin), 'seller.tin', 'Seller TIN is not set. Add it under Admin, Bank accounts, Company details.');
  need(blank(seller.address), 'seller.address', 'Seller address is not set.');
  need(blank(number), 'document.number', 'The document has no number.');
  need(blank(invoice.issue_date), 'document.issue_date', 'Issue date is missing.');
  need(blank(invoice.customer_name), 'buyer.name', 'Customer name is missing.');
  if (isInvoice) need(blank(invoice.due_date), 'document.due_date', 'Due date is missing.');
  need(items.length > 0, 'lines', 'The document has no lines.');
  lines.forEach((l, i) => {
    if (!l.description) missing.push({ field: `lines[${i}].description`, message: `Line ${i + 1} has no description.` });
    if (!(l.quantity > 0)) missing.push({ field: `lines[${i}].quantity`, message: `Line ${i + 1} has no quantity.` });
  });

  if (!isInvoice) warnings.push({ field: 'document.kind', message: 'This is a quotation, not an issued invoice.' });
  if (invoice.status === 'cancelled') warnings.push({ field: 'document.status', message: 'This document is cancelled.' });
  if (!blank(invoice.customer_tin)) {
    warnings.push({ field: 'buyer.tin', message: 'Customer TIN is not set. It is needed when the customer is a business.' });
  }
  if (/^\s*walk[\s-]*in/i.test(invoice.customer_name ?? '')) {
    warnings.push({ field: 'buyer.name', message: 'The customer is recorded as Walk-in.' });
  }
  const linesTotalMinor = lines.reduce((s, l) => s + Math.round(l.total_amount * 100), 0);
  if (linesTotalMinor !== t.totalMinor) {
    warnings.push({
      field: 'totals.total',
      message: `Lines add up to ${toNaira(linesTotalMinor).toFixed(2)} but the document total is ${toNaira(t.totalMinor).toFixed(2)}.`,
    });
  }

  return {
    format: STRUCTURED_FORMAT,
    format_version: STRUCTURED_FORMAT_VERSION,
    document: {
      kind: isInvoice ? 'invoice' : 'quotation',
      status: invoice.status,
      number,
      quotation_number: blank(invoice.quotation_number),
      issue_date: invoice.issue_date,
      invoice_date: invoice.converted_at ?? null,
      due_date: invoice.due_date ?? null,
      payment_terms_days: Math.max(0, Math.round(Number(invoice.payment_terms_days) || 0)),
      currency: 'NGN',
    },
    seller: {
      name: seller.name, tin: blank(seller.tin), rc_number: blank(seller.rcNumber),
      address: blank(seller.address), phone: blank(seller.phone), email: blank(seller.email),
    },
    buyer: {
      name: invoice.customer_name, tin: blank(invoice.customer_tin), address: blank(invoice.customer_address),
      phone: blank(invoice.customer_phone), email: blank(invoice.customer_email),
    },
    lines,
    tax_summary,
    totals: {
      lines_net: toNaira(t.subtotalMinor),
      document_discount: toNaira(t.docDiscountMinor),
      taxable_amount: toNaira(taxableMinor),
      non_taxable_amount: toNaira(code === 'NONE' ? t.totalMinor : nonTaxableMinor),
      tax_amount: toNaira(t.taxMinor),
      total: toNaira(t.totalMinor),
      amount_paid: toNaira(t.amountPaidMinor),
      balance_due: toNaira(t.balanceMinor),
    },
    validation: { complete: missing.length === 0, missing, warnings },
  };
}

/** Save the structured export as a .json file. */
export function downloadStructuredInvoice(data: StructuredInvoice): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${data.document.number}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
