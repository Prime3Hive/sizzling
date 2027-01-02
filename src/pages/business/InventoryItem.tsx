import { DateInput } from "@/components/ui/date-input";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import {
  ArrowLeft, Download, Filter, History, Package, TrendingDown, TrendingUp, AlertTriangle, Warehouse,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { ResponsiveTable, type ResponsiveColumn } from "@/components/ui/responsive-table";
import { TablePagination } from "@/components/ui/table-pagination";
import { useToast } from "@/hooks/use-toast";
import {
  pageFromRpc, pageOfHistory, withBalances,
  type HistoryMovement, type HistoryPage, type HistoryRow,
} from "@/lib/stockHistory";
import { formatNairaCompact } from "@/lib/currency";
import { stockStatus } from "@/lib/stockStatus";
import { getCategoryColor, getCategoryLabel, MOVEMENT_META, movementMeta } from "@/lib/inventoryConstants";
import { buildItemUnits, movementQuantity, withPurchaseEquivalent } from "@/lib/units";
import { statValue } from "@/components/shell/ui";
import { PhoneSummary } from "@/components/shell/phone";
import { useChartMotion } from "@/hooks/useChartMotion";
import { saveFile } from "@/lib/saveFile";

// ── Types ──────────────────────────────────────────────────────────────────────
interface ItemSku {
  id: string;
  name: string;
  sku_code: string | null;
  category: string;
  unit_of_measure: string;
  stock_quantity: number;
  reorder_level: number;
  cost_per_unit: number;
  is_archived: boolean;
}

interface StockRow {
  quantity: number;
  reorder_level: number | null;
  warehouses: { name: string } | null;
}

type MovementRow = HistoryMovement;

interface UnitChange {
  kind: "unit_change" | "opening_count";
  old_unit: string | null;
  new_unit: string | null;
  factor: number;
  note: string | null;
  changed_at: string;
}

/** Rows per page of the history table. */
const PAGE_SIZE = 25;
/** How much the fallback loads when the database cannot page for us. */
const FALLBACK_LIMIT = 2000;

const REFERENCE_LABEL: Record<string, string> = {
  manual: "Manual entry",
  invoice: "Invoice",
  lpo: "LPO receipt",
  request: "Inventory request",
  stock_take: "Stock take",
  lpo_receipt: "LPO receipt",
  opening: "Opening stock",
  expense: "Expense",
  production: "Production run",
};

const fmtQty = (n: number) => Number(n.toFixed(2)).toLocaleString();

export default function InventoryItem() {
  const motion = useChartMotion();
  const { skuId } = useParams<{ skuId: string }>();
  const [typeFilter, setTypeFilter] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  useEffect(() => { setPage(1); }, [typeFilter, from, to, skuId]);

  const { data, isLoading, error } = useQuery({
    queryKey: ["inventory-item", skuId],
    enabled: !!skuId,
    queryFn: async () => {
      const { data: sku, error: skuErr } = await supabase
        .from("skus")
        .select("id, name, sku_code, category, unit_of_measure, stock_quantity, reorder_level, cost_per_unit, is_archived")
        .eq("id", skuId!)
        .maybeSingle();
      if (skuErr) throw skuErr;
      if (!sku) return null;

      // Every product linked to this item. This used to ask for exactly one
      // (.maybeSingle()), which fails without a word when an item has two
      // linked products, and the page then said "no stock movements" for an
      // item that had plenty.
      //
      // Stock rows and warehouse names are fetched on their own, not embedded:
      // `inventory` has two foreign keys to `products` (and two to
      // `warehouses`), so an embed is ambiguous and the API answers HTTP 300.
      const db = supabase as any;
      let prodRes = await db.from("products")
        .select("id, uom, purchase_unit, product_units(unit_name, factor)")
        .eq("sku_id", skuId);
      if (prodRes.error) {
        // Before the units migration (20261123200000).
        prodRes = await db.from("products").select("id, uom").eq("sku_id", skuId);
      }
      if (prodRes.error) throw prodRes.error;
      const products: any[] = prodRes.data ?? [];
      const ids = products.map(p => p.id);

      let stock: StockRow[] = [];
      if (ids.length) {
        const [invRes, whRes] = await Promise.all([
          db.from("inventory").select("quantity, reorder_level, warehouse_id").in("product_id", ids),
          db.from("warehouses").select("id, name"),
        ]);
        if (invRes.error) throw invRes.error;
        const whName = new Map<string, string>((whRes.data ?? []).map((w: any) => [w.id, w.name]));
        stock = (invRes.data ?? []).map((r: any) => ({
          quantity: r.quantity, reorder_level: r.reorder_level,
          warehouses: whName.has(r.warehouse_id) ? { name: whName.get(r.warehouse_id)! } : null,
        }));
      }

      let changes: UnitChange[] = [];
      if (ids.length) {
        const ch = await db.from("product_unit_changes")
          .select("kind, old_unit, new_unit, factor, note, changed_at")
          .in("product_id", ids).order("changed_at", { ascending: false });
        changes = ch.error ? [] : (ch.data ?? []);
      }

      const main = products[0];
      return {
        sku: sku as unknown as ItemSku,
        stock,
        productIds: ids as string[],
        changes,
        units: buildItemUnits(main?.uom ?? (sku as any).unit_of_measure, main?.product_units ?? [], main?.purchase_unit),
      };
    },
  });

  const { data: profiles = [] } = useQuery<{ user_id: string; full_name: string | null }[]>({
    queryKey: ["profiles-directory"],
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("user_id, full_name");
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 5 * 60_000,
  });
  const nameByUserId = useMemo(() => Object.fromEntries(profiles.map(p => [p.user_id, p.full_name])), [profiles]);

  const sku = data?.sku;
  const onHand = Number(sku?.stock_quantity ?? 0);
  const uom = sku?.unit_of_measure ?? "";

  // The history is paged and filtered by the database (fn_stock_item_history):
  // only the 25 rows on screen are fetched, each with the balance it left
  // behind. The walk back from today's stock stops at the latest unit change
  // or opening count, because movements before it are in the old unit.
  //
  // Before migration 20261226300000 that function is missing. The page then
  // loads the item's latest movements once and does the same sums here.
  const resetAt = data?.changes?.[0]?.changed_at ?? null;
  const productIds = data?.productIds;

  const loadFallback = (): Promise<{ history: HistoryRow[]; allTotal: number }> => queryClient.fetchQuery({
    queryKey: ["inventory-item-history-all", skuId, onHand, resetAt],
    staleTime: 60_000,
    queryFn: async () => {
      const db = supabase as any;
      if (!productIds?.length) return { history: [], allTotal: 0 };
      const base = "id, movement_type, quantity_change, reference_type, occurred_on, note, created_by, created_at, unit_cost";
      const run = (cols: string) => db.from("inventory_movements")
        .select(cols, { count: "exact" })
        .in("product_id", productIds)
        .order("occurred_on", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(FALLBACK_LIMIT);
      let mv = await run(`${base}, entered_qty, entered_unit, stock_unit`);
      if (mv.error) mv = await run(base);   // before the units migration
      if (mv.error) throw mv.error;
      const rows: MovementRow[] = mv.data ?? [];
      return { history: withBalances(rows, onHand, resetAt), allTotal: mv.count ?? rows.length };
    },
  });

  const fetchPage = async (pageNo: number, size: number): Promise<HistoryPage> => {
    const { data: payload, error: rpcErr } = await (supabase as any).rpc("fn_stock_item_history", {
      p_sku_id: skuId,
      p_type: typeFilter === "all" ? null : typeFilter,
      p_from: from || null,
      p_to: to || null,
      p_limit: size,
      p_offset: (pageNo - 1) * size,
    });
    if (!rpcErr && payload) return pageFromRpc(payload);
    const { history, allTotal } = await loadFallback();
    return pageOfHistory(history, { type: typeFilter, from, to }, pageNo, size, allTotal);
  };

  const historyQuery = useQuery<HistoryPage>({
    queryKey: ["inventory-item-history", skuId, typeFilter, from, to, page, onHand, resetAt],
    enabled: !!skuId && !!data,
    placeholderData: keepPreviousData,
    queryFn: () => fetchPage(page, PAGE_SIZE),
  });
  const pageData = historyQuery.data;
  const rows = pageData?.rows ?? [];
  const total = pageData?.total ?? 0;
  const totals = { in: pageData?.totalIn ?? 0, out: pageData?.totalOut ?? 0 };

  // The unit an old movement was in: recorded on it, else the unit the item
  // had before the first change made after it.
  const unitOf = (h: MovementRow) => {
    if (h.stock_unit) return h.stock_unit;
    const later = (data?.changes ?? []).filter(c => c.kind === "unit_change" && c.changed_at > h.created_at);
    return later.length ? later[later.length - 1].old_unit ?? uom : uom;
  };

  // Closing stock per day, oldest first, for the chart (date filter applies).
  const chartData = useMemo(
    () => (pageData?.chart ?? []).map(c => ({ ...c, label: format(parseISO(c.date), "d MMM") })),
    [pageData?.chart],
  );

  // The export covers every movement that matches the filters, not just the
  // page on screen, so it is fetched in batches when the button is pressed.
  const exportCsv = async () => {
    if (!sku) return;
    setExporting(true);
    let filtered: HistoryRow[] = [];
    try {
      const BATCH = 1000;
      for (let p = 1; ; p++) {
        const batch = await fetchPage(p, BATCH);
        filtered = filtered.concat(batch.rows);
        if (batch.rows.length < BATCH || filtered.length >= batch.total) break;
      }
    } catch (e: any) {
      toast({ title: "Export failed", description: e?.message ?? "Try again.", variant: "destructive" });
      setExporting(false);
      return;
    }
    setExporting(false);
    const lines = [
      `Stock history — ${sku.name}`,
      `Generated,${format(new Date(), "yyyy-MM-dd HH:mm")}`,
      `On hand,${onHand} ${uom}`,
      "",
      "Date,Type,Change,Balance,Reference,Note,Recorded by,Recorded at",
      ...filtered.map(h => [
        h.occurred_on, movementMeta(h.movement_type).label, movementQuantity(h, unitOf(h)), h.balance ?? "before unit change",
        REFERENCE_LABEL[h.reference_type ?? ""] ?? h.reference_type ?? "",
        h.note ?? "", h.created_by ? nameByUserId[h.created_by] ?? "" : "",
        format(parseISO(h.created_at), "yyyy-MM-dd HH:mm"),
      ].map(c => `"${String(c).replace(/"/g, '""')}"`).join(",")),
    ];
    saveFile(
      new Blob([lines.join("\n")], { type: "text/csv" }),
      `stock-history-${sku.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${format(new Date(), "yyyy-MM-dd")}.csv`,
    );
  };

  const columns: ResponsiveColumn<HistoryRow>[] = [
    {
      key: "date", header: "Date", primary: true,
      cell: (h) => (
        <div>
          <span className="font-medium whitespace-nowrap">{format(parseISO(h.occurred_on), "d MMM yyyy")}</span>
          <span className="block text-xs text-muted-foreground">recorded {format(parseISO(h.created_at), "d MMM, HH:mm")}</span>
          {h.old && <span className="mt-0.5 inline-block rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground">before unit change</span>}
        </div>
      ),
    },
    {
      key: "type", header: "Type",
      cell: (h) => {
        const meta = movementMeta(h.movement_type);
        return <Badge variant="outline" className={`text-xs ${meta.cls}`}>{meta.label}</Badge>;
      },
    },
    {
      key: "change", header: "Change", align: "right",
      cell: (h) => {
        const q = Number(h.quantity_change);
        return (
          <span className={`font-medium tabular-nums ${h.old ? "text-muted-foreground" : q >= 0 ? "text-green-600 dark:text-green-400" : "text-destructive"}`}>
            {movementQuantity(h, unitOf(h))}
          </span>
        );
      },
    },
    {
      key: "balance", header: "Balance", align: "right",
      cell: (h) => h.balance == null
        ? <span className="text-muted-foreground">—</span>
        : (
          <span className={`tabular-nums ${h.balance < 0 ? "text-destructive font-semibold" : "font-medium"}`}>
            {fmtQty(h.balance)} {uom}
          </span>
        ),
    },
    {
      key: "ref", header: "Source", hideOnMobile: true,
      cell: (h) => <span className="text-sm text-muted-foreground">{REFERENCE_LABEL[h.reference_type ?? ""] ?? h.reference_type ?? "—"}</span>,
    },
    {
      key: "note", header: "Note", hideOnMobile: true,
      cell: (h) => <span className="text-sm text-muted-foreground max-w-xs truncate block">{h.note || "—"}</span>,
    },
    {
      key: "by", header: "By", hideOnMobile: true,
      cell: (h) => <span className="text-sm text-muted-foreground whitespace-nowrap">{h.created_by ? nameByUserId[h.created_by] ?? "—" : "System"}</span>,
    },
  ];

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary" />
      </div>
    );
  }

  if (error || !sku) {
    return (
      <div className="space-y-4">
        <BackLink />
        <Card>
          <CardContent className="py-14 flex flex-col items-center gap-2 text-muted-foreground">
            <Package className="h-8 w-8 opacity-40" aria-hidden />
            <h1 className="font-display text-xl font-bold text-foreground">
              {error ? "This item could not be loaded" : "This stock item could not be found"}
            </h1>
            <p className="max-w-sm text-center text-sm">
              {error ? "Check your connection and try again." : "It may have been removed, or the link may be wrong."}
            </p>
            <Button asChild variant="outline" className="mt-2"><Link to="/business/inventory">Back to inventory</Link></Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const cat = getCategoryColor(sku.category);
  const status =
    onHand < 0 ? <Badge variant="destructive">Negative stock</Badge>
      : onHand <= 0 ? <Badge variant="destructive">Out of stock</Badge>
        : stockStatus({ stock_quantity: onHand, reorder_level: sku.reorder_level }) === "low" ? <Badge className="bg-orange-100 text-orange-700">Low stock</Badge>
          : <Badge variant="secondary">In stock</Badge>;
  const truncated = !!pageData && !pageData.complete;

  return (
    <div className="space-y-5 sm:space-y-6">
      <BackLink />

      {/* ── Header ── */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-bold break-words">{sku.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Badge className={`${cat.bg} ${cat.text} text-xs`}>{getCategoryLabel(sku.category)}</Badge>
            {status}
            {sku.is_archived && <Badge variant="outline">Archived</Badge>}
            {sku.sku_code && <span className="font-mono text-xs">{sku.sku_code}</span>}
            <span>· stocked in {uom}</span>
            {data?.units && data.units.units.slice(1).map(u => (
              <span key={u.name}>· 1 {u.name} = {fmtQty(u.factor)} {uom}{u.name === data.units.purchaseUnit ? " (usually bought this way)" : ""}</span>
            ))}
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={exportCsv} className="gap-2 self-start" disabled={total === 0 || exporting}>
          <Download className="h-4 w-4" /> {exporting ? "Exporting…" : "Export history"}
        </Button>
      </div>

      {onHand < 0 && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm flex gap-2">
          <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
          <p>
            <span className="font-medium text-destructive">Stock is below zero.</span>{" "}
            More has been used than was recorded in. Record the missing stock-in or a stock take to correct it.
          </p>
        </div>
      )}

      {/* ── KPIs ── */}
      {/* One line on a phone, which opens to the cards. */}
      <PhoneSummary figures={[
        { label: "On hand", value: `${fmtQty(onHand)} ${uom}`, alert: onHand < 0 },
        { label: "Value", value: formatNairaCompact(Math.max(onHand, 0) * Number(sku.cost_per_unit || 0)) },
      ]}>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Kpi label="On hand" value={`${fmtQty(onHand)} ${uom}`} tone={onHand < 0 ? "bad" : undefined}
          sub={[withPurchaseEquivalent(onHand, data?.units).split(", ")[1], Number(sku.reorder_level) > 0 ? `Reorder at ${fmtQty(Number(sku.reorder_level))} ${uom}` : "No reorder level set"].filter(Boolean).join(" · ")} />
        <Kpi label="Stock value" value={formatNairaCompact(Math.max(onHand, 0) * Number(sku.cost_per_unit || 0))}
          sub={`${formatNairaCompact(Number(sku.cost_per_unit || 0))} per ${uom}`} />
        <Kpi label="In (shown period)" value={`+${fmtQty(totals.in)} ${uom}`} icon={<TrendingUp className="h-4 w-4 text-green-600" />} />
        <Kpi label="Out (shown period)" value={`−${fmtQty(totals.out)} ${uom}`} icon={<TrendingDown className="h-4 w-4 text-destructive" />} />
      </div>
      </PhoneSummary>

      {/* ── Per-warehouse split, only when there's more than one ── */}
      {(data?.stock.length ?? 0) > 1 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><Warehouse className="h-4 w-4" />By warehouse</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {data!.stock.map((w, i) => (
              <div key={i} className="rounded-md border px-3 py-2 text-sm">
                <span className="text-muted-foreground">{w.warehouses?.name ?? "Warehouse"}:</span>{" "}
                <span className={`font-medium ${Number(w.quantity) < 0 ? "text-destructive" : ""}`}>{fmtQty(Number(w.quantity))} {uom}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {(data?.changes?.length ?? 0) > 0 && (
        <div className="rounded-lg border bg-muted/40 px-4 py-3 text-sm">
          {data!.changes.map((c, i) => (
            <p key={i}>
              <span className="font-medium">{format(parseISO(c.changed_at), "d MMM yyyy")}:</span>{" "}
              {c.kind === "unit_change"
                ? <>stock unit changed from {c.old_unit} to {c.new_unit} (1 {c.old_unit} = {fmtQty(Number(c.factor))} {c.new_unit}).</>
                : <>opening count posted in {c.new_unit}.</>}
              {c.note ? ` ${c.note}` : ""}
            </p>
          ))}
          <p className="mt-1 text-xs text-muted-foreground">
            Movements before the latest of these are kept as they were entered and left out of the balance and totals.
          </p>
        </div>
      )}

      {/* ── Filters ── */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 sm:items-end">
        <div className="space-y-1.5 sm:w-48">
          <Label className="text-xs">Movement type</Label>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger>
              <Filter className="h-4 w-4 mr-2 shrink-0" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All movements</SelectItem>
              {Object.entries(MOVEMENT_META).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:flex">
          <div className="space-y-1.5">
            <Label htmlFor="hist-from" className="text-xs">From</Label>
            <DateInput id="hist-from" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hist-to" className="text-xs">To</Label>
            <DateInput id="hist-to" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
        {(typeFilter !== "all" || from || to) && (
          <Button variant="ghost" size="sm" onClick={() => { setTypeFilter("all"); setFrom(""); setTo(""); }}>
            Clear filters
          </Button>
        )}
      </div>

      {/* ── Stock level chart ── */}
      {chartData.length > 1 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Stock level over time</CardTitle>
            <CardDescription>Closing balance on each day with a movement</CardDescription>
          </CardHeader>
          <CardContent>
            <ChartContainer config={{ balance: { label: `Balance (${uom})`, color: "hsl(var(--primary))" } }} className="h-[220px] w-full">
              <LineChart data={chartData} margin={{ left: 4, right: 8, top: 8 }}>
                <XAxis dataKey="label" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={24} />
                <YAxis tick={{ fontSize: 12 }} tickLine={false} axisLine={false} width={44} />
                <ChartTooltip content={<ChartTooltipContent />} />
                {Number(sku.reorder_level) > 0 && (
                  <ReferenceLine y={Number(sku.reorder_level)} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 4" />
                )}
                {chartData.some(d => d.balance < 0) && <ReferenceLine y={0} stroke="hsl(var(--destructive))" />}
                <Line type="stepAfter" dataKey="balance" stroke="var(--color-balance)" strokeWidth={2} dot={false} {...motion()} />
              </LineChart>
            </ChartContainer>
          </CardContent>
        </Card>
      )}

      {/* ── Ledger ── */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2"><History className="h-4 w-4" />Stock history</CardTitle>
          <CardDescription>
            Every stock-in, usage, sale and adjustment for this item, newest first, with the balance after each.
            {" "}{from || to
              ? `Showing ${from ? format(parseISO(from), "d MMM yyyy") : "the start"} to ${to ? format(parseISO(to), "d MMM yyyy") : "today"}.`
              : "Showing all dates."}
            {total > 0 && ` ${total.toLocaleString("en-NG")} movement${total === 1 ? "" : "s"}.`}
            {truncated && ` Only the latest ${FALLBACK_LIMIT.toLocaleString("en-NG")} of ${pageData!.allTotal.toLocaleString("en-NG")} are loaded.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ResponsiveTable
            columns={columns}
            data={rows}
            rowKey={(h) => h.id}
            // Left as full cards on a phone: this is the audit trail, and a two-line
            // row had no room for when a movement was recorded.
            mobileSubtitle={(h) => h.note || undefined}
            emptyState={
              <div className="flex flex-col items-center justify-center py-12 text-center gap-2 text-muted-foreground">
                <History className="h-8 w-8 opacity-40" />
                <p className="text-sm">
                  {historyQuery.isError ? "The history could not be loaded. Try again."
                    : historyQuery.isPending ? "Loading movements"
                    : (pageData?.allTotal ?? 0) === 0 ? "No stock movements recorded for this item yet."
                    : "No movements match these filters."}
                </p>
              </div>
            }
          />
          {total > PAGE_SIZE && (
            <TablePagination
              page={page}
              pageCount={Math.max(1, Math.ceil(total / PAGE_SIZE))}
              total={total}
              pageSize={PAGE_SIZE}
              onPageChange={setPage}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/business/inventory" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" /> Inventory
    </Link>
  );
}

function Kpi({ label, value, sub, icon, tone }: {
  label: string; value: string; sub?: string; icon?: React.ReactNode; tone?: "bad";
}) {
  return (
    <Card>
      <CardContent className="pt-5">
        <p className="text-xs text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">{icon}{label}</p>
        <p className={`text-xl sm:text-2xl font-bold mt-1 tabular-nums [overflow-wrap:anywhere] ${tone === "bad" ? "text-destructive" : ""}`}>{statValue(value)}</p>
        {sub && <p className="text-xs text-muted-foreground mt-0.5 [overflow-wrap:anywhere]">{sub}</p>}
      </CardContent>
    </Card>
  );
}
