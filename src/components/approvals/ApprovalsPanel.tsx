// The approval steps added by the approval engine: purchase orders, journals,
// stock corrections and supplier payments. Each row shows the amount, who
// prepared it and the limit tier, and only offers a decision the person is
// allowed to make. Shown at the top of the Inbox and on the pages they belong to.

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, X } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { toast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { formatNaira } from '@/lib/currency';
import { formatDate } from '@/lib/dates';

const db = supabase as any;

export type ApprovalKind = 'purchase_order' | 'journal' | 'stock_adjustment' | 'supplier_payment';

export interface WaitingApproval {
  kind: ApprovalKind;
  record_id: string;
  title: string;
  detail: string | null;
  amount: number | null;
  tier: number;
  prepared_by: string | null;
  preparer_name: string | null;
  waiting_since: string;
  can_decide: boolean;
  why_not: string | null;
}

const DECIDE: Record<ApprovalKind, (id: string, approve: boolean, note: string) => Promise<{ error: any }>> = {
  purchase_order: (id, approve, note) => db.rpc('decide_lpo', { p_id: id, p_approve: approve, p_note: note || null }),
  journal: (id, approve, note) => db.rpc('decide_journal', { p_id: id, p_approve: approve, p_note: note || null }),
  stock_adjustment: (id, approve, note) => db.rpc('decide_stock_adjustment', { p_id: id, p_approve: approve, p_note: note || null }),
  // A bill is approved for payment or left waiting; there is nothing to refuse it into.
  supplier_payment: (id) => db.rpc('approve_payable', { p_id: id }),
};
const REFRESH: Record<ApprovalKind, string[][]> = {
  purchase_order: [['lpos']],
  journal: [['journal-entries'], ['tb-lines'], ['journal-requests']],
  stock_adjustment: [['inventory-data'], ['inventory-item'], ['stock-adjustment-requests']],
  supplier_payment: [['payables']],
};

/** The waiting items, or an empty list where the approval engine is not installed. */
export function useWaitingApprovals(kinds?: ApprovalKind[]) {
  const q = useQuery({
    queryKey: ['my-approvals'],
    queryFn: async () => {
      const { data, error } = await db.rpc('fn_my_approvals');
      if (error) return [] as WaitingApproval[];
      return (data ?? []) as WaitingApproval[];
    },
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const rows = (q.data ?? []).filter((r) => !kinds || kinds.includes(r.kind));
  return { rows, loading: q.isPending };
}

/** Once a day per browser, bring anything that has waited too long to the next approver. */
function useEscalation(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const today = new Date().toISOString().slice(0, 10);
    try {
      if (localStorage.getItem('approvals-escalated') === today) return;
      localStorage.setItem('approvals-escalated', today);
    } catch { return; }
    void db.rpc('escalate_approvals');
  }, [active]);
}

export function ApprovalsPanel({ kinds, title = 'Waiting for your approval' }: { kinds?: ApprovalKind[]; title?: string }) {
  const qc = useQueryClient();
  const { rows } = useWaitingApprovals(kinds);
  const [busy, setBusy] = useState<string | null>(null);
  const [refusing, setRefusing] = useState<string | null>(null);
  const [note, setNote] = useState('');
  useEscalation(rows.length > 0);

  if (rows.length === 0) return null;

  const decide = async (r: WaitingApproval, approve: boolean) => {
    setBusy(r.record_id);
    const { error } = await DECIDE[r.kind](r.record_id, approve, note.trim());
    setBusy(null);
    if (error) { toast({ title: approve ? 'Could not approve' : 'Could not refuse', description: error.message, variant: 'destructive' }); return; }
    toast({ title: approve ? `${r.title} approved` : `${r.title} refused` });
    setRefusing(null); setNote('');
    qc.invalidateQueries({ queryKey: ['my-approvals'] });
    for (const key of REFRESH[r.kind]) qc.invalidateQueries({ queryKey: key });
  };

  return (
    <section aria-label={title} className="rounded-2xl border bg-card">
      <h2 className="border-b px-4 py-3 text-sm font-bold">{title} <span className="font-normal text-muted-foreground">({rows.length})</span></h2>
      <ul className="divide-y">
        {rows.map((r) => (
          <li key={`${r.kind}:${r.record_id}`} className="space-y-2 px-4 py-3">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{r.title}</p>
                <p className="text-xs text-muted-foreground">
                  {r.detail ? `${r.detail} · ` : ''}Prepared by {r.preparer_name ?? 'someone'} on {formatDate(r.waiting_since)}
                  {r.amount != null ? ` · Limit tier ${r.tier}` : ''}
                </p>
              </div>
              {r.amount != null && <span className="font-display text-base font-bold tabular-nums">{formatNaira(Number(r.amount))}</span>}
            </div>
            {r.can_decide ? (
              refusing === r.record_id ? (
                <div className="space-y-2">
                  <Textarea aria-label="Why it is refused" rows={2} value={note} onChange={(e) => setNote(e.target.value)}
                    placeholder="Why it is refused, so it can be corrected" />
                  <div className="flex gap-2">
                    <Button size="sm" variant="destructive" disabled={!!busy || note.trim().length < 5} onClick={() => decide(r, false)}>
                      {busy === r.record_id && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Refuse
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => { setRefusing(null); setNote(''); }}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <div className="flex gap-2">
                  <Button size="sm" disabled={!!busy} onClick={() => decide(r, true)}>
                    {busy === r.record_id ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Check className="mr-1.5 h-4 w-4" />}Approve
                  </Button>
                  {r.kind !== 'supplier_payment' && (
                    <Button size="sm" variant="outline" disabled={!!busy} onClick={() => { setRefusing(r.record_id); setNote(''); }}>
                      <X className="mr-1.5 h-4 w-4" />Refuse
                    </Button>
                  )}
                </div>
              )
            ) : (
              <p className="text-xs text-muted-foreground">{r.why_not ?? 'Someone else must decide this.'}</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
