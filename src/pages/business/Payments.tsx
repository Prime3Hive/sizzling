import { DateInput } from "@/components/ui/date-input";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNewParam } from '@/hooks/useNewParam';
import { useState, useEffect } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ResponsiveTable, type ResponsiveColumn } from "@/components/ui/responsive-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Plus, CreditCard, CheckCircle, Clock, XCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { format } from "date-fns";
import { formatNairaCompact } from "@/lib/currency";
import { useMoneyReceived, type MoneyReceived } from "@/hooks/useProfitAndLoss";
import { ExportMenu } from "@/components/ExportMenu";
import { StatValue } from "@/components/shell/ui";
import { ListToolbar, PhoneSummary } from "@/components/shell/phone";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRange } from "@/lib/dates";
import type { ExportTableSpec } from "@/lib/exportTable";
import { statusLabel } from '@/components/shell/ui';

const KIND_LABEL: Record<MoneyReceived["kind"], string> = {
  sale_payment: "Sale payment",
  invoice_payment: "Invoice payment",
  takings: "Takings",
};

interface Payment {
  id: string;
  sale_id: string;
  payment_method: string;
  amount: number;
  status: string;
  payment_date: string;
  bank_reference: string;
  transaction_id: string;
  notes: string;
  created_at: string;
  sale: {
    sale_number: string;
    customer_name: string;
    total_amount: number;
  };
}

interface Sale {
  id: string;
  sale_number: string;
  customer_name: string;
  total_amount: number;
}

