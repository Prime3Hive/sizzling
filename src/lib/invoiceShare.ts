// Sending an invoice to a customer: a secure view link, and the WhatsApp and
// email messages that carry it.
//
// The link is /i/<token>. The token is made by the database (244 random bits),
// only its SHA-256 is kept there, and the public page can read nothing but the
// one document the token belongs to. Each send mints its own link, so one
// customer's link can be revoked without touching another's.

import { formatDate } from './dates';
import { balanceDue, invoiceDueDate } from './invoiceAgeing';

export type SendChannel = 'whatsapp' | 'email' | 'link';

export interface ShareInvoiceLike {
  id: string;
  status: string;
  invoice_number: string | null;
  quotation_number: string;
  customer_name: string;
  customer_phone?: string | null;
  customer_email?: string | null;
  issue_date: string;
  due_date?: string | null;
  payment_terms_days?: number | null;
  valid_until?: string | null;
  total_amount: number;
  amount_paid?: number | null;
  payment_status?: string | null;
  bank_name?: string | null;
  account_number?: string | null;
  account_name?: string | null;
}

const naira = (n: number) =>
  `NGN ${(Number(n) || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Where the app itself links to an invoice (staff only). */
export const invoiceAppPath = (id: string) => `/business/invoices/${id}`;
export const invoiceAppUrl = (id: string, origin: string) => `${origin.replace(/\/$/, '')}${invoiceAppPath(id)}`;
/** The customer's view link. */
export const sharedInvoiceUrl = (token: string, origin: string) => `${origin.replace(/\/$/, '')}/i/${token}`;

/**
 * A phone number as wa.me wants it: digits only, with the country code.
 * Nigerian local numbers (0803...) become 234803...; '' when unusable.
 */
export function whatsappNumber(phone: string | null | undefined): string {
  // Several numbers are sometimes typed in one box; take the first.
  const first = String(phone ?? '').split(/[,;/]|\bor\b/i)[0];
  let d = first.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0') && d.length === 11) d = `234${d.slice(1)}`;
  else if (d.length === 10 && /^[789]/.test(d)) d = `234${d}`;
  return d.length >= 10 && d.length <= 15 ? d : '';
}

/** The message sent with the link: what it is, what is owed, how to pay. */
export function shareMessage(inv: ShareInvoiceLike, link: string, sellerName = 'Sizzling Spices'): string {
  const isQuote = inv.status === 'quotation';
  const number = inv.invoice_number ?? inv.quotation_number;
  const lines: string[] = [
    `Hello ${inv.customer_name?.trim() || 'there'},`,
    '',
    isQuote
      ? `Here is quotation ${number} from ${sellerName} for ${naira(inv.total_amount)}.`
      : `Here is invoice ${number} from ${sellerName} for ${naira(inv.total_amount)}.`,
  ];
  if (isQuote) {
    if (inv.valid_until) lines.push(`The quotation is valid until ${formatDate(inv.valid_until)}.`);
  } else {
    const owed = balanceDue(inv);
    if (inv.payment_status === 'paid' || owed <= 0) lines.push('It has been paid in full. Thank you.');
    else {
      if (Number(inv.amount_paid) > 0) lines.push(`Paid so far: ${naira(Number(inv.amount_paid))}. Balance due: ${naira(owed)}.`);
      lines.push(`Payment is due by ${formatDate(invoiceDueDate(inv))}.`);
    }
  }
  lines.push('', `View it here: ${link}`);
  const owes = !isQuote && inv.payment_status !== 'paid';
  if (owes && inv.account_number) {
    lines.push('', 'Pay by bank transfer to:');
    if (inv.bank_name) lines.push(`Bank: ${inv.bank_name}`);
    lines.push(`Account number: ${inv.account_number}`);
    if (inv.account_name) lines.push(`Account name: ${inv.account_name}`);
    lines.push(`Use ${number} as the payment reference.`);
  }
  lines.push('', 'Thank you.');
  return lines.join('\n');
}

/** A wa.me link; with no usable number WhatsApp asks the sender to pick a chat. */
export function whatsappUrl(phone: string | null | undefined, message: string): string {
  const n = whatsappNumber(phone);
  return `https://wa.me/${n}?text=${encodeURIComponent(message)}`;
}

export function mailtoUrl(email: string | null | undefined, subject: string, body: string): string {
  const to = (email ?? '').trim();
  return `mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export const shareSubject = (inv: ShareInvoiceLike, sellerName = 'Sizzling Spices') =>
  `${inv.status === 'quotation' ? 'Quotation' : 'Invoice'} ${inv.invoice_number ?? inv.quotation_number} from ${sellerName}`;

/** True when the error means the share-link migration has not been applied. */
export const isMissingDbObject = (e: any): boolean =>
  ['PGRST202', 'PGRST204', 'PGRST205', '42883', '42P01', '42703'].includes(String(e?.code ?? ''))
  || /could not find|does not exist|schema cache/i.test(String(e?.message ?? ''));

// The database client is loaded on demand so the message builders above stay pure.
const db = async () => (await import('@/integrations/supabase/client')).supabase as any;

export interface ShareLink { token: string; linkId: string; expiresAt: string }

/** Ask the database for a new view link for one invoice. */
export async function createShareLink(invoiceId: string, days = 30): Promise<ShareLink> {
  const { data, error } = await (await db()).rpc('create_invoice_share_link', { p_invoice_id: invoiceId, p_days: days });
  if (error) {
    if (isMissingDbObject(error)) {
      throw new Error('Customer links are not set up yet. Apply database migration 20261226300000_invoicing_inventory_p1 first.');
    }
    throw error;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.token) throw new Error('The link could not be created.');
  return { token: row.token, linkId: row.link_id, expiresAt: row.expires_at };
}

/** Withdraw one link. */
export async function revokeShareLink(linkId: string): Promise<void> {
  const { error } = await (await db()).rpc('revoke_invoice_share_link', { p_link_id: linkId });
  if (error) throw error;
}

/** Withdraw every live customer link of an invoice. Returns how many there were. */
export async function revokeInvoiceLinks(invoiceId: string): Promise<number> {
  const { data, error } = await (await db()).rpc('revoke_invoice_share_link', { p_invoice_id: invoiceId });
  if (error) {
    if (isMissingDbObject(error)) return 0;
    throw error;
  }
  return Number(data) || 0;
}

/** Record that an invoice was sent. Never blocks the send itself. */
export async function logInvoiceSend(send: {
  invoiceId: string; channel: SendChannel; recipient?: string | null; linkId?: string | null; userId?: string | null;
}): Promise<void> {
  try {
    await (await db()).from('invoice_sends').insert({
      invoice_id: send.invoiceId,
      channel: send.channel,
      recipient: send.recipient?.trim() || null,
      share_link_id: send.linkId ?? null,
      sent_by: send.userId ?? null,
    });
  } catch { /* the log is not worth failing a send for */ }
}
