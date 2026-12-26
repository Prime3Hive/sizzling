import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { addDays, todayLagos } from '@/lib/dates';
import { USAGE_NET_MOVEMENT_TYPES, type UsageMovement } from '@/lib/stockUsage';

/** Usage movements for the last `days` days, with each item's name and category. */
export function useUsageMovements(days = 30, enabled = true) {
  const since = addDays(todayLagos(), -(days - 1));
  return useQuery<UsageMovement[]>({
    queryKey: ['usage-movements', since],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from('inventory_movements')
        .select('movement_type, quantity_change, unit_cost, occurred_on, products(name, category)')
        .in('movement_type', [...USAGE_NET_MOVEMENT_TYPES])
        .gte('occurred_on', since)
        .order('occurred_on', { ascending: false })
        .limit(10000);
      if (error) throw error;
      return (data ?? []) as UsageMovement[];
    },
  });
}