const Payments = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const openOnArrival = !!useNewParam(() => setShowAddPayment(true));
  const [showAddPayment, setShowAddPayment] = useState(openOnArrival);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  // One submit at a time: a double click recorded the same payment twice.
  const [savingPayment, setSavingPayment] = useState(false);
  const qc = useQueryClient();

  // Everything received, whatever it was paid against. Finance and the
  // dashboard add up these same rows for "cash collected".
  const [from, setFrom] = useState(() => `${new Date().getFullYear()}-01-01`);
  const [to, setTo] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  const [kindFilter, setKindFilter] = useState<"all" | MoneyReceived["kind"]>("all");
  const received = useMoneyReceived(from, to, !!user);

  // Cached, so coming back to this page shows the last list at once and
  // refreshes behind it instead of starting from a spinner.
  const { data, isPending: loading, error: loadError } = useQuery({
    queryKey: ['payments-page', user?.id],
    enabled: !!user,
    queryFn: async () => {
      // Payments with their sale
      const { data: paymentsData, error: paymentsError } = await supabase
        .from('payments')
        .select(`
          *,
          sale:sales(sale_number, customer_name, total_amount)
        `)
        .order('created_at', { ascending: false });
      if (paymentsError) throw paymentsError;

      // Sales a payment can be recorded against
      const { data: salesData, error: salesError } = await supabase
        .from('sales')
        .select('id, sale_number, customer_name, total_amount')
        .eq('user_id', user!.id)
        .neq('status', 'cancelled');
      if (salesError) throw salesError;

      return { payments: (paymentsData || []) as Payment[], sales: (salesData || []) as Sale[] };
    },
  });
  const payments = data?.payments ?? [];
  const sales = data?.sales ?? [];
  const fetchData = () => {
    qc.invalidateQueries({ queryKey: ['payments-page'] });
    qc.invalidateQueries({ queryKey: ['money-received'] });
    qc.invalidateQueries({ queryKey: ['cash-collected'] });
  };

  useEffect(() => {
    if (!loadError) return;
    console.error('Error fetching data:', loadError);
    toast({ title: "Error", description: "Failed to fetch payments data", variant: "destructive" });
  }, [loadError, toast]);

  const addPayment = async (formData: FormData) => {
    if (savingPayment) return;
    setSavingPayment(true);
    try {
      const paymentData = {
        sale_id: formData.get('sale_id') as string,
        payment_method: formData.get('payment_method') as string,
        amount: parseFloat(formData.get('amount') as string),
        status: formData.get('status') as string,
        payment_date: formData.get('payment_date') as string,
        bank_reference: formData.get('bank_reference') as string,
        transaction_id: formData.get('transaction_id') as string,
        notes: formData.get('notes') as string,
      };

      const { error } = await supabase
        .from('payments')
        .insert([paymentData]);

      if (error) throw error;

      toast({
        title: "Success",
        description: "Payment recorded successfully",
      });
      setShowAddPayment(false);
      fetchData();
    } catch (error) {
      console.error('Error creating payment:', error);
      toast({
        title: "Error",
        description: (error as any)?.message || "Failed to record payment",
        variant: "destructive",
      });
    } finally {
      setSavingPayment(false);
    }
  };

  const updatePaymentStatus = async (paymentId: string, newStatus: string) => {
    try {
      const { error } = await supabase
        .from('payments')
        .update({ status: newStatus })
        .eq('id', paymentId);

      if (error) throw error;

      toast({
        title: "Success",
        description: "Payment status updated",
      });
      fetchData();
    } catch (error) {
      console.error('Error updating payment:', error);
      toast({
        title: "Error",
        description: "Failed to update payment status",
        variant: "destructive",
      });
    }
  };

  const filteredPayments = payments.filter(payment => {
    const matchesSearch = payment.sale.sale_number.toLowerCase().includes(searchTerm.toLowerCase()) ||
                         payment.transaction_id?.toLowerCase().includes(searchTerm.toLowerCase()) ||
                         payment.bank_reference?.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = statusFilter === "all" || payment.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  // "Total Payments" reflects actual cash collected, so it only counts completed
  // payments — matching how Finance Overview and the Dashboard read this table.
  const completedPayments = payments.filter(p => p.status === 'completed');
  const totalPayments = completedPayments.reduce((sum, payment) => sum + payment.amount, 0);
  const pendingPayments = payments.filter(p => p.status === 'pending');
  const failedPayments = payments.filter(p => p.status === 'failed');

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'completed':
        return <CheckCircle className="h-4 w-4 text-green-500" />;
      case 'pending':
        return <Clock className="h-4 w-4 text-yellow-500" />;
      case 'failed':
        return <XCircle className="h-4 w-4 text-red-500" />;
      default:
        return <Clock className="h-4 w-4 text-gray-500" />;
    }
  };

  if (loading) {
    return <div className="flex items-center justify-center h-64">Loading...</div>;
  }

  const q = searchTerm.trim().toLowerCase();
  const receivedRows = received.rows.filter((r) =>
    (kindFilter === "all" || r.kind === kindFilter) &&
    (!q || [r.document, r.customer, r.reference, r.method].some((v) => (v ?? '').toLowerCase().includes(q))));
  const receivedTotal = receivedRows.reduce((t, r) => t + Math.round(r.amount * 100), 0) / 100;

  const receivedColumns: ResponsiveColumn<MoneyReceived>[] = [
    { key: "date", header: "Date", cell: (r) => format(new Date(r.received_on), 'd MMM yyyy') },
    { key: "doc", header: "Sale / invoice", primary: true, cell: (r) => <span className="font-medium">{r.document ?? '—'}</span> },
    { key: "kind", header: "Type", cell: (r) => <Badge variant="outline">{KIND_LABEL[r.kind]}</Badge> },
    { key: "customer", header: "Customer", cell: (r) => r.customer || '—' },
    { key: "method", header: "Method", cell: (r) => statusLabel(r.method) },
    { key: "ref", header: "Reference", hideOnMobile: true, cell: (r) => r.reference || '—' },
    { key: "amount", header: "Amount", align: "right", cell: (r) => <span className="font-semibold tabular-nums">{formatNairaCompact(r.amount)}</span> },
  ];

  // The export is the list on screen: same dates, type and search.
  const receivedExport = (): ExportTableSpec<MoneyReceived> => ({
    title: "Money received",
    subtitle: [
      formatRange(from, to),
      kindFilter === "all" ? "all types" : kindFilter === "takings" ? "takings" : `${KIND_LABEL[kindFilter].toLowerCase()}s`,
      q ? `matching "${searchTerm.trim()}"` : null,
    ].filter(Boolean).join(", "),
    fileName: `money-received_${from}_to_${to}`,
    columns: [
      { header: "Date", value: (r) => r.received_on, kind: "date" },
      { header: "Sale / invoice", value: (r) => r.document },
      { header: "Type", value: (r) => KIND_LABEL[r.kind] },
      { header: "Customer", value: (r) => r.customer },
      { header: "Method", value: (r) => r.method.replace(/_/g, " ") },
      { header: "Reference", value: (r) => r.reference },
      { header: "Amount (NGN)", value: (r) => r.amount, kind: "money" },
    ],
    rows: receivedRows,
    footer: ["", "", "", "", "", "Total", receivedTotal],
  });

  const paymentColumns: ResponsiveColumn<Payment>[] = [
    { key: "sale", header: "Sale number", primary: true, cell: (p) => <span className="font-medium">{p.sale.sale_number}</span> },
    { key: "customer", header: "Customer", cell: (p) => p.sale.customer_name || '—' },
    { key: "method", header: "Payment method", cell: (p) => statusLabel(p.payment_method) },
    { key: "total", header: "Sale total", align: "right", cell: (p) => formatNairaCompact(p.sale.total_amount) },
    { key: "paid", header: "Amount paid", align: "right", cell: (p) => formatNairaCompact(p.amount) },
    { key: "date", header: "Date", cell: (p) => p.payment_date ? format(new Date(p.payment_date), 'd MMM yyyy') : '—' },
    { key: "txn", header: "Transaction ID", hideOnMobile: true, cell: (p) => p.transaction_id || '—' },
    {
      key: "status", header: "Status",
      cell: (p) => (
        <div className="flex items-center gap-2">
          {getStatusIcon(p.status)}
          <Badge variant={p.status === 'completed' ? 'default' : p.status === 'pending' ? 'secondary' : 'destructive'}>{p.status}</Badge>
        </div>
      ),
    },
    {
      key: "actions", header: "Actions", align: "right", mobileFooter: true,
      cell: (p) => (
        <div className="flex gap-2 md:justify-end">
          {p.status === 'pending' && (
            <>
              <Button size="sm" variant="outline" onClick={() => updatePaymentStatus(p.id, 'completed')}>Mark completed</Button>
              <Button size="sm" variant="outline" onClick={() => updatePaymentStatus(p.id, 'failed')}>Mark failed</Button>
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6 max-md:space-y-3">
      {/* Page header. On a phone the top bar already names the page, and Record
          Payment sits in the search row below, so this block gives its space back. */}
      <div className="flex flex-wrap items-start justify-between gap-3 max-md:hidden">
        <div className="max-lg:hidden">
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground">Payments</h1>
          <p className="text-muted-foreground mt-1">
            All money received: sale payments, invoice payments and takings paid on the spot
          </p>
        </div>
        <Dialog open={showAddPayment} onOpenChange={setShowAddPayment}>
          <DialogTrigger asChild>
            <Button>
              <Plus className="h-4 w-4 mr-2" />
              Record payment
            </Button>
          </DialogTrigger>
          <DialogContent>
            <form onSubmit={(e) => {
              e.preventDefault();
              addPayment(new FormData(e.currentTarget));
            }}>
              <DialogHeader>
                <DialogTitle>Record new payment</DialogTitle>
                <DialogDescription>
                  Record a payment for a sale transaction
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-4">
                <div className="grid gap-2">
                  <Label htmlFor="sale_id">Sale</Label>
                  <Select name="sale_id" required>
                    <SelectTrigger>
                      <SelectValue placeholder="Select sale" />
                    </SelectTrigger>
                    <SelectContent>
                      {sales.map(sale => (
                        <SelectItem key={sale.id} value={sale.id}>
                          {sale.sale_number} - {sale.customer_name} ({formatNairaCompact(sale.total_amount)})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="grid gap-2">
                    <Label htmlFor="payment_method">Payment method</Label>
                    <Select name="payment_method" required>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="cash">Cash</SelectItem>
                        <SelectItem value="credit_card">Credit card</SelectItem>
                        <SelectItem value="debit_card">Debit card</SelectItem>
                        <SelectItem value="bank_transfer">Bank transfer</SelectItem>
                        <SelectItem value="check">Check</SelectItem>
                        <SelectItem value="other">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="amount">Amount</Label>
                    <Input id="amount" name="amount" type="number" step="0.01" required />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="grid gap-2">
                    <Label htmlFor="payment_date">Payment date</Label>
                    <DateInput 
                      id="payment_date" 
                      name="payment_date" 
                       
                      defaultValue={format(new Date(), 'yyyy-MM-dd')}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="status">Status</Label>
                    <Select name="status" defaultValue="pending">
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pending">Pending</SelectItem>
                        <SelectItem value="completed">Completed</SelectItem>
                        <SelectItem value="failed">Failed</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="grid gap-2">
                    <Label htmlFor="transaction_id">Transaction ID</Label>
                    <Input id="transaction_id" name="transaction_id" />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="bank_reference">Bank reference</Label>
                    <Input id="bank_reference" name="bank_reference" />
                  </div>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="notes">Notes</Label>
                  <Textarea id="notes" name="notes" />
                </div>
              </div>
              <DialogFooter>
                <Button type="submit" disabled={savingPayment}>{savingPayment ? 'Saving…' : 'Record payment'}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {/* Stats Cards. One line on a phone, which opens to the cards. */}
      <PhoneSummary figures={[
        { label: "Received", value: received.isLoading ? "…" : formatNairaCompact(received.error ? totalPayments : received.total) },
        { label: "Pending", value: String(pendingPayments.length) },
        ...(failedPayments.length > 0 ? [{ label: "Failed", value: String(failedPayments.length), alert: true }] : []),
      ]}>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Received in period</CardTitle>
            <CreditCard className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold whitespace-nowrap tabular-nums">
              <StatValue loading={received.isLoading} value={formatNairaCompact(received.error ? totalPayments : received.total)} />
            </div>
            {received.isLoading
              ? <Skeleton aria-hidden className="mt-1.5 h-3.5 w-28" />
              : <p className="text-xs text-muted-foreground mt-1">{received.rows.length} payment record{received.rows.length === 1 ? '' : 's'}</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Sale payments completed</CardTitle>
            <CheckCircle className="h-4 w-4 text-green-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-green-600">{completedPayments.length}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Pending</CardTitle>
            <Clock className="h-4 w-4 text-yellow-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-yellow-600">{pendingPayments.length}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Failed</CardTitle>
            <XCircle className="h-4 w-4 text-red-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-red-600">{failedPayments.length}</div>
          </CardContent>
        </Card>
      </div>
      </PhoneSummary>

      {/* Filters. Search, then the status filter: in the row on a desktop,
          behind one Filters button on a phone. */}
      <ListToolbar
        className="md:gap-4"
        search={searchTerm}
        onSearch={setSearchTerm}
        searchPlaceholder="Search payments..."
        activeCount={statusFilter !== "all" ? 1 : 0}
        filters={[
          {
            label: "Sale payment status",
            node: (
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-48" aria-label="Sale payment status">
                  <SelectValue placeholder="Filter by status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All status</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                  <SelectItem value="completed">Completed</SelectItem>
                  <SelectItem value="failed">Failed</SelectItem>
                </SelectContent>
              </Select>
            ),
          },
        ]}
        action={
          <Button size="icon" className="shrink-0" aria-label="Record payment" onClick={() => setShowAddPayment(true)}>
            <Plus className="h-5 w-5" aria-hidden />
          </Button>
        }
      />

      {/* Everything received */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <CardTitle>Money received</CardTitle>
              <CardDescription>
                {received.isLoading
                  ? <span aria-hidden className="inline-block h-4 w-40 animate-pulse rounded-md bg-muted align-middle" />
                  : <>{receivedRows.length} record{receivedRows.length === 1 ? '' : 's'} · {formatNairaCompact(receivedTotal)}</>}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid gap-1">
                <Label htmlFor="recv-from" className="text-xs">From</Label>
                <DateInput id="recv-from" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-9 w-40" />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="recv-to" className="text-xs">To</Label>
                <DateInput id="recv-to" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="h-9 w-40" />
              </div>
              <Select value={kindFilter} onValueChange={(v) => setKindFilter(v as typeof kindFilter)}>
                <SelectTrigger className="h-9 w-44" aria-label="Type of payment"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All types</SelectItem>
                  <SelectItem value="invoice_payment">Invoice payments</SelectItem>
                  <SelectItem value="sale_payment">Sale payments</SelectItem>
                  <SelectItem value="takings">Takings</SelectItem>
                </SelectContent>
              </Select>
              <ExportMenu table={receivedExport} size="sm" className="h-9" disabled={received.isLoading || !!received.error} />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {received.error ? (
            <p role="alert" className="text-sm text-destructive py-6 text-center">
              The full list could not load: {received.error.message}. If this mentions fn_money_received, apply database migration 20261123100000_fix_list_nov23. Sale payments are still listed below.
            </p>
          ) : (
            <ResponsiveTable
              columns={receivedColumns}
              data={receivedRows}
              rowKey={(r) => `${r.kind}-${r.id}`}
              // A phone row is two lines: document and amount, then who paid,
              // when and how, and the type. Nothing here opens, so nothing is lost.
              mobileSubtitle={(r) => `${r.customer ? `${r.customer} · ` : ''}${format(new Date(r.received_on), 'd MMM yyyy')} · ${r.method.replace(/_/g, ' ')}`}
              // Takings have no document number; name who paid, not a dash.
              mobileTitle={(r) => r.document ?? r.customer ?? KIND_LABEL[r.kind]}
              mobileCompact={(r) => <Badge variant="outline" className="text-[11px]">{KIND_LABEL[r.kind]}</Badge>}
              emptyState={<p className="text-center text-muted-foreground py-8 text-sm">{received.isLoading ? 'Loading…' : 'Nothing received in this period.'}</p>}
            />
          )}
        </CardContent>
      </Card>

      {/* Sale payments: status and reconciliation */}
      <Card>
        <CardHeader>
          <CardTitle>Sale payments to reconcile</CardTitle>
          <CardDescription>
            Payments recorded against a sale. Mark pending ones completed once the money is confirmed.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ResponsiveTable
            columns={paymentColumns}
            data={filteredPayments}
            rowKey={(p) => p.id}
            mobileSubtitle={(p) => p.sale.customer_name || '—'}
            emptyState={<p className="text-center text-muted-foreground py-8 text-sm">No payments found.</p>}
          />
        </CardContent>
      </Card>
    </div>
  );
};

export default Payments;