import { useQuery, type QueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Invoice, InvoiceItem } from '@/types/invoices';

// The lines of one invoice, fetched when that invoice is opened, edited or
// downloaded. The list used to fetch every line of every invoice up front, in
// one request whose address listed every invoice id: slow on a phone, and it
// would have stopped working altogether once there were enough invoices.

export const invoiceItemsKey = (invoiceId: string) => ['invoice-items', invoiceId] as const;

export async function fetchInvoiceItems(invoiceId: string): Promise<InvoiceItem[]> {
  const { data, error } = await supabase
    .from('invoice_items')
    .select('*')
    .eq('invoice_id', invoiceId)
    .order('sort_order', { ascending: true });
  if (error) throw error;
  return (data ?? []) as unknown as InvoiceItem[];
}

export function useInvoiceItems(invoiceId: string | null | undefined) {
  return useQuery({
    queryKey: invoiceItemsKey(invoiceId ?? ''),
    queryFn: () => fetchInvoiceItems(invoiceId!),
    enabled: !!invoiceId,
    staleTime: 60_000,
  });
}

/** The invoice with its lines, from the cache when they are fresh. */
export async function withInvoiceItems(queryClient: QueryClient, invoice: Invoice): Promise<Invoice> {
  if (invoice.items) return invoice;
  const items = await queryClient.fetchQuery({
    queryKey: invoiceItemsKey(invoice.id),
    queryFn: () => fetchInvoiceItems(invoice.id),
    staleTime: 60_000,
  });
  return { ...invoice, items };
}
