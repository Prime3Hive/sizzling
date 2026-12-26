// Turning a quotation into an invoice.
//
// There is one way a document becomes an invoice: it is saved as a quotation
// with all its lines, then its status is set to 'invoice' and it is given the
// next invoice number. The database posts revenue to the ledger and takes the
// items out of stock on that status change, and locks the document's lines
// afterwards. "Convert to invoice" and "New invoice" both go through here, so
// numbering and posting are the same whichever way the invoice was raised.

import { supabase } from '@/integrations/supabase/client';

/** EVI for an event invoice, DSI for a daily sales invoice. */
export const invoiceNumberPrefix = (invoiceType: string): 'EVI' | 'DSI' =>
  invoiceType === 'event' ? 'EVI' : 'DSI';

/** Issue a saved quotation as an invoice. Returns the invoice number. */
export async function issueInvoice(
  quotation: { id: string; invoice_type: string },
  userId: string | null | undefined,
): Promise<string> {
  const { data: number, error: numErr } = await (supabase as any).rpc('generate_invoice_number', {
    p_prefix: invoiceNumberPrefix(quotation.invoice_type),
  });
  if (numErr) throw numErr;

  const { error } = await (supabase as any)
    .from('invoices')
    .update({
      status: 'invoice',
      invoice_number: number as string,
      converted_at: new Date().toISOString(),
      updated_by: userId ?? null,
    })
    .eq('id', quotation.id);
  if (error) throw error;
  return number as string;
}
