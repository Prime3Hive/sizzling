import { DateInput } from "@/components/ui/date-input";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Plus, Package, Edit2, Archive, ArchiveRestore, Factory, ShoppingCart, ArrowRightLeft, ClipboardCheck,
  History, LineChart, MoreHorizontal, ClipboardList, Settings2, AlertTriangle, CalendarDays, Download, Ruler,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRoles } from "@/hooks/useRoles";
import { toast } from "@/hooks/use-toast";
import { usePagination } from "@/hooks/usePagination";
import { formatNairaCompact } from "@/lib/currency";
import { cn } from "@/lib/utils";
import { INVENTORY_CATEGORIES, getCategoryLabel, MOVEMENT_META, movementMeta } from "@/lib/inventoryConstants";
import { ResponsiveTable, type ResponsiveColumn } from "@/components/ui/responsive-table";
import { TablePagination } from "@/components/ui/table-pagination";
import { EmptyState, FilterChips, Money, PageHeader, StatusPill } from "@/components/shell/ui";
import { ListToolbar, PhoneSummary } from "@/components/shell/phone";
import ReorderLevelsDialog, { setReorderLevels } from "@/components/inventory/ReorderLevelsDialog";
import { InventoryKPICards, type KPIMovement } from "@/components/inventory/InventoryKPICards";
import { CategoryBreakdown } from "@/components/inventory/CategoryBreakdown";
import { StockReconciliation } from "@/components/inventory/StockReconciliation";
import { UsageAnalytics } from "@/components/inventory/UsageAnalytics";
import InventoryDailyReport from "@/components/inventory/InventoryDailyReport";
import RecordStockSheet, { type StockPrefill } from "@/components/inventory/RecordStockSheet";
import { Switch } from "@/components/ui/switch";
import { useInventorySettings } from "@/hooks/useInventorySettings";
import { recordStockMovements, setProductCost } from "@/lib/stockMovements";
import { isReorderTracked, needsReorder, stockStatus, stockValue } from "@/lib/stockStatus";
import { fetchAll } from "@/lib/fetchAll";
import { exportTable, type ExportFormat } from "@/lib/exportTable";
import StockValuationDialog from "@/components/inventory/StockValuationDialog";
import { useItemUnits } from "@/hooks/useItemUnits";
import { allUnits, beforeUnitChange, movementQuantity, normaliseUnit, similarItems, withPurchaseEquivalent } from "@/lib/units";
import {
  ChangeStockUnitDialog, PackSizesEditor, UnitListDialog, packProblems, saveItemUnits, unitSelectCls,
  STOCK_UNIT_RULE, type PackDraft,
} from "@/components/inventory/ItemUnits";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { todayLagos, addDays, formatDate } from "@/lib/dates";
import { useSaleSkus } from "@/hooks/useSaleSkus";

// ── Types ──────────────────────────────────────────────────────────────────────
interface SKU {
  id: string;
  name: string;
  category: string;
  unit_of_measure: string;
  stock_quantity: number;
  reorder_level: number;
  cost_per_unit: number;
  notes?: string;
  is_archived: boolean;
}

interface Transaction {
  id: string;
  transaction_type: string;
  sku_id: string;
  quantity: number;
  unit_price: number;
  total_amount: number;
  notes: string | null;
  created_at: string;
  skus: { name: string; unit_of_measure: string; category: string };
}

interface StockTake {
  id: string;
  take_date: string;
  status: string;
  notes: string | null;
  total_items_counted: number;
  total_variance_value: number;
  completed_at: string | null;
  created_at: string;
}

interface Movement {
  id: string;
  product_id: string;
  movement_type: string;
  quantity_change: number;
  reference_type: string | null;
  occurred_on: string;
  note: string | null;
  created_at: string;
  created_by: string | null;
  entered_qty?: number | null;
  entered_unit?: string | null;
  stock_unit?: string | null;
  products: { name: string; uom: string | null; category: string | null; sku_id: string | null } | null;
}

// Stable empty-array fallbacks so derived values below don't get a fresh []
// reference on every render while the query is loading (would otherwise
// retrigger every useMemo that depends on them).
const EMPTY_SKUS: SKU[] = [];
const EMPTY_TRANSACTIONS: Transaction[] = [];
const EMPTY_STOCK_TAKES: StockTake[] = [];
const EMPTY_MOVEMENTS: Movement[] = [];

type StockStatus = "all" | "low" | "out" | "archived";

/** Quantities are stored to 4 places; show them without trailing zeros. */
const qty = (n: number) => Number(Number(n).toFixed(4)).toLocaleString("en-NG", { maximumFractionDigits: 4 });

// One rule for every screen (see src/lib/stockStatus.ts).
const stockState = (s: SKU) => stockStatus(s);

/** A headline figure that also works as a shortcut to the list behind it. */
function Tile({ label, value, sub, tone = "neutral", onClick }: {
  label: string; value: React.ReactNode; sub?: React.ReactNode;
  tone?: "neutral" | "warn" | "bad"; onClick?: () => void;
}) {
  const hot = tone !== "neutral";
  const body = (
    <>
      <span className="text-[13px] font-semibold text-muted-foreground">{label}</span>
      <span className={cn(
        "font-display text-2xl font-bold tabular-nums sm:text-[1.75rem]",
        tone === "warn" && "text-amber-700 dark:text-amber-400",
        tone === "bad" && "text-destructive",
      )}>{value}</span>
      {sub && <span className="truncate text-xs text-muted-foreground">{sub}</span>}
    </>
  );
  const cls = cn(
    "flex min-w-0 flex-col gap-1 rounded-2xl border bg-card p-4 text-left sm:p-5",
    hot && tone === "warn" && "border-amber-300 bg-amber-50/60 dark:border-amber-500/40 dark:bg-amber-500/5",
    hot && tone === "bad" && "border-destructive/40 bg-destructive/5",
  );
  return onClick
    ? <button type="button" onClick={onClick} className={cn(cls, "transition-colors hover:border-foreground/30")}>{body}</button>
    : <div className={cls}>{body}</div>;
}

