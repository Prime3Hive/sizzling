import { DateInput } from "@/components/ui/date-input";
import { SMS_ENABLED } from "@/config/features";
import { plural } from "@/lib/utils";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, MessageSquareText, Plus, Search, Users } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRoles } from "@/hooks/useRoles";
import { useToast } from "@/hooks/use-toast";
import { PageHeader, EmptyState } from "@/components/shell/ui";
import { formatNairaCompact } from "@/lib/currency";
import { logExport } from "@/lib/exportLog";
import { formatDate, periodRange, todayLagos } from "@/lib/dates";
import { saveFile } from "@/lib/saveFile";

const db = supabase as any;

interface Customer {
  id: string; name: string; customer_type: string; tin: string | null; email: string | null; phone: string | null;
  address: string | null; payment_terms_days: number; payer_aliases: string[]; notes: string | null; is_active: boolean;
}
const BLANK: Omit<Customer, "id"> = {
  name: "", customer_type: "organisation", tin: null, email: null, phone: null, address: null,
  payment_terms_days: 0, payer_aliases: [], notes: null, is_active: true,
};
const TYPE_LABEL: Record<string, string> = { individual: "Individual", organisation: "Organisation", government: "Government" };
const NOT_READY = "Customer records need the database update of 26 Dec 2026 (master_data). Ask an admin to apply it.";

