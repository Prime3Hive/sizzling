import { DateInput } from "@/components/ui/date-input";
import { useRef, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { useRoles } from "@/hooks/useRoles";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Printer, FileCheck, Edit, XCircle, CheckCircle2, Users, Building2,
  Download, Archive, ArchiveRestore, Loader2, Banknote, MoreHorizontal,
} from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { format } from "date-fns";
import { formatNairaCompact } from "@/lib/currency";
import {
  type Invoice,
  STATUS_LABELS, TYPE_LABELS, PAYMENT_STATUS_LABELS,
} from "@/types/invoices";
import InvoicePrintView from "./InvoicePrintView";
import { todayLagos } from "@/lib/dates";

import { CreditNoteDialog } from "@/components/invoices/CreditNoteDialog";
import InvoiceShareMenu from "./InvoiceShareMenu";
import { formatDate } from "@/lib/dates";
import { RecordHistory } from "@/components/RecordHistory";
import { printHtml } from "@/lib/printHtml";
import { fetchInvoiceItems } from "@/hooks/useInvoiceItems";
import { useInventorySettings } from "@/hooks/useInventorySettings";
import { findStockShortfall, type ShortLine } from "@/lib/stockShortfall";
import { StockShortfallDialog } from "./StockShortfallDialog";
import { InvoiceEditBanner, RequestEditDialog, useInvoiceEditState } from "./InvoiceEditRequests";
import { statusLabel } from '@/components/shell/ui';

interface Props {
  invoice: Invoice | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit?: (invoice: Invoice) => void;
  /** Start a new document from this one (offered on a cancelled document). */
  onCopy?: (invoice: Invoice) => void;
}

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

