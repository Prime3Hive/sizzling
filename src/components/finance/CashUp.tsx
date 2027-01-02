import { DateInput } from "@/components/ui/date-input";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { formatNairaCompact } from "@/lib/currency";
import { formatDate, todayLagos } from "@/lib/dates";

const db = supabase as any;
const num = (v: unknown) => Number(v ?? 0);

interface MoneyAccount { code: string; name: string; balance: number }

interface Props {
  /** Cash and bank accounts (codes 1000 to 1099) with their ledger balance. */
  accounts: MoneyAccount[];
  isAdmin: boolean;
  /** Called after anything is posted, so ledger views refresh. */
  onPosted: () => void;
}

/** Cash deposits and transfers, and the daily cash count (fix B6). */
export function CashUp({ accounts, isAdmin, onPosted }: Props) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const today = todayLagos();
  const cash = accounts.find((a) => a.code === "1000");

  const [tDate, setTDate] = useState(today);
  const [tFrom, setTFrom] = useState("1000");
  const [tTo, setTTo] = useState("1010");
  const [tAmount, setTAmount] = useState("");
  const [tRef, setTRef] = useState("");

  const [cDate, setCDate] = useState(today);
  const [cCounted, setCCounted] = useState("");
  const [cNote, setCNote] = useState("");

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["cash-transfers"] });
    qc.invalidateQueries({ queryKey: ["cash-counts"] });
    onPosted();
  };

  const transfers = useQuery<any[]>({
    queryKey: ["cash-transfers"],
    queryFn: async () => {
      const { data, error } = await db.from("cash_transfers").select("*")
        .order("transfer_date", { ascending: false }).order("created_at", { ascending: false }).limit(25);
      if (error) throw error;
      return data ?? [];
    },
    retry: false,
  });
  const counts = useQuery<any[]>({
    queryKey: ["cash-counts"],
    queryFn: async () => {
      const { data, error } = await db.from("cash_counts").select("*").order("count_date", { ascending: false }).limit(31);
      if (error) throw error;
      return data ?? [];
    },
    retry: false,
  });

  const saveTransfer = useMutation({
    mutationFn: async () => {
      const amount = Number(tAmount.replace(/,/g, ""));
      if (!(amount > 0)) throw new Error("Enter the amount moved.");
      if (tFrom === tTo) throw new Error("Choose two different accounts.");
      const { error } = await db.rpc("record_cash_transfer", {
        p_date: tDate, p_from: tFrom, p_to: tTo, p_amount: amount, p_reference: tRef.trim() || null, p_note: null,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "Recorded" }); setTAmount(""); setTRef(""); refresh(); },
    onError: (e: any) => toast({ title: "Could not record it", description: e.message, variant: "destructive" }),
  });

  const saveCount = useMutation({
    mutationFn: async () => {
      const counted = Number(cCounted.replace(/,/g, ""));
      if (cCounted.trim() === "" || !(counted >= 0)) throw new Error("Enter the cash counted.");
      const { error } = await db.rpc("record_cash_count", { p_date: cDate, p_counted: counted, p_note: cNote.trim() || null });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "Count saved", description: "An admin approves it to bring the books to the count." }); setCCounted(""); setCNote(""); refresh(); },
    onError: (e: any) => toast({ title: "Could not save the count", description: e.message, variant: "destructive" }),
  });

  const approveCount = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await db.rpc("approve_cash_count", { p_id: id });
      if (error) throw error;
      return num(data);
    },
    onSuccess: (v) => {
      toast({ title: "Count approved", description: v === 0 ? "Cash agreed with the books." : `${formatNairaCompact(Math.abs(v))} posted to Cash Over/Short.` });
      refresh();
    },
    onError: (e: any) => toast({ title: "Could not approve", description: e.message, variant: "destructive" }),
  });

  if (transfers.error || counts.error) {
    return (
      <Card><CardContent className="pt-6 text-sm text-muted-foreground">
        Cash deposits and counts need the database update of 26 Dec 2026 (books_reconcile). Ask an admin to apply it.
      </CardContent></Card>
    );
  }

  const nameOf = (code: string) => accounts.find((a) => a.code === code)?.name ?? code;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Cash deposit or transfer</CardTitle>
          <CardDescription>
            Use this when cash takings are paid into the bank, or money moves between two accounts. It is not income
            and not an expense.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="space-y-1"><Label className="text-xs" htmlFor="ct-date">Date</Label>
              <DateInput id="ct-date" max={today} value={tDate} onChange={(e) => setTDate(e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">From</Label>
              <Select value={tFrom} onValueChange={setTFrom}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{accounts.map((a) => <SelectItem key={a.code} value={a.code}>{a.code} {a.name}</SelectItem>)}</SelectContent>
              </Select></div>
            <div className="space-y-1"><Label className="text-xs">To</Label>
              <Select value={tTo} onValueChange={setTTo}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{accounts.map((a) => <SelectItem key={a.code} value={a.code}>{a.code} {a.name}</SelectItem>)}</SelectContent>
              </Select></div>
            <div className="space-y-1"><Label className="text-xs" htmlFor="ct-amount">Amount (₦)</Label>
              <Input id="ct-amount" inputMode="decimal" value={tAmount} onChange={(e) => setTAmount(e.target.value)} placeholder="0.00" /></div>
            <div className="space-y-1"><Label className="text-xs" htmlFor="ct-ref">Reference</Label>
              <Input id="ct-ref" value={tRef} onChange={(e) => setTRef(e.target.value)} placeholder="Teller or transfer ref" /></div>
          </div>
          <Button onClick={() => saveTransfer.mutate()} disabled={saveTransfer.isPending}>
            {saveTransfer.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Record
          </Button>

          {transfers.isLoading ? <Skeleton className="h-16 w-full" /> : (transfers.data?.length ?? 0) > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted-foreground">
                  <th className="py-1 pr-3 font-medium">Date</th><th className="py-1 px-3 font-medium">From</th>
                  <th className="py-1 px-3 font-medium">To</th><th className="py-1 px-3 font-medium">Reference</th>
                  <th className="py-1 pl-3 font-medium text-right">Amount</th>
                </tr></thead>
                <tbody>
                  {transfers.data!.map((t) => (
                    <tr key={t.id} className={`border-t ${t.cancelled_at ? "text-muted-foreground line-through" : ""}`}>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{formatDate(t.transfer_date)}</td>
                      <td className="py-1.5 px-3">{nameOf(t.from_code)}</td>
                      <td className="py-1.5 px-3">{nameOf(t.to_code)}</td>
                      <td className="py-1.5 px-3">{t.reference ?? "—"}</td>
                      <td className="py-1.5 pl-3 text-right tabular-nums whitespace-nowrap">{formatNairaCompact(num(t.amount))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Daily cash count</CardTitle>
          <CardDescription>
            Count the cash at close and enter it. The books say {cash ? formatNairaCompact(cash.balance) : "—"} is in
            Cash today. When an admin approves a count, any difference is posted to 5460 Cash Over/Short so the
            Cash balance equals the cash counted.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1"><Label className="text-xs" htmlFor="cc-date">Day counted</Label>
              <DateInput id="cc-date" max={today} value={cDate} onChange={(e) => setCDate(e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs" htmlFor="cc-counted">Cash counted (₦)</Label>
              <Input id="cc-counted" inputMode="decimal" value={cCounted} onChange={(e) => setCCounted(e.target.value)} placeholder="0.00" /></div>
            <div className="space-y-1 sm:col-span-2"><Label className="text-xs" htmlFor="cc-note">Note (needed when it differs from the books)</Label>
              <Textarea id="cc-note" rows={1} value={cNote} onChange={(e) => setCNote(e.target.value)} /></div>
          </div>
          <Button onClick={() => saveCount.mutate()} disabled={saveCount.isPending}>
            {saveCount.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Save count
          </Button>

          {counts.isLoading ? <Skeleton className="h-16 w-full" /> : (counts.data?.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground">No cash count has been recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted-foreground">
                  <th className="py-1 pr-3 font-medium">Day</th><th className="py-1 px-3 font-medium text-right">Books</th>
                  <th className="py-1 px-3 font-medium text-right">Counted</th><th className="py-1 px-3 font-medium text-right">Difference</th>
                  <th className="py-1 px-3 font-medium">Note</th><th className="py-1 pl-3 font-medium">Status</th>
                </tr></thead>
                <tbody>
                  {counts.data!.map((c) => {
                    const diff = num(c.counted) - num(c.expected);
                    return (
                      <tr key={c.id} className="border-t align-top">
                        <td className="py-1.5 pr-3 whitespace-nowrap">{formatDate(c.count_date)}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums whitespace-nowrap">{formatNairaCompact(num(c.expected))}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums whitespace-nowrap">{formatNairaCompact(num(c.counted))}</td>
                        <td className={`py-1.5 px-3 text-right tabular-nums whitespace-nowrap ${Math.abs(diff) < 0.01 ? "text-green-600" : "text-amber-600"}`}>
                          {Math.abs(diff) < 0.01 ? "None" : formatNairaCompact(diff)}
                        </td>
                        <td className="py-1.5 px-3">{c.note ?? "—"}</td>
                        <td className="py-1.5 pl-3">
                          {c.status === "approved" ? <Badge variant="secondary">Approved</Badge> : isAdmin ? (
                            <Button size="sm" variant="outline" disabled={approveCount.isPending} onClick={() => approveCount.mutate(c.id)}>Approve</Button>
                          ) : <Badge variant="outline">Awaiting approval</Badge>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
