import { describe, expect, it } from 'vitest';
import type { Invoice, InvoiceItem } from '@/types/invoices';
import {
  approxMeasure, BOTTOM, buildInvoicePdf, CONTENT_W, invoiceColumns, layoutInvoicePdf, MARGIN, PAGE_W,
  pdfMoney, pdfText, wrapText, type PdfOp,
} from './invoicePdf';
import { DEFAULT_SELLER } from './company';

const seller = { ...DEFAULT_SELLER, tin: '12345678-0001' };

const item = (i: number, over: Partial<InvoiceItem> = {}): InvoiceItem => ({
  id: `l${i}`, invoice_id: 'inv1', product_id: null, sku_id: null, description: `Item ${i + 1}`, item_details: null,
  quantity: 2, unit: 'pcs', unit_price: 1500, total_price: 3000, sort_order: i, created_at: '', ...over,
});

const invoice = (over: Partial<Invoice> = {}): Invoice => ({
  id: 'inv1', user_id: 'u', quotation_number: 'QUO-2026-12-0011', invoice_number: 'DSI-2026-12-0007',
  invoice_type: 'daily_sales', status: 'invoice', customer_name: 'Obi Foods Ltd', customer_email: 'pay@obi.example',
  customer_phone: '08031234567', customer_address: '1 Aminu Kano Crescent, Wuse 2, Abuja', customer_tin: '87654321-0001',
  event_name: null, event_date: null, event_venue: null, number_of_guests: null,
  subtotal: 6000, discount_percent: 0, discount_amount: 0, tax_percent: 7.5, tax_amount: 450,
  service_charge_percent: 0, service_charge_amount: 0, waiter_required: false, number_of_waiters: null,
  cost_per_waiter: null, waiter_total: 0, total_amount: 6450, amount_paid: 2000, payment_status: 'partial',
  issue_date: '2026-12-01', valid_until: null, due_date: '2026-12-15', payment_terms_days: 14,
  converted_at: '2026-12-01T09:00:00Z', notes: 'Leave at the gate.', terms: 'Payment is due by the due date.',
  account_name: 'Sizzling Spices', account_number: '1015041015', bank_name: 'Zenith Bank',
  recorded_in_finance: false, finance_recorded_at: null, created_at: '', updated_at: '', created_by: null, updated_by: null,
  archived: false, ...over,
});

const texts = (ops: PdfOp[]) => ops.filter((o): o is Extract<PdfOp, { kind: 'text' }> => o.kind === 'text');
const allText = (pages: PdfOp[][]) => pages.flatMap((p) => texts(p).map((t) => t.text));

describe('pdfText and pdfMoney', () => {
  it('replaces what Helvetica cannot draw', () => {
    expect(pdfText('\u20A61,500 \u2013 \u201Cfresh\u201D\u2026')).toBe('NGN 1,500 - "fresh"...');
    expect(pdfText('caf\u00E9 \u{1F336}')).toBe('caf\u00E9 ');
  });

  it('formats kobo as grouped naira', () => {
    expect(pdfMoney(123456789)).toBe('1,234,567.89');
    expect(pdfMoney(0)).toBe('0.00');
  });
});

describe('wrapText', () => {
  it('keeps every line inside the width', () => {
    const lines = wrapText('Assorted small chops platter with spring rolls, samosa, puff puff and peppered gizzard', 40, 9, 'normal', approxMeasure);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(approxMeasure(l, 9, 'normal')).toBeLessThanOrEqual(40);
    expect(lines.join(' ')).toBe('Assorted small chops platter with spring rolls, samosa, puff puff and peppered gizzard');
  });

  it('splits a word longer than the line', () => {
    const lines = wrapText('X'.repeat(100), 30, 9, 'normal', approxMeasure);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(approxMeasure(l, 9, 'normal')).toBeLessThanOrEqual(30);
    expect(lines.join('')).toBe('X'.repeat(100));
  });

  it('keeps line breaks that were typed', () => {
    expect(wrapText('one\ntwo', 100, 9, 'normal', approxMeasure)).toEqual(['one', 'two']);
  });
});

