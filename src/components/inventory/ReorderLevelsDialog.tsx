import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormSheet } from '@/components/ui/form-sheet';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useItemUnits } from '@/hooks/useItemUnits';
import { fetchAll } from '@/lib/fetchAll';
import { todayLagos } from '@/lib/dates';
import { fmtQty } from '@/lib/units';
import { USAGE_NET_MOVEMENT_TYPES } from '@/lib/stockUsage';
import {
  DEFAULT_LEAD_DAYS, DEFAULT_SAFETY_MARGIN, USAGE_WINDOW_DAYS, suggestReorderLevel, usageBySku, usageWindowStart,
  type SuggestionMovement,
} from '@/lib/reorderSuggestion';

// ─────────────────────────────────────────────────────────────────────────────
// Reorder levels for every item on one screen. 10 kg of gas and 10 pieces of
// croaker are not the same warning, so each item carries its own level in its
// own unit. 0 means the item is not tracked: it is never flagged for reorder.
//
// Beside each item is a suggested level worked out from its usage over the
// last 30 days and the lead time (src/lib/reorderSuggestion.ts). Nothing is
// applied until the person accepts it for that item and saves.
// ─────────────────────────────────────────────────────────────────────────────

interface Item {
  id: string;
  name: string;
  category: string | null;
  unit_of_measure: string | null;
  stock_quantity: number;
  reorder_level: number;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: Item[];
  onDone: () => void;
}

/** Save reorder levels for one item or many. */
export async function setReorderLevels(levels: { sku_id: string; level: number }[]) {
  const { error } = await (supabase as any).rpc('fn_set_reorder_levels', { p_levels: levels });
  if (error) throw error;
}

