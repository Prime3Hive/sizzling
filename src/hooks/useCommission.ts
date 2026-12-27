import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { settingsFromRow, type CommissionSettings } from '@/lib/commission';

// commission_* tables are newer than the generated types.
const db = supabase as any;

export interface CommissionPeriodRow {
  id: string;
  period_month: string;
  period_start: string;
  period_end: string;
  status: 'approved' | 'void';
  settings: any;
  weeks: { week: number; start: string; end: string; sales: number; flat: number; excess: number; total: number }[];
  total_sales: number;
  base_pool: number;
  escalator_bonus: number;
  total_pool: number;
  total_allocated: number;
  approved_by: string | null;
  approved_at: string;
  voided_at: string | null;
  void_reason: string | null;
}

export interface CommissionPayoutRow {
  id: string;
  period_id: string;
  staff_profile_id: string;
  staff_name: string;
  department: string | null;
  commission_group: string;
  amount: number;
  payroll_record_id: string | null;
}

export function useCommissionSettings(enabled = true) {
  return useQuery({
    queryKey: ['commission-settings'],
    queryFn: async (): Promise<{ id: string | null; settings: CommissionSettings }> => {
      const { data, error } = await db.from('commission_settings').select('*').maybeSingle();
      if (error) throw error;
      return { id: data?.id ?? null, settings: settingsFromRow(data) };
    },
    enabled,
  });
}
