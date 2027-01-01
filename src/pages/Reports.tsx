import { useMemo, useState } from "react";
import { useReceivables } from '@/hooks/useReceivables';
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar as CalendarComponent } from "@/components/ui/calendar";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  BarChart3, TrendingUp, TrendingDown, Calendar, DollarSign,
  Banknote, CreditCard, Wallet, Receipt, FileText, ShoppingCart,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { ExportMenu } from "@/components/ExportMenu";
import { StatValue } from "@/components/shell/ui";
import { PhoneSummary } from "@/components/shell/phone";
import type { ExportTableSpec } from "@/lib/exportTable";
import { useProfitAndLoss } from "@/hooks/useProfitAndLoss";
import { formatNairaCompact, formatNairaShort } from "@/lib/currency";
import { periodRange, ymd, formatDate, formatRange, type PeriodKey } from "@/lib/dates";

const RANGE_LABELS: Record<string, string> = {
  "current-week": "This week",
  "current-month": "This month",
  "last-month": "Last month",
  "current-year": "This year",
  custom: "Custom range",
};

const Reports = () => {
  const [timeRange, setTimeRange] = useState("current-month");
  const [customStart, setCustomStart] = useState<Date>();
  const [customEnd, setCustomEnd] = useState<Date>();

  // Periods are Lagos calendar dates. They are never built from a Date and
  // converted with toISOString(), which moved each bound back a day.
  const { start, end } = useMemo(() => {
    if (timeRange === "custom") {
      const month = periodRange("current-month");
      return {
        start: customStart ? ymd(customStart) : month.start,
        end: customEnd ? ymd(customEnd) : month.end,
      };
    }
    return periodRange(timeRange as PeriodKey);
  }, [timeRange, customStart, customEnd]);

  // ── Queries (company-wide finance) ──
  const { data: invoices = [], isLoading: invoicesLoading } = useQuery({
    queryKey: ["rep-invoices", start, end],
    queryFn: async () => {
      const { data, error } = await supabase.from("invoices")
        .select("total_amount, tax_amount, invoice_type, issue_date, status")
        .eq("status", "invoice").gte("issue_date", start).lte("issue_date", end);
      if (error) throw error; return data || [];
    },
  });
  const { data: sales = [], isLoading: salesLoading } = useQuery({
    queryKey: ["rep-sales", start, end],
    queryFn: async () => {
      const { data, error } = await supabase.from("sales")
        .select("total_amount, vat_amount, sale_date, status").neq("status", "cancelled")
        .gte("sale_date", start).lte("sale_date", end);
      if (error) throw error; return data || [];
    },
  });
  const { data: expenses = [], isLoading: expensesLoading } = useQuery({
    queryKey: ["rep-expenses", start, end],
    queryFn: async () => {
      const { data, error } = await supabase.from("expenses")
        .select("amount, category, account_type, date")
        .eq("status", "approved")
        .gte("date", start).lte("date", end);
      if (error) throw error; return data || [];
    },
  });
  const { data: salePayments = [], isLoading: salePaymentsLoading } = useQuery({
    queryKey: ["rep-sale-payments", start, end],
    queryFn: async () => {
      const { data, error } = await supabase.from("payments")
        .select("amount, payment_date, status").eq("status", "completed")
        .gte("payment_date", start).lte("payment_date", end);
      if (error) throw error; return data || [];
    },
  });
  const { data: invoiceReceipts = [], isLoading: invoiceReceiptsLoading } = useQuery({
    queryKey: ["rep-invoice-receipts", start, end],
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("invoice_payments")
        .select("amount, payment_date").gte("payment_date", start).lte("payment_date", end);
      if (error) throw error; return data || [];
    },
  });
  const owed = useReceivables();
  const { data: outstanding = [], isLoading: outstandingLoading } = useQuery({
    queryKey: ["rep-outstanding"],
    queryFn: async () => {
      const { data, error } = await supabase.from("invoices")
        .select("total_amount, amount_paid, payment_status, status")
        .eq("status", "invoice").in("payment_status", ["unpaid", "partial"]);
      if (error) throw error; return data || [];
    },
  });

  // ── Derived ──
  // THE P&L for the range (general ledger) — same figures as every other page.
  const gl = useProfitAndLoss(start, end);

  const r = useMemo(() => {
    // Revenue net of VAT — the tax portion is a FIRS liability, not income
    const invNet = (i: any) => Number(i.total_amount) - Number(i.tax_amount ?? 0);
    const invoiceRevenue = invoices.reduce((s: number, i: any) => s + invNet(i), 0);
    const eventRevenue = invoices.filter((i: any) => i.invoice_type === "event").reduce((s: number, i: any) => s + invNet(i), 0);
    const dailyInvoiceRevenue = invoiceRevenue - eventRevenue;
    const salesRevenue = sales.reduce((s: number, x: any) => s + Number(x.total_amount) - Number(x.vat_amount ?? 0), 0);
    // Profit lines come from the ledger P&L; the split above is the breakdown.
    const t = gl.totals;
    const grossRevenue = t.revenue;
    const cogs = t.cogs;
    const opex = t.opex;
    const otherExp = 0;
    const expenseTotal = t.cogs + t.opex;
    const payrollCost = t.payroll + t.commission;

    const grossProfit = t.grossProfit;
    const totalCosts = expenseTotal + payrollCost;
    const netProfit = t.netProfit;
    const margin = grossRevenue > 0 ? (netProfit / grossRevenue) * 100 : 0;

    const cashCollected =
      salePayments.reduce((s: number, p: any) => s + Number(p.amount), 0) +
      invoiceReceipts.reduce((s: number, p: any) => s + Number(p.amount), 0);

    // The one receivables figure; the invoice sum is only a stand-in until it loads.
    const receivables = owed.data?.total
      ?? outstanding.reduce((s: number, i: any) => s + (Number(i.total_amount) - Number(i.amount_paid)), 0);

    const byCat: Record<string, number> = {};
    expenses.forEach((e: any) => { byCat[e.category] = (byCat[e.category] ?? 0) + Number(e.amount); });
    if (payrollCost > 0) byCat["payroll"] = (byCat["payroll"] ?? 0) + payrollCost;
    const expenseByCategory = Object.entries(byCat).sort((a, b) => b[1] - a[1]);

    return {
      invoiceRevenue, eventRevenue, dailyInvoiceRevenue, salesRevenue, grossRevenue,
      cogs, opex, otherExp, expenseTotal, payrollCost, totalCosts,
      grossProfit, netProfit, margin, cashCollected, receivables, expenseByCategory,
    };
  }, [invoices, sales, expenses, salePayments, invoiceReceipts, outstanding, gl.rows, owed.data]);

  const rangeLabel = RANGE_LABELS[timeRange] ?? "This month";

  // Figures are placeholders until every source has answered, so a card never
  // shows ₦0.00 and then changes.
  const loading = invoicesLoading || salesLoading || expensesLoading
    || salePaymentsLoading || invoiceReceiptsLoading || outstandingLoading || gl.isLoading;

  // One table for PDF, Excel and CSV, for the period on screen.
  type ReportLine = { label: string; amount: number | null; style?: "heading" | "total" };
  const exportSpec = (): ExportTableSpec<ReportLine> => ({
    title: "Finance report",
    subtitle: `${rangeLabel}: ${formatRange(start, end)}`,
    fileName: `finance-report_${start}_to_${end}`,
    columns: [
      { header: "Line", value: (l) => l.label, width: 110 },
      { header: "Amount (NGN)", value: (l) => l.amount, kind: "money", width: 50 },
    ],
    rowStyle: (l) => l.style,
    rows: [
      { label: "Income statement", amount: null, style: "heading" },
      { label: "Invoice revenue", amount: r.invoiceRevenue },
      { label: "  Daily sales invoices", amount: r.dailyInvoiceRevenue },
      { label: "  Event invoices", amount: r.eventRevenue },
      { label: "Legacy sales revenue", amount: r.salesRevenue },
      { label: "Gross revenue", amount: r.grossRevenue, style: "total" },
      { label: "Cost of goods sold", amount: r.cogs },
      { label: "Gross profit", amount: r.grossProfit, style: "total" },
      { label: "Operating expenses", amount: r.opex },
      { label: "Payroll and commission", amount: r.payrollCost },
      { label: "Other expenses", amount: r.otherExp },
      { label: "Total costs", amount: r.totalCosts, style: "total" },
      { label: `Net ${r.netProfit >= 0 ? "profit" : "loss"} (${r.margin.toFixed(1)}% margin)`, amount: r.netProfit, style: "total" },
      { label: "Cash and receivables", amount: null, style: "heading" },
      { label: "Cash collected in period", amount: r.cashCollected },
      { label: "Outstanding receivables now", amount: r.receivables },
      { label: "Expense breakdown", amount: null, style: "heading" },
      ...r.expenseByCategory.map(([cat, amt]): ReportLine => ({ label: cat, amount: amt })),
    ],
  });

  const Kpi = ({ label, value, sub, icon: Icon, accent, valueClass }: any) => (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</CardTitle>
        <div className={`h-8 w-8 rounded-lg flex items-center justify-center ${accent}`}><Icon className="h-4 w-4" /></div>
      </CardHeader>
      <CardContent>
        <div className={`text-xl font-bold whitespace-nowrap tabular-nums ${valueClass ?? ""}`}>
          <StatValue loading={loading} value={value} />
        </div>
        {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
      </CardContent>
    </Card>
  );

  return (
    <div className="space-y-6 max-md:space-y-4">
      {/* On a phone the top bar already names the page, so the heading gives
          its space back and the period and export stay on one line. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-lg:hidden">
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-2">
            <BarChart3 className="h-6 w-6 text-primary" />Finance report
          </h1>
          <p className="text-muted-foreground">Revenue, costs, profit, cash and receivables for the selected period.</p>
        </div>
        <div className="flex gap-2 flex-wrap max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:scrollbar-none max-sm:[&>*]:shrink-0">
          <Select value={timeRange} onValueChange={setTimeRange}>
            <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="current-week">This week</SelectItem>
              <SelectItem value="current-month">This month</SelectItem>
              <SelectItem value="last-month">Last month</SelectItem>
              <SelectItem value="current-year">This year</SelectItem>
              <SelectItem value="custom">Custom range</SelectItem>
            </SelectContent>
          </Select>
          {timeRange === "custom" && (
            <div className="flex gap-2">
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="w-36 justify-start text-left font-normal">
                    <Calendar className="mr-2 h-4 w-4" />{customStart ? formatDate(customStart) : "Start"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <CalendarComponent mode="single" selected={customStart} onSelect={setCustomStart} initialFocus className="p-3 pointer-events-auto" />
                </PopoverContent>
              </Popover>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="w-36 justify-start text-left font-normal">
                    <Calendar className="mr-2 h-4 w-4" />{customEnd ? formatDate(customEnd) : "End"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <CalendarComponent mode="single" selected={customEnd} onSelect={setCustomEnd} initialFocus className="p-3 pointer-events-auto" />
                </PopoverContent>
              </Popover>
            </div>
          )}
          <ExportMenu table={exportSpec} disabled={loading} />
        </div>
      </div>

      {/* KPI grid. One line on a phone, which opens to the cards. */}
      <PhoneSummary figures={[
        { label: "Revenue", value: loading ? "…" : formatNairaCompact(r.grossRevenue) },
        { label: "Net", value: loading ? "…" : `${r.netProfit < 0 ? "−" : ""}${formatNairaCompact(Math.abs(r.netProfit))}`, alert: !loading && r.netProfit < 0 },
        { label: "Cash", value: loading ? "…" : formatNairaCompact(r.cashCollected) },
      ]}>
      <div className="grid gap-4 grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Gross revenue" value={formatNairaCompact(r.grossRevenue)} sub={rangeLabel} icon={DollarSign} accent="bg-green-100 text-green-700" />
        <Kpi label="Net profit" value={`${r.netProfit < 0 ? "−" : ""}${formatNairaCompact(Math.abs(r.netProfit))}`} sub={`${r.margin.toFixed(1)}% margin`} icon={r.netProfit >= 0 ? TrendingUp : TrendingDown} accent={r.netProfit >= 0 ? "bg-primary/10 text-primary" : "bg-destructive/10 text-destructive"} valueClass={r.netProfit >= 0 ? "text-success" : "text-destructive"} />
        <Kpi label="Cash collected" value={formatNairaCompact(r.cashCollected)} sub="Received in period" icon={Banknote} accent="bg-blue-100 text-blue-700" />
        <Kpi label="Receivables" value={formatNairaCompact(r.receivables)} sub="Outstanding now" icon={CreditCard} accent="bg-amber-100 text-amber-700" />
        <Kpi label="Total costs" value={formatNairaCompact(r.totalCosts)} sub={`Exp ${formatNairaShort(r.expenseTotal)} · Pay ${formatNairaShort(r.payrollCost)}`} icon={Receipt} accent="bg-red-100 text-red-700" />
        <Kpi label="Payroll" value={formatNairaCompact(r.payrollCost)} sub={rangeLabel} icon={Wallet} accent="bg-orange-100 text-orange-700" />
      </div>
      </PhoneSummary>

      {loading ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3" aria-busy="true">
          <Skeleton className="h-80 rounded-xl lg:col-span-2" />
          <Skeleton className="h-80 rounded-xl" />
        </div>
      ) : (<>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Income statement summary */}
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Income statement — {rangeLabel}</CardTitle>
            <CardDescription>{formatDate(start)} to {formatDate(end)}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2 text-sm max-w-lg">
              <Line label="Invoice revenue" value={r.invoiceRevenue} />
              <Sub label="Daily sales invoices" value={r.dailyInvoiceRevenue} />
              <Sub label="Event invoices" value={r.eventRevenue} />
              <Line label="Legacy sales revenue" value={r.salesRevenue} />
              <Total label="Gross revenue" value={r.grossRevenue} />
              <Line label="Cost of goods sold" value={-r.cogs} neg />
              <Total label="Gross profit" value={r.grossProfit} />
              <Line label="Operating expenses" value={-r.opex} neg />
              <Line label="Payroll & commission" value={-r.payrollCost} neg />
              {r.otherExp > 0 && <Line label="Other expenses" value={-r.otherExp} neg />}
              <div className="border-t-2 pt-2 flex justify-between font-bold text-base">
                <span>Net {r.netProfit >= 0 ? "Profit" : "Loss"}</span>
                <span className={r.netProfit >= 0 ? "text-success" : "text-destructive"}>
                  {r.netProfit < 0 ? "−" : ""}{formatNairaCompact(Math.abs(r.netProfit))}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Expense breakdown */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Expense breakdown</CardTitle>
            <CardDescription>{rangeLabel} · {formatNairaCompact(r.totalCosts)}</CardDescription>
          </CardHeader>
          <CardContent>
            {r.expenseByCategory.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">No costs in this period.</p>
            ) : (
              <div className="space-y-3">
                {r.expenseByCategory.slice(0, 8).map(([cat, amt]) => {
                  const pct = r.totalCosts > 0 ? (amt / r.totalCosts) * 100 : 0;
                  return (
                    <div key={cat} className="space-y-1">
                      <div className="flex justify-between text-sm">
                        <span className="capitalize text-muted-foreground truncate">{cat}</span>
                        <span className="font-medium shrink-0 ml-2">{formatNairaShort(amt)}</span>
                      </div>
                      <Progress value={pct} className="h-1.5" />
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Revenue split + cash */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm flex items-center gap-2"><TrendingUp className="h-4 w-4 text-green-600" />Revenue split</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1.5"><FileText className="h-3.5 w-3.5" />Invoices</span><span className="font-semibold">{formatNairaCompact(r.invoiceRevenue)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1.5"><ShoppingCart className="h-3.5 w-3.5" />Legacy sales</span><span className="font-semibold">{formatNairaCompact(r.salesRevenue)}</span></div>
            <div className="border-t pt-2 flex justify-between font-bold"><span>Total</span><span className="text-green-700">{formatNairaCompact(r.grossRevenue)}</span></div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm flex items-center gap-2"><Banknote className="h-4 w-4 text-blue-600" />Cash position</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">Cash collected ({rangeLabel})</span><span className="font-semibold">{formatNairaCompact(r.cashCollected)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Outstanding receivables</span><span className="font-semibold text-amber-600">{formatNairaCompact(r.receivables)}</span></div>
          </CardContent>
        </Card>
      </div>
      </>)}
    </div>
  );
};

// Small statement-line helpers
const Line = ({ label, value, neg }: { label: string; value: number; neg?: boolean }) => (
  <div className="flex justify-between">
    <span className="text-muted-foreground">{label}</span>
    <span className={neg ? "text-destructive" : ""}>{value < 0 ? "−" : ""}{formatNairaCompact(Math.abs(value))}</span>
  </div>
);
const Sub = ({ label, value }: { label: string; value: number }) => (
  <div className="flex justify-between text-xs pl-3">
    <span className="text-muted-foreground">{label}</span>
    <span className="text-muted-foreground">{formatNairaCompact(value)}</span>
  </div>
);
const Total = ({ label, value }: { label: string; value: number }) => (
  <div className="border-t pt-2 flex justify-between font-semibold">
    <span>{label}</span>
    <span className={value >= 0 ? "text-success" : "text-destructive"}>{value < 0 ? "−" : ""}{formatNairaCompact(Math.abs(value))}</span>
  </div>
);

export default Reports;
