import { useState, useMemo } from "react";
import { todayLagos } from '@/lib/dates';
import { invoiceDueDate, summariseAgeing } from '@/lib/invoiceAgeing';
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { formatNairaCompact, formatNairaShort } from "@/lib/currency";
import {
  format, startOfMonth, endOfMonth, subMonths,
  differenceInDays, parseISO,
} from "date-fns";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  TrendingUp, TrendingDown, DollarSign, CreditCard, AlertCircle,
  ChevronLeft, ChevronRight, Banknote, BarChart3, BookOpen, FileText,
  ShoppingCart, CalendarDays, ArrowUpRight, ArrowDownRight, Receipt,
  Target, Wallet,
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer,
} from "recharts";
import { usePagination } from "@/hooks/usePagination";
import { useProfitAndLoss, useMoneyReceived, totalCost } from "@/hooks/useProfitAndLoss";
import { useReceivables } from "@/hooks/useReceivables";
import { StatValue } from "@/components/shell/ui";
import { PhoneSummary } from "@/components/shell/phone";
import { useChartMotion } from "@/hooks/useChartMotion";
import { ChartInView } from "@/components/charts/ChartMotion";
import { Skeleton } from "@/components/ui/skeleton";
import { TablePagination } from "@/components/ui/table-pagination";
import { statusLabel } from '@/components/shell/ui';

// ── Types ─────────────────────────────────────────────────────────────────────

interface SaleRow {
  id: string;
  sale_number: string;
  sale_date: string;
  customer_name: string | null;
  total_amount: number;
  status: string;
  sale_type: string | null;
}

interface ExpenseRow {
  id: string;
  date: string;
  amount: number;
  category: string;
  account_type: string | null;
  cost_center: string | null;
  description: string;
  budget_id: string | null;
}

interface BudgetRow {
  id: string;
  title: string;
  total_budget: number;
  type: string;
  start_date: string | null;
  end_date: string | null;
}

interface InvoiceRow {
  id: string;
  invoice_number: string | null;
  quotation_number: string;
  customer_name: string;
  invoice_type: string;
  total_amount: number;
  tax_amount?: number;
  amount_paid: number;
  payment_status: string;
  issue_date: string;
  valid_until?: string | null;
}

interface UnpaidSaleRow {
  id: string;
  sale_number: string;
  customer_name: string | null;
  total_amount: number;
  status: string;
  sale_date: string;
  payments: { amount: number; status: string }[] | null;
}

interface LedgerRow {
  id: string;
  entry_date: string;
  entry_type: string;
  source_type: string;
  source_id: string;
  description: string;
  amount: number;
  cost_center: string | null;
  invoice_type: string | null;
  reference_number: string | null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const agingBucket = (refDate: string) => {
  const days = differenceInDays(new Date(), parseISO(refDate));
  if (days <= 30) return "0–30 days";
  if (days <= 60) return "31–60 days";
  if (days <= 90) return "61–90 days";
  return "90+ days";
};
// Ageing runs from the invoice's due date, the same rule as Invoices and Home
// (src/lib/invoiceAgeing.ts). It used to run from "valid until", which is how
// long a quotation stands, not when payment is due.
const dueDateOf = (inv: any) => invoiceDueDate(inv);
const agingColor: Record<string, string> = {
  "0–30 days":  "bg-green-100 text-green-700 border-green-200",
  "31–60 days": "bg-amber-100 text-amber-700 border-amber-200",
  "61–90 days": "bg-orange-100 text-orange-700 border-orange-200",
  "90+ days":   "bg-red-100   text-red-700   border-red-200",
};

const payMethodColor: Record<string, string> = {
  cash:         "bg-green-100 text-green-700",
  transfer:     "bg-blue-100  text-blue-700",
  card:         "bg-purple-100 text-purple-700",
  pos:          "bg-orange-100 text-orange-700",
};

// ── Ledger entry detail dialog ────────────────────────────────────────────────
// Loads the underlying source record (sale or invoice) for a clicked ledger row
// so users can trace a feed entry back to where it came from.

function LedgerEntryDialog({ entry, onClose }: { entry: LedgerRow | null; onClose: () => void }) {
  const { data: source, isLoading } = useQuery({
    queryKey: ["ledger-source", entry?.id],
    enabled: !!entry,
    queryFn: async () => {
      if (!entry) return null;
      if (entry.source_type === "sale") {
        const { data, error } = await supabase
          .from("sales")
          .select("id, sale_number, sale_date, sale_type, customer_name, total_amount, status, notes, payments(amount, payment_method, payment_date, status)")
          .eq("id", entry.source_id)
          .maybeSingle();
        if (error) throw error;
        return data;
      }
      if (entry.source_type === "invoice") {
        const { data, error } = await supabase
          .from("invoices")
          .select("id, invoice_number, quotation_number, customer_name, invoice_type, total_amount, amount_paid, payment_status, issue_date")
          .eq("id", entry.source_id)
          .maybeSingle();
        if (error) throw error;
        return data;
      }
      return null;
    },
  });

  const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div className="flex justify-between gap-4 py-1.5 text-sm border-b last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium text-right">{value}</span>
    </div>
  );