export default function ReorderLevelsDialog({ open, onOpenChange, items, onDone }: Props) {
  const { toast } = useToast();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [leadDays, setLeadDays] = useState(String(DEFAULT_LEAD_DAYS));
  const { bySku: unitsBySku } = useItemUnits();

  useEffect(() => {
    if (open) { setDraft({}); setQuery(''); }
  }, [open]);

  // Usage for the last 30 days, loaded only while this screen is open.
  const today = todayLagos();
  const { data: usageMoves, isLoading: usageLoading, isError: usageFailed } = useQuery<SuggestionMovement[]>({
    queryKey: ['reorder-usage', today],
    enabled: open,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const rows = await fetchAll<any>((from, to) => (supabase as any)
        .from('inventory_movements')
        .select('id, movement_type, quantity_change, occurred_on, created_at, products!inner(sku_id)')
        .in('movement_type', [...USAGE_NET_MOVEMENT_TYPES])
        .gte('occurred_on', usageWindowStart(today))
        .lte('occurred_on', today)
        .order('id')
        .range(from, to));
      return rows.map((r) => ({
        sku_id: r.products?.sku_id ?? null, movement_type: r.movement_type, quantity_change: r.quantity_change,
        occurred_on: r.occurred_on, created_at: r.created_at,
      }));
    },
  });

  const lead = Math.max(0, Number(leadDays) || 0);
  const suggestions = useMemo(() => {
    const used = usageBySku(usageMoves ?? [], today, { resetAt: (id) => unitsBySku.get(id)?.resetAt });
    const out = new Map<string, { level: number; dailyUsage: number }>();
    for (const it of items) {
      const s = suggestReorderLevel(used.get(it.id), { leadDays: lead });
      if (s) out.set(it.id, s);
    }
    return out;
  }, [usageMoves, today, unitsBySku, items, lead]);

  const currentValue = (it: Item) => draft[it.id] ?? String(Number(it.reorder_level));
  const accept = (it: Item) => {
    const s = suggestions.get(it.id);
    if (s) setDraft((d) => ({ ...d, [it.id]: String(s.level) }));
  };
  // Items nobody has set a level for, that were used this month.
  const untrackedWithSuggestion = useMemo(
    () => items.filter((it) => suggestions.has(it.id) && !(Number(currentValue(it)) > 0)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, suggestions, draft],
  );
  const acceptAllUntracked = () => setDraft((d) => {
    const next = { ...d };
    for (const it of untrackedWithSuggestion) next[it.id] = String(suggestions.get(it.id)!.level);
    return next;
  });

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...items]
      .filter((it) => !q || it.name.toLowerCase().includes(q) || (it.category ?? '').toLowerCase().includes(q))
      .sort((a, b) => (a.category ?? '').localeCompare(b.category ?? '') || a.name.localeCompare(b.name));
  }, [items, query]);

  const changes = useMemo(() => items.flatMap((it) => {
    const raw = draft[it.id];
    if (raw === undefined || raw.trim() === '') return [];
    const level = Number(raw);
    if (!Number.isFinite(level) || level < 0 || level === Number(it.reorder_level)) return [];
    return [{ sku_id: it.id, level }];
  }), [draft, items]);

  const save = async () => {
    if (changes.length === 0) { onOpenChange(false); return; }
    setSaving(true);
    try {
      await setReorderLevels(changes);
      toast({ title: `${changes.length} reorder level${changes.length === 1 ? '' : 's'} updated` });
      onOpenChange(false);
      onDone();
    } catch (e: any) {
      toast({
        title: 'Could not save reorder levels',
        description: /fn_set_reorder_levels/.test(e.message ?? '')
          ? 'Apply database migration 20261123100000_fix_list_nov23 first.'
          : e.message,
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Reorder levels"
      description="The stock level at which each item is flagged, in its own unit. 0 means the item is not tracked and is never flagged."
      size="wide"
      dirty={changes.length > 0}
      footer={
        <div className="flex flex-col-reverse sm:flex-row sm:items-center gap-2">
          <span className="text-sm text-muted-foreground sm:mr-auto self-center" role="status">
            {changes.length} change{changes.length === 1 ? '' : 's'}
          </span>
          <Button variant="outline" className="h-11" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button className="h-11" onClick={save} disabled={saving || changes.length === 0}>
            {saving ? 'Saving…' : 'Save levels'}
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search items or categories"
            aria-label="Search items"
            className="pl-9 h-11 text-base"
          />
        </div>

        <div className="rounded-lg border bg-muted/30 p-3 space-y-2">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="reorder-lead" className="text-xs">Lead time (days)</Label>
              <Input id="reorder-lead" type="number" min={0} step={1} inputMode="numeric" value={leadDays}
                onChange={(e) => setLeadDays(e.target.value)} className="h-10 w-24 text-base tabular-nums" />
            </div>
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
              Suggested level = average daily usage over the last {USAGE_WINDOW_DAYS} days, times the days a new order
              takes to arrive, plus {Math.round(DEFAULT_SAFETY_MARGIN * 100)}% for safety. Items not used in that time get no suggestion.
            </p>
          </div>
          {usageLoading && <p className="text-xs text-muted-foreground" role="status">Working out suggestions from usage…</p>}
          {usageFailed && <p className="text-xs text-destructive" role="alert">Usage could not be loaded, so there are no suggestions. Levels can still be typed.</p>}
          {untrackedWithSuggestion.length > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={acceptAllUntracked}>
              Use the suggestion for {untrackedWithSuggestion.length} item{untrackedWithSuggestion.length === 1 ? '' : 's'} with no level
            </Button>
          )}
        </div>

        <div className="hidden sm:grid grid-cols-[minmax(0,1fr)_110px_150px] gap-3 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          <span>Item</span><span className="text-right">In stock</span><span>Reorder at</span>
        </div>

        <ul className="divide-y rounded-lg border">
          {shown.map((it) => {
            const unit = it.unit_of_measure ?? '';
            const suggestion = suggestions.get(it.id);
            const shown = Number(currentValue(it));
            const tracked = shown > 0;
            return (
              <li key={it.id} className="grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_110px_150px] items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{it.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {it.category ?? 'No category'}
                    <span className="sm:hidden"> · {Number(it.stock_quantity)} {unit} in stock</span>
                    {!tracked && <span> · not tracked</span>}
                  </span>
                  {suggestion && suggestion.level !== shown && (
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span>Uses about {fmtQty(suggestion.dailyUsage)} {unit} a day. Suggested: {fmtQty(suggestion.level)} {unit}</span>
                      <button type="button" onClick={() => accept(it)}
                        className="rounded border px-2 py-1 font-medium text-foreground hover:bg-muted"
                        aria-label={`Use the suggested level of ${fmtQty(suggestion.level)} ${unit} for ${it.name}`}>
                        Use {fmtQty(suggestion.level)}
                      </button>
                    </span>
                  )}
                </span>
                <span className="hidden sm:block text-right text-sm tabular-nums text-muted-foreground">
                  {Number(it.stock_quantity)} {unit}
                </span>
                <span className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={0}
                    step="any"
                    inputMode="decimal"
                    aria-label={`Reorder level for ${it.name}${unit ? `, in ${unit}` : ''}`}
                    value={currentValue(it)}
                    onChange={(e) => setDraft((d) => ({ ...d, [it.id]: e.target.value }))}
                    className="h-10 w-24 text-base tabular-nums"
                  />
                  <span className="text-xs text-muted-foreground">{unit}</span>
                </span>
              </li>
            );
          })}
          {shown.length === 0 && (
            <li className="px-3 py-8 text-center text-sm text-muted-foreground">No items match.</li>
          )}
        </ul>
      </div>
    </FormSheet>
  );
}
