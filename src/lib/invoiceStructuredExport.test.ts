import { describe, expect, it } from 'vitest';
import type { Invoice, InvoiceItem } from '@/types/invoices';
import { exportInvoiceStructured, STRUCTURED_FORMAT } from './invoiceStructuredExport';
import { DEFAULT_SELLER } from './company';
import { computeInvoiceTotals, toNaira } from './invoiceTotals';

const seller = { ...DEFAULT_SELLER, tin: '12345678-0001', rcNumber: 'RC 1234567' };

function make(over: Partial<Invoice> = {}, lineOver: Partial<InvoiceItem>[] = []): { invoice: Invoice; items: InvoiceItem[] } {
  const raw = lineOver.length ? lineOver : [
    { description: 'Small chops platter', quantity: 4, unit: 'pcs', unit_price: 25000, discount_type: 'percent' as const, discount_value: 10 },
    { description: 'Delivery to Wuse', quantity: 1, unit: 'lot', unit_price: 5000, line_type: 'delivery' as const },
  ];
  const discountPercent = over.discount_percent ?? 5;
  const servicePercent = over.service_charge_percent ?? 0;
  const waiter = over.waiter_total ?? 0;
  const c = computeInvoiceTotals({ lines: raw as any, discountPercent, serviceChargePercent: servicePercent, taxPercent: over.tax_percent ?? 7.5, waiterTotal: waiter });
  const items = raw.map((l, i) => ({
    id: `l${i}`, invoice_id: 'inv1', product_id: null, sku_id: null, item_details: null, sort_order: i, created_at: '',
    line_type: 'item', discount_type: 'percent', discount_value: 0, ...l,
    total_price: toNaira(c.lines[i].netMinor), discount_amount: toNaira(c.lines[i].discountMinor),
  })) as InvoiceItem[];
  const invoice = {
    id: 'inv1', user_id: 'u', quotation_number: 'QUO-2026-12-0011', invoice_number: 'DSI-2026-12-0007',
    invoice_type: 'daily_sales', status: 'invoice', customer_name: 'Obi Foods Ltd', customer_email: 'pay@obi.example',
    customer_phone: '08031234567', customer_address: '1 Aminu Kano Crescent, Abuja', customer_tin: '87654321-0001',
    event_name: null, event_date: null, event_venue: null, number_of_guests: null,
    subtotal: toNaira(c.subtotalMinor), discount_percent: discountPercent, discount_amount: toNaira(c.docDiscountMinor),
    tax_percent: 7.5, tax_amount: toNaira(c.taxMinor), service_charge_percent: servicePercent,
    service_charge_amount: toNaira(c.serviceChargeMinor), waiter_required: waiter > 0, number_of_waiters: waiter > 0 ? 2 : null,
    cost_per_waiter: waiter > 0 ? waiter / 2 : null, waiter_total: waiter, total_amount: toNaira(c.totalMinor), amount_paid: 0,
    payment_status: 'unpaid', issue_date: '2026-12-01', valid_until: null, due_date: '2026-12-15', payment_terms_days: 14,
    converted_at: '2026-12-01T09:00:00Z', notes: null, terms: null, account_name: null, account_number: null, bank_name: null,
    recorded_in_finance: false, finance_recorded_at: null, created_at: '', updated_at: '', created_by: null, updated_by: null,
    archived: false, ...over,
  } as Invoice;
  return { invoice, items };
}