  return (
    <Dialog open={!!entry} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{entry?.description ?? "Ledger entry"}</DialogTitle>
          <DialogDescription>
            {entry && `${entry.entry_type === "payment_received" ? "Payment" : "Revenue"} · ${format(parseISO(entry.entry_date), "d MMM yyyy")}`}
          </DialogDescription>
        </DialogHeader>

        {/* Ledger entry summary (always available) */}
        <div className="rounded-lg border p-3">
          <Row label="Amount" value={entry ? formatNairaCompact(Number(entry.amount)) : "—"} />
          <Row label="Source" value={statusLabel(entry?.source_type)} />
          <Row label="Reference" value={entry?.reference_number ?? "—"} />
          <Row label="Cost centre" value={entry?.cost_center ?? "—"} />
        </div>

        {/* Linked source record */}
        {isLoading ? (
          <p className="text-sm text-muted-foreground text-center py-4">Loading source…</p>
        ) : source && entry?.source_type === "sale" ? (
          <div className="rounded-lg border p-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Sale record</p>
            <Row label="Sale #" value={(source as any).sale_number} />
            <Row label="Type" value={statusLabel((source as any).sale_type ?? "daily")} />
            <Row label="Customer" value={(source as any).customer_name ?? "—"} />
            <Row label="Date" value={format(parseISO((source as any).sale_date), "d MMM yyyy")} />
            <Row label="Total" value={formatNairaCompact(Number((source as any).total_amount))} />
            <Row label="Status" value={statusLabel((source as any).status)} />
            {(source as any).notes && (
              <p className="text-xs text-muted-foreground mt-2">{(source as any).notes}</p>
            )}
          </div>
        ) : source && entry?.source_type === "invoice" ? (
          <div className="rounded-lg border p-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Invoice record</p>
            <Row label="Invoice #" value={(source as any).invoice_number ?? (source as any).quotation_number} />
            <Row label="Type" value={statusLabel((source as any).invoice_type)} />
            <Row label="Customer" value={(source as any).customer_name ?? "—"} />
            <Row label="Issued" value={format(parseISO((source as any).issue_date), "d MMM yyyy")} />
            <Row label="Billed" value={formatNairaCompact(Number((source as any).total_amount))} />
            <Row label="Paid" value={formatNairaCompact(Number((source as any).amount_paid ?? 0))} />
            <Row label="Status" value={statusLabel((source as any).payment_status)} />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground text-center py-4">
            The original source record for this entry could not be found.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Finance Component ─────────────────────────────────────────────────────────

export default function Finance() {
  const motion = useChartMotion();
  const today = new Date();
  const [periodDate, setPeriodDate] = useState(today);
  const [selectedEntry, setSelectedEntry] = useState<LedgerRow | null>(null);

  const periodStart = format(startOfMonth(periodDate), "yyyy-MM-dd");
  const periodEnd   = format(endOfMonth(periodDate),   "yyyy-MM-dd");
  const periodLabel = format(periodDate, "MMMM yyyy");
  const sixAgo      = format(startOfMonth(subMonths(today, 5)), "yyyy-MM-dd");

  const prevPeriod = () => setPeriodDate(d => subMonths(d, 1));
  const nextPeriod = () => {
    const next = subMonths(periodDate, -1);
    if (next <= today) setPeriodDate(next);
  };

  // ── Queries ──────────────────────────────────────────────────────────────────

  // Sales in period (source of truth for sales revenue)
  const { data: periodSales = [], isLoading: periodSalesLoading } = useQuery<SaleRow[]>({
    queryKey: ["fin-sales", periodStart, periodEnd],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sales")
        .select("id, sale_number, sale_date, customer_name, total_amount, vat_amount, status, sale_type")
        .gte("sale_date", periodStart)
        .lte("sale_date", periodEnd)
        .neq("status", "cancelled")
        .order("sale_date", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  // Expenses in period
  const { data: periodExpenses = [], isLoading: periodExpensesLoading } = useQuery<ExpenseRow[]>({
    queryKey: ["fin-expenses", periodStart, periodEnd],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("expenses")
        .select("id, date, amount, category, account_type, cost_center, description, budget_id")
        .eq("status", "approved")
        .gte("date", periodStart)
        .lte("date", periodEnd)
        .order("date", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  // Invoices issued in period (for invoice revenue)
  const { data: periodInvoices = [], isLoading: periodInvoicesLoading } = useQuery<InvoiceRow[]>({
    queryKey: ["fin-invoices-period", periodStart, periodEnd],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoices")
        .select("id, invoice_number, quotation_number, customer_name, invoice_type, total_amount, tax_amount, amount_paid, payment_status, issue_date")
        .eq("status", "invoice")
        .gte("issue_date", periodStart)
        .lte("issue_date", periodEnd)
        .order("issue_date", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  // All outstanding invoices (unpaid/partial, any date) for receivables tab
  const { data: outstandingInvoices = [], isLoading: outstandingInvoicesLoading } = useQuery<InvoiceRow[]>({
    queryKey: ["fin-outstanding"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoices")
        .select("*")
        .eq("status", "invoice")
        .in("payment_status", ["unpaid", "partial"])
        .order("issue_date", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
  });

  // All active budgets (overlapping with period)
  const { data: allBudgets = [], isLoading: allBudgetsLoading } = useQuery<BudgetRow[]>({
    queryKey: ["fin-budgets"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("budgets")
        .select("id, title, total_budget, type, start_date, end_date")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  // All expenses (to calculate budget utilization across all time)
  const { data: allExpenses = [], isLoading: allExpensesLoading } = useQuery<ExpenseRow[]>({
    queryKey: ["fin-all-expenses"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("expenses")
        .select("id, budget_id, amount, category, date")
        .eq("status", "approved")
        .order("date", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  // THE P&L for the period — the same ledger function the Finance overview and
  // P&L page use, so all three agree to the kobo.
  const gl = useProfitAndLoss(periodStart, periodEnd);
  // The one receivables figure, shared with Invoices and Books Check.
  const receivables = useReceivables();
  // The same function drives the six-month chart, so the chart and the cards agree.
  const gl6 = useProfitAndLoss(sixAgo, format(today, "yyyy-MM-dd"));
  // Every payment received in the period: sale payments, invoice payments and
  // takings paid on the spot. The Payments page lists these same rows.
  const received = useMoneyReceived(periodStart, periodEnd);

  // Unpaid legacy sales (receivable that revenue recognition would otherwise leak)
  const { data: unpaidSales = [], isLoading: unpaidSalesLoading } = useQuery<UnpaidSaleRow[]>({
    queryKey: ["fin-unpaid-sales"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sales")
        .select("id, sale_number, customer_name, total_amount, status, sale_date, payments(amount, status)")
        .in("status", ["pending", "partially_paid"]);
      if (error) throw error;
      return (data ?? []) as UnpaidSaleRow[];
    },
  });

  // Finance ledger for the period (audit feed — period-filtered)
  const { data: periodLedger = [], isLoading: periodLedgerLoading } = useQuery<LedgerRow[]>({
    queryKey: ["fin-ledger", periodStart, periodEnd],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("finance_ledger")
        .select("id, entry_date, entry_type, source_type, source_id, description, amount, cost_center, invoice_type, reference_number")
        .gte("entry_date", periodStart)
        .lte("entry_date", periodEnd)
        .order("entry_date", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });
  const ledgerPagination = usePagination(periodLedger, 25);

  // ── Unpaid legacy sales → receivables (F-4) ───────────────────────────────────
  // Outstanding per sale = billed − completed payments collected to date.
  const salesReceivables = useMemo(() => {
    return unpaidSales
      .map((s) => {
        const paid = (s.payments ?? [])
          .filter((p) => p.status === "completed")
          .reduce((sum, p) => sum + Number(p.amount), 0);
        const outstanding = Number(s.total_amount) - paid;
        return {
          id: s.id,
          reference: s.sale_number,
          customer: s.customer_name,
          total: Number(s.total_amount),
          paid,
          outstanding,
          date: s.sale_date,
        };
      })
      .filter((r) => r.outstanding > 0.005);
  }, [unpaidSales]);

  // ── KPI Derivations ──────────────────────────────────────────────────────────

  const kpi = useMemo(() => {
    // Revenue and its split: the ledger P&L. salesRevenue + invoiceRevenue
    // (+ otherRevenue) = totalRevenue by construction.
    const salesRevenue   = gl.totals.salesDaily + gl.totals.salesEvent;
    const invoiceRevenue = gl.totals.invoiceDaily + gl.totals.invoiceEvent;
    const otherRevenue   = gl.totals.otherRevenue;
    const totalRevenue   = gl.totals.revenue;

    // Cash collected (cash basis): the period's payment records, one list.
    const sum = (rows: { amount: number }[]) => rows.reduce((t, r) => t + Math.round(r.amount * 100), 0) / 100;
    const salesReceipts    = received.rows.filter(r => r.kind !== "invoice_payment");
    const cashFromSales    = sum(salesReceipts);
    const cashFromInvoices = sum(received.rows.filter(r => r.kind === "invoice_payment"));
    const totalCash        = received.total;
    const salesReceiptCount = salesReceipts.length;

    // Costs and profit: the ledger P&L (cost of sales + OpEx, payroll + commission).
    const expenseTotal  = gl.totals.cogs + gl.totals.opex;
    const payrollCost   = gl.totals.payroll + gl.totals.commission;
    const totalExpenses = expenseTotal + payrollCost;
    const netProfit     = gl.totals.netProfit;
    const margin    = totalRevenue > 0 ? (netProfit / totalRevenue) * 100 : 0;

    // Outstanding receivables = unpaid invoices + unpaid legacy sales
    const invoiceOutstanding = outstandingInvoices
      .reduce((s, inv) => s + (Number(inv.total_amount) - Number(inv.amount_paid)), 0);
    const salesOutstanding = salesReceivables.reduce((s, r) => s + r.outstanding, 0);
    const totalOutstanding = invoiceOutstanding + salesOutstanding;
    // Overdue means one thing everywhere: an invoice past its due date with a
    // balance still owed. (Unpaid sales carry no due date, so they are owed
    // but never counted as overdue.)
    const overdueCount = receivables.data?.overdue?.count
      ?? summariseAgeing(outstandingInvoices as any[], todayLagos()).overdueCount;
    const receivableCount = outstandingInvoices.length + salesReceivables.length;

    // Budget utilization — scoped to the SELECTED period and its active budgets only.
    const activeBudgets = allBudgets.filter(b =>
      (!b.start_date || b.start_date <= periodEnd) &&
      (!b.end_date   || b.end_date   >= periodStart)
    );
    const activeBudgetIds = new Set(activeBudgets.map(b => b.id));
    const totalBudgeted = activeBudgets.reduce((s, b) => s + Number(b.total_budget), 0);
    const totalSpent    = periodExpenses
      .filter(e => e.budget_id && activeBudgetIds.has(e.budget_id))
      .reduce((s, e) => s + Number(e.amount), 0);
    const budgetPct     = totalBudgeted > 0 ? Math.min((totalSpent / totalBudgeted) * 100, 100) : 0;

    return {
      salesRevenue, invoiceRevenue, otherRevenue, totalRevenue,
      cashFromSales, cashFromInvoices, totalCash, salesReceiptCount,
      expenseTotal, payrollCost, totalExpenses, netProfit, margin,
      totalOutstanding, overdueCount, receivableCount, salesOutstanding,
      totalBudgeted, totalSpent, budgetPct, activeBudgetCount: activeBudgets.length,
    };
  }, [received.rows, periodExpenses, outstandingInvoices, salesReceivables, allBudgets, periodStart, periodEnd, gl.rows, receivables.data]);

  // ── 6-month Chart Data ───────────────────────────────────────────────────────

  const chartData = useMemo(() => Array.from({ length: 6 }, (_, i) => {
    const d = subMonths(today, 5 - i);
    const key = format(d, "yyyy-MM");
    const row = gl6.rows.find(r => r.month.slice(0, 7) === key);
    return { name: format(d, "MMM"), Revenue: row?.revenue ?? 0, Expenses: row ? totalCost(row) : 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [gl6.rows]);

  // ── Expense breakdown by category ───────────────────────────────────────────

  const expenseByCategory = useMemo(() => {
    const map: Record<string, number> = {};
    periodExpenses.forEach(e => {
      map[e.category] = (map[e.category] ?? 0) + Number(e.amount);
    });
    if (gl.totals.payroll > 0) map["payroll"] = (map["payroll"] ?? 0) + gl.totals.payroll;
    if (gl.totals.commission > 0) map["sales commission"] = (map["sales commission"] ?? 0) + gl.totals.commission;
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [periodExpenses, gl.rows]);
  // Shares are of what is listed, so they always add up to 100%.
  const expenseBreakdownTotal = expenseByCategory.reduce((s, [, amt]) => s + amt, 0);

  // ── Budget utilization per budget ────────────────────────────────────────────

  const budgetUtilization = useMemo(() => {
    return allBudgets.map(b => {
      const spent = allExpenses
        .filter(e => e.budget_id === b.id)
        .reduce((s, e) => s + Number(e.amount), 0);
      const pct   = b.total_budget > 0 ? Math.min((spent / Number(b.total_budget)) * 100, 100) : 0;
      const remaining = Math.max(Number(b.total_budget) - spent, 0);
      return { ...b, spent, pct, remaining };
    }).sort((a, b) => b.pct - a.pct);
  }, [allBudgets, allExpenses]);

  // ── Payment method totals ────────────────────────────────────────────────────

  const paymentsByMethod = useMemo(() => {
    const map: Record<string, number> = {};
    received.rows.forEach(p => {
      const key = (p.method || "other").replace(/_/g, " ");
      map[key] = (map[key] ?? 0) + Number(p.amount);
    });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [received.rows]);

  // ── Aging summary ────────────────────────────────────────────────────────────

  const agingSummary = useMemo(() => {
    const buckets: Record<string, number> = {
      "0–30 days": 0, "31–60 days": 0, "61–90 days": 0, "90+ days": 0,
    };
    outstandingInvoices.forEach(inv => {
      buckets[agingBucket(dueDateOf(inv))] += Number(inv.total_amount) - Number(inv.amount_paid);
    });
    salesReceivables.forEach(r => {
      buckets[agingBucket(r.date)] += r.outstanding;
    });
    return buckets;
  }, [outstandingInvoices, salesReceivables]);

  // Figures stay as placeholders until every source for the period has
  // answered, so nothing shows ₦0.00 and then changes.
  const loading = periodSalesLoading || periodExpensesLoading || periodInvoicesLoading || outstandingInvoicesLoading || allBudgetsLoading || allExpensesLoading || unpaidSalesLoading || periodLedgerLoading
    || gl.isLoading || gl6.isLoading || received.isLoading;

  // ── KPI Card ─────────────────────────────────────────────────────────────────

  const KpiCard = ({
    title, value, sub, icon: Icon, color, trend,
  }: {
    title: string; value: string; sub?: string;
    icon: React.ElementType; color: string; trend?: "up" | "down" | "neutral";
  }) => (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {title}
        </CardTitle>
        <div className={`h-8 w-8 rounded-lg flex items-center justify-center ${color}`}>
          <Icon className="h-4 w-4" />
        </div>
      </CardHeader>
      <CardContent>
        <div className="text-xl font-bold tracking-tight whitespace-nowrap tabular-nums">
          <StatValue loading={loading} value={value} />
        </div>
        {loading ? <Skeleton aria-hidden className="mt-1.5 h-3.5 w-28 max-w-full" /> : sub && (
          <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
            {trend === "up"   && <ArrowUpRight  className="h-3 w-3 text-green-600" />}
            {trend === "down" && <ArrowDownRight className="h-3 w-3 text-red-600" />}
            <span className="min-w-0 [overflow-wrap:anywhere]">{sub}</span>
          </p>
        )}
      </CardContent>
    </Card>
  );

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6 max-md:space-y-4">

      {gl.error && (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          Profit figures could not load: {gl.error.message}. If this mentions fn_profit_and_loss, apply database migrations 20261117100000_finance_single_source and 20261123100000_fix_list_nov23.
        </div>
      )}

      {/* Page header + period picker. On a phone the top bar already names
          the page, so only the period picker stays. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-lg:hidden">
          <h1 className="text-2xl font-bold tracking-tight">Cash &amp; receivables</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Money received, what customers still owe, and the period's activity. The company summary is under Finance › Overview.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border bg-muted/30 p-1">
          <Button variant="ghost" size="icon" className="h-9 w-9 md:h-7 md:w-7" onClick={prevPeriod} aria-label="Previous month">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
          <span className="px-3 text-sm font-medium min-w-32 text-center">{periodLabel}</span>
          <Button
            variant="ghost" size="icon" className="h-9 w-9 md:h-7 md:w-7" onClick={nextPeriod} aria-label="Next month"
            disabled={format(subMonths(periodDate, -1), "yyyy-MM") > format(today, "yyyy-MM")}
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* KPI strip. One line on a phone, which opens to the cards. */}
      <PhoneSummary figures={[
        { label: "Revenue", value: loading ? "…" : formatNairaCompact(kpi.totalRevenue) },
        { label: "Cash", value: loading ? "…" : formatNairaCompact(kpi.totalCash) },
        { label: "Net", value: loading ? "…" : formatNairaCompact(kpi.netProfit), alert: !loading && kpi.netProfit < 0 },
      ]}>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <KpiCard
          title="Gross revenue"
          value={formatNairaCompact(kpi.totalRevenue)}
          sub={`Inv ${formatNairaShort(kpi.invoiceRevenue)} · Sales ${formatNairaShort(kpi.salesRevenue)}`}
          icon={TrendingUp}
          color="bg-green-100 text-green-700"
          trend="up"
        />
        <KpiCard
          title="Cash collected"
          value={formatNairaCompact(kpi.totalCash)}
          sub={`Inv ${formatNairaShort(kpi.cashFromInvoices)} · Sales ${formatNairaShort(kpi.cashFromSales)}`}
          icon={Banknote}
          color="bg-blue-100 text-blue-700"
          trend="up"
        />
        <KpiCard
          title="Total costs"
          value={formatNairaCompact(kpi.totalExpenses)}
          sub={`Expenses ${formatNairaShort(kpi.expenseTotal)} · Payroll ${formatNairaShort(kpi.payrollCost)}`}
          icon={TrendingDown}
          color="bg-red-100 text-red-700"
          trend="down"
        />
        <KpiCard
          title="Net profit"
          value={formatNairaCompact(kpi.netProfit)}
          sub={kpi.totalRevenue > 0 ? `${kpi.margin.toFixed(1)}% margin · incl. payroll` : "No revenue yet"}
          icon={kpi.netProfit >= 0 ? DollarSign : AlertCircle}
          color={kpi.netProfit >= 0 ? "bg-primary/10 text-primary" : "bg-destructive/10 text-destructive"}
        />
        <KpiCard
          title="Receivables"
          value={formatNairaCompact(receivables.data?.total ?? kpi.totalOutstanding)}
          sub={receivables.data && Math.abs(receivables.data.difference) >= 0.01
            ? `Ledger 1100 shows ${formatNairaCompact(receivables.data.ledger)} · see Books Check`
            : `${kpi.receivableCount} open · ${kpi.overdueCount} overdue`}
          icon={CreditCard}
          color={kpi.overdueCount > 0 ? "bg-amber-100 text-amber-700" : "bg-muted text-muted-foreground"}
          trend={kpi.overdueCount > 0 ? "down" : "neutral"}
        />
        <KpiCard
          title="Budget used"
          value={kpi.activeBudgetCount > 0 ? `${kpi.budgetPct.toFixed(0)}%` : "—"}
          sub={kpi.activeBudgetCount > 0
            ? `${formatNairaShort(kpi.totalSpent)} of ${formatNairaShort(kpi.totalBudgeted)} this period`
            : "No active budget this period"}
          icon={Target}
          color={kpi.budgetPct > 90 ? "bg-red-100 text-red-700" : kpi.budgetPct > 70 ? "bg-amber-100 text-amber-700" : "bg-green-100 text-green-700"}
          trend={kpi.budgetPct > 80 ? "down" : "neutral"}
        />
      </div>
      </PhoneSummary>

      {/* Tabs */}
      {/* The tabs stay mounted while a new period loads, so the open tab is kept. */}
      {loading && <Skeleton aria-busy="true" className="h-96 w-full rounded-xl" />}
      <Tabs defaultValue="overview" className={loading ? "hidden" : undefined}>
        <TabsList className="flex-wrap h-auto gap-1">
          <TabsTrigger value="overview">
            <BarChart3 className="h-3.5 w-3.5 mr-1.5" />Overview
          </TabsTrigger>
          <TabsTrigger value="payments">
            <Banknote className="h-3.5 w-3.5 mr-1.5" />Payments
            {received.rows.length > 0 && (
              <Badge className="ml-1.5 text-[10px] px-1.5 py-0 bg-blue-500">{received.rows.length}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="expenses">
            <Receipt className="h-3.5 w-3.5 mr-1.5" />Expenses & budgets
          </TabsTrigger>
          <TabsTrigger value="receivables">
            <FileText className="h-3.5 w-3.5 mr-1.5" />Receivables
            {kpi.receivableCount > 0 && (
              <Badge variant="destructive" className="ml-1.5 text-[10px] px-1.5 py-0">
                {kpi.receivableCount}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="feed">
            <BookOpen className="h-3.5 w-3.5 mr-1.5" />Finance feed
          </TabsTrigger>
        </TabsList>

        {/* ── Overview ── */}
        <TabsContent value="overview" className="space-y-4 mt-4">

          {/* 6-month chart */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Revenue vs expenses — Last 6 months</CardTitle>
              <CardDescription>Monthly revenue (invoices + sales) against total expenses</CardDescription>
            </CardHeader>
            <CardContent>
              <ChartInView height={280}><ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} barGap={4}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.5} />
                  <XAxis dataKey="name" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis tickFormatter={v => formatNairaShort(v)} fontSize={11} tickLine={false} axisLine={false} />
                  <Tooltip formatter={(v: number) => formatNairaCompact(v)} contentStyle={{ borderRadius: "0.75rem", border: "1px solid hsl(var(--border))" }} />
                  <Legend />
                  <Bar dataKey="Revenue"  fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} {...motion()} />
                  <Bar dataKey="Expenses" fill="hsl(0, 72%, 55%)"    radius={[4, 4, 0, 0]} {...motion(1)} />
                </BarChart>
              </ResponsiveContainer></ChartInView>
            </CardContent>
          </Card>

          {/* 3-col summary grid */}
          <div className="grid md:grid-cols-3 gap-4">

            {/* Revenue split */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-green-600" />Revenue split — {periodLabel}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground flex items-center gap-1.5">
                    <ShoppingCart className="h-3.5 w-3.5" />Sales ({periodSales.length})
                  </span>
                  <span className="font-semibold">{formatNairaCompact(kpi.salesRevenue)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground flex items-center gap-1.5">
                    <FileText className="h-3.5 w-3.5" />Invoices ({periodInvoices.length})
                  </span>
                  <span className="font-semibold">{formatNairaCompact(kpi.invoiceRevenue)}</span>
                </div>
                {Math.abs(kpi.otherRevenue) >= 0.005 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Other income (journals)</span>
                    <span className="font-semibold">{formatNairaCompact(kpi.otherRevenue)}</span>
                  </div>
                )}
                <div className="border-t pt-2 flex justify-between font-bold">
                  <span>Total</span>
                  <span className="text-green-700">{formatNairaCompact(kpi.totalRevenue)}</span>
                </div>
              </CardContent>
            </Card>

            {/* Cash split */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Banknote className="h-4 w-4 text-blue-600" />Cash collected — {periodLabel}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground flex items-center gap-1.5">
                    <ShoppingCart className="h-3.5 w-3.5" />From sales ({kpi.salesReceiptCount} payment{kpi.salesReceiptCount === 1 ? "" : "s"})
                  </span>
                  <span className="font-semibold">{formatNairaCompact(kpi.cashFromSales)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground flex items-center gap-1.5">
                    <FileText className="h-3.5 w-3.5" />From invoices
                  </span>
                  <span className="font-semibold">{formatNairaCompact(kpi.cashFromInvoices)}</span>
                </div>
                <div className="border-t pt-2 flex justify-between font-bold">
                  <span>Total</span>
                  <span className="text-blue-700">{formatNairaCompact(kpi.totalCash)}</span>
                </div>
              </CardContent>
            </Card>

            {/* Receivables aging */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 text-amber-600" />Receivables aging
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {Object.entries(agingSummary).map(([bucket, amount]) => (
                  <div key={bucket} className="flex items-center justify-between">
                    <Badge variant="outline" className={`text-xs ${agingColor[bucket]}`}>{bucket}</Badge>
                    <span className={`font-semibold ${amount > 0 ? "" : "text-muted-foreground"}`}>
                      {amount > 0 ? formatNairaCompact(amount) : "—"}
                    </span>
                  </div>
                ))}
                <div className="border-t pt-2 flex justify-between font-bold">
                  <span>Total</span>
                  <span>{formatNairaCompact(kpi.totalOutstanding)}</span>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Expense categories */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Top expense categories — {periodLabel}</CardTitle>
              <CardDescription>
                {periodExpenses.length} approved expense record{periodExpenses.length === 1 ? "" : "s"}, plus payroll and commission, totalling {formatNairaCompact(expenseBreakdownTotal)}
                {Math.abs(expenseBreakdownTotal - kpi.totalExpenses) >= 1 && (
                  <> · the ledger shows {formatNairaCompact(kpi.totalExpenses)} for the period (see Accounting → Books Check for the difference)</>
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {expenseByCategory.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">No expenses recorded this period.</p>
              ) : (
                <div className="space-y-3">
                  {expenseByCategory.map(([cat, amt]) => {
                    const pct = expenseBreakdownTotal > 0 ? (amt / expenseBreakdownTotal) * 100 : 0;
                    return (
                      <div key={cat} className="space-y-1">
                        <div className="flex justify-between text-sm">
                          <span className="capitalize text-muted-foreground">{cat}</span>
                          <span className="font-medium">{formatNairaCompact(amt)} <span className="text-xs text-muted-foreground">({pct.toFixed(0)}%)</span></span>
                        </div>
                        <Progress value={pct} className="h-1.5" />
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Payments ── */}
        <TabsContent value="payments" className="mt-4 space-y-4">

          {/* Payment method summary */}
          {paymentsByMethod.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {paymentsByMethod.map(([method, total]) => (
                <Card key={method}>
                  <CardContent className="pt-4 pb-3">
                    <Badge className={`text-xs mb-2 ${payMethodColor[method] ?? "bg-muted text-muted-foreground"}`}>
                      {statusLabel(method)}
                    </Badge>
                    <p className="text-lg font-bold">{formatNairaCompact(total)}</p>
                    <p className="text-xs text-muted-foreground">
                      {received.rows.filter(p => (p.method || "other").replace(/_/g, " ") === method).length} payments
                    </p>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">All payments — {periodLabel}</CardTitle>
              <CardDescription>
                {received.rows.length} payment{received.rows.length !== 1 ? "s" : ""} · Total: {formatNairaCompact(kpi.totalCash)} ·
                sale payments, invoice payments and takings paid on the spot
              </CardDescription>
            </CardHeader>
            <CardContent>
              {received.error ? (
                <p role="alert" className="text-sm text-destructive text-center py-10">
                  Payments could not load: {received.error.message}. If this mentions fn_money_received, apply database migration 20261123100000_fix_list_nov23.
                </p>
              ) : received.rows.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-10">No payments recorded this period.</p>
              ) : (
                <div className="rounded-lg border overflow-hidden">
                  <Table stack>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Customer</TableHead>
                        <TableHead>Sale / invoice</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Method</TableHead>
                        <TableHead>Reference</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {received.rows.map(p => (
                        <TableRow key={`${p.kind}-${p.id}`}>
                          <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                            {p.received_on ? format(parseISO(p.received_on), "d MMM yyyy") : "—"}
                          </TableCell>
                          <TableCell className="font-medium max-w-24 truncate">{p.customer ?? "—"}</TableCell>
                          <TableCell className="font-mono text-xs">{p.document ?? "—"}</TableCell>
                          <TableCell>
                            <span className="text-xs text-muted-foreground">
                              {p.kind === "invoice_payment" ? "Invoice payment" : p.kind === "takings" ? "Takings" : "Sale payment"}
                            </span>
                          </TableCell>
                          <TableCell>
                            <Badge className={`text-xs ${payMethodColor[p.method] ?? "bg-muted text-muted-foreground"}`}>
                              {statusLabel(p.method)}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">{p.reference ?? "—"}</TableCell>
                          <TableCell className="text-right font-semibold">{formatNairaCompact(p.amount)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Expenses & Budgets ── */}
        <TabsContent value="expenses" className="mt-4 space-y-4">

          {/* Budget utilization */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Target className="h-4 w-4" />Budget utilization
              </CardTitle>
              <CardDescription>
                {allBudgets.length} budget{allBudgets.length !== 1 ? "s" : ""} · lifetime{" "}
                {formatNairaCompact(budgetUtilization.reduce((s, b) => s + b.spent, 0))} spent of{" "}
                {formatNairaCompact(budgetUtilization.reduce((s, b) => s + Number(b.total_budget), 0))} allocated
              </CardDescription>
            </CardHeader>
            <CardContent>
              {budgetUtilization.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">No budgets created yet.</p>
              ) : (
                <div className="space-y-4">
                  {budgetUtilization.map(b => (
                    <div key={b.id} className="space-y-1.5">
                      <div className="flex items-center justify-between text-sm">
                        <div className="flex items-center gap-2">
                          <Wallet className="h-3.5 w-3.5 text-muted-foreground" />
                          <span className="font-medium">{b.title}</span>
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0">{statusLabel(b.type)}</Badge>
                        </div>
                        <span className="text-xs text-muted-foreground">
                          {formatNairaCompact(b.spent)} / {formatNairaCompact(Number(b.total_budget))}
                        </span>
                      </div>
                      <Progress
                        value={b.pct}
                        className={`h-2 ${b.pct > 90 ? "[&>div]:bg-red-500" : b.pct > 70 ? "[&>div]:bg-amber-500" : "[&>div]:bg-green-500"}`}
                      />
                      <div className="flex justify-between text-xs text-muted-foreground">
                        <span>{b.pct.toFixed(0)}% used</span>
                        <span className={b.remaining > 0 ? "text-green-600" : "text-red-600"}>
                          {b.remaining > 0 ? `${formatNairaCompact(b.remaining)} remaining` : "Over budget"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Expense table for period */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Receipt className="h-4 w-4" />Expense records — {periodLabel}
              </CardTitle>
              <CardDescription>
                {periodExpenses.length} expense{periodExpenses.length !== 1 ? "s" : ""} · Total: {formatNairaCompact(kpi.totalExpenses)}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {periodExpenses.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-10">No expenses recorded this period.</p>
              ) : (
                <div className="rounded-lg border overflow-hidden">
                  <Table stack>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Description</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead className="hidden md:table-cell">Account type</TableHead>
                        <TableHead className="hidden lg:table-cell">Cost centre</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {periodExpenses.map(e => (
                        <TableRow key={e.id}>
                          <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                            {format(parseISO(e.date), "d MMM yyyy")}
                          </TableCell>
                          <TableCell className="max-w-40 truncate text-sm">{e.description}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-xs capitalize">{e.category}</Badge>
                          </TableCell>
                          <TableCell className="hidden md:table-cell text-xs text-muted-foreground capitalize">
                            {e.account_type ?? "—"}
                          </TableCell>
                          <TableCell className="hidden lg:table-cell text-xs text-muted-foreground">
                            {e.cost_center ?? "—"}
                          </TableCell>
                          <TableCell className="text-right font-semibold text-red-700">
                            {formatNairaCompact(Number(e.amount))}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Receivables ── */}
        <TabsContent value="receivables" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Accounts receivable</CardTitle>
              <CardDescription>
                {kpi.receivableCount} outstanding item{kpi.receivableCount !== 1 ? "s" : ""} · Total owed: {formatNairaCompact(receivables.data?.total ?? kpi.totalOutstanding)}
                {kpi.salesOutstanding > 0 && ` (incl. ${formatNairaCompact(kpi.salesOutstanding)} from unpaid sales)`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {kpi.receivableCount === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-10">No outstanding receivables. Everything is paid.</p>
              ) : (
                <div className="rounded-lg border overflow-hidden">
                  <Table stack>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Invoice</TableHead>
                        <TableHead>Customer</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead className="hidden md:table-cell">Issued</TableHead>
                        <TableHead>Billed</TableHead>
                        <TableHead>Received</TableHead>
                        <TableHead className="text-right">Outstanding</TableHead>
                        <TableHead>Age</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {outstandingInvoices.map(inv => {
                        const outstanding = Number(inv.total_amount) - Number(inv.amount_paid);
                        const bucket = agingBucket(dueDateOf(inv));
                        return (
                          <TableRow key={inv.id}>
                            <TableCell className="font-mono text-xs font-semibold">
                              {inv.invoice_number ?? inv.quotation_number}
                            </TableCell>
                            <TableCell className="font-medium max-w-28 truncate">{inv.customer_name}</TableCell>
                            <TableCell>
                              <div className="flex items-center gap-1.5 text-xs capitalize">
                                {inv.invoice_type === "event"
                                  ? <CalendarDays className="h-3.5 w-3.5 text-purple-500" />
                                  : <ShoppingCart  className="h-3.5 w-3.5 text-blue-500" />}
                                {inv.invoice_type.replace("_", " ")}
                              </div>
                            </TableCell>
                            <TableCell className="hidden md:table-cell text-xs text-muted-foreground">
                              {format(parseISO(inv.issue_date), "d MMM yyyy")}
                            </TableCell>
                            <TableCell className="text-sm">{formatNairaCompact(Number(inv.total_amount))}</TableCell>
                            <TableCell className="text-sm text-green-700">
                              {Number(inv.amount_paid) > 0 ? formatNairaCompact(Number(inv.amount_paid)) : "—"}
                            </TableCell>
                            <TableCell className="text-right font-semibold">{formatNairaCompact(outstanding)}</TableCell>
                            <TableCell>
                              <Badge variant="outline" className={`text-xs ${agingColor[bucket]}`}>{bucket}</Badge>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                      {/* Unpaid legacy sales (receivables that revenue would otherwise leak) */}
                      {salesReceivables.map(r => {
                        const bucket = agingBucket(r.date);
                        return (
                          <TableRow key={r.id}>
                            <TableCell className="font-mono text-xs font-semibold">{r.reference}</TableCell>
                            <TableCell className="font-medium max-w-28 truncate">{r.customer ?? "—"}</TableCell>
                            <TableCell>
                              <div className="flex items-center gap-1.5 text-xs">
                                <ShoppingCart className="h-3.5 w-3.5 text-muted-foreground" />
                                sale
                              </div>
                            </TableCell>
                            <TableCell className="hidden md:table-cell text-xs text-muted-foreground">
                              {format(parseISO(r.date), "d MMM yyyy")}
                            </TableCell>
                            <TableCell className="text-sm">{formatNairaCompact(r.total)}</TableCell>
                            <TableCell className="text-sm text-green-700">
                              {r.paid > 0 ? formatNairaCompact(r.paid) : "—"}
                            </TableCell>
                            <TableCell className="text-right font-semibold">{formatNairaCompact(r.outstanding)}</TableCell>
                            <TableCell>
                              <Badge variant="outline" className={`text-xs ${agingColor[bucket]}`}>{bucket}</Badge>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Finance Feed ── */}
        <TabsContent value="feed" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Finance ledger — {periodLabel}</CardTitle>
              <CardDescription>
                Append-only audit trail of all recognised revenue and payment receipts for this period
              </CardDescription>
            </CardHeader>
            <CardContent>
              {periodLedger.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-10">
                  No ledger entries for this period. Post an invoice to finance or record a sale payment to begin.
                </p>
              ) : (
                <div className="rounded-lg border overflow-hidden">
                  <Table stack>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Source</TableHead>
                        <TableHead>Description</TableHead>
                        <TableHead className="hidden md:table-cell">Ref</TableHead>
                        <TableHead className="hidden lg:table-cell">Cost centre</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {ledgerPagination.pageData.map(entry => (
                        <TableRow
                          key={entry.id}
                          className="cursor-pointer hover:bg-muted/40"
                          onClick={() => setSelectedEntry(entry)}
                        >
                          <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                            {format(parseISO(entry.entry_date), "d MMM yyyy")}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={`text-xs ${entry.entry_type === "payment_received" ? "bg-blue-100 text-blue-700" : "bg-green-100 text-green-700"}`}>
                              {entry.entry_type === "payment_received" ? "Payment" : "Revenue"}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{statusLabel(entry.source_type)}</TableCell>
                          <TableCell className="max-w-48 truncate text-sm">{entry.description}</TableCell>
                          <TableCell className="hidden md:table-cell font-mono text-xs text-muted-foreground">
                            {entry.reference_number ?? "—"}
                          </TableCell>
                          <TableCell className="hidden lg:table-cell text-xs text-muted-foreground">
                            {entry.cost_center ?? "—"}
                          </TableCell>
                          <TableCell className="text-right font-semibold">
                            {formatNairaCompact(Number(entry.amount))}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  <div className="px-4 pb-2">
                    <TablePagination
                      page={ledgerPagination.page}
                      pageCount={ledgerPagination.pageCount}
                      total={ledgerPagination.total}
                      pageSize={ledgerPagination.pageSize}
                      onPageChange={ledgerPagination.setPage}
                    />
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <LedgerEntryDialog entry={selectedEntry} onClose={() => setSelectedEntry(null)} />
    </div>
  );
}
