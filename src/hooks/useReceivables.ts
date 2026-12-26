import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

export interface Receivables {
  invoicesOutstanding: number;
  salesOutstanding: number;
  njcOutstanding: number;
  /** What customers owe: unpaid invoices, sales and NJC supplies together. */
  total: number;
  /** Ledger account 1100, which the balance sheet shows. */
  ledger: number;
  difference: number;
}

/**
 * The one receivables figure. Invoices, the Finance overview and Books Check
 * all read it here so they cannot disagree. `data` is null until the database
 * function exists, and callers fall back to their own sum.
 */
export function useReceivables(enabled = true) {
  return useQuery<Receivables | null>({
    queryKey: ['receivables-check', 'summary'],
    enabled,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc('fn_receivables_check');
      if (error) return null;
      const r = Array.isArray(data) ? data[0] : data;
      if (!r) return null;
      return {
        invoicesOutstanding: Number(r.invoices_outstanding ?? 0),
        salesOutstanding: Number(r.sales_outstanding ?? 0),
        njcOutstanding: Number(r.njc_outstanding ?? 0),
        total: Number(r.documents_total ?? 0),
        ledger: Number(r.ledger_balance ?? 0),
        difference: Number(r.difference ?? 0),
      };
    },
  });
}
