import { describe, expect, it } from 'vitest';
import { invoiceAppUrl, mailtoUrl, shareMessage, sharedInvoiceUrl, shareSubject, whatsappNumber, whatsappUrl } from './invoiceShare';

const inv = {
  id: 'a1', status: 'invoice', invoice_number: 'DSI-2026-12-0007', quotation_number: 'QUO-2026-12-0011',
  customer_name: 'Ada Obi', customer_phone: '0803 123 4567', customer_email: 'ada@example.com',
  issue_date: '2026-12-01', due_date: '2026-12-15', total_amount: 107500, amount_paid: 0, payment_status: 'unpaid',
  bank_name: 'Zenith Bank', account_number: '1015041015', account_name: 'Sizzling Spices',
};

describe('whatsappNumber', () => {
  it('turns Nigerian numbers into international form', () => {
    expect(whatsappNumber('0803 123 4567')).toBe('2348031234567');
    expect(whatsappNumber('+234 803-123-4567')).toBe('2348031234567');
    expect(whatsappNumber('8031234567')).toBe('2348031234567');
    expect(whatsappNumber('002348031234567')).toBe('2348031234567');
  });

  it('takes the first of several numbers', () => {
    expect(whatsappNumber('07011000453, 08127575751')).toBe('2347011000453');
  });

  it('gives nothing for a number it cannot use', () => {
    expect(whatsappNumber('')).toBe('');
    expect(whatsappNumber(null)).toBe('');
    expect(whatsappNumber('12345')).toBe('');
  });
});

describe('links', () => {
  it('builds the staff link and the customer link', () => {
    expect(invoiceAppUrl('a1', 'https://portal.example/')).toBe('https://portal.example/business/invoices/a1');
    expect(sharedInvoiceUrl('abc123', 'https://portal.example')).toBe('https://portal.example/i/abc123');
  });

  it('builds a wa.me link with the message encoded', () => {
    const url = whatsappUrl(inv.customer_phone, 'Hello Ada,\nView it here: https://x/i/t');
    expect(url.startsWith('https://wa.me/2348031234567?text=')).toBe(true);
    expect(decodeURIComponent(url.split('text=')[1])).toBe('Hello Ada,\nView it here: https://x/i/t');
    expect(whatsappUrl('', 'hi')).toBe('https://wa.me/?text=hi');
  });

  it('builds a mailto link', () => {
    const url = mailtoUrl('ada@example.com', shareSubject(inv), 'Line 1\nLine 2 & more');
    expect(url).toBe('mailto:ada@example.com?subject=Invoice%20DSI-2026-12-0007%20from%20Sizzling%20Spices&body=Line%201%0ALine%202%20%26%20more');
  });
});

describe('shareMessage', () => {
  it('says what is owed, when, and how to pay', () => {
    const m = shareMessage(inv, 'https://portal.example/i/tok');
    expect(m).toContain('invoice DSI-2026-12-0007');
    expect(m).toContain('NGN 107,500.00');
    expect(m).toContain('Payment is due by 15 Dec 2026.');
    expect(m).toContain('View it here: https://portal.example/i/tok');
    expect(m).toContain('Account number: 1015041015');
    expect(m).toContain('Use DSI-2026-12-0007 as the payment reference.');
  });

  it('shows the balance on a part-paid invoice', () => {
    const m = shareMessage({ ...inv, amount_paid: 50000, payment_status: 'partial' }, 'L');
    expect(m).toContain('Paid so far: NGN 50,000.00. Balance due: NGN 57,500.00.');
  });

  it('asks for nothing on a paid invoice', () => {
    const m = shareMessage({ ...inv, amount_paid: 107500, payment_status: 'paid' }, 'L');
    expect(m).toContain('paid in full');
    expect(m).not.toContain('Account number');
  });

  it('words a quotation as a quotation, with no payment request', () => {
    const m = shareMessage({ ...inv, status: 'quotation', invoice_number: null, valid_until: '2026-12-15' }, 'L');
    expect(m).toContain('quotation QUO-2026-12-0011');
    expect(m).toContain('valid until 15 Dec 2026');
    expect(m).not.toContain('Account number');
    expect(shareSubject({ ...inv, status: 'quotation', invoice_number: null })).toBe('Quotation QUO-2026-12-0011 from Sizzling Spices');
  });
});
