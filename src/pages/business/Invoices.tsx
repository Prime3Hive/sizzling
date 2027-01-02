import { DateInput } from '@/components/ui/date-input';
import { useNewParam } from '@/hooks/useNewParam';
import { useState, useMemo, useEffect } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useInvoiceItems, withInvoiceItems } from "@/hooks/useInvoiceItems";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { ResponsiveTable, type ResponsiveColumn } from "@/components/ui/responsive-table";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Plus, FileText, ShoppingCart, CalendarDays,
  TrendingUp, Clock, CheckCircle2, XCircle, Archive, MoreHorizontal,
} from "lucide-react";
import { formatNairaCompact } from "@/lib/currency";
import { useReceivables } from "@/hooks/useReceivables";
import { StatValue } from "@/components/shell/ui";
import { ListToolbar, PhoneSummary } from "@/components/shell/phone";
import {
  type Invoice, type InvoiceType, type InvoiceStatus, type InvoiceDocumentKind,
  STATUS_LABELS, TYPE_LABELS, PAYMENT_STATUS_LABELS,
} from "@/types/invoices";
import InvoiceFormDialog from "@/components/invoices/InvoiceFormDialog";
import InvoiceViewDialog from "@/components/invoices/InvoiceViewDialog";
import InvoiceShareMenu from "@/components/invoices/InvoiceShareMenu";
import { PendingEditRequests } from "@/components/invoices/InvoiceEditRequests";
import { addDays, formatDate, todayLagos } from "@/lib/dates";
import {
  AGEING_LABELS, balanceDue, daysOverdue, invoiceDueDate, summariseAgeing, type AgeingBucket,
} from "@/lib/invoiceAgeing";
import { useToast } from "@/hooks/use-toast";

const STATUS_BADGE: Record<string, string> = {
  quotation: "bg-amber-100 text-amber-700 border-amber-200",
  invoice:   "bg-green-100 text-green-700 border-green-200",
  cancelled: "bg-red-100 text-red-700 border-red-200",
};

const PAYMENT_BADGE: Record<string, string> = {
  unpaid:  "bg-red-100 text-red-700 border-red-200",
  partial: "bg-amber-100 text-amber-700 border-amber-200",
  paid:    "bg-green-100 text-green-700 border-green-200",
};

type TabValue = "all" | InvoiceStatus | InvoiceType;

/** Days a quotation stays open when it carries no validity date of its own. */
const QUOTE_VALID_DAYS = 14;

/** An open quotation past its validity date (or older than the default validity). */
const isExpiredQuote = (inv: { status: string; valid_until?: string | null; issue_date: string }) => {
  if (inv.status !== "quotation") return false;
  const today = todayLagos();
  if (inv.valid_until) return inv.valid_until < today;
  return addDays(inv.issue_date, QUOTE_VALID_DAYS) < today;
};