describe('invoiceColumns', () => {
  it('fills the content width exactly, with or without a discount column', () => {
    for (const withDiscount of [false, true]) {
      const cols = invoiceColumns(withDiscount);
      expect(cols.reduce((s, c) => s + c.w, 0)).toBe(CONTENT_W);
      expect(cols[0].x).toBe(MARGIN);
      expect(cols[cols.length - 1].x + cols[cols.length - 1].w).toBe(PAGE_W - MARGIN);
      expect(cols.some((c) => c.key === 'discount')).toBe(withDiscount);
    }
  });
});

describe('layoutInvoicePdf', () => {
  it('puts a short invoice on one page with every part present', () => {
    const l = layoutInvoicePdf(invoice(), [item(0), item(1)], seller, approxMeasure);
    expect(l.pages).toHaveLength(1);
    const t = allText(l.pages);
    for (const want of [
      'INVOICE', 'No. DSI-2026-12-0007', 'Quotation ref: QUO-2026-12-0011', 'Sizzling Spices', 'TIN: 12345678-0001',
      'Obi Foods Ltd', 'TIN: 87654321-0001', '01 Dec 2026', '15 Dec 2026', '14 days', 'Item 1', 'Item 2',
      'VAT (7.5%)', '450.00', 'Total (NGN)', '6,450.00', 'Amount paid', '-2,000.00', 'Balance due', '4,450.00',
      'Zenith Bank', '1015041015', 'Leave at the gate.', 'VAT SUMMARY (NGN)', 'Page 1 of 1',
    ]) expect(t, want).toContain(want);
  });

  it('shows discounts and charges per line', () => {
    const items = [
      item(0, { description: 'Small chops', quantity: 4, unit_price: 25000, total_price: 90000, discount_type: 'percent', discount_value: 10, discount_amount: 10000 }),
      item(1, { description: 'Meat pie', quantity: 10, unit_price: 500, total_price: 4500, discount_type: 'amount', discount_value: 500, discount_amount: 500 }),
      item(2, { description: 'Delivery to Wuse', quantity: 1, unit_price: 5000, total_price: 5000, line_type: 'delivery' }),
      item(3, { description: 'Packs', quantity: 20, unit_price: 100, total_price: 2000, line_type: 'packaging' }),
    ];
    const l = layoutInvoicePdf(invoice({ subtotal: 101500, tax_amount: 7612.5, total_amount: 109112.5, amount_paid: 0 }), items, seller, approxMeasure);
    expect(l.columns.map((c) => c.key)).toContain('discount');
    const t = allText(l.pages);
    for (const want of ['DISCOUNT', '-10,000.00', '10% discount', '-500.00', 'Delivery charge', 'Packaging charge', 'Delivery', 'Packaging', '5,000.00', '2,000.00'])
      expect(t, want).toContain(want);
    // The Delivery and Packaging rows of the totals block.
    expect(l.summary.map((r) => r.label)).toEqual(['Items subtotal', 'Delivery', 'Packaging', 'VAT (7.5%)', 'Total']);
  });

  it('has no discount column when no line is discounted', () => {
    const l = layoutInvoicePdf(invoice(), [item(0)], seller, approxMeasure);
    expect(l.columns.map((c) => c.key)).not.toContain('discount');
  });

  it('breaks a long invoice across pages, repeating the table head', () => {
    const items = Array.from({ length: 90 }, (_, i) => item(i));
    const l = layoutInvoicePdf(invoice({ subtotal: 270000, tax_amount: 20250, total_amount: 290250 }), items, seller, approxMeasure);
    expect(l.pages.length).toBeGreaterThan(2);
    l.pages.forEach((p, i) => {
      const t = texts(p).map((o) => o.text);
      expect(t).toContain(`Page ${i + 1} of ${l.pages.length}`);
      if (i > 0) expect(t).toContain('INVOICE DSI-2026-12-0007 (continued)');
      if (i < l.pages.length - 1) expect(t).toContain('AMOUNT (NGN)');
    });
    // Every line is printed once, in order.
    const printed = allText(l.pages).filter((s) => /^Item \d+$/.test(s));
    expect(printed).toEqual(items.map((it) => it.description));
  });

  it('never draws below the bottom margin or outside the page sides', () => {
    const items = Array.from({ length: 60 }, (_, i) => item(i, {
      description: `Party pack number ${i + 1} with a long description that has to wrap onto another line`,
      item_details: 'Jollof rice\nFried rice\nChicken (2 pieces)\nAssorted beef',
    }));
    const l = layoutInvoicePdf(
      invoice({ invoice_type: 'event', event_name: 'Wedding', event_date: '2026-12-20', event_venue: 'Transcorp', number_of_guests: 300,
        waiter_required: true, number_of_waiters: 5, cost_per_waiter: 5000, waiter_total: 25000, notes: 'Note line. '.repeat(120) }),
      items, seller, approxMeasure,
    );
    for (const page of l.pages) {
      for (const op of page) {
        if (op.kind === 'text' && !op.angle && !/^(Page \d|Thank you)/.test(op.text)) {
          expect(op.y, op.text).toBeLessThanOrEqual(BOTTOM);
          expect(op.x).toBeGreaterThanOrEqual(MARGIN);
          expect(op.x).toBeLessThanOrEqual(PAGE_W - MARGIN);
        }
        if (op.kind === 'rect') expect(op.y + op.h).toBeLessThanOrEqual(BOTTOM + 0.01);
      }
    }
    expect(allText(l.pages)).toContain('Waiter service');
  });

  it('keeps a row that is taller than a page, split across pages', () => {
    const giant = item(0, { item_details: Array.from({ length: 120 }, (_, i) => `Included item ${i + 1}`).join('\n') });
    const l = layoutInvoicePdf(invoice(), [giant], seller, approxMeasure);
    expect(l.pages.length).toBeGreaterThan(1);
    expect(allText(l.pages).filter((s) => s.startsWith('- Included item'))).toHaveLength(120);
  });

  it('titles a quotation as a quotation and shows its validity, not a due date', () => {
    const l = layoutInvoicePdf(
      invoice({ status: 'quotation', invoice_number: null, converted_at: null, valid_until: '2026-12-15', amount_paid: 0 }),
      [item(0)], seller, approxMeasure,
    );
    const t = allText(l.pages);
    expect(t).toContain('QUOTATION');
    expect(t).toContain('Valid until');
    expect(t).not.toContain('Due date');
  });

  it('marks a cancelled document on every page', () => {
    const l = layoutInvoicePdf(invoice({ status: 'cancelled' }), Array.from({ length: 70 }, (_, i) => item(i)), seller, approxMeasure);
    for (const p of l.pages) expect(texts(p).some((o) => o.text === 'CANCELLED' && o.angle)).toBe(true);
  });

  it('prints bank details saved as text on an old invoice', () => {
    const l = layoutInvoicePdf(invoice({ bank_name: 'GTBank', account_number: '0123456789', account_name: 'Sizzling Spices Ltd' }), [item(0)], seller, approxMeasure);
    const t = allText(l.pages);
    expect(t).toContain('GTBank');
    expect(t).toContain('0123456789');
  });

  it('leaves room for the logo when there is one', () => {
    const l = layoutInvoicePdf(invoice(), [item(0)], seller, approxMeasure, { hasLogo: true });
    expect(l.pages[0].some((o) => o.kind === 'logo')).toBe(true);
    expect(texts(l.pages[0]).find((o) => o.text === 'Sizzling Spices')!.x).toBeGreaterThan(MARGIN + 20);
  });
});

describe('buildInvoicePdf', () => {
  it('writes real text, in a small file', async () => {
    const items = Array.from({ length: 25 }, (_, i) => item(i, { description: `Small chops platter ${i + 1}` }));
    const inv = invoice({ subtotal: 75000, tax_amount: 5625, total_amount: 80625 });

    // Uncompressed, the text can be read straight out of the file.
    const plain = await buildInvoicePdf(inv, items, { seller, logo: null, compress: false });
    const raw = plain.output();
    expect(raw).toContain('(Small chops platter 25) Tj');
    expect(raw).toContain('(No. DSI-2026-12-0007) Tj');
    expect(raw).toContain('/Helvetica');
    expect(raw).not.toContain('/Subtype /Image');

    // As downloaded: compressed, and far below 100 KB.
    const packed = await buildInvoicePdf(inv, items, { seller, logo: null });
    const bytes = packed.output('arraybuffer').byteLength;
    expect(bytes).toBeLessThan(40_000);
    expect(packed.getNumberOfPages()).toBe(plain.getNumberOfPages());
  });
});
