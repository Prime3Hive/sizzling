import { DateInput } from "@/components/ui/date-input";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ExportMenu } from "@/components/ExportMenu";
import { fetchAll } from "@/lib/fetchAll";
import { formatDate, todayLagos } from "@/lib/dates";
import { formatNairaCompact } from "@/lib/currency";
import { getCategoryLabel } from "@/lib/inventoryConstants";
import { fmtQty } from "@/lib/units";
import { stockAsAt, type ValuationMovement, type ValuationRow } from "@/lib/stockValuation";
import type { ExportTableSpec } from "@/lib/exportTable";

interface Item {
  id: string;
  name: string;
  category: string;
  unit_of_measure: string;
  stock_quantity: number;
  cost_per_unit: number;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Items in the stock list (not archived). */
  items: Item[];
  /** When an item's unit last changed, if it ever did. */
  resetAt: (skuId: string) => string | null | undefined;
}

/**
 * Stock valuation as at a chosen date, to view and to export as PDF, Excel or
 * CSV. The method and its limits are in src/lib/stockValuation.ts and are
 * repeated on screen and in the export, because the figure is an estimate.
 */
export default function StockValuationDialog({ open, onOpenChange, items, resetAt }: Props) {
  const today = todayLagos();
  const [asAt, setAsAt] = useState(today);
  const date = asAt && asAt <= today ? asAt : today;

  // Only the movements dated after the day are needed, and only four columns.
  const { data: movements, isFetching, isError } = useQuery<ValuationMovement[]>({
    queryKey: ["stock-valuation-movements", date],
    enabled: open && date < today,
    staleTime: 60_000,
    queryFn: async () => {
      const rows = await fetchAll<any>((from, to) => (supabase as any)
        .from("inventory_movements")
        .select("id, quantity_change, occurred_on, unit_cost, products!inner(sku_id)")
        .gt("occurred_on", date)
        .order("id")
        .range(from, to));
      return rows.map((r) => ({
        sku_id: r.products?.sku_id ?? null, quantity_change: r.quantity_change,
        occurred_on: r.occurred_on, unit_cost: r.unit_cost,
      }));
    },
  });

  const valuation = useMemo(() => stockAsAt(
    items.map((it) => ({
      id: it.id, name: it.name, category: it.category, unit: it.unit_of_measure,
      stock_quantity: it.stock_quantity, cost_per_unit: it.cost_per_unit, resetAt: resetAt(it.id),
    })),
    date < today ? movements ?? [] : [],
    date,
  ), [items, movements, date, today, resetAt]);

  const ready = date >= today || (!!movements && !isFetching);
  const rows = useMemo(
    () => [...valuation.rows].sort((a, b) => b.value - a.value || a.name.localeCompare(b.name)),
    [valuation.rows],
  );

  const method = date >= today
    ? "Today's stock at each item's current cost."
    : `Worked back from today's stock by undoing ${valuation.movementsUndone.toLocaleString("en-NG")} movement${valuation.movementsUndone === 1 ? "" : "s"} dated after ${formatDate(date)}. `
      + `Cost is each item's current cost${valuation.movementsWithOwnCost > 0 ? `, except ${valuation.movementsWithOwnCost.toLocaleString("en-NG")} movement${valuation.movementsWithOwnCost === 1 ? "" : "s"} that recorded their own` : ""}.`;

  const table = (): ExportTableSpec<ValuationRow> => ({
    title: "Stock valuation",
    subtitle: `As at ${formatDate(date)}. ${method}${valuation.excluded ? ` ${valuation.excluded} item${valuation.excluded === 1 ? "" : "s"} left out of the total: unit changed after this date.` : ""}`,
    fileName: `stock-valuation-${date}`,
    columns: [
      { header: "Item", value: (r) => r.name, width: 3 },
      { header: "Category", value: (r) => getCategoryLabel(r.category), width: 2 },
      { header: "Unit", value: (r) => r.unit },
      { header: "Quantity", value: (r) => r.quantity, kind: "number" },
      { header: "Cost per unit", value: (r) => r.unitCost, kind: "money" },
      { header: "Value", value: (r) => (r.reliable ? r.value : 0), kind: "money" },
      { header: "Note", value: (r) => (r.reliable ? (r.quantity < 0 ? "Below zero" : "") : "Unit changed after this date, not in total"), width: 2 },
    ],
    rows,
    footer: ["Total", "", "", "", "", valuation.totalValue, ""],
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Stock valuation</DialogTitle>
          <DialogDescription>What the stock was worth at the end of a chosen day.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="valuation-date">As at</Label>
              <DateInput id="valuation-date" max={today} value={asAt} onChange={(e) => setAsAt(e.target.value)} className="w-44" />
            </div>
            <ExportMenu table={table} disabled={!ready || isError || rows.length === 0} />
          </div>

          {isError ? (
            <p className="text-sm text-destructive" role="alert">The movements could not be loaded. Try again.</p>
          ) : !ready ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Loader2 className="h-4 w-4 animate-spin" /> Working back through the movements
            </p>
          ) : (
            <>
              <div className="rounded-lg border bg-muted/30 p-4">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Stock value as at {formatDate(date)}</p>
                <p className="mt-1 text-2xl font-bold tabular-nums">{formatNairaCompact(valuation.totalValue)}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {rows.filter((r) => r.reliable && r.quantity > 0).length} items with stock
                  {valuation.excluded > 0 && `, ${valuation.excluded} left out`}
                </p>
              </div>

              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
                <p className="font-medium">How this is worked out, and its limits</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  <li>{method}</li>
                  {date < today && <li>It is an estimate at today's costs, not the cost on the day.</li>}
                  {date < today && <li>Stock typed straight onto an item, with no movement, cannot be undone and is carried back as if it was always there.</li>}
                  {valuation.excluded > 0 && <li>{valuation.excluded} item{valuation.excluded === 1 ? "" : "s"} changed unit after this date and {valuation.excluded === 1 ? "is" : "are"} left out of the total.</li>}
                  <li>A balance below zero is valued at nothing.</li>
                </ul>
              </div>

              <div className="max-h-72 overflow-y-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                    <tr>
                      <th className="p-2 pl-3 text-left font-medium">Item</th>
                      <th className="p-2 text-right font-medium">Quantity</th>
                      <th className="p-2 text-right font-medium">Cost</th>
                      <th className="p-2 pr-3 text-right font-medium">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className="border-t">
                        <td className="p-2 pl-3">
                          {r.name}
                          {!r.reliable && <span className="block text-xs text-muted-foreground">Unit changed after this date</span>}
                        </td>
                        <td className={`p-2 text-right tabular-nums ${r.quantity < 0 ? "text-destructive" : ""}`}>{fmtQty(r.quantity)} {r.unit}</td>
                        <td className="p-2 text-right tabular-nums text-muted-foreground">{formatNairaCompact(r.unitCost)}</td>
                        <td className="p-2 pr-3 text-right tabular-nums font-medium">{r.reliable ? formatNairaCompact(r.value) : "—"}</td>
                      </tr>
                    ))}
                    {rows.length === 0 && (
                      <tr><td colSpan={4} className="p-6 text-center text-muted-foreground">No items in the stock list.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
