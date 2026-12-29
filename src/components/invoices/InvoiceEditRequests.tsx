// When an invoice can be edited, and the request an admin must approve before
// a paid one is. The rules live in the database (migration
// 20261229100000_invoice_edit_rules); this file shows them and asks.
//
//   quotation               edited directly
//   issued, not fully paid  edited by anyone who can edit invoices
//   issued, fully paid      an admin, or the person whose request an admin approved
//   cancelled               never; it is copied to a new document instead
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clock, Lock, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRoles } from "@/hooks/useRoles";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDate } from "@/lib/dates";
import type { Invoice } from "@/types/invoices";

export interface InvoiceEditRequest {
  id: string;
  invoice_id: string;
  requested_by: string;
  reason: string;
  status: "pending" | "approved" | "refused" | "used";
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
}

const db = supabase as any;
/** The table or function is not there: the migration has not been applied. */
const notInstalled = (e: any) =>
  ["PGRST202", "PGRST205", "42P01", "42883"].includes(e?.code) || /does not exist|could not find/i.test(e?.message ?? "");
const NEEDS_MIGRATION = "This needs database migration 20261229100000_invoice_edit_rules.";

/** The open request (waiting or approved) for one invoice, if any. */
export function useInvoiceEditState(invoice: Invoice | null) {
  const { user } = useAuth();
  const { isAdmin } = useRoles();
  const paid = invoice?.status === "invoice" && invoice.payment_status === "paid";

  const { data: request = null } = useQuery({
    queryKey: ["invoice-edit-request", invoice?.id],
    enabled: !!invoice?.id && paid,
    staleTime: 30_000,
    retry: false,
    queryFn: async (): Promise<InvoiceEditRequest | null> => {
      const { data, error } = await db
        .from("invoice_edit_requests")
        .select("id, invoice_id, requested_by, reason, status, decided_by, decided_at, decision_note, created_at")
        .eq("invoice_id", invoice!.id)
        .in("status", ["pending", "approved"])
        .maybeSingle();
      if (error) { if (notInstalled(error)) return null; throw error; }
      return data;
    },
  });

  const approvedForMe = request?.status === "approved" && request.requested_by === user?.id;
  return {
    /** Fully paid, so not open to edit without an admin. */
    paid,
    request,
    /** Show Edit. */
    canEdit: !!invoice && (invoice.status === "quotation"
      || (invoice.status === "invoice" && (!paid || isAdmin || approvedForMe))),
    /** Show "Ask to edit". */
    canRequest: paid && !isAdmin && !request,
  };
}