export default function Invoices() {
  const { user } = useAuth();
  const { toast } = useToast();
  // Each invoice has its own address: /business/invoices/<id> opens it here.
  const { id: routeId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();

  // Dialog state
  const newParam = useNewParam((kind) => openCreate(kind === "invoice" ? "invoice" : "quotation"));
  const openOnArrival = !!newParam;
  const [formOpen, setFormOpen] = useState(openOnArrival);
  const [formType, setFormType] = useState<InvoiceType | undefined>(undefined);
  const [formKind, setFormKind] = useState<InvoiceDocumentKind>(newParam === "invoice" ? "invoice" : "quotation");
  const [editingInvoice, setEditingInvoice] = useState<Invoice | null>(null);
  // A cancelled document being raised again as a new one.
  const [copyFrom, setCopyFrom] = useState<Invoice | null>(null);

  // Filter state
  const [tab, setTab] = useState<TabValue>("all");
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [paymentFilter, setPaymentFilter] = useState("all");
  const [showArchived, setShowArchived] = useState(false);

  const { data: invoices = [], isLoading, isPending } = useQuery({
    queryKey: ["invoices"],
    queryFn: async () => {
      // The documents only. Their lines are fetched when one is opened
      // (useInvoiceItems), not all at once. Read in pages, because the
      // database returns at most 1,000 rows to a single request and the
      // ageing figures below need every open invoice.
      const PAGE = 1000;
      const all: Invoice[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase
          .from("invoices")
          .select("*")
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, from + PAGE - 1);
        if (error) throw error;
        all.push(...((data ?? []) as unknown as Invoice[]));
        if (!data || data.length < PAGE) break;
      }
      return all;
    },
    enabled: !!user,
  });
  const queryClient = useQueryClient();
  const { data: viewingItems } = useInvoiceItems(routeId);

  // The invoice named in the address, once the list has it.
  const viewingInvoice = useMemo(
    () => {
      const found = routeId ? invoices.find((i) => i.id === routeId) ?? null : null;
      // items stays undefined until the lines arrive, so the dialog can say so.
      return found ? { ...found, items: viewingItems } : null;
    },
    [routeId, invoices, viewingItems],
  );
  const viewOpen = !!viewingInvoice;
  const closeView = () => {
    // Opened from the list: go back to it, so Back does not reopen the invoice.
    // Opened from a link: there is nothing to go back to.
    if ((location.state as any)?.fromList) navigate(-1);
    else navigate("/business/invoices", { replace: true });
  };
  useEffect(() => {
    if (routeId && !isLoading && user && !viewingInvoice) {
      toast({ title: "That invoice could not be found", description: "It may have been removed, or you may not have access to it.", variant: "destructive" });
      navigate("/business/invoices", { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeId, isLoading, viewingInvoice]);

  // Overdue and ageing run from each invoice's due date, never its validity date.
  const today = todayLagos();
  const ageing = useMemo(
    () => summariseAgeing(invoices.filter((i) => i.status === "invoice"), today),
    [invoices, today],
  );

  // What customers owe, from the same source as the Finance overview and Books Check.
  const receivables = useReceivables();

  // KPI stats
  const stats = useMemo(() => {
    const quotations = invoices.filter((i) => i.status === "quotation");
    const active = invoices.filter((i) => i.status === "invoice");
    const totalRevenue = active.reduce((s, i) => s + i.total_amount, 0);
    const outstanding = active
      .filter((i) => i.payment_status !== "paid")
      .reduce((s, i) => s + Math.max(i.total_amount - i.amount_paid - Number((i as any).amount_credited ?? 0), 0), 0);
    const expired = quotations.filter(isExpiredQuote).length;
    return { quotations: quotations.length, expired, active: active.length, totalRevenue, outstanding };
  }, [invoices]);

  // Filtered list
  const filtered = useMemo(() => {
    return invoices.filter((inv) => {
      if (tab === "quotation" && inv.status !== "quotation") return false;
      if (tab === "invoice" && inv.status !== "invoice") return false;
      if (tab === "cancelled" && inv.status !== "cancelled") return false;
      if (tab === "daily_sales" && inv.invoice_type !== "daily_sales") return false;
      if (tab === "event" && inv.invoice_type !== "event") return false;

      // Hide archived cancelled invoices unless user opts in
      if (inv.archived && !showArchived) return false;

      if (search) {
        const q = search.toLowerCase();
        const match =
          inv.customer_name.toLowerCase().includes(q) ||
          inv.quotation_number.toLowerCase().includes(q) ||
          (inv.invoice_number ?? "").toLowerCase().includes(q) ||
          (inv.event_name ?? "").toLowerCase().includes(q);
        if (!match) return false;
      }

      if (dateFrom && inv.issue_date < dateFrom) return false;
      if (dateTo && inv.issue_date > dateTo) return false;
      if (paymentFilter === "overdue") {
        if (daysOverdue(inv, today) <= 0) return false;
      } else if (paymentFilter !== "all" && inv.payment_status !== paymentFilter) return false;

      return true;
    });
  }, [invoices, tab, search, dateFrom, dateTo, paymentFilter, showArchived, today]);

  const clearFilters = () => {
    setSearch("");
    setDateFrom("");
    setDateTo("");
    setPaymentFilter("all");
  };

  const archivedCount = useMemo(
    () => invoices.filter((i) => i.archived).length,
    [invoices]
  );

  const openCreate = (kind: InvoiceDocumentKind = "quotation", type?: InvoiceType) => {
    setEditingInvoice(null);
    setCopyFrom(null);
    setFormKind(kind);
    setFormType(type);
    setFormOpen(true);
  };

  // The form replaces a document's lines with what it holds, so it must never
  // open on a document whose lines have not arrived.
  const loadLines = async (inv: Invoice): Promise<Invoice | null> => {
    try {
      return await withInvoiceItems(queryClient, inv);
    } catch (e: any) {
      toast({ title: "Could not load the lines", description: e?.message ?? "Check your connection and try again.", variant: "destructive" });
      return null;
    }
  };

  const openEdit = async (inv: Invoice) => {
    const full = await loadLines(inv);
    if (!full) return;
    setEditingInvoice(full);
    setCopyFrom(null);
    setFormType(undefined);
    setFormOpen(true);
  };

  /** A new quotation with the customer, lines and charges of a cancelled document. */
  const openCopy = async (inv: Invoice) => {
    const full = await loadLines(inv);
    if (!full) return;
    setEditingInvoice(null);
    setCopyFrom(full);
    setFormKind("quotation");
    setFormType(undefined);
    setFormOpen(true);
  };

  const openView = (inv: Invoice) => navigate(`/business/invoices/${inv.id}`, { state: { fromList: true } });

  const invoiceColumns: ResponsiveColumn<Invoice>[] = [
    {
      key: "number", header: "Number", primary: true,
      cell: (inv) => (
        <div>
          <div className="whitespace-nowrap font-mono text-xs font-semibold">{inv.invoice_number ?? inv.quotation_number}</div>
          {inv.invoice_number && (
            <div className="whitespace-nowrap font-mono text-xs text-muted-foreground mt-0.5">{inv.quotation_number}</div>
          )}
        </div>
      ),
    },
    {
      key: "type", header: "Type",
      cell: (inv) => (
        <div>
          <div className="flex items-center gap-1.5">
            {inv.invoice_type === "event"
              ? <CalendarDays className="h-3.5 w-3.5 text-purple-500 shrink-0" />
              : <ShoppingCart className="h-3.5 w-3.5 text-blue-500 shrink-0" />}
            <span className="text-xs">{TYPE_LABELS[inv.invoice_type]}</span>
          </div>
          {inv.event_name && <div className="text-xs text-muted-foreground truncate max-w-28 mt-0.5">{inv.event_name}</div>}
        </div>
      ),
    },
    { key: "customer", header: "Customer", cell: (inv) => <span className="font-medium">{inv.customer_name}</span> },
    { key: "date", header: "Date", cell: (inv) => <span className="whitespace-nowrap text-sm text-muted-foreground">{formatDate(inv.issue_date)}</span> },
    {
      // An invoice is due; a quotation is valid until. They are different dates.
      key: "due", header: "Due", hideOnMobile: true,
      cell: (inv) => {
        if (inv.status === "invoice") {
          const late = daysOverdue(inv, today);
          return (
            <div>
              <span className={`text-sm ${late > 0 ? "font-medium text-destructive" : "text-muted-foreground"}`}>{formatDate(invoiceDueDate(inv))}</span>
              {late > 0 && <div className="text-xs text-destructive">{late} day{late === 1 ? "" : "s"} overdue</div>}
            </div>
          );
        }
        if (inv.status === "quotation" && inv.valid_until) {
          return <span className="text-sm text-muted-foreground">Valid until {formatDate(inv.valid_until)}</span>;
        }
        return <span className="text-sm text-muted-foreground">—</span>;
      },
    },
    {
      key: "status", header: "Status",
      cell: (inv) => (
        <div>
          <Badge variant="outline" className={`text-xs ${STATUS_BADGE[inv.status]}`}>{STATUS_LABELS[inv.status]}</Badge>
          {isExpiredQuote(inv) && (
            <div className="mt-0.5">
              <Badge variant="outline" className="text-xs border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                Expired: convert or cancel
              </Badge>
            </div>
          )}
          {inv.archived && (
            <div className="mt-0.5"><Badge variant="outline" className="text-[9px] bg-muted text-muted-foreground border-muted-foreground/30">Archived</Badge></div>
          )}
        </div>
      ),
    },
    {
      key: "payment", header: "Payment",
      cell: (inv) => inv.status === "invoice"
        ? (
          <div>
            <Badge variant="outline" className={`text-xs ${PAYMENT_BADGE[inv.payment_status]}`}>{PAYMENT_STATUS_LABELS[inv.payment_status]}</Badge>
            {daysOverdue(inv, today) > 0 && (
              <div className="mt-0.5"><Badge variant="outline" className="text-xs border-red-300 bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300">Overdue</Badge></div>
            )}
          </div>
        )
        : <span className="text-muted-foreground text-xs">—</span>,
    },
    {
      key: "total", header: "Total", align: "right",
      cell: (inv) => (
        <div>
          <span className="font-semibold">{formatNairaCompact(inv.total_amount)}</span>
          {inv.status === "invoice" && inv.payment_status === "partial" && balanceDue(inv) > 0 && (
            <div className="text-xs text-muted-foreground">{formatNairaCompact(balanceDue(inv))} due</div>
          )}
        </div>
      ),
    },
    {
      key: "actions", header: "", align: "right", mobileFooter: true,
      cell: (inv) => (
        // The row opens the invoice; this menu must not.
        <div onClick={(e) => e.stopPropagation()}>
          <InvoiceShareMenu
            invoice={inv}
            trigger={
              <Button variant="ghost" size="sm" className="h-10 w-10 p-0 md:h-9 md:w-9" aria-label={`Share or download ${inv.invoice_number ?? inv.quotation_number}`}>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            }
          />
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6 max-md:space-y-3">
      {/* Page header. On a phone the top bar already names the page, and New
          sits in the search row below, so this whole block gives its space back. */}
      <div className="flex items-start justify-between flex-wrap gap-3 max-md:hidden">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Invoices</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Quotations, daily sales invoices and event invoices
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Button onClick={() => openCreate(formKind)}>
            <Plus className="h-4 w-4 mr-1.5" /> New
          </Button>
        </div>
      </div>

      <PendingEditRequests
        numberOf={(id) => { const i = invoices.find((x) => x.id === id); return i ? i.invoice_number ?? i.quotation_number : undefined; }}
        onOpen={(id) => navigate(`/business/invoices/${id}`, { state: { fromList: true } })}
      />

      {/* The figures. One line on a phone, which opens to the cards. */}
      <PhoneSummary figures={[
        { label: "Owed", value: isPending ? "…" : formatNairaCompact(receivables.data?.total ?? stats.outstanding) },
        ...(ageing.overdueCount > 0 ? [{ label: "Overdue", value: String(ageing.overdueCount), alert: true }] : []),
        { label: "Quotations", value: isPending ? "…" : String(stats.quotations) },
      ]}>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              Open quotations
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <Clock className="h-5 w-5 text-amber-500" />
              <span className="text-2xl font-bold tabular-nums"><StatValue loading={isPending} value={stats.quotations} className="w-10" /></span>
              {stats.expired > 0 && (
                <span className="ml-2 text-xs font-medium text-amber-700 dark:text-amber-400">{stats.expired} expired</span>
              )}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              Active invoices
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-green-500" />
              <span className="text-2xl font-bold tabular-nums"><StatValue loading={isPending} value={stats.active} className="w-10" /></span>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              Total invoiced
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <TrendingUp className="h-5 w-5 text-blue-500" />
              <span className="text-lg font-bold whitespace-nowrap tabular-nums"><StatValue loading={isPending} value={formatNairaCompact(stats.totalRevenue)} className="h-6 w-20" /></span>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              Receivables
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <XCircle className="h-5 w-5 text-red-500" />
              <span className="text-lg font-bold whitespace-nowrap tabular-nums"><StatValue loading={isPending} value={formatNairaCompact(receivables.data?.total ?? stats.outstanding)} className="h-6 w-20" /></span>
            </div>
            {receivables.data && (receivables.data.salesOutstanding > 0 || receivables.data.njcOutstanding > 0) && (
              <p className="mt-1 text-xs text-muted-foreground">
                Invoices {formatNairaCompact(receivables.data.invoicesOutstanding)}
                {receivables.data.salesOutstanding > 0 && <> · sales {formatNairaCompact(receivables.data.salesOutstanding)}</>}
                {receivables.data.njcOutstanding > 0 && <> · NJC {formatNairaCompact(receivables.data.njcOutstanding)}</>}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Ageing of what is owed on invoices, counted from each invoice's due date */}
      {ageing.outstanding > 0 && (
        <div className="rounded-lg border p-3">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Unpaid invoices by days past due</p>
            {ageing.overdueCount > 0 && (
              <button type="button" className="text-xs font-medium text-destructive underline-offset-2 hover:underline"
                onClick={() => { setTab("invoice"); setPaymentFilter("overdue"); }}>
                {ageing.overdueCount} overdue · {formatNairaCompact(ageing.overdueAmount)}
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {(Object.keys(AGEING_LABELS) as AgeingBucket[]).map((b) => {
              const bucket = ageing.buckets[b];
              return (
                <div key={b} className="rounded-md bg-muted/40 px-3 py-2">
                  <p className="text-xs text-muted-foreground">{AGEING_LABELS[b]}</p>
                  <p className={`text-sm font-semibold tabular-nums ${b !== "current" && bucket.count > 0 ? "text-destructive" : ""}`}>
                    {formatNairaCompact(bucket.amount)}
                  </p>
                  <p className="text-xs text-muted-foreground">{bucket.count} invoice{bucket.count === 1 ? "" : "s"}</p>
                </div>
              );
            })}
          </div>
        </div>
      )}
      </PhoneSummary>

      {/* Tabs + filters */}
      <div className="space-y-3">
        <Tabs value={tab} onValueChange={(v) => setTab(v as TabValue)}>
          <TabsList className="flex-wrap h-auto gap-1">
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="quotation">Quotations</TabsTrigger>
            <TabsTrigger value="invoice">Invoices</TabsTrigger>
            <TabsTrigger value="daily_sales">Daily sales</TabsTrigger>
            <TabsTrigger value="event">Events</TabsTrigger>
            <TabsTrigger value="cancelled">Cancelled</TabsTrigger>
          </TabsList>
        </Tabs>

        {/* Search, then the date and payment filters: in the row on a desktop,
            behind one Filters button on a phone. */}
        <ListToolbar
          search={search}
          onSearch={setSearch}
          searchPlaceholder="Search by number, customer, event…"
          activeCount={(dateFrom ? 1 : 0) + (dateTo ? 1 : 0) + (paymentFilter !== "all" ? 1 : 0)}
          onClear={clearFilters}
          filters={[
            { label: "From", node: <DateInput className="w-36" aria-label="From date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} /> },
            { label: "To", node: <DateInput className="w-36" aria-label="To date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} /> },
            {
              label: "Payment",
              node: (
                <Select value={paymentFilter} onValueChange={setPaymentFilter}>
                  <SelectTrigger className="w-36" aria-label="Payment">
                    <SelectValue placeholder="Payment" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All payments</SelectItem>
                    <SelectItem value="unpaid">Unpaid</SelectItem>
                    <SelectItem value="partial">Partial</SelectItem>
                    <SelectItem value="paid">Paid</SelectItem>
                    <SelectItem value="overdue">Overdue</SelectItem>
                  </SelectContent>
                </Select>
              ),
            },
          ]}
          extra={archivedCount > 0 ? (
            <Button
              variant={showArchived ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setShowArchived((v) => !v)}
            >
              <Archive className="h-4 w-4 mr-1" />
              {showArchived ? "Hide archived" : `Show archived (${archivedCount})`}
            </Button>
          ) : undefined}
          action={
            <Button size="icon" className="shrink-0" aria-label="New quotation or invoice" onClick={() => openCreate(formKind)}>
              <Plus className="h-5 w-5" aria-hidden />
            </Button>
          }
        />
      </div>

      {/* Table */}
      <div className="rounded-lg border overflow-hidden px-3 md:px-0">
        {isLoading ? (
          <p className="text-center py-10 text-muted-foreground">Loading…</p>
        ) : (
          <ResponsiveTable
            columns={invoiceColumns}
            data={filtered}
            rowKey={(inv) => inv.id}
            onRowClick={openView}
            mobileSubtitle={(inv) => <>{inv.customer_name} · {formatDate(inv.issue_date)}</>}
            mobileTitle={(inv) => <span className="font-mono text-[13.5px]">{inv.invoice_number ?? inv.quotation_number}</span>}
            // A phone row is two lines: number and total, then customer, date
            // and the one status that matters most. The rest is on the invoice.
            mobileCompact={(inv) => {
              const pill = "text-xs";
              if (inv.status === "cancelled") return <Badge variant="outline" className={`${pill} ${STATUS_BADGE.cancelled}`}>{inv.archived ? "Archived" : "Cancelled"}</Badge>;
              if (inv.status === "quotation") {
                return isExpiredQuote(inv)
                  ? <Badge variant="outline" className={`${pill} border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300`}>Quotation · expired</Badge>
                  : <Badge variant="outline" className={`${pill} ${STATUS_BADGE.quotation}`}>Quotation</Badge>;
              }
              const late = daysOverdue(inv, today);
              if (late > 0) return <Badge variant="outline" className={`${pill} border-red-300 bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300`}>{late} day{late === 1 ? "" : "s"} overdue</Badge>;
              return <Badge variant="outline" className={`${pill} ${PAYMENT_BADGE[inv.payment_status]}`}>{PAYMENT_STATUS_LABELS[inv.payment_status]}</Badge>;
            }}
            emptyState={
              <div className="flex flex-col items-center gap-2 text-muted-foreground py-10">
                <FileText className="h-8 w-8 opacity-40" />
                <p>No invoices found</p>
                <Button size="sm" variant="outline" onClick={() => openCreate()}>
                  <Plus className="h-3.5 w-3.5 mr-1" /> Create a quotation or invoice
                </Button>
              </div>
            }
          />
        )}
      </div>

      <p className="text-xs text-muted-foreground text-center">
        {filtered.length} record{filtered.length !== 1 ? "s" : ""}<span className="max-md:hidden"> · Click a row to view details</span>
      </p>

      {/* Dialogs */}
      <InvoiceFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        editingInvoice={editingInvoice}
        copyFrom={copyFrom}
        defaultType={formType}
        defaultKind={formKind}
      />
      <InvoiceViewDialog
        invoice={viewingInvoice}
        open={viewOpen}
        onOpenChange={(o) => { if (!o) closeView(); }}
        onEdit={(inv) => openEdit(inv)}
        onCopy={(inv) => openCopy(inv)}
      />
    </div>
  );
}