export default function Customers() {
  const { user } = useAuth();
  const { isAdmin, hasPermission, can } = useRoles();
  const canText = SMS_ENABLED && can("sms", "view", hasPermission("sms", "view"));
  const isFinance = isAdmin || hasPermission("finance", "update");
  const canReadFinance = isAdmin || hasPermission("finance", "view");
  const { toast } = useToast();
  const qc = useQueryClient();

  const [search, setSearch] = useState("");
  const [form, setForm] = useState<(Omit<Customer, "id"> & { id?: string }) | null>(null);
  const [aliasText, setAliasText] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [keepId, setKeepId] = useState("");
  const [statementFor, setStatementFor] = useState<Customer | null>(null);

  const customers = useQuery<Customer[]>({
    queryKey: ["customers"],
    retry: false,
    queryFn: async () => {
      const { data, error } = await db.from("customers").select("*").is("merged_into", null).order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["customers"] });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (customers.data ?? []).filter((c) => !q
      || c.name.toLowerCase().includes(q)
      || (c.phone ?? "").includes(q)
      || c.payer_aliases.some((a) => a.toLowerCase().includes(q)));
  }, [customers.data, search]);

  const build = useMutation({
    mutationFn: async () => {
      const { data, error } = await db.rpc("build_customers_from_documents");
      if (error) throw error;
      return Array.isArray(data) ? data[0] : data;
    },
    onSuccess: (r: any) => {
      toast({ title: `${r?.customers_created ?? 0} customers added`, description: `${r?.invoices_linked ?? 0} invoices and ${r?.sales_linked ?? 0} sales linked. Walk-ins and sales reports were left out.` });
      refresh();
    },
    onError: (e: any) => toast({ title: "Could not build the list", description: e.message, variant: "destructive" }),
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!form) return;
      const name = form.name.trim().replace(/\s+/g, " ");
      if (!name) throw new Error("Enter the customer's name.");
      if (/^walk[\s-]*in/i.test(name)) throw new Error("Walk-in is not a customer. Enter who they are.");
      const row = {
        name, customer_type: form.customer_type, tin: form.tin?.trim() || null, email: form.email?.trim() || null,
        phone: form.phone?.trim() || null, address: form.address?.trim() || null,
        payment_terms_days: Number(form.payment_terms_days) || 0,
        payer_aliases: aliasText.split(/[\n,]/).map((a) => a.trim()).filter(Boolean),
        notes: form.notes?.trim() || null,
      };
      const res = form.id
        ? await db.from("customers").update({ ...row, updated_at: new Date().toISOString() }).eq("id", form.id)
        : await db.from("customers").insert({ ...row, created_by: user?.id ?? null });
      if (res.error) {
        if (res.error.code === "23505") throw new Error("A customer with that name already exists.");
        throw res.error;
      }
    },
    onSuccess: () => { toast({ title: "Customer saved" }); setForm(null); refresh(); },
    onError: (e: any) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });

  const merge = useMutation({
    mutationFn: async () => {
      if (!keepId) throw new Error("Choose which record to keep.");
      const { error } = await db.rpc("merge_customers", { p_keep: keepId, p_merge: selected.filter((id) => id !== keepId) });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "Customers merged", description: "Their documents now sit under one record." }); setMergeOpen(false); setSelected([]); refresh(); },
    onError: (e: any) => toast({ title: "Could not merge", description: e.message, variant: "destructive" }),
  });

  const openForm = (c?: Customer) => {
    setForm(c ? { ...c } : { ...BLANK });
    setAliasText((c?.payer_aliases ?? []).join("\n"));
  };
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="space-y-6 max-md:space-y-4">
      <PageHeader
        title="Customers"
        description="One record per customer: contacts, TIN, payment terms and the names their payments arrive under."
        actions={!customers.error && (
          // On a phone the buttons stay on one line, New customer first, and slide sideways.
          <div className="flex flex-wrap gap-2 max-sm:flex-row-reverse max-sm:flex-nowrap max-sm:[&>*]:shrink-0">
            {isFinance && selected.length >= 2 && (
              <Button variant="outline" onClick={() => { setKeepId(selected[0]); setMergeOpen(true); }}>Merge {selected.length}</Button>
            )}
            {isFinance && (
              <Button variant="outline" disabled={build.isPending} onClick={() => build.mutate()}>
                {build.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Build from past documents
              </Button>
            )}
            {canText && (
              <Button variant="outline" asChild>
                <Link to="/business/sms"><MessageSquareText className="h-4 w-4 mr-2" />Text customers</Link>
              </Button>
            )}
            <Button onClick={() => openForm()}><Plus className="h-4 w-4 mr-2" />New customer</Button>
          </div>
        )}
      />

      {customers.error ? (
        <Card><CardContent className="pt-6 text-sm text-muted-foreground">{NOT_READY}</CardContent></Card>
      ) : (
        <>
          <div className="relative max-w-sm">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input className="pl-9" placeholder="Search by name, phone or payer" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search customers" />
          </div>

          {customers.isLoading ? <Skeleton className="h-64 w-full" /> : rows.length === 0 ? (
            <EmptyState icon={Users} title={search ? "No customer matches that search" : "No customers yet"}
              body={search ? "Try a shorter word." : isFinance ? "Build the list from past invoices and sales, or add a customer." : "Add a customer to start."} />
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                  <tr>
                    {isFinance && <th className="w-8 px-3 py-2"><span className="sr-only">Select to merge</span></th>}
                    <th className="px-3 py-2 font-medium">Customer</th>
                    <th className="px-3 py-2 font-medium">Type</th>
                    <th className="px-3 py-2 font-medium">Phone</th>
                    <th className="px-3 py-2 font-medium">TIN</th>
                    <th className="px-3 py-2 font-medium text-right">Terms</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={c.id} className="border-t">
                      {isFinance && (
                        <td className="px-3 py-2"><Checkbox checked={selected.includes(c.id)} onCheckedChange={() => toggle(c.id)} aria-label={`Select ${c.name} to merge`} /></td>
                      )}
                      <td className="px-3 py-2">
                        <span className="font-medium">{c.name}</span>
                        {c.payer_aliases.length > 0 && <span className="block text-xs text-muted-foreground">Also pays as {c.payer_aliases.join(", ")}</span>}
                      </td>
                      <td className="px-3 py-2"><Badge variant="outline">{TYPE_LABEL[c.customer_type] ?? c.customer_type}</Badge></td>
                      <td className="px-3 py-2 whitespace-nowrap">{c.phone ?? "—"}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{c.tin ?? "—"}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">{c.payment_terms_days > 0 ? plural(c.payment_terms_days, "day") : "On receipt"}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {canReadFinance && <Button size="sm" variant="ghost" onClick={() => setStatementFor(c)}>Statement</Button>}
                        {isFinance && <Button size="sm" variant="ghost" onClick={() => openForm(c)}>Edit</Button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* Add or edit */}
      <Dialog open={!!form} onOpenChange={(o) => { if (!o) setForm(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Edit customer" : "New customer"}</DialogTitle>
            <DialogDescription>Invoices take their payment terms and TIN from this record.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="cu-name">Name</Label>
                <Input id="cu-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div className="space-y-1"><Label>Type</Label>
                <Select value={form.customer_type} onValueChange={(v) => setForm({ ...form, customer_type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{Object.entries(TYPE_LABEL).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
                </Select></div>
              <div className="space-y-1"><Label htmlFor="cu-tin">TIN</Label>
                <Input id="cu-tin" value={form.tin ?? ""} onChange={(e) => setForm({ ...form, tin: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="cu-phone">Phone</Label>
                <Input id="cu-phone" inputMode="tel" value={form.phone ?? ""} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="cu-email">Email</Label>
                <Input id="cu-email" type="email" value={form.email ?? ""} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="cu-address">Address</Label>
                <Input id="cu-address" value={form.address ?? ""} onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="cu-terms">Payment terms (days)</Label>
                <Input id="cu-terms" inputMode="numeric" value={String(form.payment_terms_days)} onChange={(e) => setForm({ ...form, payment_terms_days: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
                <p className="text-xs text-muted-foreground">0 means due on receipt.</p></div>
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="cu-aliases">Names their payments arrive under</Label>
                <Textarea id="cu-aliases" rows={2} value={aliasText} onChange={(e) => setAliasText(e.target.value)} placeholder="One per line, for example a director who pays on their behalf" />
                <p className="text-xs text-muted-foreground">Bank reconciliation uses these to suggest this customer's invoices.</p></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Merge */}
      <Dialog open={mergeOpen} onOpenChange={setMergeOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Merge {selected.length} customers</DialogTitle>
            <DialogDescription>
              Their invoices and sales move to the record you keep. The other names become names it pays under. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label>Keep</Label>
            <Select value={keepId} onValueChange={setKeepId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {(customers.data ?? []).filter((c) => selected.includes(c.id)).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMergeOpen(false)}>Cancel</Button>
            <Button disabled={merge.isPending} onClick={() => merge.mutate()}>{merge.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Merge</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {statementFor && <StatementDialog customer={statementFor} onClose={() => setStatementFor(null)} />}
    </div>
  );
}

// ── Statement of account ─────────────────────────────────────────────────────

function StatementDialog({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const { toast } = useToast();
  const year = periodRange("current-year");
  const [from, setFrom] = useState(year.start);
  const [to, setTo] = useState(todayLagos());

  const { data, isLoading, error } = useQuery<any[]>({
    queryKey: ["customer-statement", customer.id, from, to],
    enabled: !!from && !!to && from <= to,
    queryFn: async () => {
      const { data, error } = await db.rpc("fn_customer_statement", { p_customer: customer.id, p_from: from, p_to: to });
      if (error) throw error;
      return data ?? [];
    },
  });
  const closing = data?.length ? Number(data[data.length - 1].balance) : 0;

  const downloadCsv = async () => {
    try { await logExport(`Statement of account: ${customer.name}`, "csv", data?.length); }
    catch (e) { toast({ title: "Export failed", description: (e as Error).message, variant: "destructive" }); return; }
    const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [
      [`Statement of account: ${customer.name}`], [`Period: ${formatDate(from)} to ${formatDate(to)}`], [],
      ["Date", "Type", "Reference", "Description", "Charged", "Paid or credited", "Balance"],
      ...(data ?? []).map((r) => [formatDate(r.entry_date), r.kind, r.reference ?? "", r.description, Number(r.debit).toFixed(2), Number(r.credit).toFixed(2), Number(r.balance).toFixed(2)]),
    ];
    const blob = new Blob(["\uFEFF" + lines.map((l) => l.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    saveFile(blob, `statement-${customer.name.replace(/[^\w]+/g, "-").toLowerCase()}-${from}_to_${to}.csv`);
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Statement of account: {customer.name}</DialogTitle>
          <DialogDescription>Invoices, payments, credit notes and refunds, with a running balance.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1"><Label className="text-xs" htmlFor="st-from">From</Label>
            <DateInput id="st-from" className="h-9 w-40" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="space-y-1"><Label className="text-xs" htmlFor="st-to">To</Label>
            <DateInput id="st-to" className="h-9 w-40" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <Button variant="outline" size="sm" disabled={!data?.length} onClick={downloadCsv}>Download CSV</Button>
        </div>

        {isLoading ? <Skeleton className="h-40 w-full" /> : error ? (
          <p className="text-sm text-destructive">The statement could not be loaded.</p>
        ) : (
          <>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                  <tr><th className="px-3 py-2 font-medium">Date</th><th className="px-3 py-2 font-medium">Reference</th><th className="px-3 py-2 font-medium">Description</th>
                    <th className="px-3 py-2 font-medium text-right">Charged</th><th className="px-3 py-2 font-medium text-right">Paid or credited</th><th className="px-3 py-2 font-medium text-right">Balance</th></tr>
                </thead>
                <tbody>
                  {(data ?? []).map((r, i) => (
                    <tr key={i} className="border-t">
                      <td className="px-3 py-1.5 whitespace-nowrap">{formatDate(r.entry_date)}</td>
                      <td className="px-3 py-1.5 whitespace-nowrap">{r.reference ?? "—"}</td>
                      <td className="px-3 py-1.5">{r.description}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap">{Number(r.debit) ? formatNairaCompact(Number(r.debit)) : ""}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap">{Number(r.credit) ? formatNairaCompact(Number(r.credit)) : ""}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap font-medium">{formatNairaCompact(Number(r.balance))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-sm">
              {closing > 0 ? <>Owed at {formatDate(to)}: <span className="font-semibold">{formatNairaCompact(closing)}</span></>
                : closing < 0 ? <>In credit at {formatDate(to)}: <span className="font-semibold">{formatNairaCompact(-closing)}</span></>
                : <>Nothing owed at {formatDate(to)}.</>}
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
