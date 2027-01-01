import React, { useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Progress } from '@/components/ui/progress';
import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  TrendingUp, TrendingDown, DollarSign, BarChart3,
  FileSpreadsheet, BookOpen, ShoppingCart, Users,
  Search, Download, ChevronRight, FileText, Activity,
  X, Receipt,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useProfitAndLoss } from '@/hooks/useProfitAndLoss';
import { fetchAll } from '@/lib/fetchAll';
import { formatNairaCompact, formatNairaShort } from '@/lib/currency';
import { format } from 'date-fns';
import {
  XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer, Area, AreaChart, ComposedChart,
  Bar, Line, PieChart, Pie, Cell, ReferenceLine,
} from 'recharts';
// Heavy export libs (xlsx, file-saver, jspdf) are dynamically imported inside
// the export handlers so they don't bloat the page chunk.
import MonthlyExpenseLedger from '@/components/profitloss/MonthlyExpenseLedger';
import WeeklySalesEntry from '@/components/profitloss/WeeklySalesEntry';
import { MONTHS } from '@/lib/expenseConstants';
import { Money } from "@/components/shell/ui";
import { PhoneSummary } from '@/components/shell/phone';
import { useChartMotion } from '@/hooks/useChartMotion';
import { ChartInView } from '@/components/charts/ChartMotion';

interface MonthlyPL {
  month: string;
  monthIndex: number;
  dailySales: number;
  eventSales: number;
  dailyInvoiceRevenue: number;
  eventInvoiceRevenue: number;
  invoiceRevenue: number;
  /** Income not from a sale or an invoice (manual journals). Usually nil. */
  otherRevenue: number;
  dailyRevenue: number;
  eventRevenue: number;
  totalSales: number;
  dailyCOGS: number;
  eventCOGS: number;
  /** Cost of sales in the ledger not tagged to a cost centre (GRNs, adjustments). */
  otherCOGS: number;
  totalCOGS: number;
  dailyGrossProfit: number;
  eventGrossProfit: number;
  totalGrossProfit: number;
  dailyOpEX: number;
  eventOpEX: number;
  /** Payroll (salaries + employer pension), from the ledger. */
  payrollOpEX: number;
  /** Staff sales commission and commissions paid, from the ledger. */
  commission: number;
  /** Operating expenses, from the ledger (rent, utilities, 5400, 5900 …). */
  ledgerOpEX: number;
  /** ledgerOpEX + payroll + commission. */
  totalOpEX: number;
  dailyNetProfit: number;
  eventNetProfit: number;
  totalNetProfit: number;
  profitMargin: number;
}

// One per cost type: COGS, OpEX, payroll, commission.
const PIE_COLORS = ['#ef4444', '#f97316', '#8b5cf6', '#0ea5e9'];

const CustomTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-background border border-border rounded-xl shadow-lg p-3 text-xs min-w-[180px]">
      <p className="font-semibold text-sm mb-2">{label}</p>
      {payload.map((p: any, i: number) => (
        <div key={i} className="flex items-center gap-2 py-0.5">
          <span style={{ color: p.color }}>●</span>
          <span className="text-muted-foreground">{p.name}:</span>
          <span className="font-medium ml-auto pl-3">
            {p.name === 'Margin %'
              ? `${Number(p.value).toFixed(1)}%`
              : formatNairaCompact(Number(p.value))}
          </span>
        </div>
      ))}
    </div>
  );
};

const PLSkeleton = () => (
  <div className="space-y-6">
    <div className="flex justify-between">
      <Skeleton className="h-10 w-52" />
      <Skeleton className="h-10 w-44" />
    </div>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-28 rounded-xl" />)}
    </div>
    <Skeleton className="h-36 rounded-xl" />
    <Skeleton className="h-96 rounded-xl" />
  </div>
);

const ValueCell = ({ value }: { value: number }) => (
  <span className={
    value < 0 ? 'text-destructive font-semibold' :
    value > 0 ? 'text-emerald-600 dark:text-emerald-400 font-semibold' :
    'text-muted-foreground'
  }>
    {value < 0 ? `-${formatNairaCompact(Math.abs(value))}` : formatNairaCompact(value)}
  </span>
);

