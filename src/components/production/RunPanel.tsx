import { useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { Loader2, Pencil, Undo2 } from 'lucide-react';
import type { Run, useProductionData } from '@/hooks/useProductionData';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { FieldGrid, SidePanel, StatusPill } from '@/components/shell/ui';
import { formatNairaCompact } from '@/lib/currency';
import { formatDate } from '@/lib/dates';
import {
  RUN_STATUS_LABEL, VARIANCE_FLAG_PCT, approveProductionRun, batchCost, cancelProductionRun, describeInPacks, fmtQty,
  fromBase, packCosts, rejectProductionRun, reverseProductionRun, variance,
} from '@/lib/production';
import { RUN_TONE } from './runTone';

/** One batch: what went in, what it cost, and the decisions on it. */
export default function RunPanel({ run, onClose, data, canApprove, isAdmin, userId, onEdit, onDone, onError }: {
  run: Run | null;
  onClose: () => void;
  data: ReturnType<typeof useProductionData>;
  canApprove: boolean;
  isAdmin: boolean;
  userId: string | null;
  /** Offered to the recorder (or an admin) while the batch waits for approval. */
  onEdit?: (run: Run) => void;
  onDone: (msg: string) => void;
  onError: (e: Error) => void;
}) {
  const { itemById, lotById, nameOf, warehouses } = data;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [reversing, setReversing] = useState(false);

  const out = run ? itemById.get(run.output_product_id) : undefined;
  const lot = run?.lot_id ? lotById.get(run.lot_id) : undefined;
  const pendingRun = run?.status === 'submitted';
  const own = !!run && run.recorded_by === userId;
  const mayDecide = canApprove && pendingRun && (!own || isAdmin);

  // Before approval, show what approving would post at today's costs.
  const estimate = useMemo(() => {
    if (!run) return null;
    return batchCost(
      run.production_run_inputs.map((i) => ({ actual: i.actual_qty, unitCost: itemById.get(i.product_id)?.cost ?? 0 })),
      run.production_run_costs.map((c) => c.amount),
      run.output_qty,
    );
  }, [run, itemById]);

  const act = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(key);
    try { await fn(); onDone(msg); setNote(''); setReversing(false); onClose(); } catch (e) { onError(e as Error); } finally { setBusy(null); }
  };

  const cost = run?.status === 'approved' || run?.status === 'reversed'
    ? { material: Number(run.material_cost ?? 0), other: Number(run.other_cost ?? 0), total: Number(run.total_cost ?? 0), perUnit: Number(run.unit_cost ?? 0) }
    : estimate;

  return (
    <SidePanel
      open={!!run} onOpenChange={(o) => { if (!o) { onClose(); setReversing(false); setNote(''); } }}
      title={run ? `${run.run_number} · ${out?.name ?? 'Production'}` : 'Production'}
      description="Production run details"
      footer={run && (<>
        {pendingRun && own && (
          <Button variant="outline" className="flex-1 sm:flex-none" disabled={!!busy}
            onClick={() => act('cancel', () => cancelProductionRun(run.id), 'Production withdrawn')}>
            {busy === 'cancel' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Withdraw
          </Button>
        )}
        {pendingRun && onEdit && (own || isAdmin) && (
          <Button variant="outline" className="flex-1 sm:flex-none" disabled={!!busy} onClick={() => onEdit(run)}>
            <Pencil className="mr-2 h-4 w-4" />Edit
          </Button>
        )}
        {mayDecide && (<>
          <Button variant="outline" className="flex-1 sm:flex-none" disabled={!!busy}
            onClick={() => act('reject', () => rejectProductionRun(run.id, note), 'Production rejected')}>
            {busy === 'reject' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Reject
          </Button>
          <Button className="flex-[2] sm:flex-none" disabled={!!busy}
            onClick={() => act('approve', () => approveProductionRun(run.id, note), 'Approved — the batch is now in stock')}>
            {busy === 'approve' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Approve into stock
          </Button>
        </>)}
        {canApprove && run.status === 'approved' && !reversing && (
          <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => setReversing(true)}><Undo2 className="mr-2 h-4 w-4" />Reverse</Button>
        )}
        {reversing && (
          <Button variant="destructive" className="flex-1 sm:flex-none" disabled={!!busy || !note.trim()}
            onClick={() => act('reverse', () => reverseProductionRun(run.id, note), 'Production reversed')}>
            {busy === 'reverse' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Confirm reversal
          </Button>
        )}
      </>)}
    >
      {run && out && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={RUN_TONE[run.status]} label={RUN_STATUS_LABEL[run.status]} />
            {lot && <span className="font-mono text-sm font-semibold">Lot {lot.lot_number}</span>}
          </div>

          <FieldGrid fields={[
            { label: 'Produced', value: out.product_line === 'yaji'
              ? `${fmtQty(run.output_qty)} ${out.uom}${run.output_qty === 1 ? '' : 's'}` : describeInPacks(run.output_qty, out.units) },
            { label: 'Date', value: formatDate(run.production_date) },
            { label: 'Batches', value: run.batches != null ? fmtQty(run.batches) : '—' },
            { label: 'Expires', value: lot?.expires_on ? formatDate(lot.expires_on) : 'No expiry' },
            { label: 'Recorded by', value: nameOf(run.recorded_by) },
            { label: 'Stored in', value: warehouses.find((w) => w.id === run.warehouse_id)?.name ?? 'Usual store' },
          ]} />

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Materials used</h3>
            <div className="divide-y rounded-xl border">
              {run.production_run_inputs.map((i) => {
                const it = itemById.get(i.product_id);
                const v = variance(i.standard_qty, i.actual_qty);
                const flag = v.pct != null && Math.abs(v.pct) > VARIANCE_FLAG_PCT;
                return (
                  <div key={i.id} className="flex items-start justify-between gap-3 px-3 py-2.5 text-sm">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{it?.name ?? 'Item'}</div>
                      {i.standard_qty != null && (
                        <div className={flag ? 'text-xs text-amber-700 dark:text-amber-400' : 'text-xs text-muted-foreground'}>
                          Recipe {fmtQty(fromBase(i.standard_qty, i.factor))} {i.unit_name}
                          {v.pct != null && v.diff !== 0 && ` · ${v.diff > 0 ? '+' : ''}${v.pct}%`}
                        </div>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="tabular-nums font-semibold">{fmtQty(fromBase(i.actual_qty, i.factor))} {i.unit_name}</div>
                      <div className="text-xs tabular-nums text-muted-foreground">
                        {i.line_cost != null ? formatNairaCompact(Number(i.line_cost)) : `≈ ${formatNairaCompact(i.actual_qty * (it?.cost ?? 0))}`}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {run.production_run_costs.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Production expenses</h3>
              <div className="divide-y rounded-xl border">
                {run.production_run_costs.map((c) => (
                  <div key={c.id} className="flex justify-between gap-3 px-3 py-2.5 text-sm">
                    <span>{c.description}</span><span className="tabular-nums">{formatNairaCompact(c.amount)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {cost && (
            <section className="rounded-xl bg-muted/60 p-4 text-sm">
              <div className="mb-2 text-xs font-semibold text-muted-foreground">
                {run.status === 'approved' || run.status === 'reversed' ? 'Cost posted at approval' : 'Estimate at today’s costs'}
              </div>
              <div className="flex flex-wrap gap-x-5 gap-y-1">
                <span>Materials <b className="tabular-nums">{formatNairaCompact(cost.material)}</b></span>
                <span>Expenses <b className="tabular-nums">{formatNairaCompact(cost.other)}</b></span>
                <span>Total <b className="tabular-nums">{formatNairaCompact(cost.total)}</b></span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1">
                {packCosts(cost.perUnit, out.units).map((p) => (
                  <span key={p.name}><b className="tabular-nums">{formatNairaCompact(p.cost)}</b> per {p.name}</span>
                ))}
              </div>
            </section>
          )}

          {run.notes && <p className="text-sm"><span className="font-semibold">Notes: </span>{run.notes}</p>}
          {run.decision_note && (
            <p className="text-sm">
              <span className="font-semibold">{run.status === 'rejected' ? 'Reason' : 'Approver’s note'}: </span>{run.decision_note}
            </p>
          )}
          {run.decided_by && run.status !== 'submitted' && (
            <p className="text-xs text-muted-foreground">
              {RUN_STATUS_LABEL[run.status === 'reversed' ? 'approved' : run.status]} by {nameOf(run.decided_by)}
              {run.decided_at && ` on ${format(parseISO(run.decided_at), 'dd MMM yyyy, HH:mm')}`}
            </p>
          )}
          {run.status === 'reversed' && (
            <p className="text-sm text-muted-foreground">Reversed{run.reversal_reason ? `: ${run.reversal_reason}` : ''}</p>
          )}

          {pendingRun && own && !isAdmin && canApprove && (
            <p className="text-sm text-muted-foreground">You recorded this run, so someone else has to approve it.</p>
          )}
          {(mayDecide || reversing) && (
            <div className="space-y-1.5">
              <Label htmlFor="run-note">{reversing ? 'Reason for reversing (required)' : 'Note to the person who recorded it'}</Label>
              <Textarea id="run-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
              {reversing && (
                <p className="text-xs text-muted-foreground">
                  Materials go back into stock, the batch comes out, and the journal is reversed. Only possible while none of the lot has been used.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </SidePanel>
  );
}