export default function Inventory() {
  const { user } = useAuth();
  const { isAdmin, isManager, hasPermission } = useRoles();
  const navigate = useNavigate();
  // Same rules the database applies (see 20261027120000_inventory_access.sql).
  const canRecord = hasPermission("inventory", "create") || isManager;
  const canManage = hasPermission("inventory", "update");
  const canOrder = isAdmin || isManager;

  const [showAddDialog, setShowAddDialog] = useState(false);
  const [showUnits, setShowUnits] = useState(false);
  const [showDaily, setShowDaily] = useState(false);
  const [editingSKU, setEditingSKU] = useState<SKU | null>(null);
  const [record, setRecord] = useState<StockPrefill | null>(null);

  const [activeTab, setActiveTab] = useState("items");
  const [searchTerm, setSearchTerm] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [status, setStatus] = useState<StockStatus>("all");
  const [movementFilter, setMovementFilter] = useState("all");
  const [movementItem, setMovementItem] = useState("");
  const [movementFrom, setMovementFrom] = useState("");
  const [movementTo, setMovementTo] = useState("");

  // Units: pack sizes and the purchase unit for the item being added or edited.
  const { bySku: unitsBySku, refetch: refetchUnits } = useItemUnits();
  const [newPacks, setNewPacks] = useState<PackDraft[]>([]);
  const [newPurchaseUnit, setNewPurchaseUnit] = useState("");
  const [editPacks, setEditPacks] = useState<PackDraft[]>([]);
  const [editPurchaseUnit, setEditPurchaseUnit] = useState("");
  const [changeUnitFor, setChangeUnitFor] = useState<SKU | null>(null);
  const [savingItem, setSavingItem] = useState(false);

  const [newSKU, setNewSKU] = useState({
    name: "", category: "Proteins", unit_of_measure: "kg",
    stock_quantity: 0, reorder_level: 0, cost_per_unit: 0, notes: "",
  });
  // Every item is one or the other. Bought: raw materials, packaging and
  // supplies, which appear on purchase orders and are never invoiced. Made to
  // sell: comes into stock from production and appears on invoices, never on
  // a purchase order.
  const [newKind, setNewKind] = useState<"bought" | "sold">("bought");
  const [newSellPrice, setNewSellPrice] = useState(0);

  const { settings: invSettings, update: updateInvSettings } = useInventorySettings();
  const [showSetup, setShowSetup] = useState(false);

  interface InventoryData {
    skus: SKU[];
    transactions: Transaction[];
    stockTakes: StockTake[];
    pendingRequests: number;
  }

  const {
    data: inventoryData,
    isLoading: loading,
    refetch,
  } = useQuery<InventoryData>({
    queryKey: ["inventory-data", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const [skusRes, txRes, takesRes, reqRes] = await Promise.all([
        supabase.from("skus").select("*").order("name"),
        supabase.from("transactions").select("*, skus(name, unit_of_measure, category)")
          .order("created_at", { ascending: false }).limit(150),
        supabase.from("stock_takes").select("*").order("created_at", { ascending: false }).limit(10),
        supabase.from("inventory_requests").select("id", { count: "exact", head: true }).eq("status", "pending"),
      ]);

      if (skusRes.error) throw skusRes.error;
      return {
        skus: (skusRes.data || []) as SKU[],
        transactions: (txRes.data || []) as Transaction[],
        stockTakes: (takesRes.data || []) as StockTake[],
        pendingRequests: reqRes.count ?? 0,
      };
    },
  });

  const saleSkus = useSaleSkus();
  const skus = inventoryData?.skus ?? EMPTY_SKUS;
  const transactions = inventoryData?.transactions ?? EMPTY_TRANSACTIONS;
  const stockTakes = inventoryData?.stockTakes ?? EMPTY_STOCK_TAKES;

  // ── Movements: one page at a time, filtered by the database ──────────────────
  // The list used to load the latest 1,000 movements and filter them in the
  // browser, so anything older could not be found. Now the type, item and date
  // filters go into the query and only the page on screen is fetched.
  const MOVEMENT_PAGE_SIZE = 25;
  const [movementPage, setMovementPage] = useState(1);
  useEffect(() => { setMovementPage(1); }, [movementFilter, movementItem, movementFrom, movementTo]);
  const movementQuery = useQuery<{ rows: Movement[]; total: number }>({
    queryKey: ["inventory-movements", movementFilter, movementItem, movementFrom, movementTo, movementPage],
    enabled: !!user && activeTab === "movements",
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const from = (movementPage - 1) * MOVEMENT_PAGE_SIZE;
      // An item filter needs an inner join, or movements of other items come back with no product.
      let q = (supabase as any).from("inventory_movements")
        .select(`*, products${movementItem ? "!inner" : ""}(name, uom, category, sku_id)`, { count: "exact" });
      if (movementFilter !== "all") q = q.eq("movement_type", movementFilter);
      if (movementItem) q = q.eq("products.sku_id", movementItem);
      if (movementFrom) q = q.gte("occurred_on", movementFrom);
      if (movementTo) q = q.lte("occurred_on", movementTo);
      const { data, error, count } = await q
        .order("occurred_on", { ascending: false }).order("created_at", { ascending: false }).order("id", { ascending: false })
        .range(from, from + MOVEMENT_PAGE_SIZE - 1);
      if (error) throw error;
      return { rows: (data ?? []) as Movement[], total: count ?? (data ?? []).length };
    },
  });
  const movements = movementQuery.data?.rows ?? EMPTY_MOVEMENTS;
  const movementTotal = movementQuery.data?.total ?? 0;

  // ── Analytics: the last 30 days of movements, loaded only on that tab ────────
  const { data: movements30d } = useQuery<KPIMovement[]>({
    queryKey: ["inventory-movements-30d", todayLagos()],
    enabled: !!user && activeTab === "analytics",
    staleTime: 2 * 60_000,
    queryFn: async () => fetchAll<KPIMovement>((from, to) => (supabase as any).from("inventory_movements")
      .select("id, movement_type, quantity_change, unit_cost, occurred_on, created_at, product_id, products(name, category, sku_id)")
      .gte("occurred_on", addDays(todayLagos(), -30))
      .order("id")
      .range(from, to)),
  });
  const pendingRequests = inventoryData?.pendingRequests ?? 0;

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

  const unitChoices = useMemo(
    () => allUnits(invSettings.custom_units, skus.map(s => s.unit_of_measure)),
    [invSettings.custom_units, skus],
  );

  const fetchData = async () => {
    refetchUnits();
    if (activeTab === "movements") movementQuery.refetch();
    const { error } = await refetch();
    if (error) {
      console.error("Error fetching data:", error);
      toast({ title: "Failed to fetch inventory data", variant: "destructive" });
    }
  };

  // Apply a stock change to the single source (products + inventory + movements)
  // in one database transaction. The SKU is a mirror; the DB trigger syncs its
  // stock_quantity automatically.
  const applyStockMovement = (
    skuId: string, delta: number, type: "purchase" | "usage" | "stock_take", note: string,
  ) => recordStockMovements({ lines: [{ sku_id: skuId, quantity_change: delta }], type, note });

  const handleAddSKU = async () => {
    if (!newSKU.name.trim()) { toast({ title: "Please enter an item name", variant: "destructive" }); return; }
    if (!normaliseUnit(newSKU.unit_of_measure)) { toast({ title: "Choose the unit this item is stocked in", variant: "destructive" }); return; }
    if (newKind === "sold" && !(newSellPrice > 0)) { toast({ title: "Enter the selling price", description: "An item made to sell needs the price it is invoiced at.", variant: "destructive" }); return; }
    const problems = packProblems(newSKU.unit_of_measure, newPacks);
    if (problems.length) { toast({ title: "Check the pack sizes", description: problems.join(" "), variant: "destructive" }); return; }
    setSavingItem(true);
    try {
      const { data: product, error } = await (supabase as any)
        .from("products")
        .insert({
          name: newSKU.name.trim(), category: newSKU.category,
          ...(newKind === "sold"
            // Made here: a finished good on the selling list, priced for sale.
            ? { item_type: "sellable", item_class: "finished_good", price: newSellPrice }
            : { item_type: "non_sellable", price: newSKU.cost_per_unit }),
          uom: newSKU.unit_of_measure,
          // cost_price is the value used for inventory/COGS journals (IAS 2)
          cost_price: newSKU.cost_per_unit,
          user_id: user!.id, created_by: user!.id,
        })
        .select("id").single();
      if (error) throw error;

      // Pack sizes and the purchase unit, before any stock is recorded.
      if (product && newPacks.some(p => normaliseUnit(p.name))) {
        await saveItemUnits(product.id, newSKU.unit_of_measure, newPacks, newPurchaseUnit);
      }

      // Opening stock goes through the ledger like every other movement:
      // Dr 1200 Inventory / Cr 3000 Owner's Equity at the item's cost.
      if (product && newSKU.stock_quantity > 0) {
        await recordStockMovements({
          lines: [{ product_id: product.id, quantity_change: newSKU.stock_quantity, unit_price: newSKU.cost_per_unit || undefined }],
          type: "adjustment", referenceType: "opening", note: `Opening stock — ${newSKU.name.trim()}`,
        });
      }
      // The level typed on the form, in the item's own unit. It used to be
      // saved only alongside opening stock, and as 10 when left at 0.
      if (product) {
        const { data: made } = await (supabase as any).from("products").select("sku_id").eq("id", product.id).maybeSingle();
        if (made?.sku_id) {
          await setReorderLevels([{ sku_id: made.sku_id, level: Number(newSKU.reorder_level) || 0 }]).catch(() => {});
        }
      }
      toast({ title: "Item added successfully" });
      setShowAddDialog(false);
      resetForm();
      fetchData();
    } catch (error) {
      console.error("Error adding item:", error);
      toast({ title: "Failed to add item", description: (error as Error).message, variant: "destructive" });
    } finally {
      setSavingItem(false);
    }
  };

  const openEdit = (sku: SKU) => {
    // The unit dialog belongs to the item edited last; it must not outlive it.
    setChangeUnitFor(null);
    const u = unitsBySku.get(sku.id);
    setEditPacks((u?.units ?? []).slice(1).map(x => ({ name: x.name, factor: String(x.factor) })));
    setEditPurchaseUnit(u?.purchaseUnit ?? normaliseUnit(sku.unit_of_measure));
    setEditingSKU(sku);
  };

  const handleUpdateSKU = async () => {
    if (!editingSKU) return;
    const problems = packProblems(editingSKU.unit_of_measure, editPacks);
    if (problems.length) { toast({ title: "Check the pack sizes", description: problems.join(" "), variant: "destructive" }); return; }
    setSavingItem(true);
    try {
      const { error } = await (supabase as any)
        .from("products")
        // Never `price`: that is the SELLING price invoices use, and this form
        // only edits cost. Cost goes through setProductCost so stock on hand is
        // revalued in the ledger rather than silently re-priced.
        // Not the unit either: it changes only through "Change stock unit",
        // which restates the balance and the cost.
        .update({ name: editingSKU.name, category: editingSKU.category })
        .eq("sku_id", editingSKU.id);
      if (error) throw error;

      const productId = unitsBySku.get(editingSKU.id)?.productId;
      if (productId) await saveItemUnits(productId, editingSKU.unit_of_measure, editPacks, editPurchaseUnit);

      const before = skus.find(s => s.id === editingSKU.id);
      // The reorder level on this form was shown but never saved.
      if (before && Number(editingSKU.reorder_level) !== Number(before.reorder_level)) {
        await setReorderLevels([{ sku_id: editingSKU.id, level: Number(editingSKU.reorder_level) || 0 }]);
      }
      let revalued = 0;
      if (before && Number(editingSKU.cost_per_unit) !== Number(before.cost_per_unit)) {
        revalued = await setProductCost(editingSKU.id, Number(editingSKU.cost_per_unit), "item edit");
      }

      const original = before?.stock_quantity ?? 0;
      const delta = Number(editingSKU.stock_quantity) - Number(original);
      if (delta !== 0) {
        await applyStockMovement(editingSKU.id, delta, "stock_take", "Adjustment from item edit");
      }
      toast({
        title: "Item updated successfully",
        description: revalued !== 0
          ? `Stock on hand revalued by ${revalued > 0 ? "+" : "−"}${formatNairaCompact(Math.abs(revalued))} in the books.`
          : undefined,
      });
      setEditingSKU(null);
      fetchData();
    } catch (error) {
      console.error("Error updating item:", error);
      toast({ title: "Failed to update item", description: (error as Error).message, variant: "destructive" });
    } finally {
      setSavingItem(false);
    }
  };

  const handleArchive = async (id: string, archive: boolean) => {
    try {
      const { error } = await supabase.from("skus").update({ is_archived: archive }).eq("id", id);
      if (error) throw error;
      toast({ title: archive ? "Item archived" : "Item restored" });
      fetchData();
    } catch (error) {
      console.error("Error archiving SKU:", error);
      toast({ title: "Failed to update item", variant: "destructive" });
    }
  };

  // Restock: open Record stock on "Received", prefilled to bring the item back
  // comfortably above its reorder level. A selling item opens on its waiting
  // production batches instead.
  const handleReorder = (sku: SKU) => setRecord({
    mode: "in",
    sku_id: sku.id,
    quantity: Math.max(sku.reorder_level * 2 - sku.stock_quantity, sku.reorder_level, 1),
    unit_price: sku.cost_per_unit,
    note: `Restock of ${sku.name}`,
  });

  // Reorder via formal procurement (LPO) — hands off to the Procurement module.
  const handleOrderViaLPO = (sku: SKU) => {
    navigate("/procurement", {
      state: {
        reorder: {
          id: `reorder-${sku.id}`,
          item_name: sku.name,
          sku_id: sku.id,
          quantity: Math.max(sku.reorder_level * 2 - sku.stock_quantity, sku.reorder_level, 1),
          unit_of_measure: sku.unit_of_measure || "unit",
          unit_price: sku.cost_per_unit || 0,
        },
      },
    });
  };

  const resetForm = () => {
    setNewSKU({
      name: "", category: "Proteins", unit_of_measure: "kg",
      stock_quantity: 0, reorder_level: 0, cost_per_unit: 0, notes: "",
    });
    setNewPacks([]);
    setNewPurchaseUnit("");
    setNewKind("bought");
    setNewSellPrice(0);
  };

  // Items with a similar name to the one being added: PRAWNS, PUD PRAWNS…
  const similar = useMemo(() => similarItems(newSKU.name, skus), [newSKU.name, skus]);

  // ── Derived ────────────────────────────────────────────────────────────────
  const activeSkus = useMemo(() => skus.filter(s => !s.is_archived), [skus]);
  const [showReorder, setShowReorder] = useState(false);
  const counts = useMemo(() => ({
    low: activeSkus.filter(s => stockState(s) === "low").length,
    out: activeSkus.filter(s => ["out", "negative"].includes(stockState(s))).length,
    negative: activeSkus.filter(s => stockState(s) === "negative").length,
    archived: skus.length - activeSkus.length,
    // Same definition as ledger 1200 in Books Check (fn_inventory_ledger_check).
    value: stockValue(activeSkus),
  }), [skus, activeSkus]);

  // Bought (raw materials, packaging, supplies) or made here to sell.
  const [kindFilter, setKindFilter] = useState<"all" | "bought" | "sold">("all");

  const filteredSKUs = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return skus.filter(sku => {
      const st = stockState(sku);
      const matchesStatus = status === "archived" ? sku.is_archived
        : !sku.is_archived && (status === "all" || (status === "low" ? st === "low" : st === "out" || st === "negative"));
      return matchesStatus
        && (kindFilter === "all" || saleSkus.has(sku.id) === (kindFilter === "sold"))
        && (categoryFilter === "all" || sku.category === categoryFilter)
        && (!q || sku.name.toLowerCase().includes(q) || getCategoryLabel(sku.category).toLowerCase().includes(q));
    });
  }, [skus, searchTerm, categoryFilter, status, kindFilter, saleSkus]);

  const negativeSkus = useMemo(() => activeSkus.filter(s => Number(s.stock_quantity) < 0), [activeSkus]);

  const movementFiltersOn = movementFilter !== "all" || !!movementItem || !!movementFrom || !!movementTo;
  const itemOptions = useMemo(() => skus.map(s => ({ value: s.id, label: s.name })), [skus]);

  const itemPages = usePagination(filteredSKUs, 25);

  const showList = (s: StockStatus) => { setActiveTab("items"); setStatus(s); };

  // The stock list as PDF, Excel or CSV. Archived items are left out, and the
  // status column uses the one shared rule (an item with no reorder level is
  // never "low").
  const [showValuation, setShowValuation] = useState(false);
  const resetAtOf = useCallback((id: string) => unitsBySku.get(id)?.resetAt, [unitsBySku]);
  const exportStockList = async (fmt: ExportFormat) => {
    const statusOf = (it: SKU) => {
      const st = stockState(it);
      return st === "negative" ? "Below zero" : st === "out" ? "Out of stock" : st === "low" ? "Running low" : "In stock";
    };
    const valueOf = (it: SKU) => Math.max(Number(it.stock_quantity), 0) * Number(it.cost_per_unit || 0);
    try {
      await exportTable<SKU>(fmt, {
        title: "Stock list",
        subtitle: `${activeSkus.length} items. Stock value ${formatNairaCompact(counts.value)}. ${activeSkus.filter(needsReorder).length} to reorder.`,
        fileName: `stock-list-${todayLagos()}`,
        columns: [
          { header: "Item", value: (it) => it.name, width: 3 },
          { header: "Category", value: (it) => getCategoryLabel(it.category), width: 2 },
          { header: "Unit", value: (it) => it.unit_of_measure },
          { header: "On hand", value: (it) => Number(it.stock_quantity), kind: "number" },
          { header: "Reorder at", value: (it) => (isReorderTracked(it) ? Number(it.reorder_level) : ""), kind: "number" },
          { header: "Cost per unit", value: (it) => Number(it.cost_per_unit || 0), kind: "money" },
          { header: "Value", value: valueOf, kind: "money" },
          { header: "Status", value: statusOf, width: 2 },
        ],
        rows: activeSkus,
        footer: ["Total", "", "", "", "", "", counts.value, ""],
      });
      toast({ title: `Stock list exported · ${activeSkus.length} items` });
    } catch (e: any) {
      toast({ title: "Export failed", description: e?.message ?? "The file could not be made. Try again.", variant: "destructive" });
    }
  };

  // ── Items table columns ──────────────────────────────────────────────────────
  const statusPill = (sku: SKU) => {
    if (sku.is_archived) return <StatusPill tone="neutral" label="Archived" />;
    const st = stockState(sku);
    return st === "negative" ? <StatusPill tone="bad" label="Below zero" />
      : st === "out" ? <StatusPill tone="bad" label="Out of stock" />
      : st === "low" ? <StatusPill tone="pending" label="Running low" />
      : <StatusPill tone="good" label="In stock" />;
  };

  const itemColumns: ResponsiveColumn<SKU>[] = [
    {
      key: "name", header: "Item", primary: true,
      cell: (sku) => (
        <div className="min-w-0">
          <div className="truncate font-semibold">{sku.name}</div>
          {/* Every item says which side it is on: sold, or bought. */}
          <div className="truncate text-xs text-muted-foreground">{saleSkus.has(sku.id) ? "For sale" : "Bought"} · {getCategoryLabel(sku.category)}</div>
        </div>
      ),
    },
    {
      key: "qty", header: "On hand", align: "right",
      cell: (sku) => (
        <div className={cn("tabular-nums font-semibold", sku.stock_quantity < 0 && "text-destructive")}>
          {qty(sku.stock_quantity)} <span className="font-normal text-muted-foreground">{sku.unit_of_measure}</span>
          {(() => {
            // "28 kg, about 2.8 bag" when the item is bought in a pack size.
            const full = withPurchaseEquivalent(Number(sku.stock_quantity), unitsBySku.get(sku.id));
            const about = full.split(", ")[1];
            return about ? <div className="text-xs font-normal text-muted-foreground">{about}</div> : null;
          })()}
        </div>
      ),
    },
    { key: "status", header: "Status", cell: statusPill },
    {
      key: "reorder", header: "Reorder at", align: "right", hideOnMobile: true,
      cell: (sku) => isReorderTracked(sku)
        ? <span className="tabular-nums text-muted-foreground">{qty(sku.reorder_level)} {sku.unit_of_measure}</span>
        : <span className="text-xs text-muted-foreground">Not set</span>,
    },
    {
      key: "value", header: "Value", align: "right", hideOnMobile: true,
      cell: (sku) => (
        <div className="tabular-nums">
          <div>{formatNairaCompact(Math.max(0, sku.stock_quantity) * sku.cost_per_unit)}</div>
          <div className="text-xs text-muted-foreground">{formatNairaCompact(sku.cost_per_unit)}/{sku.unit_of_measure}</div>
        </div>
      ),
    },
    {
      key: "actions", header: "", align: "right", mobileFooter: true,
      cell: (sku: SKU) => {
        const needs = !sku.is_archived && stockState(sku) !== "ok";
        return (
          // The row opens the item page; these must not.
          <div className="flex gap-2 md:justify-end" onClick={(e) => e.stopPropagation()}>
            {needs && canRecord && (
              <Button size="sm" variant="outline" className="flex-1 md:flex-none" onClick={() => handleReorder(sku)}>
                {saleSkus.has(sku.id)
                  ? <><Factory className="mr-1.5 h-3.5 w-3.5" />From production</>
                  : <><ShoppingCart className="mr-1.5 h-3.5 w-3.5" />Restock</>}
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" aria-label={`More for ${sku.name}`} className="h-9 w-9 p-0">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem onClick={() => navigate(`/business/inventory/item/${sku.id}`)}>
                  <History className="mr-2 h-3.5 w-3.5" />Stock history
                </DropdownMenuItem>
                {!sku.is_archived && canRecord && (
                  <DropdownMenuItem onClick={() => setRecord({ mode: "usage", sku_id: sku.id })}>
                    <ArrowRightLeft className="mr-2 h-3.5 w-3.5" />Record stock
                  </DropdownMenuItem>
                )}
                {!sku.is_archived && canOrder && !saleSkus.has(sku.id) && (
                  <DropdownMenuItem onClick={() => handleOrderViaLPO(sku)}>
                    <ClipboardList className="mr-2 h-3.5 w-3.5" />Order via LPO
                  </DropdownMenuItem>
                )}
                {canManage && <DropdownMenuSeparator />}
                {canManage && !sku.is_archived && (
                  <DropdownMenuItem onClick={() => openEdit(sku)}>
                    <Edit2 className="mr-2 h-3.5 w-3.5" />Edit item
                  </DropdownMenuItem>
                )}
                {canManage && (sku.is_archived ? (
                  <DropdownMenuItem onClick={() => handleArchive(sku.id, false)} className="text-green-700 focus:text-green-700">
                    <ArchiveRestore className="mr-2 h-3.5 w-3.5" />Restore
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onClick={() => handleArchive(sku.id, true)} className="text-amber-700 focus:text-amber-700">
                    <Archive className="mr-2 h-3.5 w-3.5" />Archive
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      },
    },
  ];

  // ── Movements table columns ──────────────────────────────────────────────────
  const movementColumns: ResponsiveColumn<Movement>[] = [
    {
      key: "item", header: "Item", primary: true,
      cell: (m) => {
        const old = m.products?.sku_id ? beforeUnitChange(m.created_at, unitsBySku.get(m.products.sku_id)?.resetAt) : false;
        return (
          <div className="min-w-0">
            <span className="font-semibold">{m.products?.name ?? "—"}</span>
            {old && <span className="ml-2 rounded border px-1.5 py-0.5 text-xs text-muted-foreground">before unit change</span>}
          </div>
        );
      },
    },
    {
      key: "change", header: "Change", align: "right",
      cell: (m) => (
        <span className={cn("tabular-nums font-semibold", Number(m.quantity_change) >= 0 ? "text-green-700 dark:text-green-400" : "text-destructive")}>
          {movementQuantity(m, m.stock_unit ?? m.products?.uom ?? "")}
        </span>
      ),
    },
    {
      key: "type", header: "Type",
      cell: (m) => {
        const meta = movementMeta(m.movement_type);
        return <span className={cn("inline-flex h-6 items-center rounded-md border px-2 text-xs font-semibold", meta.cls)}>{meta.label}</span>;
      },
    },
    {
      key: "date", header: "Date",
      cell: (m) => <span className="text-sm text-muted-foreground">{formatDate(m.occurred_on)}</span>,
    },
    {
      key: "note", header: "Note", hideOnMobile: true,
      cell: (m) => <span className="block max-w-xs truncate text-sm text-muted-foreground">{m.note || "—"}</span>,
    },
    {
      key: "by", header: "Recorded by", hideOnMobile: true,
      cell: (m) => <span className="whitespace-nowrap text-sm text-muted-foreground">{m.created_by ? nameByUserId[m.created_by] ?? "—" : "System"}</span>,
    },
  ];

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true">
        <Skeleton className="h-9 w-48" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-[104px] rounded-2xl" />)}
        </div>
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-md:space-y-3">
      <PageHeader
        title="Inventory"
        description="What’s in stock, what’s running low, and every movement in and out."
        actions={<>
          {canRecord && (
            <Button className="flex-1 sm:flex-none" onClick={() => setRecord({ mode: "usage" })}>
              <ArrowRightLeft className="mr-2 h-4 w-4" />Record stock
            </Button>
          )}
          {canManage && (
            <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => setShowAddDialog(true)}>
              <Plus className="mr-2 h-4 w-4" />Add item
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" aria-label="More inventory actions">
                <MoreHorizontal className="h-4 w-4 sm:mr-2" /><span className="max-sm:sr-only">More</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onClick={() => navigate("/business/inventory-requests")}>
                <ClipboardList className="mr-2 h-4 w-4" />Stock requests
                {pendingRequests > 0 && <span className="ml-auto rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground">{pendingRequests}</span>}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShowDaily(true)}>
                <CalendarDays className="mr-2 h-4 w-4" />Daily report
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">Export stock list</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => exportStockList("pdf")}>
                <Download className="mr-2 h-4 w-4" />PDF
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => exportStockList("xlsx")}>
                <Download className="mr-2 h-4 w-4" />Excel
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => exportStockList("csv")}>
                <Download className="mr-2 h-4 w-4" />CSV
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShowValuation(true)}>
                <LineChart className="mr-2 h-4 w-4" />Stock valuation
              </DropdownMenuItem>
              {(canManage || isAdmin) && <DropdownMenuSeparator />}
              {(canManage || isAdmin) && <DropdownMenuLabel className="text-xs text-muted-foreground">Setup</DropdownMenuLabel>}
              {canManage && (
                <DropdownMenuItem onClick={() => setShowReorder(true)}>
                  <Settings2 className="mr-2 h-4 w-4" />Reorder levels
                </DropdownMenuItem>
              )}
              {canManage && (
                <DropdownMenuItem onClick={() => setShowUnits(true)}>
                  <Ruler className="mr-2 h-4 w-4" />Units
                </DropdownMenuItem>
              )}
              {isAdmin && (
                <DropdownMenuItem onClick={() => setShowSetup(true)}>
                  <Settings2 className="mr-2 h-4 w-4" />Stock rules
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </>}
      />

      <ReorderLevelsDialog open={showReorder} onOpenChange={setShowReorder} items={activeSkus} onDone={fetchData} />
      <StockValuationDialog open={showValuation} onOpenChange={setShowValuation} items={activeSkus} resetAt={resetAtOf} />

      {/* ── What needs attention ── */}
      {/* One line on a phone, which opens to the tiles. */}
      <PhoneSummary figures={[
        { label: "Value", value: formatNairaCompact(counts.value) },
        { label: "Low", value: String(counts.low) },
        { label: "Out", value: String(counts.out), alert: counts.out > 0 },
      ]}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Stock value" value={<Money amount={counts.value} />} sub={`${activeSkus.length} items in stock list`} />
        <Tile label="Running low" value={counts.low} tone={counts.low ? "warn" : "neutral"}
          sub={counts.low ? "At or below reorder level" : "Nothing at its reorder level"}
          onClick={counts.low ? () => showList("low") : undefined} />
        <Tile label="Out of stock" value={counts.out} tone={counts.out ? "bad" : "neutral"}
          sub={counts.negative ? `${counts.negative} below zero` : counts.out ? "Nothing left to use" : "Everything has stock"}
          onClick={counts.out ? () => showList("out") : undefined} />
        <Tile label="Stock requests" value={pendingRequests} tone={pendingRequests ? "warn" : "neutral"}
          sub={pendingRequests ? "Waiting for approval" : "None waiting"}
          onClick={() => navigate("/business/inventory-requests")} />
      </div>
      </PhoneSummary>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-5">
        <TabsList>
          <TabsTrigger value="items" className="gap-1.5"><Package className="h-4 w-4" />Items</TabsTrigger>
          <TabsTrigger value="movements" className="gap-1.5"><History className="h-4 w-4" />Movements</TabsTrigger>
          {canManage && <TabsTrigger value="reconciliation" className="gap-1.5"><ClipboardCheck className="h-4 w-4" />Stock take</TabsTrigger>}
          <TabsTrigger value="analytics" className="gap-1.5"><LineChart className="h-4 w-4" />Analytics</TabsTrigger>
        </TabsList>

        {/* ── Items ── */}
        <TabsContent value="items" className="space-y-4">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <FilterChips<StockStatus> label="Filter by stock" value={status} onChange={setStatus} options={[
              { value: "all", label: "All items", count: activeSkus.length },
              { value: "low", label: "Running low", count: counts.low },
              { value: "out", label: "Out of stock", count: counts.out },
              { value: "archived", label: "Archived", count: counts.archived },
            ]} />
            {/* Search, then the category: in the row on a desktop (the same
                width as before), behind one Filters button on a phone. */}
            <ListToolbar
              className="xl:w-[38rem] xl:shrink-0 xl:flex-nowrap"
              search={searchTerm}
              onSearch={setSearchTerm}
              searchPlaceholder="Search items"
              activeCount={(categoryFilter !== "all" ? 1 : 0) + (kindFilter !== "all" ? 1 : 0)}
              filters={[{
                label: "Bought or sold",
                node: (
                  <Select value={kindFilter} onValueChange={(v) => setKindFilter(v as typeof kindFilter)}>
                    <SelectTrigger aria-label="Bought or sold" className="w-36 shrink-0 sm:w-40"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Bought and sold</SelectItem>
                      <SelectItem value="bought">Bought</SelectItem>
                      <SelectItem value="sold">Made to sell</SelectItem>
                    </SelectContent>
                  </Select>
                ),
              }, {
                label: "Category",
                node: (
                  <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                    <SelectTrigger aria-label="Category" className="w-36 shrink-0 sm:w-44"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All categories</SelectItem>
                      {INVENTORY_CATEGORIES.map(c => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                ),
              }]}
            />
          </div>

          <ResponsiveTable
            columns={itemColumns}
            data={itemPages.pageData}
            rowKey={(s) => s.id}
            onRowClick={(s) => navigate(`/business/inventory/item/${s.id}`)}
            rowClassName={(s) => (stockState(s) === "negative" ? "bg-destructive/5" : undefined)}
            emptyState={
              <EmptyState icon={Package} tone="neutral"
                title={searchTerm || categoryFilter !== "all" ? "No items match" : status === "low" ? "Nothing running low" : status === "out" ? "Nothing out of stock" : status === "archived" ? "No archived items" : "No items yet"}
                body={!skus.length && canManage ? "Add the things you keep in stock to start tracking them." : undefined}
                action={!skus.length && canManage ? <Button onClick={() => setShowAddDialog(true)}><Plus className="mr-2 h-4 w-4" />Add item</Button> : undefined} />
            }
          />
          <TablePagination page={itemPages.page} pageCount={itemPages.pageCount} total={itemPages.total}
            pageSize={itemPages.pageSize} onPageChange={itemPages.setPage} />
        </TabsContent>

        {/* ── Movements ── */}
        <TabsContent value="movements" className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Every stock-in, use, sale and correction, newest first, in the unit it was typed in. Tap one to open the item.
            {movementTotal > 0 && ` ${movementTotal.toLocaleString("en-NG")} ${movementFiltersOn ? "match these filters" : "in all"}.`}
          </p>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[13rem_minmax(0,1fr)_auto_auto_auto] xl:items-end">
            <div className="space-y-1.5">
              <Label className="text-xs">Type</Label>
              <Select value={movementFilter} onValueChange={setMovementFilter}>
                <SelectTrigger aria-label="Movement type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All movements</SelectItem>
                  {Object.entries(MOVEMENT_META).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Item</Label>
              <SearchableSelect options={itemOptions} value={movementItem} onChange={setMovementItem}
                title="Choose an item" placeholder="All items" emptyOptionLabel="All items" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mv-from" className="text-xs">From</Label>
              <DateInput id="mv-from" value={movementFrom} max={movementTo || undefined} onChange={(e) => setMovementFrom(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mv-to" className="text-xs">To</Label>
              <DateInput id="mv-to" value={movementTo} min={movementFrom || undefined} onChange={(e) => setMovementTo(e.target.value)} />
            </div>
            {movementFiltersOn && (
              <Button variant="ghost" size="sm" className="justify-self-start"
                onClick={() => { setMovementFilter("all"); setMovementItem(""); setMovementFrom(""); setMovementTo(""); }}>
                Clear filters
              </Button>
            )}
          </div>
          <ResponsiveTable
            columns={movementColumns}
            data={movements}
            rowKey={(m) => m.id}
            onRowClick={(m) => m.products?.sku_id && navigate(`/business/inventory/item/${m.products.sku_id}`)}
            mobileSubtitle={(m) => <>{formatDate(m.occurred_on)}{m.note ? ` · ${m.note}` : ""}</>}
            // A phone row is two lines: item and change, then date, note and
            // the kind of movement. The row has no actions; a tap opens the item.
            mobileCompact={(m) => {
              const meta = movementMeta(m.movement_type);
              return <span className={cn("inline-flex h-5 items-center rounded-md border px-1.5 text-xs font-semibold", meta.cls)}>{meta.label}</span>;
            }}
            emptyState={movementQuery.isError
              ? <EmptyState icon={History} tone="neutral" title="Movements could not be loaded" body="Check the connection and try again." />
              : movementQuery.isPending
                ? <EmptyState icon={History} tone="neutral" title="Loading movements" />
                : <EmptyState icon={History} tone="neutral" title={movementFiltersOn ? "No movements match these filters" : "No movements yet"} body={movementFiltersOn ? undefined : "Recorded stock will appear here."} />}
          />
          <TablePagination page={movementPage} pageCount={Math.max(1, Math.ceil(movementTotal / MOVEMENT_PAGE_SIZE))} total={movementTotal}
            pageSize={MOVEMENT_PAGE_SIZE} onPageChange={setMovementPage} />
        </TabsContent>

        {/* ── Stock take ── */}
        {canManage && (
          <TabsContent value="reconciliation">
            <StockReconciliation skus={skus} stockTakes={stockTakes} onComplete={fetchData} />
          </TabsContent>
        )}

        {/* ── Analytics ── */}
        <TabsContent value="analytics" className="space-y-6">
          <InventoryKPICards skus={activeSkus} transactions={transactions} movements30d={movements30d} />
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2"><UsageAnalytics
              // Entries from before an item's unit change or opening count
              // were in mixed units; they stay out of usage figures.
              movements={(movements30d ?? []).filter((m: any) =>
                !beforeUnitChange(m.created_at, unitsBySku.get(m.products?.sku_id)?.resetAt)) as any}
              /></div>
            <CategoryBreakdown skus={activeSkus} />
          </div>
        </TabsContent>
      </Tabs>

      <RecordStockSheet
        open={!!record} onOpenChange={(o) => { if (!o) setRecord(null); }}
        skus={skus} allowNegative={invSettings.allow_negative_stock} prefill={record} saleSkus={saleSkus} onDone={fetchData}
      />
      <InventoryDailyReport open={showDaily} onOpenChange={setShowDaily} />

      {/* ── Add Item Dialog ── */}
      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent className="max-h-[90svh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add item</DialogTitle>
            <DialogDescription>Choose the unit the kitchen counts it in. Everything about this item is kept in that unit.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="name">Item name</Label>
              <Input id="name" value={newSKU.name} onChange={(e) => setNewSKU({ ...newSKU, name: e.target.value })} placeholder="Enter item name" />
              {similar.length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
                  <p className="font-medium">Already in the list. Use one of these instead of adding it again?</p>
                  <ul className="mt-1 space-y-0.5">
                    {similar.map(it => (
                      <li key={it.id}>
                        <button type="button" className="text-left underline underline-offset-2"
                          onClick={() => { setShowAddDialog(false); navigate(`/business/inventory/item/${it.id}`); }}>
                          {it.name}
                        </button>
                        {" "}· {qty(it.stock_quantity)} {it.unit_of_measure}{it.is_archived ? " · archived" : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium leading-none">This item is</legend>
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="This item is">
                {([
                  ["bought", "Bought", "Raw materials, packaging, supplies. It goes on purchase orders and is never invoiced."],
                  ["sold", "Made here to sell", "It comes into stock from production and goes on invoices, never on a purchase order."],
                ] as const).map(([kind, title, body]) => (
                  <button key={kind} type="button" role="radio" aria-checked={newKind === kind} onClick={() => setNewKind(kind)}
                    className={`rounded-lg border p-3 text-left transition-colors ${newKind === kind ? "border-primary bg-brand-soft" : "border-border hover:border-foreground/30"}`}>
                    <span className="block text-sm font-semibold">{title}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{body}</span>
                  </button>
                ))}
              </div>
            </fieldset>
            {newKind === "sold" && (
              <div className="space-y-1.5">
                <Label htmlFor="sell_price">Selling price per {newSKU.unit_of_measure} (₦)</Label>
                <Input id="sell_price" type="number" inputMode="decimal" min="0" step="0.01" value={newSellPrice}
                  onChange={(e) => setNewSellPrice(Number(e.target.value))} />
                <p className="text-xs text-muted-foreground">
                  Its stock arrives when a production batch is received. Add its recipe on Production › Items.
                </p>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="category">Category</Label>
              <Select value={newSKU.category} onValueChange={(v) => setNewSKU({ ...newSKU, category: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {INVENTORY_CATEGORIES.map(cat => (
                    <SelectItem key={cat.value} value={cat.value}>
                      <div className="flex flex-col">
                        <span>{cat.label}</span>
                        <span className="text-xs text-muted-foreground">{cat.description}</span>
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="uom">Stock unit</Label>
              <select id="uom" className={unitSelectCls} value={normaliseUnit(newSKU.unit_of_measure)}
                onChange={(e) => {
                  setNewSKU({ ...newSKU, unit_of_measure: e.target.value });
                  setNewPacks(p => p.filter(x => normaliseUnit(x.name) !== e.target.value));
                  setNewPurchaseUnit("");
                }}>
                {unitChoices.map(unit => <option key={unit} value={unit}>{unit}</option>)}
              </select>
              <p className="text-xs text-muted-foreground">{STOCK_UNIT_RULE}</p>
            </div>
            <PackSizesEditor stockUnit={normaliseUnit(newSKU.unit_of_measure)} packs={newPacks} onChange={setNewPacks}
              purchaseUnit={newPurchaseUnit} onPurchaseUnit={setNewPurchaseUnit} unitChoices={unitChoices} />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="opening">Opening stock ({newSKU.unit_of_measure})</Label>
                <Input id="opening" type="number" min="0" step="any" value={newSKU.stock_quantity}
                  onChange={(e) => setNewSKU({ ...newSKU, stock_quantity: Number(e.target.value) })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reorder_level">Reorder at ({newSKU.unit_of_measure})</Label>
                <Input id="reorder_level" type="number" min="0" step="any" value={newSKU.reorder_level}
                  onChange={(e) => setNewSKU({ ...newSKU, reorder_level: Number(e.target.value) })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cost_per_unit">Cost per {newSKU.unit_of_measure} (₦)</Label>
                <Input id="cost_per_unit" type="number" min="0" step="0.01" value={newSKU.cost_per_unit}
                  onChange={(e) => setNewSKU({ ...newSKU, cost_per_unit: Number(e.target.value) })} />
              </div>
            </div>
            <Button onClick={handleAddSKU} className="w-full" disabled={savingItem}>Add item</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Edit Item Dialog ── */}
      {editingSKU && (
        // Keyed by item, so the form is built again for each item and cannot
        // show the one edited before it.
        <Dialog key={editingSKU.id} open={!!editingSKU} onOpenChange={(o) => { if (!o) setEditingSKU(null); }}>
          <DialogContent className="max-h-[90svh] max-w-lg overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Edit item</DialogTitle>
              <DialogDescription>Quantities and cost are in {editingSKU.unit_of_measure}, this item’s stock unit.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="edit_name">Item name</Label>
                <Input id="edit_name" value={editingSKU.name} onChange={(e) => setEditingSKU({ ...editingSKU, name: e.target.value })} />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="edit_category">Category</Label>
                  <Select value={editingSKU.category} onValueChange={(v) => setEditingSKU({ ...editingSKU, category: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {INVENTORY_CATEGORIES.map(cat => <SelectItem key={cat.value} value={cat.value}>{cat.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="edit_uom">Stock unit</Label>
                  <div className="flex gap-2">
                    <Input id="edit_uom" value={editingSKU.unit_of_measure} disabled className="min-w-0" />
                    <Button type="button" variant="outline" className="shrink-0"
                      onClick={() => { setChangeUnitFor(editingSKU); setEditingSKU(null); }}>
                      Change
                    </Button>
                  </div>
                </div>
              </div>
              <PackSizesEditor stockUnit={normaliseUnit(editingSKU.unit_of_measure)} packs={editPacks} onChange={setEditPacks}
                purchaseUnit={editPurchaseUnit} onPurchaseUnit={setEditPurchaseUnit} unitChoices={unitChoices} />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="edit_stock">On hand ({editingSKU.unit_of_measure})</Label>
                  <Input id="edit_stock" type="number" step="any" value={editingSKU.stock_quantity}
                    onChange={(e) => setEditingSKU({ ...editingSKU, stock_quantity: Number(e.target.value) })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="edit_reorder">Reorder at ({editingSKU.unit_of_measure})</Label>
                  <Input id="edit_reorder" type="number" min="0" step="any" value={editingSKU.reorder_level}
                    onChange={(e) => setEditingSKU({ ...editingSKU, reorder_level: Number(e.target.value) })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="edit_cost">Cost per {editingSKU.unit_of_measure} (₦)</Label>
                  <Input id="edit_cost" type="number" min="0" step="0.01" value={editingSKU.cost_per_unit}
                    onChange={(e) => setEditingSKU({ ...editingSKU, cost_per_unit: Number(e.target.value) })} />
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditingSKU(null)}>Cancel</Button>
              <Button onClick={handleUpdateSKU} disabled={savingItem}>Update item</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <ChangeStockUnitDialog
        open={!!changeUnitFor} onOpenChange={(o) => { if (!o) setChangeUnitFor(null); }}
        item={changeUnitFor ? {
          id: changeUnitFor.id, name: changeUnitFor.name, unit: normaliseUnit(changeUnitFor.unit_of_measure),
          onHand: Number(changeUnitFor.stock_quantity), cost: Number(changeUnitFor.cost_per_unit || 0),
          reorder: Number(changeUnitFor.reorder_level || 0),
        } : null}
        unitChoices={unitChoices} onDone={fetchData}
      />

      <UnitListDialog open={showUnits} onOpenChange={setShowUnits} custom={invSettings.custom_units} canEdit={isAdmin}
        onSave={(units) => updateInvSettings.mutateAsync({ custom_units: units }).then(() => { toast({ title: "Units saved" }); })} />

      {/* ── Inventory Setup Dialog ── */}
      <Dialog open={showSetup} onOpenChange={setShowSetup}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Inventory setup</DialogTitle>
            <DialogDescription>Rules that apply to every stock movement, wherever it is recorded.</DialogDescription>
          </DialogHeader>
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label htmlFor="allow-negative" className="text-sm font-medium">Allow negative stock</Label>
                <p className="text-xs text-muted-foreground">
                  On: usage can be recorded even when the system shows too little stock (e.g. a delivery not logged
                  yet). Off: any stock-out that would go below zero is refused.
                </p>
              </div>
              <Switch id="allow-negative" checked={invSettings.allow_negative_stock}
                disabled={updateInvSettings.isPending}
                onCheckedChange={(v) => updateInvSettings.mutate({ allow_negative_stock: v }, {
                  onSuccess: () => toast({ title: v ? "Negative stock allowed" : "Negative stock blocked" }),
                  onError: (e) => toast({ title: "Could not save", description: (e as Error).message, variant: "destructive" }),
                })} />
            </div>
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label htmlFor="notify-negative" className="text-sm font-medium">Notify when stock goes negative</Label>
                <p className="text-xs text-muted-foreground">
                  Admins and managers get a notification the moment an item drops below zero, linking to its stock history.
                </p>
              </div>
              <Switch id="notify-negative" checked={invSettings.notify_on_negative}
                disabled={updateInvSettings.isPending}
                onCheckedChange={(v) => updateInvSettings.mutate({ notify_on_negative: v }, {
                  onError: (e) => toast({ title: "Could not save", description: (e as Error).message, variant: "destructive" }),
                })} />
            </div>
            {negativeSkus.length > 0 && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm">
                <p className="font-medium text-destructive flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4" /> Items currently below zero
                </p>
                <ul className="mt-1.5 space-y-0.5">
                  {negativeSkus.map(s => (
                    <li key={s.id}>
                      <button type="button" className="text-left underline-offset-2 hover:underline"
                        onClick={() => { setShowSetup(false); navigate(`/business/inventory/item/${s.id}`); }}>
                        {s.name} — {s.stock_quantity} {s.unit_of_measure}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
