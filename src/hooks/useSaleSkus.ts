import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { saleSkuIds } from '@/lib/procurementItems';

const EMPTY: { sku_id: string | null; item_type: string | null }[] = [];

/** Sku ids on the selling list, for screens that list skus and must leave those out of buying. */
export function useSaleSkus(enabled = true): Set<string> {
  const { user } = useAuth();
  const { data = EMPTY } = useQuery({
    queryKey: ['sale-skus'],
    enabled: !!user && enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from('products').select('sku_id, item_type').limit(5000);
      if (error) throw error;
      return (data ?? []) as typeof EMPTY;
    },
  });
  return useMemo(() => saleSkuIds(data), [data]);
}