describe('exportInvoiceStructured', () => {
  it('carries seller and buyer TIN and the document identity', () => {
    const { invoice, items } = make();
    const x = exportInvoiceStructured(invoice, items, seller);
    expect(x.format).toBe(STRUCTURED_FORMAT);
    expect(x.seller.tin).toBe('12345678-0001');
    expect(x.buyer.tin).toBe('87654321-0001');
    expect(x.document).toMatchObject({ kind: 'invoice', number: 'DSI-2026-12-0007', due_date: '2026-12-15', currency: 'NGN', payment_terms_days: 14 });
    expect(x.validation).toEqual({ complete: true, missing: [], warnings: [] });
  });

  it('gives each line its tax code, rate and amount, adding up to the document', () => {
    const { invoice, items } = make();
    const x = exportInvoiceStructured(invoice, items, seller);
    expect(x.lines).toHaveLength(2);
    expect(x.lines[0]).toMatchObject({
      line_type: 'item', gross_amount: 100000, line_discount: 10000, net_amount: 90000, document_discount: 4500,
      taxable_amount: 85500, tax_code: 'VAT', tax_rate: 7.5, tax_amount: 6412.5,
    });
    expect(x.lines[1]).toMatchObject({ line_type: 'delivery', taxable_amount: 5000, tax_amount: 375 });
    const tax = x.lines.reduce((s, l) => s + Math.round(l.tax_amount * 100), 0);
    const total = x.lines.reduce((s, l) => s + Math.round(l.total_amount * 100), 0);
    expect(tax).toBe(Math.round(x.totals.tax_amount * 100));
    expect(total).toBe(Math.round(x.totals.total * 100));
    expect(x.totals.total).toBe(invoice.total_amount);
    expect(x.tax_summary).toEqual([{ tax_code: 'VAT', tax_rate: 7.5, taxable_amount: 90500, tax_amount: 6787.5 }]);
  });

  it('lists service charge and waiters as lines, waiters without VAT', () => {
    const { invoice, items } = make({ invoice_type: 'event', service_charge_percent: 10, waiter_total: 30000 });
    const x = exportInvoiceStructured(invoice, items, seller);
    const service = x.lines.find((l) => l.line_type === 'service_charge')!;
    const waiter = x.lines.find((l) => l.line_type === 'waiter_service')!;
    expect(service.tax_code).toBe('VAT');
    expect(waiter).toMatchObject({ tax_code: 'NONE', tax_rate: 0, tax_amount: 0, total_amount: 30000 });
    expect(x.totals.non_taxable_amount).toBe(30000);
    expect(x.lines.reduce((s, l) => s + Math.round(l.total_amount * 100), 0)).toBe(Math.round(invoice.total_amount * 100));
    expect(x.validation.warnings).toEqual([]);
  });

  it('lists what is missing', () => {
    const { invoice, items } = make({ customer_tin: null, due_date: null });
    const x = exportInvoiceStructured(invoice, items, { ...seller, tin: '' });
    expect(x.validation.complete).toBe(false);
    expect(x.validation.missing.map((m) => m.field)).toEqual(['seller.tin', 'document.due_date']);
    expect(x.validation.warnings.map((m) => m.field)).toEqual(['buyer.tin']);
    expect(x.seller.tin).toBeNull();
  });

  it('flags a quotation and a line with no description', () => {
    const { invoice, items } = make({ status: 'quotation', invoice_number: null },
      [{ description: ' ', quantity: 0, unit: 'pcs', unit_price: 100 }]);
    const x = exportInvoiceStructured(invoice, items, seller);
    expect(x.document.kind).toBe('quotation');
    expect(x.document.number).toBe('QUO-2026-12-0011');
    expect(x.validation.missing.map((m) => m.field)).toEqual(['lines[0].description', 'lines[0].quantity']);
    expect(x.validation.warnings.map((m) => m.field)).toContain('document.kind');
  });

  it('exports an old invoice with only a document discount at its stored total', () => {
    const invoice = make().invoice;
    const old = {
      ...invoice, subtotal: 50000, discount_percent: 10, discount_amount: 5000, tax_amount: 3375, total_amount: 48375,
    } as Invoice;
    const items = [{ id: 'a', invoice_id: 'inv1', product_id: null, sku_id: null, description: 'Jollof tray', item_details: null,
      quantity: 2, unit: 'pcs', unit_price: 25000, total_price: 50000, sort_order: 0, created_at: '' }] as InvoiceItem[];
    const x = exportInvoiceStructured(old, items, seller);
    expect(x.totals.total).toBe(48375);
    expect(x.lines[0]).toMatchObject({ line_discount: 0, document_discount: 5000, taxable_amount: 45000, tax_amount: 3375, total_amount: 48375 });
    expect(x.validation.warnings).toEqual([]);
  });

  it('is plain JSON', () => {
    const { invoice, items } = make();
    const x = exportInvoiceStructured(invoice, items, seller);
    expect(JSON.parse(JSON.stringify(x))).toEqual(x);
  });
});