export default function InvoiceViewDialog({ invoice, open, onOpenChange, onEdit, onCopy }: Props) {
  const { user } = useAuth();
  const { hasPermission } = useRoles();
  // Cancelling an issued invoice needs Full control; the database refuses it
  // otherwise (trg_guard_invoice_cancel), so the button is not offered.
  const canCancelIssued = hasPermission('invoices', 'update');
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const printRef = useRef<HTMLDivElement>(null);
  const [auditNames, setAuditNames] = useState<Record<string, string>>({});
  const [showConvertConfirm, setShowConvertConfirm] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [showCreditNote, setShowCreditNote] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showRequestEdit, setShowRequestEdit] = useState(false);
  // Converting takes the items out of stock: ask first if any would go below zero.
  const [shortfall, setShortfall] = useState<ShortLine[] | null>(null);
  const { settings: invSettings } = useInventorySettings();
  // Quotation: always. Issued: until it is paid; after that an admin, or the
  // person whose request an admin approved. Cancelled: never.
  const editState = useInvoiceEditState(invoice);
  const [recordingPayment, setRecordingPayment] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  // New-payment form. `wht` is tax withheld at source by corporate/government
  // customers (5%/10%) — it settles the receivable alongside the cash received.
  const [payForm, setPayForm] = useState({
    amount: "", wht: "", date: todayLagos(), method: "bank_transfer", reference: "",
  });

  // Reset the new-payment form when the viewed invoice changes
  useEffect(() => {
    setPayForm({ amount: "", wht: "", date: todayLagos(), method: "bank_transfer", reference: "" });
  }, [invoice?.id]);

  // Dated payment history for this invoice
  const { data: invoicePayments = [] } = useQuery({
    queryKey: ["invoice-payments", invoice?.id],
    enabled: !!invoice?.id,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("invoice_payments")
        .select("id, amount, wht_amount, payment_date, payment_method, reference")
        .eq("invoice_id", invoice!.id)
        .order("payment_date", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  // Fetch full names for created_by / updated_by
  useEffect(() => {
    if (!invoice) return;
    const ids = [...new Set([invoice.created_by, invoice.updated_by].filter(Boolean))] as string[];
    if (ids.length === 0) return;
    supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", ids)
      .then(({ data }) => {
        if (!data) return;
        const map: Record<string, string> = {};
        data.forEach((p) => { if (p.user_id) map[p.user_id] = p.full_name ?? "Unknown"; });
        setAuditNames(map);
      });
  }, [invoice?.id, invoice?.created_by, invoice?.updated_by]);

  // Convert quotation → invoice
  const convertMutation = useMutation({
    mutationFn: async () => {
      if (!invoice) throw new Error("No invoice");
      const prefix = invoice.invoice_type === "event" ? "EVI" : "DSI";
      const { data: numData, error: numErr } = await supabase.rpc(
        "generate_invoice_number",
        { p_prefix: prefix }
      );
      if (numErr) throw numErr;

      const { error } = await supabase
        .from("invoices")
        .update({
          status: "invoice",
          invoice_number: numData as string,
          converted_at: new Date().toISOString(),
          updated_by: user?.id ?? null,
        })
        .eq("id", invoice.id);
      if (error) throw error;
      return numData as string;
    },
    onSuccess: (invoiceNum) => {
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      toast({
        title: "Converted to invoice",
        description: `Invoice ${invoiceNum} has been issued.`,
      });
      onOpenChange(false);
    },
    onError: (err: any) => {
      toast({ title: "Conversion failed", description: err.message, variant: "destructive" });
    },
  });

  // Cancel invoice/quotation
  const cancelMutation = useMutation({
    mutationFn: async () => {
      if (!invoice) throw new Error("No invoice");
      const { data, error } = await supabase
        .from("invoices")
        .update({ status: "cancelled", updated_by: user?.id ?? null })
        .eq("id", invoice.id)
        .select("id");
      if (error) throw error;
      // Row-level security refuses by matching no rows, without an error.
      if (!data?.length) throw new Error("You don't have permission to cancel this document.");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      toast({ title: "Cancelled", description: "Document has been cancelled." });
      onOpenChange(false);
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  // Archive / unarchive a cancelled invoice
  const archiveMutation = useMutation({
    mutationFn: async (archive: boolean) => {
      if (!invoice) throw new Error("No invoice");
      const { error } = await supabase
        .from("invoices")
        .update({ archived: archive, updated_by: user?.id ?? null })
        .eq("id", invoice.id);
      if (error) throw error;
    },
    onSuccess: (_, archive) => {
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      toast({ title: archive ? "Invoice archived" : "Invoice restored from archive" });
      onOpenChange(false);
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  // Revenue is now posted to the finance ledger automatically by a DB trigger
  // the moment an invoice's status becomes 'invoice' (see fn_ledger_post_invoice),
  // so there is no manual "Record in Finance" step or flag to maintain here.

  if (!invoice) return null;

  const isQuotation = invoice.status === "quotation";
  const isInvoice = invoice.status === "invoice";
  const isCancelled = invoice.status === "cancelled";

  // Credit notes reduce what is owed, the same as payments.
  const amountCredited = Number((invoice as any).amount_credited ?? 0);
  const balanceDue = Math.max(Number(invoice.total_amount) - Number(invoice.amount_paid ?? 0) - amountCredited, 0);
  // An invoice with money or credit against it is corrected by credit note, never cancelled.
  const hasSettlement = Number(invoice.amount_paid ?? 0) > 0 || amountCredited > 0;

  // Record a dated payment. Inserts into invoice_payments (a DB trigger keeps
  // invoices.amount_paid / payment_status in sync) and mirrors a dated receipt
  // into the finance ledger — independent of "Record in Finance".
  const recordPayment = async () => {
    const amt = parseFloat(payForm.amount) || 0;
    const wht = parseFloat(payForm.wht) || 0;
    if (amt <= 0) {
      toast({ title: "Enter a valid amount", variant: "destructive" });
      return;
    }
    if (amt + wht > balanceDue + 0.005) {
      toast({ title: "Amount exceeds balance due", description: `Cash + WHT must not exceed the balance due of ${formatNairaCompact(balanceDue)}.`, variant: "destructive" });
      return;
    }
    if (!payForm.date) {
      toast({ title: "Pick a payment date", variant: "destructive" });
      return;
    }
    setRecordingPayment(true);
    try {
      // The Finance-Feed receipt row and the double-entry journal are both
      // posted by DB triggers on invoice_payments (audit fix B7) — a single
      // atomic insert here, nothing else to mirror from the browser.
      const { error: payErr } = await (supabase as any).from("invoice_payments").insert({
        invoice_id: invoice.id,
        amount: amt,
        wht_amount: wht,
        payment_date: payForm.date,
        payment_method: payForm.method,
        reference: payForm.reference.trim() || null,
        recorded_by: user?.id ?? null,
      });
      if (payErr) throw payErr;

      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      queryClient.invalidateQueries({ queryKey: ["invoice-payments", invoice.id] });
      queryClient.invalidateQueries({ queryKey: ["finance-ledger"] });
      setPayForm({ amount: "", wht: "", date: todayLagos(), method: "bank_transfer", reference: "" });
      toast({ title: "Payment recorded", description: `${formatNairaCompact(amt)} recorded.` });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setRecordingPayment(false);
    }
  };

  // A real text PDF (selectable, small), not a picture of the screen.
  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    try {
      const { downloadInvoicePdf } = await import("@/lib/invoicePdf");
      await downloadInvoicePdf(invoice, invoice.items ?? await fetchInvoiceItems(invoice.id));
    } catch (err: any) {
      toast({ title: "PDF generation failed", description: err.message, variant: "destructive" });
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handlePrint = () => {
    const el = printRef.current;
    if (!el) return;
    // printHtml copes with a phone: it does not close the print tab before
    // printing has started, and prints from this page when no tab can open.
    const ok = printHtml(el.innerHTML, {
      title: String(invoice.invoice_number ?? invoice.quotation_number ?? "Invoice"),
      styles: `
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: Arial, sans-serif; }
        body { padding: 24px; color: #111; }
        table { width: 100%; border-collapse: collapse; }
        th, td { padding: 8px 10px; text-align: left; }
        th { background: #f4f4f4; font-size: 12px; }
        td { font-size: 13px; border-bottom: 1px solid #eee; }
        .text-right { text-align: right; }
        .font-bold { font-weight: 700; }
        .totals-row { border-top: 2px solid #333; }
        @media print { body { padding: 0; } }
      `,
    });
    if (!ok) {
      toast({
        title: "Couldn't open the print view",
        description: "This device would not print from the page. Use Download PDF and print that.",
        variant: "destructive",
      });
    }
  };

  const displayNumber = invoice.invoice_number ?? invoice.quotation_number;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        {/* The single column is minmax(0,1fr): without it the grid track grows to
            the widest child (the line-item table) and the sheet ends up wider
            than a phone screen. Wide content scrolls inside its own box. */}
        <DialogContent className="max-w-3xl grid-cols-[minmax(0,1fr)] overflow-x-hidden">
          <DialogHeader>
            <div className="flex items-start justify-between gap-x-3 gap-y-2 flex-wrap">
              <div className="min-w-0">
                <DialogTitle className="text-xl leading-tight [overflow-wrap:anywhere]">{displayNumber}</DialogTitle>
                <p className="text-sm text-muted-foreground mt-0.5">
                  {TYPE_LABELS[invoice.invoice_type]} · Issued {format(new Date(invoice.issue_date), "d MMM yyyy")}
                </p>
              </div>
              <div className="flex gap-2 flex-wrap">
                <Badge variant="outline" className={STATUS_BADGE[invoice.status]}>
                  {STATUS_LABELS[invoice.status]}
                </Badge>
                <Badge variant="outline" className={PAYMENT_BADGE[invoice.payment_status]}>
                  {PAYMENT_STATUS_LABELS[invoice.payment_status]}
                </Badge>
              </div>
            </div>
          </DialogHeader>

          {isInvoice && <InvoiceEditBanner invoice={invoice} />}

          {/* References */}
          <div className="rounded-lg bg-muted/40 p-3 text-sm space-y-1">
            <div className="grid grid-cols-2 gap-x-6">
              <span className="text-muted-foreground">Quotation no.</span>
              <span className="font-mono font-medium [overflow-wrap:anywhere]">{invoice.quotation_number}</span>
            </div>
            {invoice.invoice_number && (
              <div className="grid grid-cols-2 gap-x-6">
                <span className="text-muted-foreground">Invoice no.</span>
                <span className="font-mono font-medium [overflow-wrap:anywhere]">{invoice.invoice_number}</span>
              </div>
            )}
            {invoice.converted_at && (
              <div className="grid grid-cols-2 gap-x-6">
                <span className="text-muted-foreground">Converted on</span>
                <span>{format(new Date(invoice.converted_at), "d MMM yyyy")}</span>
              </div>
            )}
            {invoice.status !== "quotation" && (invoice as any).due_date && (
              <div className="grid grid-cols-2 gap-x-6">
                <span className="text-muted-foreground">Due date</span>
                <span>{formatDate((invoice as any).due_date)}</span>
              </div>
            )}
            {invoice.status === "quotation" && invoice.valid_until && (
              <div className="grid grid-cols-2 gap-x-6">
                <span className="text-muted-foreground">Valid until</span>
                <span>{format(new Date(invoice.valid_until), "d MMM yyyy")}</span>
              </div>
            )}
          </div>

          {/* Customer */}
          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              Customer
            </h3>
            <div className="text-sm space-y-0.5 [overflow-wrap:anywhere]">
              <p className="font-semibold">{invoice.customer_name}</p>
              {invoice.customer_email && <p className="text-muted-foreground">{invoice.customer_email}</p>}
              {invoice.customer_phone && <p className="text-muted-foreground">{invoice.customer_phone}</p>}
              {invoice.customer_address && <p className="text-muted-foreground">{invoice.customer_address}</p>}
            </div>
          </section>

          {/* Event details */}
          {invoice.invoice_type === "event" && (invoice.event_name || invoice.event_date || invoice.event_venue) && (
            <>
              <Separator />
              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                  Event details
                </h3>
                <div className="text-sm grid grid-cols-2 gap-x-6 gap-y-1 [overflow-wrap:anywhere]">
                  {invoice.event_name && (
                    <>
                      <span className="text-muted-foreground">Event</span>
                      <span>{invoice.event_name}</span>
                    </>
                  )}
                  {invoice.event_date && (
                    <>
                      <span className="text-muted-foreground">Date</span>
                      <span>{format(new Date(invoice.event_date), "d MMM yyyy")}</span>
                    </>
                  )}
                  {invoice.event_venue && (
                    <>
                      <span className="text-muted-foreground">Venue</span>
                      <span>{invoice.event_venue}</span>
                    </>
                  )}
                  {invoice.number_of_guests != null && (
                    <>
                      <span className="text-muted-foreground">Guests</span>
                      <span>{invoice.number_of_guests.toLocaleString()}</span>
                    </>
                  )}
                </div>
              </section>
            </>
          )}

          {/* Line items */}
          <Separator />
          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              {invoice.invoice_type === "event" ? "Services & packages" : "Items"}
            </h3>
            {/* The table keeps a readable width and scrolls sideways in this box
                on a phone instead of stretching the sheet. */}
            <div className="rounded-lg border overflow-x-auto overscroll-x-contain">
              <table className="w-full min-w-[30rem] text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="text-left p-2 pl-3 font-medium">Description</th>
                    <th className="text-right p-2 font-medium">Qty</th>
                    <th className="text-left p-2 font-medium">Unit</th>
                    <th className="text-right p-2 font-medium">Unit price</th>
                    <th className="text-right p-2 pr-3 font-medium">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {invoice.items === undefined && (
                    <tr><td colSpan={6} className="px-3 py-4 text-center text-sm text-muted-foreground" role="status">Loading the lines…</td></tr>
                  )}
                  {(invoice.items ?? []).map((item, idx) => (
                    <tr key={item.id ?? idx} className="border-t">
                      <td className="p-2 pl-3">
                        <p className="font-medium">{item.description}</p>
                        {item.item_details && (
                          <ul className="mt-1 space-y-0.5">
                            {item.item_details.split("\n").filter(Boolean).map((line, i) => (
                              <li key={i} className="text-xs text-muted-foreground flex gap-1.5 items-start">
                                <span className="mt-0.5 shrink-0">·</span>
                                <span>{line.replace(/^[-•·]\s*/, "")}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="p-2 text-right align-top">{item.quantity}</td>
                      <td className="p-2 align-top">{item.unit}</td>
                      <td className="p-2 text-right align-top whitespace-nowrap tabular-nums">{formatNairaCompact(item.unit_price)}</td>
                      <td className="p-2 pr-3 text-right font-medium align-top whitespace-nowrap tabular-nums">{formatNairaCompact(item.total_price)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Waiter row (event) */}
            {invoice.invoice_type === "event" && invoice.waiter_required && invoice.waiter_total > 0 && (
              <div className="mt-2 rounded-lg border border-dashed bg-muted/20 p-3 flex items-center gap-3 text-sm">
                <Users className="h-4 w-4 text-muted-foreground shrink-0" />
                <span className="min-w-0 flex-1 font-medium">
                  Waiter service
                  {invoice.number_of_waiters != null && invoice.cost_per_waiter != null && (
                    <span className="font-normal text-muted-foreground ml-2">
                      ({invoice.number_of_waiters} waiters × {formatNairaCompact(invoice.cost_per_waiter)})
                    </span>
                  )}
                </span>
                <span className="shrink-0 font-semibold whitespace-nowrap tabular-nums">{formatNairaCompact(invoice.waiter_total)}</span>
              </div>
            )}
          </section>

          {/* Totals */}
          <div className="rounded-lg bg-muted/40 p-4 space-y-1.5 text-sm ml-auto w-full sm:w-80 tabular-nums [&>div]:gap-3 [&>div>span:last-child]:shrink-0 [&>div>span:last-child]:whitespace-nowrap">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Items subtotal</span>
              <span>{formatNairaCompact(invoice.subtotal - (invoice.waiter_total ?? 0))}</span>
            </div>
            {(invoice.waiter_total ?? 0) > 0 && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Waiter service</span>
                <span>{formatNairaCompact(invoice.waiter_total)}</span>
              </div>
            )}
            {invoice.discount_amount > 0 && (
              <div className="flex justify-between text-destructive">
                <span>Discount ({invoice.discount_percent}%)</span>
                <span>− {formatNairaCompact(invoice.discount_amount)}</span>
              </div>
            )}
            {invoice.service_charge_amount > 0 && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Service charge ({invoice.service_charge_percent}%)</span>
                <span>{formatNairaCompact(invoice.service_charge_amount)}</span>
              </div>
            )}
            {invoice.tax_amount > 0 && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Tax / VAT ({invoice.tax_percent}%)</span>
                <span>{formatNairaCompact(invoice.tax_amount)}</span>
              </div>
            )}
            <Separator />
            <div className="flex justify-between font-bold text-base">
              <span>Total</span>
              <span>{formatNairaCompact(invoice.total_amount)}</span>
            </div>
            {hasSettlement && (
              <>
                {invoice.amount_paid > 0 && (
                  <div className="flex justify-between text-green-700">
                    <span>Amount paid</span>
                    <span>{formatNairaCompact(invoice.amount_paid)}</span>
                  </div>
                )}
                {amountCredited > 0 && (
                  <div className="flex justify-between text-green-700">
                    <span>Credit notes</span>
                    <span>{formatNairaCompact(amountCredited)}</span>
                  </div>
                )}
                <div className="flex justify-between font-semibold">
                  <span>Balance due</span>
                  <span>{formatNairaCompact(balanceDue)}</span>
                </div>
              </>
            )}
          </div>

          {/* Who changed what, and when */}
          <div className="text-sm">
            <button type="button" className="font-medium text-primary underline-offset-4 hover:underline"
              aria-expanded={showHistory} onClick={() => setShowHistory((v) => !v)}>
              {showHistory ? "Hide change history" : "Show change history"}
            </button>
            {showHistory && <div className="mt-2"><RecordHistory table="invoices" recordId={invoice.id} /></div>}
          </div>

          {/* Notes & Terms */}
          {(invoice.notes || invoice.terms) && (
            <>
              <Separator />
              <section className="text-sm space-y-2">
                {invoice.notes && (
                  <div>
                    <p className="font-semibold text-xs uppercase tracking-wide text-muted-foreground mb-1">Notes</p>
                    <p className="text-muted-foreground whitespace-pre-wrap">{invoice.notes}</p>
                  </div>
                )}
                {invoice.terms && (
                  <div>
                    <p className="font-semibold text-xs uppercase tracking-wide text-muted-foreground mb-1">Terms</p>
                    <p className="text-muted-foreground whitespace-pre-wrap">{invoice.terms}</p>
                  </div>
                )}
              </section>
            </>
          )}

          {/* Account details */}
          {(invoice.bank_name || invoice.account_number || invoice.account_name) && (
            <>
              <Separator />
              <section>
                <div className="flex items-center gap-2 mb-2">
                  <Building2 className="h-4 w-4 text-muted-foreground" />
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Payment account
                  </h3>
                </div>
                <div className="rounded-lg border bg-muted/20 p-3 text-sm grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {invoice.bank_name && (
                    <div>
                      <p className="text-xs text-muted-foreground mb-0.5">Bank</p>
                      <p className="font-semibold">{invoice.bank_name}</p>
                    </div>
                  )}
                  {invoice.account_number && (
                    <div>
                      <p className="text-xs text-muted-foreground mb-0.5">Account no.</p>
                      <p className="font-mono font-semibold tracking-wider [overflow-wrap:anywhere]">{invoice.account_number}</p>
                    </div>
                  )}
                  {invoice.account_name && (
                    <div>
                      <p className="text-xs text-muted-foreground mb-0.5">Account name</p>
                      <p className="font-semibold">{invoice.account_name}</p>
                    </div>
                  )}
                </div>
              </section>
            </>
          )}

          {/* Payments (invoice only) */}
          {isInvoice && (
            <>
              <Separator />
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Payments
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    Balance due:{" "}
                    <span className="font-semibold text-foreground">{formatNairaCompact(balanceDue)}</span>
                  </span>
                </div>

                {/* Dated payment history */}
                {invoicePayments.length > 0 && (
                  <div className="rounded-lg border divide-y">
                    {invoicePayments.map((p: any) => (
                      <div key={p.id} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-2 text-sm">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <Banknote className="h-3.5 w-3.5 text-green-600 shrink-0" />
                          <span className="text-muted-foreground whitespace-nowrap">
                            {format(new Date(p.payment_date), "d MMM yyyy")}
                          </span>
                          {p.payment_method && (
                            <Badge variant="outline" className="text-xs">
                              {statusLabel(String(p.payment_method))}
                            </Badge>
                          )}
                          {p.reference && (
                            <span className="text-xs text-muted-foreground truncate">· {p.reference}</span>
                          )}
                        </div>
                        <span className="font-semibold shrink-0">
                          {formatNairaCompact(Number(p.amount))}
                          {Number(p.wht_amount ?? 0) > 0 && (
                            <span className="text-xs text-muted-foreground font-normal ml-1">
                              +{formatNairaCompact(Number(p.wht_amount))} WHT
                            </span>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Record a new payment (only while a balance remains) */}
                {balanceDue > 0.005 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end rounded-lg border bg-muted/20 p-3">
                    <div className="space-y-1">
                      <Label className="text-xs">Amount received (₦)</Label>
                      <Input
                        className="h-8 text-xs" type="number" min="0" step="0.01"
                        placeholder={String(balanceDue)}
                        value={payForm.amount}
                        onChange={(e) => setPayForm(f => ({ ...f, amount: e.target.value }))}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs" title="Withholding tax deducted at source by corporate/government customers — also settles the balance">
                        WHT withheld (₦)
                      </Label>
                      <Input
                        className="h-8 text-xs" type="number" min="0" step="0.01"
                        placeholder="0"
                        value={payForm.wht}
                        onChange={(e) => setPayForm(f => ({ ...f, wht: e.target.value }))}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Date</Label>
                      <DateInput
                        className="h-8 text-xs" 
                        value={payForm.date}
                        onChange={(e) => setPayForm(f => ({ ...f, date: e.target.value }))}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Method</Label>
                      <Select value={payForm.method} onValueChange={(v) => setPayForm(f => ({ ...f, method: v }))}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="cash">Cash</SelectItem>
                          <SelectItem value="bank_transfer">Bank transfer</SelectItem>
                          <SelectItem value="card">Card</SelectItem>
                          <SelectItem value="pos">POS</SelectItem>
                          <SelectItem value="cheque">Cheque</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Reference</Label>
                      <Input
                        className="h-8 text-xs" placeholder="Optional"
                        value={payForm.reference}
                        onChange={(e) => setPayForm(f => ({ ...f, reference: e.target.value }))}
                      />
                    </div>
                    <div className="col-span-2 sm:col-span-5">
                      <Button size="sm" className="h-8 w-full sm:w-auto" onClick={recordPayment} disabled={recordingPayment}>
                        {recordingPayment ? "Recording…" : "Record payment"}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-green-700 dark:text-green-400 flex items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Fully paid.
                  </p>
                )}
              </section>
            </>
          )}

          {/* Internal audit trail — not shown on print */}
          <Separator />
          <section className="text-xs text-muted-foreground space-y-1">
            <p className="font-semibold uppercase tracking-wide text-xs mb-1.5">Audit trail</p>
            <div className="flex flex-wrap gap-x-1.5">
              <span className="shrink-0">Created by:</span>
              <span className="font-medium text-foreground">
                {invoice.created_by
                  ? (auditNames[invoice.created_by] ?? "Loading…")
                  : "—"}
              </span>
              <span className="text-muted-foreground/60">·</span>
              <span>{format(new Date(invoice.created_at), "d MMM yyyy, HH:mm")}</span>
            </div>
            {invoice.updated_by && (
              <div className="flex flex-wrap gap-x-1.5">
                <span className="shrink-0">Last edited by:</span>
                <span className="font-medium text-foreground">
                  {auditNames[invoice.updated_by] ?? "Loading…"}
                </span>
                <span className="text-muted-foreground/60">·</span>
                <span>{format(new Date(invoice.updated_at), "d MMM yyyy, HH:mm")}</span>
              </div>
            )}
          </section>

          {/* Off-screen print template — must be laid out (not display:none) for
              html2canvas to measure it.

              Portalled to <body> on purpose: DialogContent is both
              `transform: translate(-50%,-50%)` and `overflow-y: auto`, and
              html2canvas cannot reliably capture a node whose ancestor is
              transformed or clipping it — which is why the export came back
              blank. At body level the template has a clean containing block. */}
          {createPortal(
            <div
              aria-hidden
              style={{ position: "absolute", left: "-9999px", top: 0, width: 794, pointerEvents: "none" }}
            >
              <div ref={printRef}>
                <InvoicePrintView invoice={invoice} />
              </div>
            </div>,
            document.body,
          )}

          {/* One primary action and a More menu, in a single row, so the bar
              takes about 60px of a phone screen instead of a stack of five
              buttons. Cancelling is in the menu and still asks first. */}
          <DialogFooter className="flex-row items-center justify-end gap-2 max-sm:pt-2 max-sm:pb-[max(0.5rem,env(safe-area-inset-bottom))] max-sm:[&>*]:h-11">
            <InvoiceShareMenu invoice={invoice} />
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="!w-auto shrink-0">
                  <MoreHorizontal className="h-4 w-4 mr-1.5" aria-hidden /> More
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top" className="min-w-52">
                <DropdownMenuItem onSelect={handlePrint}>
                  <Printer className="h-4 w-4 mr-2" aria-hidden /> Print
                </DropdownMenuItem>
                {isQuotation && (
                  <DropdownMenuItem onSelect={handleDownloadPdf} disabled={downloadingPdf}>
                    <Download className="h-4 w-4 mr-2" aria-hidden /> Download PDF
                  </DropdownMenuItem>
                )}
                {editState.canEdit && onEdit && (
                  <DropdownMenuItem onSelect={() => { onOpenChange(false); onEdit(invoice); }}>
                    <Edit className="h-4 w-4 mr-2" aria-hidden /> Edit
                  </DropdownMenuItem>
                )}
                {editState.canRequest && (
                  <DropdownMenuItem onSelect={() => setShowRequestEdit(true)}>
                    <Edit className="h-4 w-4 mr-2" aria-hidden /> Ask to edit
                  </DropdownMenuItem>
                )}
                {isCancelled && onCopy && (
                  <DropdownMenuItem onSelect={() => { onOpenChange(false); onCopy(invoice); }}>
                    <FileCheck className="h-4 w-4 mr-2" aria-hidden /> Copy to a new document
                  </DropdownMenuItem>
                )}
                {isCancelled && (
                  <DropdownMenuItem
                    disabled={archiveMutation.isPending}
                    onSelect={() => archiveMutation.mutate(!invoice.archived)}
                  >
                    {invoice.archived
                      ? <><ArchiveRestore className="h-4 w-4 mr-2" aria-hidden /> Restore from archive</>
                      : <><Archive className="h-4 w-4 mr-2" aria-hidden /> Archive</>}
                  </DropdownMenuItem>
                )}
                {isInvoice && (
                  <DropdownMenuItem onSelect={() => setShowCreditNote(true)}>
                    <Edit className="h-4 w-4 mr-2" aria-hidden /> Raise credit note
                  </DropdownMenuItem>
                )}
                {(isQuotation || (isInvoice && !hasSettlement && canCancelIssued)) && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-destructive focus:text-destructive"
                      onSelect={() => setShowCancelConfirm(true)}
                    >
                      <XCircle className="h-4 w-4 mr-2" aria-hidden />
                      {isQuotation ? "Cancel quotation" : "Cancel invoice"}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            {isQuotation ? (
              <Button className="max-sm:flex-1" onClick={() => setShowConvertConfirm(true)}>
                <FileCheck className="h-4 w-4 mr-1.5" aria-hidden /> Convert to invoice
              </Button>
            ) : (
              <Button className="max-sm:flex-1" onClick={handleDownloadPdf} disabled={downloadingPdf}>
                {downloadingPdf
                  ? <><Loader2 className="h-4 w-4 mr-1.5 animate-spin" aria-hidden /> Generating…</>
                  : <><Download className="h-4 w-4 mr-1.5" aria-hidden /> Download PDF</>
                }
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {isInvoice && (
        <CreditNoteDialog
          open={showCreditNote} onOpenChange={setShowCreditNote}
          invoice={invoice as any}
          onDone={() => onOpenChange(false)}
        />
      )}

      {isInvoice && (
        <RequestEditDialog invoice={invoice} open={showRequestEdit} onOpenChange={setShowRequestEdit} />
      )}

      {/* Convert confirm */}
      <AlertDialog open={showConvertConfirm} onOpenChange={setShowConvertConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Convert to invoice?</AlertDialogTitle>
            <AlertDialogDescription>
              This will issue a formal invoice number ({invoice.invoice_type === "event" ? "EVI" : "DSI"}-…)
              and change the status to <strong>Invoice</strong>. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                setShowConvertConfirm(false);
                try {
                  const short = await findStockShortfall(invoice.items ?? await fetchInvoiceItems(invoice.id));
                  if (short.length > 0) { setShortfall(short); return; }
                } catch {
                  // Stock could not be read. The database still applies its own rule.
                }
                convertMutation.mutate();
              }}
            >
              <CheckCircle2 className="h-4 w-4 mr-1.5" /> Yes, Convert
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <StockShortfallDialog
        short={shortfall}
        allowed={invSettings.allow_negative_stock}
        onCancel={() => setShortfall(null)}
        onConfirm={() => { setShortfall(null); convertMutation.mutate(); }}
      />

      {/* Cancel confirm */}
      <AlertDialog open={showCancelConfirm} onOpenChange={setShowCancelConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this {invoice.status}?</AlertDialogTitle>
            <AlertDialogDescription>
              {displayNumber} will be marked as cancelled and can no longer be acted on.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { setShowCancelConfirm(false); cancelMutation.mutate(); }}
            >
              Yes, cancel it
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