// ─── Main Component ──────────────────────────────────────────────────────────
const ProfitLoss = () => {
  const motion = useChartMotion();
  const currentYear = new Date().getFullYear();
  const [selectedYear, setSelectedYear] = useState(currentYear.toString());
  const [plFilter, setPlFilter] = useState<'all' | 'daily' | 'event'>('all');
  const [tableSearch, setTableSearch] = useState('');
  const [detailMonthIdx, setDetailMonthIdx] = useState<number | null>(null);

  const yearStart = `${selectedYear}-01-01`;
  const yearEnd = `${selectedYear}-12-31`;

  // ── Queries ────────────────────────────────────────────────────────────────
  const { data: sales = [], isLoading: salesLoading, refetch: refetchSales } = useQuery<any[]>({
    queryKey: ['pl-sales', selectedYear],
    queryFn: async () => {
      // `as any`: the generated types predate sales.payment_method.
      const { data, error } = await (supabase as any)
        .from('sales')
        .select('id, sale_date, sale_number, total_amount, vat_amount, sale_type, status, customer_name, notes, payment_method')
        .is('cancelled_at', null)
        .gte('sale_date', yearStart)
        .lte('sale_date', yearEnd)
        .order('sale_date');
      if (error) throw error;
      return data || [];
    },
  });

  const { data: expenses = [], isLoading: expensesLoading } = useQuery({
    queryKey: ['pl-expenses', selectedYear],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('expenses')
        .select('id, date, amount, category, account_type, cost_center, description, payment_method, bank_account')
        .eq('status', 'approved')
        .gte('date', yearStart)
        .lte('date', yearEnd)
        .order('date');
      if (error) throw error;
      return data || [];
    },
  });

  // Only for the "N paid" count; the money comes from the ledger.
  const { data: payrollRecords = [], isLoading: payrollLoading } = useQuery({
    queryKey: ['pl-payroll', selectedYear],
    queryFn: () => fetchAll<any>((from, to) => supabase
      .from('payroll_records')
      .select('id')
      .eq('status', 'paid')
      .gte('period_start', yearStart)
      .lte('period_start', yearEnd)
      .order('id')
      .range(from, to)),
  });

  // THE P&L: one database function over the general ledger. Finance overview,
  // /business/finance and Reports call the same function, so they agree to the
  // kobo. Revenue, its Daily / Event / Invoice split and every company cost
  // come from it. The expenses query above only splits costs by cost centre
  // for the Daily / Event segment views.
  const gl = useProfitAndLoss(yearStart, yearEnd);

  const isLoading = salesLoading || expensesLoading || payrollLoading || gl.isLoading;

  // ── Monthly P&L Computation ────────────────────────────────────────────────
  const monthlyData: MonthlyPL[] = useMemo(() => {
    return MONTHS.map((month, index) => {
      const monthExpenses = expenses.filter(e => new Date(e.date).getMonth() === index);

      // Revenue and its split come from THE P&L function, the same rows that
      // make the total. Nothing here is summed from the sales or invoices
      // tables, so Daily + Event + Invoice (+ Other) = Total on every row.
      const g = gl.forMonth(index);
      const dailySales = g?.salesDaily ?? 0;
      const eventSales = g?.salesEvent ?? 0;
      const dailyInvoiceRevenue = g?.invoiceDaily ?? 0;
      const eventInvoiceRevenue = g?.invoiceEvent ?? 0;
      const otherRevenue = g?.otherRevenue ?? 0;
      const invoiceRevenue = dailyInvoiceRevenue + eventInvoiceRevenue;
      const dailyRevenue = dailySales + dailyInvoiceRevenue;
      const eventRevenue = eventSales + eventInvoiceRevenue;

      // Segment costs (by cost centre) from expenses — Daily / Event views only.
      const dailyCOGS = monthExpenses
        .filter(e => (e.account_type || 'COGS') === 'COGS' && (e.cost_center || 'Daily Orders') !== 'Event Account')
        .reduce((sum, e) => sum + Number(e.amount), 0);
      const eventCOGS = monthExpenses
        .filter(e => (e.account_type || 'COGS') === 'COGS' && e.cost_center === 'Event Account')
        .reduce((sum, e) => sum + Number(e.amount), 0);
      const dailyOpEX = monthExpenses
        .filter(e => e.account_type === 'OpEX' && (e.cost_center || 'Daily Orders') !== 'Event Account')
        .reduce((sum, e) => sum + Number(e.amount), 0);
      const eventOpEX = monthExpenses
        .filter(e => e.account_type === 'OpEX' && e.cost_center === 'Event Account')
        .reduce((sum, e) => sum + Number(e.amount), 0);

      const dailyGrossProfit = dailyRevenue - dailyCOGS;
      const eventGrossProfit = eventRevenue - eventCOGS;
      const dailyNetProfit = dailyGrossProfit - dailyOpEX;
      const eventNetProfit = eventGrossProfit - eventOpEX;

      // Company figures: the ledger P&L, nothing recomputed here.
      const totalSales = g?.revenue ?? 0;
      const totalCOGS = g?.cogs ?? 0;
      const otherCOGS = totalCOGS - dailyCOGS - eventCOGS;
      const totalGrossProfit = g?.grossProfit ?? 0;
      const ledgerOpEX = g?.opex ?? 0;
      const payrollOpEX = g?.payroll ?? 0;
      const commission = g?.commission ?? 0;
      const totalOpEX = ledgerOpEX + payrollOpEX + commission;
      const totalNetProfit = g?.netProfit ?? 0;
      const profitMargin = totalSales > 0 ? (totalNetProfit / totalSales) * 100 : 0;

      return {
        month, monthIndex: index,
        dailySales, eventSales, dailyInvoiceRevenue, eventInvoiceRevenue,
        invoiceRevenue, otherRevenue, dailyRevenue, eventRevenue, totalSales,
        dailyCOGS, eventCOGS, otherCOGS, totalCOGS,
        dailyGrossProfit, eventGrossProfit, totalGrossProfit,
        dailyOpEX, eventOpEX, payrollOpEX, commission, ledgerOpEX, totalOpEX,
        dailyNetProfit, eventNetProfit, totalNetProfit,
        profitMargin,
      };
    });
  }, [expenses, gl.rows]);

  const totals = useMemo(() => monthlyData.reduce((acc, m) => ({
    dailySales: acc.dailySales + m.dailySales,
    eventSales: acc.eventSales + m.eventSales,
    dailyInvoiceRevenue: acc.dailyInvoiceRevenue + m.dailyInvoiceRevenue,
    eventInvoiceRevenue: acc.eventInvoiceRevenue + m.eventInvoiceRevenue,
    invoiceRevenue: acc.invoiceRevenue + m.invoiceRevenue,
    otherRevenue: acc.otherRevenue + m.otherRevenue,
    dailyRevenue: acc.dailyRevenue + m.dailyRevenue,
    eventRevenue: acc.eventRevenue + m.eventRevenue,
    totalSales: acc.totalSales + m.totalSales,
    dailyCOGS: acc.dailyCOGS + m.dailyCOGS,
    eventCOGS: acc.eventCOGS + m.eventCOGS,
    otherCOGS: acc.otherCOGS + m.otherCOGS,
    totalCOGS: acc.totalCOGS + m.totalCOGS,
    dailyGrossProfit: acc.dailyGrossProfit + m.dailyGrossProfit,
    eventGrossProfit: acc.eventGrossProfit + m.eventGrossProfit,
    totalGrossProfit: acc.totalGrossProfit + m.totalGrossProfit,
    dailyOpEX: acc.dailyOpEX + m.dailyOpEX,
    eventOpEX: acc.eventOpEX + m.eventOpEX,
    payrollOpEX: acc.payrollOpEX + m.payrollOpEX,
    commission: acc.commission + m.commission,
    ledgerOpEX: acc.ledgerOpEX + m.ledgerOpEX,
    totalOpEX: acc.totalOpEX + m.totalOpEX,
    dailyNetProfit: acc.dailyNetProfit + m.dailyNetProfit,
    eventNetProfit: acc.eventNetProfit + m.eventNetProfit,
    totalNetProfit: acc.totalNetProfit + m.totalNetProfit,
  }), {
    dailySales: 0, eventSales: 0, dailyInvoiceRevenue: 0, eventInvoiceRevenue: 0,
    invoiceRevenue: 0, otherRevenue: 0, dailyRevenue: 0, eventRevenue: 0, totalSales: 0,
    dailyCOGS: 0, eventCOGS: 0, otherCOGS: 0, totalCOGS: 0,
    dailyGrossProfit: 0, eventGrossProfit: 0, totalGrossProfit: 0,
    dailyOpEX: 0, eventOpEX: 0, payrollOpEX: 0, commission: 0, ledgerOpEX: 0, totalOpEX: 0,
    dailyNetProfit: 0, eventNetProfit: 0, totalNetProfit: 0,
  }), [monthlyData]);

  // Shown only when something other than a sale or an invoice posted income.
  const showOther = Math.abs(totals.otherRevenue) >= 0.005;

  const totalProfitMargin = totals.totalSales > 0
    ? (totals.totalNetProfit / totals.totalSales) * 100
    : 0;

  // ── Derived values ─────────────────────────────────────────────────────────
  const filteredMonths = monthlyData.filter(m =>
    m.month.toLowerCase().includes(tableSearch.toLowerCase())
  );

  const detailMonth = detailMonthIdx !== null ? monthlyData[detailMonthIdx] : null;
  const detailSales = detailMonthIdx !== null
    ? sales.filter(s => new Date(s.sale_date).getMonth() === detailMonthIdx)
    : [];
  const detailExpenses = detailMonthIdx !== null
    ? expenses.filter(e => new Date(e.date).getMonth() === detailMonthIdx)
    : [];

  // Revenue includes each segment's matching invoice revenue (not just the
  // `sales` table) so it reconciles with the COGS/OpEx and Net Profit below —
  // previously "Daily"/"Event" dropped invoice revenue entirely, understating
  // those segments relative to "All P&L". Payroll isn't cost-centre-attributable,
  // so it's included in OpEx/Net Profit only for "All P&L", not per segment —
  // kept consistent between the OpEx tile and the Net Profit tile below.
  const activeRevenue = plFilter === 'daily' ? totals.dailyRevenue
    : plFilter === 'event' ? totals.eventRevenue : totals.totalSales;
  const activeCOGS = plFilter === 'daily' ? totals.dailyCOGS
    : plFilter === 'event' ? totals.eventCOGS : totals.totalCOGS;
  const activeGP = plFilter === 'daily' ? totals.dailyGrossProfit
    : plFilter === 'event' ? totals.eventGrossProfit : totals.totalGrossProfit;
  const activeOpEX = plFilter === 'daily' ? totals.dailyOpEX
    : plFilter === 'event' ? totals.eventOpEX : totals.totalOpEX;
  const activeNP = plFilter === 'daily' ? totals.dailyNetProfit
    : plFilter === 'event' ? totals.eventNetProfit : totals.totalNetProfit;

  // ── Chart data ─────────────────────────────────────────────────────────────
  const chartData = monthlyData.map(m => ({
    name: m.month.substring(0, 3),
    'Revenue': m.totalSales,
    'COGS': m.totalCOGS,
    'OpEX': m.totalOpEX,
    'Gross Profit': m.totalGrossProfit,
    'Net Profit': m.totalNetProfit,
    'Margin %': m.totalSales > 0 ? parseFloat(m.profitMargin.toFixed(1)) : null,
  }));

  const costPieData = [
    { name: 'COGS', value: totals.totalCOGS },
    { name: 'OpEX', value: totals.ledgerOpEX },
    { name: 'Payroll', value: totals.payrollOpEX },
    { name: 'Commission', value: totals.commission },
  ].filter(d => d.value > 0);

  // ── Exports ────────────────────────────────────────────────────────────────
  const exportToExcel = async () => {
    const [XLSX, { saveFile }] = await Promise.all([import('@/lib/exportLibs').then((m) => m.loadXlsx()), import('@/lib/saveFile')]);
    const headers = [
      'MONTH', 'DAILY SALES', 'EVENT SALES', 'INVOICE REVENUE', 'OTHER REVENUE', 'TOTAL SALES',
      'DAILY COGS', 'EVENT COGS', 'TOTAL COGS',
      'GROSS PROFIT', 'OPEX', 'PAYROLL', 'COMMISSION', 'OPEX + PAYROLL + COMMISSION',
      'NET PROFIT/LOSS', 'MARGIN',
    ];
    const rows = monthlyData.map(m => [
      m.month, m.dailySales, m.eventSales, m.invoiceRevenue, m.otherRevenue, m.totalSales,
      m.dailyCOGS, m.eventCOGS, m.totalCOGS,
      m.totalGrossProfit, m.ledgerOpEX, m.payrollOpEX, m.commission, m.totalOpEX,
      m.totalNetProfit, m.profitMargin > 0 ? `${m.profitMargin.toFixed(1)}%` : '',
    ]);
    rows.push([
      'TOTAL', totals.dailySales, totals.eventSales, totals.invoiceRevenue, totals.otherRevenue, totals.totalSales,
      totals.dailyCOGS, totals.eventCOGS, totals.totalCOGS,
      totals.totalGrossProfit, totals.ledgerOpEX, totals.payrollOpEX, totals.commission, totals.totalOpEX,
      totals.totalNetProfit, `${totalProfitMargin.toFixed(1)}%`,
    ]);
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'P&L Dashboard');
    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    saveFile(new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `PL_Dashboard_${selectedYear}.xlsx`);
  };

  const exportToCSV = async () => {
    const { saveFile } = await import('@/lib/saveFile');
    const headers = ['Month', 'Revenue', 'COGS', 'Gross Profit', 'OpEX', 'Payroll', 'Commission', 'Net Profit', 'Margin'];
    const rows = monthlyData.map(m => [
      m.month, m.totalSales, m.totalCOGS, m.totalGrossProfit,
      m.ledgerOpEX, m.payrollOpEX, m.commission, m.totalNetProfit,
      `${m.profitMargin.toFixed(1)}%`,
    ]);
    rows.push([
      'TOTAL', totals.totalSales, totals.totalCOGS, totals.totalGrossProfit,
      totals.ledgerOpEX, totals.payrollOpEX, totals.commission, totals.totalNetProfit,
      `${totalProfitMargin.toFixed(1)}%`,
    ]);
    const csv = [headers, ...rows].map(r => r.join(',')).join('\n');
    saveFile(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `PL_Dashboard_${selectedYear}.csv`);
  };

  const exportToPDF = async () => {
    const [{ jsPDF }, { savePdf }] = await Promise.all([import('@/lib/exportLibs').then((m) => m.loadJsPdf()), import('@/lib/saveFile')]);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const W = doc.internal.pageSize.getWidth();
    const margin = 14;
    const contentW = W - margin * 2;
    let y = 0;

    // Header bar
    doc.setFillColor(79, 70, 229);
    doc.rect(0, 0, W, 22, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text('PROFIT & LOSS STATEMENT', margin, 14);
    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.text(
      `${selectedYear}  |  ${format(new Date(), 'd MMM yyyy')}`,
      W - margin, 14, { align: 'right' },
    );

    y = 30;

    // Summary boxes
    const boxW = (contentW - 12) / 4;
    const boxes = [
      { label: 'TOTAL REVENUE', val: formatNairaCompact(totals.totalSales), r: 59, g: 130, b: 246 },
      { label: 'TOTAL COGS', val: formatNairaCompact(totals.totalCOGS), r: 239, g: 68, b: 68 },
      {
        label: 'GROSS PROFIT',
        val: (totals.totalGrossProfit < 0 ? '-' : '') + formatNairaCompact(Math.abs(totals.totalGrossProfit)),
        r: totals.totalGrossProfit >= 0 ? 22 : 239,
        g: totals.totalGrossProfit >= 0 ? 163 : 68,
        b: totals.totalGrossProfit >= 0 ? 74 : 68,
      },
      {
        label: 'NET PROFIT',
        val: (totals.totalNetProfit < 0 ? '-' : '') + formatNairaCompact(Math.abs(totals.totalNetProfit)),
        r: totals.totalNetProfit >= 0 ? 22 : 239,
        g: totals.totalNetProfit >= 0 ? 163 : 68,
        b: totals.totalNetProfit >= 0 ? 74 : 68,
      },
    ];

    boxes.forEach((box, i) => {
      const bx = margin + i * (boxW + 4);
      doc.setFillColor(box.r, box.g, box.b);
      doc.rect(bx, y, boxW, 16, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.text(box.val, bx + boxW / 2, y + 8, { align: 'center' });
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.text(box.label, bx + boxW / 2, y + 14, { align: 'center' });
    });

    y += 22;

    // Meta row
    doc.setFillColor(245, 245, 250);
    doc.rect(margin, y, contentW, 8, 'F');
    doc.setTextColor(79, 70, 229);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(`Net Margin: ${totalProfitMargin.toFixed(1)}%`, margin + 4, y + 5.5);
    doc.setTextColor(80, 80, 80);
    doc.setFont('helvetica', 'normal');
    const filterLabel = plFilter === 'all' ? 'All P&L' : plFilter === 'daily' ? 'Daily sales only' : 'Event sales only';
    doc.text(`Filter: ${filterLabel}`, W - margin, y + 5.5, { align: 'right' });

    y += 14;

    // Table columns
    const colDefs = [
      { label: 'MONTH', w: 22 },
      { label: 'REVENUE', w: 37 },
      { label: 'COGS', w: 32 },
      { label: 'GROSS P', w: 34 },
      { label: 'EXP OPEX', w: 34 },
      { label: 'PAYROLL', w: 30 },
      { label: 'NET P/L', w: 36 },
      { label: 'MARGIN', w: 22 },
    ];
    let cx = margin;
    const cols = colDefs.map(c => { const x = cx; cx += c.w; return { ...c, x }; });

    // Table header
    doc.setFillColor(240, 240, 250);
    doc.rect(margin, y, contentW, 8, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(60, 60, 60);
    cols.forEach((c, i) => {
      if (i === 0) doc.text(c.label, c.x + 2, y + 5.5);
      else doc.text(c.label, c.x + c.w, y + 5.5, { align: 'right' });
    });

    y += 8;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);

    monthlyData.forEach((m, i) => {
      const hasData = m.totalSales > 0 || m.totalCOGS > 0 || m.totalOpEX > 0;
      if (i % 2 === 0) {
        doc.setFillColor(250, 250, 252);
        doc.rect(margin, y, contentW, 7, 'F');
      }
      const baseGray = hasData ? 30 : 160;
      doc.setTextColor(baseGray, baseGray, baseGray);
      doc.text(m.month.substring(0, 3), cols[0].x + 2, y + 5);
      doc.text(formatNairaCompact(m.totalSales), cols[1].x + cols[1].w, y + 5, { align: 'right' });
      doc.text(formatNairaCompact(m.totalCOGS), cols[2].x + cols[2].w, y + 5, { align: 'right' });

      doc.setTextColor(m.totalGrossProfit >= 0 ? 22 : 220, m.totalGrossProfit >= 0 ? 163 : 38, m.totalGrossProfit >= 0 ? 74 : 38);
      doc.text(
        (m.totalGrossProfit < 0 ? '-' : '') + formatNairaCompact(Math.abs(m.totalGrossProfit)),
        cols[3].x + cols[3].w, y + 5, { align: 'right' },
      );

      doc.setTextColor(30, 30, 30);
      doc.text(formatNairaCompact(m.ledgerOpEX), cols[4].x + cols[4].w, y + 5, { align: 'right' });
      doc.text(formatNairaCompact(m.payrollOpEX + m.commission), cols[5].x + cols[5].w, y + 5, { align: 'right' });

      doc.setTextColor(m.totalNetProfit >= 0 ? 22 : 220, m.totalNetProfit >= 0 ? 163 : 38, m.totalNetProfit >= 0 ? 74 : 38);
      doc.text(
        (m.totalNetProfit < 0 ? '-' : '') + formatNairaCompact(Math.abs(m.totalNetProfit)),
        cols[6].x + cols[6].w, y + 5, { align: 'right' },
      );

      doc.setTextColor(30, 30, 30);
      doc.text(
        m.totalSales > 0 ? `${m.profitMargin.toFixed(1)}%` : '—',
        cols[7].x + cols[7].w, y + 5, { align: 'right' },
      );
      y += 7;
    });

    // Totals row
    doc.setFillColor(230, 228, 252);
    doc.rect(margin, y, contentW, 8, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(30, 30, 30);
    doc.text('TOTAL', cols[0].x + 2, y + 5.5);
    doc.text(formatNairaCompact(totals.totalSales), cols[1].x + cols[1].w, y + 5.5, { align: 'right' });
    doc.text(formatNairaCompact(totals.totalCOGS), cols[2].x + cols[2].w, y + 5.5, { align: 'right' });

    doc.setTextColor(totals.totalGrossProfit >= 0 ? 22 : 220, totals.totalGrossProfit >= 0 ? 163 : 38, totals.totalGrossProfit >= 0 ? 74 : 38);
    doc.text(
      (totals.totalGrossProfit < 0 ? '-' : '') + formatNairaCompact(Math.abs(totals.totalGrossProfit)),
      cols[3].x + cols[3].w, y + 5.5, { align: 'right' },
    );

    doc.setTextColor(30, 30, 30);
    doc.text(formatNairaCompact(totals.ledgerOpEX), cols[4].x + cols[4].w, y + 5.5, { align: 'right' });
    doc.text(formatNairaCompact(totals.payrollOpEX + totals.commission), cols[5].x + cols[5].w, y + 5.5, { align: 'right' });

    doc.setTextColor(totals.totalNetProfit >= 0 ? 22 : 220, totals.totalNetProfit >= 0 ? 163 : 38, totals.totalNetProfit >= 0 ? 74 : 38);
    doc.text(
      (totals.totalNetProfit < 0 ? '-' : '') + formatNairaCompact(Math.abs(totals.totalNetProfit)),
      cols[6].x + cols[6].w, y + 5.5, { align: 'right' },
    );

    doc.setTextColor(30, 30, 30);
    doc.text(`${totalProfitMargin.toFixed(1)}%`, cols[7].x + cols[7].w, y + 5.5, { align: 'right' });

    savePdf(doc, `ProfitLoss_${selectedYear}.pdf`);
  };

  if (isLoading) return <PLSkeleton />;

  return (
    <div className="space-y-6 max-md:space-y-4">

      {gl.error && (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          Profit figures could not load: {gl.error.message}. If this mentions fn_profit_and_loss, apply database migrations 20261117100000_finance_single_source and 20261123100000_fix_list_nov23.
        </div>
      )}

      {/* ── Header ──────────────────────────────────────────────────────────── */}
      {/* On a phone the top bar already names the page (the year is in the
          picker), so the heading gives its space back and the controls stay on one line. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-lg:hidden">
          <h1 className="text-2xl sm:text-3xl font-bold font-display text-foreground">
            Profit & loss
          </h1>
          <p className="text-muted-foreground mt-0.5">
            Financial performance overview — {selectedYear}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:scrollbar-none max-sm:[&>*]:shrink-0">
          {/* Filter pills */}
          <div className="flex items-center rounded-lg border border-border bg-muted/30 p-0.5 gap-0.5">
            {(['all', 'daily', 'event'] as const).map(f => (
              <button
                key={f}
                onClick={() => setPlFilter(f)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all ${
                  plFilter === f
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {f === 'all' ? 'All P&L' : f === 'daily' ? 'Daily' : 'Events'}
              </button>
            ))}
          </div>

          {/* Year picker */}
          <Select value={selectedYear} onValueChange={setSelectedYear}>
            <SelectTrigger className="w-24 h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[currentYear - 2, currentYear - 1, currentYear, currentYear + 1].map(y => (
                <SelectItem key={y} value={y.toString()}>{y}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          {/* Export dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="gap-2">
                <Download className="h-4 w-4" />
                Export
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onClick={exportToExcel} className="gap-2 cursor-pointer">
                <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
                Excel (.xlsx)
              </DropdownMenuItem>
              <DropdownMenuItem onClick={exportToCSV} className="gap-2 cursor-pointer">
                <FileText className="h-4 w-4 text-blue-600" />
                CSV (.csv)
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={exportToPDF} className="gap-2 cursor-pointer">
                <FileText className="h-4 w-4 text-red-500" />
                PDF Statement
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* ── KPI Cards ────────────────────────────────────────────────────────── */}
      {/* One line on a phone, which opens to the cards. */}
      <PhoneSummary figures={[
        { label: 'Revenue', value: formatNairaCompact(activeRevenue) },
        { label: 'Gross', value: formatNairaCompact(activeGP), alert: activeGP < 0 },
        { label: 'Net', value: formatNairaCompact(activeNP), alert: activeNP < 0 },
      ]}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">

        {/* Revenue */}
        <Card className="border-border/50 overflow-hidden">
          <div className="h-1 bg-blue-500" />
          <CardContent className="pt-4 pb-4">
            <div className="flex items-start justify-between mb-2">
              <p className="text-xs text-muted-foreground uppercase tracking-wider font-medium">Revenue</p>
              <div className="h-8 w-8 rounded-lg bg-blue-500/10 flex items-center justify-center">
                <DollarSign className="h-4 w-4 text-blue-600" />
              </div>
            </div>
            <p className="text-2xl font-bold tracking-tight"><Money amount={activeRevenue} /></p>
            {plFilter === 'all' && (
              <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                <div className="flex justify-between">
                  <span>Daily</span><span className="font-medium">{formatNairaCompact(totals.dailyRevenue)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Event</span><span className="font-medium">{formatNairaCompact(totals.eventRevenue)}</span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* COGS */}
        <Card className="border-border/50 overflow-hidden">
          <div className="h-1 bg-red-500" />
          <CardContent className="pt-4 pb-4">
            <div className="flex items-start justify-between mb-2">
              <p className="text-xs text-muted-foreground uppercase tracking-wider font-medium">COGS</p>
              <div className="h-8 w-8 rounded-lg bg-red-500/10 flex items-center justify-center">
                <Receipt className="h-4 w-4 text-red-500" />
              </div>
            </div>
            <p className="text-2xl font-bold tracking-tight"><Money amount={activeCOGS} /></p>
            {activeRevenue > 0 && (
              <div className="mt-2">
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-muted-foreground">% of revenue</span>
                  <span className="font-medium">{((activeCOGS / activeRevenue) * 100).toFixed(1)}%</span>
                </div>
                <Progress value={Math.min((activeCOGS / activeRevenue) * 100, 100)} className="h-1" />
              </div>
            )}
          </CardContent>
        </Card>

        {/* Gross Profit */}
        <Card className="border-border/50 overflow-hidden">
          <div className={`h-1 ${activeGP >= 0 ? 'bg-emerald-500' : 'bg-destructive'}`} />
          <CardContent className="pt-4 pb-4">
            <div className="flex items-start justify-between mb-2">
              <p className="text-xs text-muted-foreground uppercase tracking-wider font-medium">Gross profit</p>
              <div className={`h-8 w-8 rounded-lg flex items-center justify-center ${activeGP >= 0 ? 'bg-emerald-500/10' : 'bg-destructive/10'}`}>
                <TrendingUp className={`h-4 w-4 ${activeGP >= 0 ? 'text-emerald-600' : 'text-destructive'}`} />
              </div>
            </div>
            <p className={`text-2xl font-bold tracking-tight ${activeGP >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>
              {activeGP < 0 ? '-' : ''}{formatNairaCompact(Math.abs(activeGP))}
            </p>
            {activeRevenue > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                Gross margin: <span className="font-medium">{((activeGP / activeRevenue) * 100).toFixed(1)}%</span>
              </p>
            )}
          </CardContent>
        </Card>

        {/* OpEX */}
        <Card className="border-border/50 overflow-hidden">
          <div className="h-1 bg-amber-500" />
          <CardContent className="pt-4 pb-4">
            <div className="flex items-start justify-between mb-2">
              <p className="text-xs text-muted-foreground uppercase tracking-wider font-medium">
                {plFilter === 'all' ? 'OpEX + Payroll + Commission' : 'OpEX'}
              </p>
              <div className="h-8 w-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                <Users className="h-4 w-4 text-amber-600" />
              </div>
            </div>
            <p className="text-2xl font-bold tracking-tight"><Money amount={activeOpEX} /></p>
            {plFilter !== 'event' && (
              <div className="mt-2 text-xs text-muted-foreground flex justify-between">
                <span>{plFilter === 'all' ? 'incl. Payroll / Commission' : 'Payroll + commission (company-wide, not in this total)'}</span>
                <span className="font-medium">{formatNairaCompact(totals.payrollOpEX)} / {formatNairaCompact(totals.commission)}</span>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Net Profit */}
        <Card className="border-border/50 overflow-hidden">
          <div className={`h-1 ${activeNP >= 0 ? 'bg-violet-500' : 'bg-destructive'}`} />
          <CardContent className="pt-4 pb-4">
            <div className="flex items-start justify-between mb-2">
              <p className="text-xs text-muted-foreground uppercase tracking-wider font-medium">Net profit</p>
              <div className={`h-8 w-8 rounded-lg flex items-center justify-center ${activeNP >= 0 ? 'bg-violet-500/10' : 'bg-destructive/10'}`}>
                {activeNP >= 0
                  ? <TrendingUp className="h-4 w-4 text-violet-600" />
                  : <TrendingDown className="h-4 w-4 text-destructive" />}
              </div>
            </div>
            <p className={`text-2xl font-bold tracking-tight ${activeNP >= 0 ? 'text-violet-600 dark:text-violet-400' : 'text-destructive'}`}>
              {activeNP < 0 ? '-' : ''}{formatNairaCompact(Math.abs(activeNP))}
            </p>
            <div className="mt-2 text-xs">
              <span className="text-muted-foreground">Margin: </span>
              <span className={`font-semibold ${activeNP >= 0 ? 'text-violet-600 dark:text-violet-400' : 'text-destructive'}`}>
                {activeRevenue > 0 ? `${((activeNP / activeRevenue) * 100).toFixed(1)}%` : '—'}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>
      </PhoneSummary>

      {/* ── Net Profit Sparkline ─────────────────────────────────────────────── */}
      <Card className="border-border/50">
        <CardContent className="pt-4 pb-2 px-5">
          <div className="flex items-center justify-between mb-1">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5" />
              12-Month Profit Trend — {selectedYear}
            </p>
            <div className="flex items-center gap-4 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-emerald-500 inline-block rounded-full" />Gross profit
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-violet-500 inline-block rounded-full" />Net profit
              </span>
            </div>
          </div>
          <ChartInView height={108}><ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 6, right: 4, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="sparkGross" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#10b981" stopOpacity={0.18} />
                  <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="sparkNet" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.18} />
                  <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0} />
                </linearGradient>
              </defs>
              <XAxis dataKey="name" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} />
              <Tooltip content={<CustomTooltip />} />
              <ReferenceLine y={0} stroke="hsl(var(--border))" strokeDasharray="4 3" />
              <Area type="monotone" dataKey="Gross Profit" stroke="#10b981" fill="url(#sparkGross)" strokeWidth={1.5} dot={false} {...motion()} />
              <Area type="monotone" dataKey="Net Profit" stroke="#8b5cf6" fill="url(#sparkNet)" strokeWidth={2} dot={false} {...motion(1)} />
            </AreaChart>
          </ResponsiveContainer></ChartInView>
        </CardContent>
      </Card>

      {/* ── Tabs ─────────────────────────────────────────────────────────────── */}
      <Tabs defaultValue="table" className="space-y-4">
        <TabsList className="bg-muted/50 p-1 flex-wrap h-auto gap-1">
          <TabsTrigger value="table" className="data-[state=active]:bg-background data-[state=active]:shadow-card gap-1.5">
            <BarChart3 className="h-4 w-4" />P&L Table
          </TabsTrigger>
          <TabsTrigger value="ledger" className="data-[state=active]:bg-background data-[state=active]:shadow-card gap-1.5">
            <BookOpen className="h-4 w-4" />Expense ledger
          </TabsTrigger>
          <TabsTrigger value="sales" className="data-[state=active]:bg-background data-[state=active]:shadow-card gap-1.5">
            <ShoppingCart className="h-4 w-4" />Weekly sales
          </TabsTrigger>
          <TabsTrigger value="analytics" className="data-[state=active]:bg-background data-[state=active]:shadow-card gap-1.5">
            <Activity className="h-4 w-4" />Analytics
          </TabsTrigger>
        </TabsList>

        {/* ── P&L Table Tab ─────────────────────────────────────────────────── */}
        <TabsContent value="table" className="space-y-4">
          <Card className="border-border/50">
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex-1 min-w-0">
                  <CardTitle className="text-base">Monthly P&L Statement — {selectedYear}</CardTitle>
                  <CardDescription className="text-xs mt-0.5">Click any active month row to view full breakdown</CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      placeholder="Search month..."
                      aria-label="Search month"
                      value={tableSearch}
                      onChange={e => setTableSearch(e.target.value)}
                      className="pl-8 h-8 w-36 text-sm"
                    />
                  </div>
                  {tableSearch && (
                    <Button variant="ghost" size="icon" className="h-9 w-9 md:h-8 md:w-8" aria-label="Clear search" onClick={() => setTableSearch('')}>
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table stack>
                  <TableHeader>
                    <TableRow className="bg-muted/30 hover:bg-muted/30 border-b border-border/50">
                      <TableHead className="sticky left-0 bg-muted/30 z-10 font-semibold pl-4 w-[110px]">Month</TableHead>
                      <TableHead className="text-right min-w-[100px]">Daily sales</TableHead>
                      <TableHead className="text-right min-w-[100px]">Event sales</TableHead>
                      <TableHead className="text-right min-w-[90px]">Invoice</TableHead>
                      {showOther && <TableHead className="text-right min-w-[90px]">Other</TableHead>}
                      <TableHead className="text-right min-w-[110px] font-semibold">Total revenue</TableHead>
                      <TableHead className="text-right min-w-[95px]">COGS</TableHead>
                      <TableHead className="text-right min-w-[110px] font-semibold">Gross profit</TableHead>
                      <TableHead className="text-right min-w-[90px]">OpEX</TableHead>
                      <TableHead className="text-right min-w-[90px]">Payroll</TableHead>
                      <TableHead className="text-right min-w-[95px]">Commission</TableHead>
                      <TableHead className="text-right min-w-[110px] font-semibold">Net P/L</TableHead>
                      <TableHead className="text-right min-w-[80px]">Margin</TableHead>
                      <TableHead className="w-8" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredMonths.map(m => {
                      const hasData = m.totalSales !== 0 || m.totalCOGS !== 0 || m.totalOpEX !== 0;
                      return (
                        <TableRow
                          key={m.month}
                          className={`transition-colors ${hasData
                            ? 'cursor-pointer hover:bg-muted/25'
                            : 'opacity-35 pointer-events-none'
                          }`}
                          onClick={() => hasData && setDetailMonthIdx(m.monthIndex)}
                        >
                          <TableCell className="sticky left-0 bg-background z-10 font-medium pl-4">
                            <div className="flex items-center gap-2">
                              {hasData && (
                                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${m.totalNetProfit >= 0 ? 'bg-emerald-500' : 'bg-destructive'}`} />
                              )}
                              {m.month.substring(0, 3)}
                            </div>
                          </TableCell>
                          <TableCell className="text-right text-sm">{formatNairaCompact(m.dailySales)}</TableCell>
                          <TableCell className="text-right text-sm">{formatNairaCompact(m.eventSales)}</TableCell>
                          <TableCell className="text-right text-sm">
                            {m.invoiceRevenue > 0
                              ? formatNairaCompact(m.invoiceRevenue)
                              : <span className="text-muted-foreground">—</span>}
                          </TableCell>
                          {showOther && <TableCell className="text-right text-sm">{formatNairaCompact(m.otherRevenue)}</TableCell>}
                          <TableCell className="text-right font-semibold text-sm">{formatNairaCompact(m.totalSales)}</TableCell>
                          <TableCell className="text-right text-sm">{formatNairaCompact(m.totalCOGS)}</TableCell>
                          <TableCell className="text-right"><ValueCell value={m.totalGrossProfit} /></TableCell>
                          <TableCell className="text-right text-sm">{formatNairaCompact(m.ledgerOpEX)}</TableCell>
                          <TableCell className="text-right text-sm">{formatNairaCompact(m.payrollOpEX)}</TableCell>
                          <TableCell className="text-right text-sm">{formatNairaCompact(m.commission)}</TableCell>
                          <TableCell className="text-right" data-headline><ValueCell value={m.totalNetProfit} /></TableCell>
                          <TableCell className="text-right">
                            {m.totalSales > 0 ? (
                              <Badge
                                variant="outline"
                                className={`text-xs font-mono tabular-nums ${
                                  m.profitMargin >= 0
                                    ? 'text-emerald-700 border-emerald-200 bg-emerald-50 dark:text-emerald-400 dark:border-emerald-900 dark:bg-emerald-950/30'
                                    : 'text-destructive border-destructive/30 bg-destructive/5'
                                }`}
                              >
                                {m.profitMargin.toFixed(1)}%
                              </Badge>
                            ) : (
                              <span className="text-muted-foreground text-xs">—</span>
                            )}
                          </TableCell>
                          <TableCell className="max-md:hidden">
                            {hasData && <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                          </TableCell>
                        </TableRow>
                      );
                    })}

                    {/* Totals Row */}
                    <TableRow className="border-t-2 border-primary/20 font-bold bg-muted/50 hover:bg-muted/50">
                      <TableCell className="sticky left-0 bg-muted/50 z-10 font-bold pl-4">TOTAL</TableCell>
                      <TableCell className="text-right">{formatNairaCompact(totals.dailySales)}</TableCell>
                      <TableCell className="text-right">{formatNairaCompact(totals.eventSales)}</TableCell>
                      <TableCell className="text-right">{formatNairaCompact(totals.invoiceRevenue)}</TableCell>
                      {showOther && <TableCell className="text-right">{formatNairaCompact(totals.otherRevenue)}</TableCell>}
                      <TableCell className="text-right">{formatNairaCompact(totals.totalSales)}</TableCell>
                      <TableCell className="text-right">{formatNairaCompact(totals.totalCOGS)}</TableCell>
                      <TableCell className="text-right"><ValueCell value={totals.totalGrossProfit} /></TableCell>
                      <TableCell className="text-right">{formatNairaCompact(totals.ledgerOpEX)}</TableCell>
                      <TableCell className="text-right">{formatNairaCompact(totals.payrollOpEX)}</TableCell>
                      <TableCell className="text-right">{formatNairaCompact(totals.commission)}</TableCell>
                      <TableCell className="text-right" data-headline><ValueCell value={totals.totalNetProfit} /></TableCell>
                      <TableCell className="text-right">
                        <Badge
                          variant={totalProfitMargin >= 0 ? 'default' : 'destructive'}
                          className="font-mono tabular-nums"
                        >
                          {totalProfitMargin.toFixed(1)}%
                        </Badge>
                      </TableCell>
                      <TableCell className="max-md:hidden" />
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          {/* Breakdown mini-cards */}
          <div className="grid gap-4 md:grid-cols-3">
            {[
              {
                label: 'Daily orders',
                accent: 'bg-blue-500',
                rows: [
                  { label: 'Sales', value: totals.dailySales, cost: false },
                  { label: 'Invoice revenue', value: totals.dailyInvoiceRevenue, cost: false },
                  { label: 'COGS', value: -totals.dailyCOGS, cost: true },
                  { label: 'Gross profit', value: totals.dailyGrossProfit, sep: true },
                  { label: 'OpEX', value: -totals.dailyOpEX, cost: true },
                  { label: 'Net profit', value: totals.dailyNetProfit, sep: true },
                ],
              },
              {
                label: 'Event orders',
                accent: 'bg-violet-500',
                rows: [
                  { label: 'Sales', value: totals.eventSales, cost: false },
                  { label: 'Invoice revenue', value: totals.eventInvoiceRevenue, cost: false },
                  { label: 'COGS', value: -totals.eventCOGS, cost: true },
                  { label: 'Gross profit', value: totals.eventGrossProfit, sep: true },
                  { label: 'OpEX', value: -totals.eventOpEX, cost: true },
                  { label: 'Net profit', value: totals.eventNetProfit, sep: true },
                ],
              },
              {
                label: 'Payroll & commission',
                accent: 'bg-amber-500',
                rows: [
                  { label: 'Payroll', value: totals.payrollOpEX, cost: false },
                  { label: 'Commission', value: totals.commission, cost: false },
                  { label: 'Records', value: null, text: `${payrollRecords.length} paid` },
                ],
              },
            ].map(({ label, accent, rows }) => (
              <Card key={label} className="border-border/50 overflow-hidden">
                <div className={`h-1 ${accent}`} />
                <CardHeader className="pb-2 pt-3">
                  <CardTitle className="text-sm font-semibold">{label}</CardTitle>
                </CardHeader>
                <CardContent className="text-sm pb-4 space-y-1.5">
                  {rows.map((row, i) => (
                    <div key={i}>
                      {row.sep && <Separator className="my-2" />}
                      <div className="flex justify-between items-center">
                        <span className={row.sep ? 'font-semibold' : 'text-muted-foreground'}>{row.label}</span>
                        {row.text ? (
                          <span className="font-medium">{row.text}</span>
                        ) : (
                          <ValueCell value={row.value!} />
                        )}
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>

        {/* ── Expense Ledger Tab ─────────────────────────────────────────────── */}
        <TabsContent value="ledger">
          <MonthlyExpenseLedger expenses={expenses} selectedYear={selectedYear} />
        </TabsContent>

        {/* ── Weekly Sales Tab ───────────────────────────────────────────────── */}
        <TabsContent value="sales">
          <WeeklySalesEntry sales={sales} selectedYear={selectedYear} onSaleAdded={() => refetchSales()} />
        </TabsContent>

        {/* ── Analytics Tab ─────────────────────────────────────────────────── */}
        <TabsContent value="analytics" className="space-y-4">

          {/* Revenue vs Costs vs Margin */}
          <Card className="border-border/50">
            <CardHeader>
              <CardTitle className="text-base">Revenue vs. Costs vs. Margin</CardTitle>
              <CardDescription>Monthly comparison with profit margin overlay (right axis)</CardDescription>
            </CardHeader>
            <CardContent>
              <ChartInView height={360}><ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} barGap={3} barCategoryGap="28%">
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.4} vertical={false} />
                  <XAxis dataKey="name" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis
                    yAxisId="left"
                    tickFormatter={formatNairaShort}
                    fontSize={11} tickLine={false} axisLine={false}
                  />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    tickFormatter={v => `${v}%`}
                    fontSize={11} tickLine={false} axisLine={false}
                  />
                  <Tooltip content={<CustomTooltip />} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar yAxisId="left" dataKey="Revenue" fill="#3b82f6" radius={[4, 4, 0, 0]} maxBarSize={28} {...motion()} />
                  <Bar yAxisId="left" dataKey="COGS" fill="#ef4444" radius={[4, 4, 0, 0]} maxBarSize={28} {...motion(1)} />
                  <Bar yAxisId="left" dataKey="OpEX" fill="#f59e0b" radius={[4, 4, 0, 0]} maxBarSize={28} {...motion(2)} />
                  <Line
                    yAxisId="right"
                    type="monotone"
                    dataKey="Margin %"
                    stroke="#8b5cf6"
                    strokeWidth={2.5}
                    dot={{ fill: '#8b5cf6', r: 3, strokeWidth: 0 }}
                    connectNulls={false}
                    {...motion(3)}
                  />
                </ComposedChart>
              </ResponsiveContainer></ChartInView>
            </CardContent>
          </Card>

          {/* Profit Trajectory + Cost Composition */}
          <div className="grid gap-4 lg:grid-cols-5">
            <Card className="lg:col-span-3 border-border/50">
              <CardHeader>
                <CardTitle className="text-base">Profit trajectory</CardTitle>
                <CardDescription>Gross and net profit month by month</CardDescription>
              </CardHeader>
              <CardContent>
                <ChartInView height={260}><ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                    <defs>
                      <linearGradient id="areaGross" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.25} />
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="areaNet" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.25} />
                        <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.4} vertical={false} />
                    <XAxis dataKey="name" fontSize={12} tickLine={false} axisLine={false} />
                    <YAxis tickFormatter={formatNairaShort} fontSize={11} tickLine={false} axisLine={false} />
                    <Tooltip content={<CustomTooltip />} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <ReferenceLine y={0} stroke="hsl(var(--border))" strokeDasharray="4 3" />
                    <Area type="monotone" dataKey="Gross Profit" stroke="#10b981" fill="url(#areaGross)" strokeWidth={2} dot={false} {...motion()} />
                    <Area type="monotone" dataKey="Net Profit" stroke="#8b5cf6" fill="url(#areaNet)" strokeWidth={2} dot={false} {...motion(1)} />
                  </AreaChart>
                </ResponsiveContainer></ChartInView>
              </CardContent>
            </Card>

            <Card className="lg:col-span-2 border-border/50">
              <CardHeader>
                <CardTitle className="text-base">Cost composition</CardTitle>
                <CardDescription>Annual cost breakdown by type</CardDescription>
              </CardHeader>
              <CardContent>
                {costPieData.length > 0 ? (
                  <>
                    <ChartInView height={170}><ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={costPieData}
                          cx="50%" cy="50%"
                          innerRadius={52} outerRadius={76}
                          paddingAngle={3}
                          dataKey="value"
                          {...motion()}
                        >
                          {costPieData.map((_, i) => (
                            <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip
                          formatter={(v: number) => formatNairaCompact(v)}
                          contentStyle={{ borderRadius: '0.75rem', border: '1px solid hsl(var(--border))' }}
                        />
                      </PieChart>
                    </ResponsiveContainer></ChartInView>
                    <div className="space-y-2 mt-1">
                      {costPieData.map((d, i) => {
                        const total = costPieData.reduce((s, x) => s + x.value, 0);
                        return (
                          <div key={d.name} className="flex items-center justify-between text-sm">
                            <div className="flex items-center gap-2">
                              <div className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: PIE_COLORS[i % PIE_COLORS.length] }} />
                              <span className="text-muted-foreground">{d.name}</span>
                            </div>
                            <div className="text-right">
                              <span className="font-medium">{formatNairaCompact(d.value)}</span>
                              <span className="text-muted-foreground ml-2 text-xs tabular-nums">
                                {((d.value / total) * 100).toFixed(1)}%
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <div className="flex items-center justify-center h-[170px] text-muted-foreground text-sm">
                    No cost data for {selectedYear}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {/* ── Month Detail Sheet ───────────────────────────────────────────────── */}
      <Sheet
        open={detailMonthIdx !== null}
        onOpenChange={open => { if (!open) setDetailMonthIdx(null); }}
      >
        <SheetContent className="w-full sm:max-w-lg p-0 gap-0">
          {detailMonth && (
            <>
              {/* Gradient header */}
              <div className={`p-6 pb-5 ${detailMonth.totalNetProfit >= 0
                ? 'bg-gradient-to-br from-violet-600 to-indigo-700'
                : 'bg-gradient-to-br from-rose-600 to-red-700'
              }`}>
                <SheetHeader>
                  <SheetTitle className="text-white text-xl font-bold">
                    {detailMonth.month} {selectedYear}
                  </SheetTitle>
                </SheetHeader>
                <div className="mt-4 grid grid-cols-3 gap-2.5">
                  {[
                    { label: 'Revenue', val: formatNairaCompact(detailMonth.totalSales) },
                    {
                      label: 'Net P/L',
                      val: `${detailMonth.totalNetProfit < 0 ? '-' : ''}${formatNairaCompact(Math.abs(detailMonth.totalNetProfit))}`,
                    },
                    {
                      label: 'Margin',
                      val: detailMonth.totalSales > 0 ? `${detailMonth.profitMargin.toFixed(1)}%` : '—',
                    },
                  ].map(({ label, val }) => (
                    <div key={label} className="bg-white/15 rounded-xl p-3 backdrop-blur-sm">
                      <p className="text-white/70 text-xs">{label}</p>
                      <p className="text-white font-bold mt-0.5 text-sm leading-tight">{val}</p>
                    </div>
                  ))}
                </div>
              </div>

              <ScrollArea className="h-[calc(100vh-230px)]">
                <div className="p-6 space-y-6">

                  {/* Revenue */}
                  <section>
                    <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">Revenue</h3>
                    <div className="space-y-2 text-sm">
                      {[
                        { label: 'Daily sales', val: detailMonth.dailySales },
                        { label: 'Event sales', val: detailMonth.eventSales },
                        { label: 'Invoice revenue', val: detailMonth.invoiceRevenue },
                      ].map(r => (
                        <div key={r.label} className="flex justify-between">
                          <span className="text-muted-foreground">{r.label}</span>
                          <span className="font-medium">{formatNairaCompact(r.val)}</span>
                        </div>
                      ))}
                      <Separator />
                      <div className="flex justify-between font-semibold">
                        <span>Total revenue</span>
                        <span>{formatNairaCompact(detailMonth.totalSales)}</span>
                      </div>
                    </div>
                  </section>

                  {/* COGS */}
                  <section>
                    <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">Cost of goods sold</h3>
                    <div className="space-y-2 text-sm">
                      {[
                        { label: 'Daily COGS', val: detailMonth.dailyCOGS },
                        { label: 'Event COGS', val: detailMonth.eventCOGS },
                        // Purchases with no cost centre (goods received) and
                        // stock-count adjustments, from the ledger.
                        { label: 'Other cost of sales', val: detailMonth.otherCOGS },
                      ].map(r => (
                        <div key={r.label} className="flex justify-between">
                          <span className="text-muted-foreground">{r.label}</span>
                          <span className={`font-medium ${r.val < 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>
                            {r.val < 0 ? '+' : '-'}{formatNairaCompact(Math.abs(r.val))}
                          </span>
                        </div>
                      ))}
                      <Separator />
                      <div className="flex justify-between font-semibold">
                        <span>Total COGS</span>
                        <span className="text-destructive">-{formatNairaCompact(detailMonth.totalCOGS)}</span>
                      </div>
                    </div>
                  </section>

                  {/* Gross Profit highlight */}
                  <div className={`rounded-xl p-3.5 ${detailMonth.totalGrossProfit >= 0
                    ? 'bg-emerald-50 border border-emerald-100 dark:bg-emerald-950/20 dark:border-emerald-900/30'
                    : 'bg-red-50 border border-red-100 dark:bg-red-950/20 dark:border-red-900/30'
                  }`}>
                    <div className="flex justify-between items-center text-sm font-bold">
                      <span>Gross profit</span>
                      <ValueCell value={detailMonth.totalGrossProfit} />
                    </div>
                    {detailMonth.totalSales > 0 && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Gross margin: {((detailMonth.totalGrossProfit / detailMonth.totalSales) * 100).toFixed(1)}%
                      </p>
                    )}
                  </div>

                  {/* OpEX */}
                  <section>
                    <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">Operating expenses</h3>
                    <div className="space-y-2 text-sm">
                      {[
                        { label: 'Operating expenses', val: detailMonth.ledgerOpEX },
                        { label: 'Payroll', val: detailMonth.payrollOpEX },
                        { label: 'Commission', val: detailMonth.commission },
                      ].map(r => (
                        <div key={r.label} className="flex justify-between">
                          <span className="text-muted-foreground">{r.label}</span>
                          <span className="font-medium">{formatNairaCompact(r.val)}</span>
                        </div>
                      ))}
                      <Separator />
                      <div className="flex justify-between font-semibold">
                        <span>OpEX + payroll + commission</span>
                        <span>{formatNairaCompact(detailMonth.totalOpEX)}</span>
                      </div>
                    </div>
                  </section>

                  {/* Net Profit highlight */}
                  <div className={`rounded-xl p-4 flex items-center justify-between ${detailMonth.totalNetProfit >= 0
                    ? 'bg-violet-50 border border-violet-100 dark:bg-violet-950/20 dark:border-violet-900/30'
                    : 'bg-red-50 border border-red-100 dark:bg-red-950/20 dark:border-red-900/30'
                  }`}>
                    <div>
                      <p className="text-xs text-muted-foreground mb-0.5">Net profit / loss</p>
                      <p className={`text-2xl font-bold ${detailMonth.totalNetProfit >= 0
                        ? 'text-violet-700 dark:text-violet-400'
                        : 'text-destructive'
                      }`}>
                        {detailMonth.totalNetProfit < 0 ? '-' : ''}
                        {formatNairaCompact(Math.abs(detailMonth.totalNetProfit))}
                      </p>
                    </div>
                    {detailMonth.totalSales > 0 && (
                      <Badge className={`text-sm px-3 py-1 ${detailMonth.profitMargin >= 0
                        ? 'bg-violet-100 text-violet-700 hover:bg-violet-100 dark:bg-violet-900/30 dark:text-violet-300'
                        : 'bg-red-100 text-red-700 hover:bg-red-100 dark:bg-red-900/30 dark:text-red-300'
                      }`}>
                        {detailMonth.profitMargin.toFixed(1)}%
                      </Badge>
                    )}
                  </div>

                  {/* Top Expenses */}
                  {detailExpenses.length > 0 && (
                    <section>
                      <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                        Top Expenses ({detailExpenses.length})
                      </h3>
                      <div className="space-y-0">
                        {detailExpenses
                          .sort((a, b) => Number(b.amount) - Number(a.amount))
                          .slice(0, 6)
                          .map(e => (
                            <div
                              key={e.id}
                              className="flex items-start justify-between gap-3 py-2.5 border-b border-border/40 last:border-0 text-sm"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="font-medium truncate">{e.description || e.category}</p>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  {e.category} · {format(new Date(e.date), 'd MMM')}
                                </p>
                              </div>
                              <div className="text-right shrink-0">
                                <p className="font-semibold text-destructive">-{formatNairaCompact(Number(e.amount))}</p>
                                <Badge variant="outline" className="text-xs mt-0.5">{e.account_type || 'COGS'}</Badge>
                              </div>
                            </div>
                          ))}
                        {detailExpenses.length > 6 && (
                          <p className="text-xs text-muted-foreground text-center pt-2">
                            +{detailExpenses.length - 6} more — see Expense Ledger tab
                          </p>
                        )}
                      </div>
                    </section>
                  )}

                  {/* Sales entries */}
                  {detailSales.length > 0 && (
                    <section>
                      <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                        Sales Entries ({detailSales.length})
                      </h3>
                      <div className="space-y-0">
                        {detailSales
                          .sort((a, b) => Number(b.total_amount) - Number(a.total_amount))
                          .slice(0, 6)
                          .map(s => (
                            <div
                              key={s.id}
                              className="flex items-start justify-between gap-3 py-2.5 border-b border-border/40 last:border-0 text-sm"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="font-medium truncate">{s.customer_name || s.sale_number}</p>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  {format(new Date(s.sale_date), 'd MMM')} ·{' '}
                                  {(s.sale_type || 'daily') === 'daily' ? 'Shop' : 'Event'}
                                </p>
                              </div>
                              <p className="font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                                {formatNairaCompact(Number(s.total_amount))}
                              </p>
                            </div>
                          ))}
                        {detailSales.length > 6 && (
                          <p className="text-xs text-muted-foreground text-center pt-2">
                            +{detailSales.length - 6} more — see Weekly Sales tab
                          </p>
                        )}
                      </div>
                    </section>
                  )}
                </div>
              </ScrollArea>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
};

export default ProfitLoss;
