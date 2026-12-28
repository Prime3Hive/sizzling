import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Factory, Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useRoles } from '@/hooks/useRoles';
import { useToast } from '@/hooks/use-toast';
import { PRODUCTION_KEYS } from '@/hooks/useProductionData';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { canYaji } from '@/components/shell/navigation';
import { formatDate } from '@/lib/dates';
import { approveProductionRun, fmtQty } from '@/lib/production';

interface WaitingBatch {
  id: string;
  run_number: string;
  production_date: string;
  output_qty: number;
  recorded_by: string | null;
  products: { name: string; uom: string | null; sku_id: string | null } | null;
  production_run_inputs: { id: string }[];
}

/**
 * Selling items are made here, so they are received from production: a batch
 * is recorded, and receiving it is the approval that moves the materials out
 * and the finished items in.
 */
export default function ReceiveFromProduction({ skuId, itemName, onReceived }: {
  /** Only this item's batches; every waiting batch when left out. */
  skuId?: string;
  itemName?: string;
  onReceived: () => void;
}) {
  const { user } = useAuth();
  const { can, hasPermission, isAdmin } = useRoles();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const running = useRef(false);

  const access = { can, hasPermission };
  const canSee = canYaji(access, 'view');
  const canReceive = canYaji(access, 'update');
  const canRecord = canYaji(access, 'create');
  const page = can('production', 'view', hasPermission('production', 'view')) ? '/business/production' : '/business/yaji';

  const { data, isLoading, error } = useQuery({
    queryKey: ['production', 'waiting'],
    enabled: canSee,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from('production_runs')
        .select('id, run_number, production_date, output_qty, recorded_by, products(name, uom, sku_id), production_run_inputs(id)')
        .eq('status', 'submitted').order('production_date').limit(200);
      if (error) throw error;
      return (data ?? []) as WaitingBatch[];
    },
  });
  const batches = (data ?? []).filter((b) => !skuId || b.products?.sku_id === skuId);

  const receive = async (b: WaitingBatch) => {
    if (running.current) return;
    running.current = true; setBusy(b.id);
    try {
      await approveProductionRun(b.id);
      toast({ title: `${fmtQty(Number(b.output_qty))} ${b.products?.uom ?? ''} of ${b.products?.name ?? 'the batch'} received`, description: 'The raw materials used have left stock.' });
      for (const key of PRODUCTION_KEYS) qc.invalidateQueries({ queryKey: key });
      onReceived();
    } catch (e) {
      toast({ title: 'Could not receive the batch', description: (e as Error).message, variant: 'destructive' });
    } finally {
      running.current = false; setBusy(null);
    }
  };

  if (!canSee) {
    return (
      <p className="rounded-xl bg-muted/60 px-4 py-3 text-sm">
        {itemName ?? 'An item on the selling list'} comes into stock from a production batch. Ask someone with Production access to record it.
      </p>
    );
  }

  return (
    <section className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {itemName ? `${itemName} is made here.` : 'Items on the selling list are made here.'} Receiving a batch takes its raw materials out of stock and puts the finished items in.
      </p>
      {isLoading ? <Skeleton className="h-24 w-full" /> : error ? (
        <p className="text-sm text-destructive">Could not load the batches: {(error as Error).message}</p>
      ) : batches.length === 0 ? (
        <p className="rounded-xl bg-muted/60 px-4 py-3 text-sm">No batch{itemName ? ` of ${itemName}` : ''} is waiting to be received.</p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {batches.map((b) => {
            const own = b.recorded_by === user?.id && !isAdmin;
            const n = b.production_run_inputs.length;
            return (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
                <div className="min-w-0 text-sm">
                  <div className="font-semibold">{b.products?.name ?? 'Item'}: {fmtQty(Number(b.output_qty))} {b.products?.uom}</div>
                  <div className="text-xs text-muted-foreground">{b.run_number}, made {formatDate(b.production_date)}, {n} material{n === 1 ? '' : 's'}</div>
                </div>
                {canReceive && !own ? (
                  <Button type="button" size="sm" disabled={!!busy} onClick={() => receive(b)}>
                    {busy === b.id && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Receive into stock
                  </Button>
                ) : (
                  <span className="text-xs text-muted-foreground">{own ? 'You recorded it, so someone else receives it' : 'Waiting for approval'}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Button asChild type="button" variant="outline" size="sm">
        <Link to={canRecord ? `${page}?new=1` : page}><Factory className="mr-1.5 h-4 w-4" />{canRecord ? 'Record a batch' : 'Open production'}</Link>
      </Button>
    </section>
  );
}
