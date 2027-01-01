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
  /**
   * Invoices past their due date with a balance still owed, and the part of
   * those more than 30 and 90 days late. Null until the database has
   * fn_receivables_summary (migration 20270102100000); callers then count
   * from their own rows with src/lib/invoiceAgeing.ts, which uses the same rule.
   */
  overdue: {
    openInvoices: number;
    count: number; amount: number;
    over30Count: number; over30Amount: number;
    over90Count: number; over90Amount: number;
  } | null;
}

const n = (v: unknown) => Number(v ?? 0);

/**
 * The one receivables figure and the one meaning of "overdue". Home, Finance
 * overview, Reports, Invoices, Ledger and Books Check all read it here so they
 * cannot disagree. `data` is null for someone who may not read finance, or if
 * the database functions are missing; callers fall back to their own sum.
 */
export function useReceivables(enabled = true) {
  return useQuery<Receivables | null>({
    queryKey: ['receivables-check', 'summary'],
    enabled,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const db = supabase as any;
      const summary = await db.rpc('fn_receivables_summary');
      if (!summary.error) {
        const r = Array.isArray(summary.data) ? summary.data[0] : summary.data;
        if (!r) return null;
        return {
          invoicesOutstanding: n(r.invoices_outstanding),
          salesOutstanding: n(r.sales_outstanding),
          njcOutstanding: n(r.njc_outstanding),
          total: n(r.total),
          ledger: n(r.ledger_balance),
          difference: n(r.difference),
          overdue: {
            openInvoices: n(r.open_invoices),
            count: n(r.overdue_count), amount: n(r.overdue_amount),
            over30Count: n(r.over_30_count), over30Amount: n(r.over_30_amount),
            over90Count: n(r.over_90_count), over90Amount: n(r.over_90_amount),
          },
        };
      }
      // PGRST202: the summary function is not installed yet. Anything else
      // (no access, say) would fail the older function the same way.
      if (summary.error.code !== 'PGRST202') return null;
      const { data, error } = await db.rpc('fn_receivables_check');
      if (error) return null;
      const r = Array.isArray(data) ? data[0] : data;
      if (!r) return null;
      return {
        invoicesOutstanding: n(r.invoices_outstanding),
        salesOutstanding: n(r.sales_outstanding),
        njcOutstanding: n(r.njc_outstanding),
        total: n(r.documents_total),
        ledger: n(r.ledger_balance),
        difference: n(r.difference),
        overdue: null,
      };
    },
  });
}