/** The line under the invoice heading that says where an edit request stands. */
export function InvoiceEditBanner({ invoice }: { invoice: Invoice }) {
  const { user } = useAuth();
  const { isAdmin } = useRoles();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { paid, request } = useInvoiceEditState(invoice);
  const [note, setNote] = useState("");

  const decide = useMutation({
    mutationFn: async (approve: boolean) => {
      const { error } = await db.rpc("decide_invoice_edit", { p_request_id: request!.id, p_approve: approve, p_note: note.trim() || null });
      if (error) throw new Error(notInstalled(error) ? NEEDS_MIGRATION : error.message);
      return approve;
    },
    onSuccess: (approve) => {
      setNote("");
      queryClient.invalidateQueries({ queryKey: ["invoice-edit-request", invoice.id] });
      queryClient.invalidateQueries({ queryKey: ["invoice-edit-requests-pending"] });
      toast({ title: approve ? "Edit approved" : "Edit refused", description: approve ? "The person who asked can now edit this invoice once." : undefined });
    },
    onError: (e: Error) => toast({ title: "Could not save the decision", description: e.message, variant: "destructive" }),
  });

  if (!paid) return null;

  if (!request) {
    return (
      <p className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
        <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        {isAdmin
          ? "Paid in full. You can still edit it, with a reason that is kept on record."
          : "Paid in full, so it is locked. An admin must approve an edit."}
      </p>
    );
  }

  const mine = request.requested_by === user?.id;
  if (request.status === "approved") {
    return (
      <p className="flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950/40 dark:text-green-200">
        <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        {mine ? "Your edit was approved. You can edit this invoice once." : "An edit has been approved for the person who asked."}
      </p>
    );
  }

  // Waiting.
  return (
    <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
      <p className="flex items-start gap-2 font-medium">
        <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        {mine ? "Your request to edit is waiting for an admin." : `Edit requested on ${formatDate(request.created_at)}.`}
      </p>
      <p className="pl-6 [overflow-wrap:anywhere]">{request.reason}</p>
      {isAdmin && !mine && (
        <div className="space-y-2 pl-6">
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder="A note for the person who asked (needed to refuse)"
            aria-label="Decision note"
            className="bg-background"
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate(true)}>
              <Check className="mr-1.5 h-4 w-4" aria-hidden />Approve
            </Button>
            <Button size="sm" variant="outline" disabled={decide.isPending || note.trim().length < 5} onClick={() => decide.mutate(false)}>
              <X className="mr-1.5 h-4 w-4" aria-hidden />Refuse
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Ask an admin for leave to edit a paid invoice. */
export function RequestEditDialog({ invoice, open, onOpenChange }: { invoice: Invoice; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const number = invoice.invoice_number ?? invoice.quotation_number;

  const ask = useMutation({
    mutationFn: async () => {
      const { error } = await db.rpc("request_invoice_edit", { p_invoice_id: invoice.id, p_reason: reason.trim() });
      if (error) throw new Error(notInstalled(error) ? NEEDS_MIGRATION : error.message);
    },
    onSuccess: () => {
      setReason("");
      queryClient.invalidateQueries({ queryKey: ["invoice-edit-request", invoice.id] });
      queryClient.invalidateQueries({ queryKey: ["invoice-edit-requests-pending"] });
      toast({ title: "Request sent", description: "An admin will approve or refuse it." });
      onOpenChange(false);
    },
    onError: (e: Error) => toast({ title: "Could not send the request", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ask to edit {number}</DialogTitle>
          <DialogDescription>
            This invoice has been paid, so an admin must approve the edit. Say what needs to change and why.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="edit-request-reason">What needs to change</Label>
          <Textarea id="edit-request-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3}
            placeholder="e.g. The customer's address is wrong; it should be 4 Ogbu Close." />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={ask.isPending || reason.trim().length < 10} onClick={() => ask.mutate()}>
            {ask.isPending ? "Sending…" : "Send request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** For admins, on the invoices page: the edit requests waiting for a decision. */
export function PendingEditRequests({ numberOf, onOpen }: { numberOf: (invoiceId: string) => string | undefined; onOpen: (invoiceId: string) => void }) {
  const { isAdmin } = useRoles();
  const { data: waiting = [] } = useQuery({
    queryKey: ["invoice-edit-requests-pending"],
    enabled: isAdmin,
    staleTime: 60_000,
    retry: false,
    queryFn: async (): Promise<InvoiceEditRequest[]> => {
      const { data, error } = await db
        .from("invoice_edit_requests")
        .select("id, invoice_id, requested_by, reason, status, decided_by, decided_at, decision_note, created_at")
        .eq("status", "pending")
        .order("created_at", { ascending: true })
        .limit(20);
      if (error) { if (notInstalled(error)) return []; throw error; }
      return data ?? [];
    },
  });
  // Three at a time: on a phone a long list here pushed the invoices off the screen.
  const [showAll, setShowAll] = useState(false);
  if (!isAdmin || waiting.length === 0) return null;
  const shown = showAll ? waiting : waiting.slice(0, 3);

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
      <p className="flex items-center gap-2 font-semibold">
        <Clock className="h-4 w-4 shrink-0" aria-hidden />
        {waiting.length === 1 ? "1 request to edit a paid invoice is waiting" : `${waiting.length} requests to edit paid invoices are waiting`}
      </p>
      <ul className="mt-2 space-y-1.5">
        {shown.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate">
              <span className="font-mono font-medium">{numberOf(r.invoice_id) ?? "Invoice"}</span>
              <span className="text-amber-800/80 dark:text-amber-200/80"> · {r.reason}</span>
            </span>
            <Button size="sm" variant="outline" className="shrink-0 bg-background" onClick={() => onOpen(r.invoice_id)}>Review</Button>
          </li>
        ))}
      </ul>
      {waiting.length > 3 && (
        <button type="button" className="mt-2 text-sm font-semibold underline underline-offset-2" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show fewer" : `Show all ${waiting.length}`}
        </button>
      )}
    </div>
  );
}
