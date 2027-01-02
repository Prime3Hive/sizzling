import { DateInput } from "@/components/ui/date-input";
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { formatNairaCompact } from "@/lib/currency";
import { todayLagos } from "@/lib/dates";
import { creditNoteLimits, parseAmount } from "@/lib/creditNote";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: {
    id: string; invoice_number: string | null; issue_date: string;
    total_amount: number; amount_paid?: number | null; amount_credited?: number | null;
  };
  onDone?: () => void;
}

/** Corrects an issued invoice. The invoice itself is never edited (fixes B7, I7). */
export function CreditNoteDialog({ open, onOpenChange, invoice, onDone }: Props) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(todayLagos());
  const [refundMethod, setRefundMethod] = useState("bank_transfer");

  useEffect(() => {
    if (open) { setAmount(""); setReason(""); setDate(todayLagos()); setRefundMethod("bank_transfer"); }
  }, [open, invoice.id]);

  const credit = parseAmount(amount);
  const limits = creditNoteLimits({
    total: Number(invoice.total_amount), paid: Number(invoice.amount_paid ?? 0),
    credited: Number(invoice.amount_credited ?? 0), credit: credit ?? 0,
  });
  const problem =
    credit === null ? "Enter the amount to credit."
    : credit > limits.maxCredit ? `The most that can be credited is ${formatNairaCompact(limits.maxCredit)}.`
    : reason.trim().length < 10 ? "Say why the invoice is being credited (at least 10 characters)."
    : date < invoice.issue_date ? "A credit note cannot be dated before its invoice."
    : null;

  const save = useMutation({
    mutationFn: async () => {
      if (problem) throw new Error(problem);
      const { error } = await (supabase as any).rpc("issue_credit_note", {
        p_invoice_id: invoice.id, p_amount: credit, p_reason: reason.trim(), p_credit_date: date,
        p_refund_amount: limits.refund, p_refund_method: limits.refund > 0 ? refundMethod : null,
        p_refund_date: limits.refund > 0 ? date : null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast({ title: "Credit note raised", description: limits.refund > 0 ? `${formatNairaCompact(limits.refund)} refund recorded.` : undefined });
      qc.invalidateQueries({ queryKey: ["invoices"] });
      qc.invalidateQueries({ queryKey: ["receivables-check"] });
      onOpenChange(false);
      onDone?.();
    },
    onError: (e: any) => toast({ title: "Could not raise the credit note", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Credit note for {invoice.invoice_number ?? "this invoice"}</DialogTitle>
          <DialogDescription>
            An issued invoice cannot be edited. A credit note reduces what the customer owes and keeps both documents on record.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="cn-amount">Amount to credit (₦, VAT included)</Label>
              <Input id="cn-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cn-date">Date</Label>
              <DateInput id="cn-date" min={invoice.issue_date} max={todayLagos()} value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          <Button type="button" variant="link" className="h-auto p-0 text-xs" onClick={() => setAmount(String(limits.maxCredit))}>
            Credit the full {formatNairaCompact(limits.maxCredit)} that is left
          </Button>
          <div className="space-y-1">
            <Label htmlFor="cn-reason">Reason</Label>
            <Textarea id="cn-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="For example: 20 packs returned, wrong quantity invoiced" />
          </div>

          {credit !== null && credit <= limits.maxCredit && (
            <div className="rounded-md border p-3 text-sm space-y-1">
              <p>Owed after this credit: <span className="font-medium tabular-nums">{formatNairaCompact(limits.balanceAfter)}</span></p>
              {limits.refund > 0 && (
                <>
                  <p>The customer has paid {formatNairaCompact(limits.refund)} more than the invoice is now worth. It is recorded as a refund.</p>
                  <div className="space-y-1 pt-1">
                    <Label>Refund paid by</Label>
                    <Select value={refundMethod} onValueChange={setRefundMethod}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="bank_transfer">Bank transfer</SelectItem>
                        <SelectItem value="cash">Cash</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !!problem} title={problem ?? undefined}>
            {save.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Raise credit note
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
