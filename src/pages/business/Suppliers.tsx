import { plural } from "@/lib/utils";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Plus, Search, Truck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useRoles } from "@/hooks/useRoles";
import { useToast } from "@/hooks/use-toast";
import { PageHeader, EmptyState } from "@/components/shell/ui";

const db = supabase as any;

interface Supplier {
  id: string; name: string; kind: string; phone: string | null; tin: string | null; notes: string | null;
  email?: string | null; address?: string | null; bank_name?: string | null; bank_account_number?: string | null;
  bank_account_name?: string | null; payment_terms_days?: number | null;
}
const BLANK: Omit<Supplier, "id"> = {
  name: "", kind: "supplier", phone: null, tin: null, notes: null, email: null, address: null,
  bank_name: null, bank_account_number: null, bank_account_name: null, payment_terms_days: 0,
};
const BASE = "id, name, kind, phone, tin, notes";
const EXTRA = "email, address, bank_name, bank_account_number, bank_account_name, payment_terms_days";

/** Names that are the same once case, spacing and a plural "s" are ignored. */
const likeness = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, "");

export default function Suppliers() {
  const { isAdmin, hasPermission } = useRoles();
  const isFinance = isAdmin || hasPermission("finance", "update");
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<(Omit<Supplier, "id"> & { id?: string }) | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [keepId, setKeepId] = useState("");

  // `ready` is false until the master-data update adds bank details and terms.
  const suppliers = useQuery<{ rows: Supplier[]; ready: boolean }>({
    queryKey: ["suppliers-page"],
    queryFn: async () => {
      const run = (cols: string) => db.from("payees").select(cols).eq("kind", "supplier").eq("is_active", true).order("name");
      const full = await run(`${BASE}, ${EXTRA}`);
      if (!full.error) return { rows: full.data ?? [], ready: true };
      const base = await run(BASE);
      if (base.error) throw base.error;
      return { rows: base.data ?? [], ready: false };
    },
  });
  const ready = suppliers.data?.ready ?? false;
  const refresh = () => { qc.invalidateQueries({ queryKey: ["suppliers-page"] }); qc.invalidateQueries({ queryKey: ["payees"] }); };

  const all = useMemo(() => suppliers.data?.rows ?? [], [suppliers.data]);
  const lookalikes = useMemo(() => {
    const groups = new Map<string, number>();
    for (const s of all) groups.set(likeness(s.name), (groups.get(likeness(s.name)) ?? 0) + 1);
    return new Set(all.filter((s) => (groups.get(likeness(s.name)) ?? 0) > 1).map((s) => s.id));
  }, [all]);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter((s) => !q || s.name.toLowerCase().includes(q) || (s.phone ?? "").includes(q));
  }, [all, search]);

  const save = useMutation({
    mutationFn: async () => {
      if (!form) return;
      const name = form.name.trim().replace(/\s+/g, " ");
      if (name.length < 2) throw new Error("Enter the supplier's name.");
      const row: Record<string, unknown> = { name, phone: form.phone?.trim() || null, tin: form.tin?.trim() || null, notes: form.notes?.trim() || null };
      if (ready) Object.assign(row, {
        email: form.email?.trim() || null, address: form.address?.trim() || null, bank_name: form.bank_name?.trim() || null,
        bank_account_number: form.bank_account_number?.replace(/\s/g, "") || null,
        bank_account_name: form.bank_account_name?.trim() || null, payment_terms_days: Number(form.payment_terms_days) || 0,
      });
      if (row.bank_account_number && !/^\d{10}$/.test(String(row.bank_account_number))) {
        throw new Error("A bank account number has 10 digits.");
      }
      const res = form.id
        ? await db.from("payees").update(row).eq("id", form.id)
        : await db.from("payees").insert({ ...row, kind: "supplier" });
      if (res.error) {
        if (res.error.code === "23505") throw new Error("A supplier with that name already exists.");
        throw res.error;
      }
    },
    onSuccess: () => { toast({ title: "Supplier saved" }); setForm(null); refresh(); },
    onError: (e: any) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });

  const merge = useMutation({
    mutationFn: async () => {
      if (!keepId) throw new Error("Choose which record to keep.");
      const { error } = await db.rpc("merge_payees", { p_keep: keepId, p_merge: selected.filter((id) => id !== keepId) });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "Suppliers merged", description: "Their purchase orders and expenses now sit under one record." }); setMergeOpen(false); setSelected([]); refresh(); },
    onError: (e: any) => toast({ title: "Could not merge", description: e.message, variant: "destructive" }),
  });

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const field = (k: keyof Supplier) => (e: React.ChangeEvent<HTMLInputElement>) => form && setForm({ ...form, [k]: e.target.value });

  return (
    <div className="space-y-6 max-md:space-y-4">
      <PageHeader
        title="Suppliers"
        description="One record per supplier, with contacts, TIN, bank details and terms. Purchase orders and expenses pick from this list."
        actions={
          <div className="flex flex-wrap gap-2">
            {isFinance && ready && selected.length >= 2 && (
              <Button variant="outline" onClick={() => { setKeepId(selected[0]); setMergeOpen(true); }}>Merge {selected.length}</Button>
            )}
            {isFinance && <Button onClick={() => setForm({ ...BLANK })}><Plus className="h-4 w-4 mr-2" />New supplier</Button>}
          </div>
        }
      />

      {!suppliers.isLoading && !ready && !suppliers.error && (
        <p className="text-sm text-muted-foreground">
          Bank details, terms and merging need the database update of 26 Dec 2026 (master_data). Names, phone and TIN can be edited now.
        </p>
      )}

      <div className="relative max-w-sm">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input className="pl-9" placeholder="Search suppliers" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search suppliers" />
      </div>

      {suppliers.isLoading ? <Skeleton className="h-64 w-full" /> : suppliers.error ? (
        <p className="text-sm text-destructive">Suppliers could not be loaded. Refresh the page to try again.</p>
      ) : rows.length === 0 ? (
        <EmptyState icon={Truck} title={search ? "No supplier matches that search" : "No suppliers yet"} body={search ? "Try a shorter word." : "Add the businesses you buy from."} />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                {isFinance && ready && <th className="w-8 px-3 py-2"><span className="sr-only">Select to merge</span></th>}
                <th className="px-3 py-2 font-medium">Supplier</th>
                <th className="px-3 py-2 font-medium">Phone</th>
                <th className="px-3 py-2 font-medium">TIN</th>
                <th className="px-3 py-2 font-medium">Bank</th>
                <th className="px-3 py-2 font-medium text-right">Terms</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} className="border-t">
                  {isFinance && ready && (
                    <td className="px-3 py-2"><Checkbox checked={selected.includes(s.id)} onCheckedChange={() => toggle(s.id)} aria-label={`Select ${s.name} to merge`} /></td>
                  )}
                  <td className="px-3 py-2">
                    <span className="font-medium">{s.name}</span>
                    {lookalikes.has(s.id) && <span className="block text-xs text-amber-700 dark:text-amber-400">Looks like another supplier on this list</span>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{s.phone ?? "—"}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{s.tin ?? "—"}</td>
                  <td className="px-3 py-2">{s.bank_account_number ? `${s.bank_name ?? "Bank"} ${s.bank_account_number}` : "—"}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">{Number(s.payment_terms_days ?? 0) > 0 ? plural(Number(s.payment_terms_days), "day") : "On delivery"}</td>
                  <td className="px-3 py-2 text-right">{isFinance && <Button size="sm" variant="ghost" onClick={() => setForm({ ...s })}>Edit</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={!!form} onOpenChange={(o) => { if (!o) setForm(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Edit supplier" : "New supplier"}</DialogTitle>
            <DialogDescription>Renaming a supplier renames it on new purchase orders and expenses.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="su-name">Name</Label><Input id="su-name" value={form.name} onChange={field("name")} /></div>
              <div className="space-y-1"><Label htmlFor="su-phone">Phone</Label><Input id="su-phone" inputMode="tel" value={form.phone ?? ""} onChange={field("phone")} /></div>
              <div className="space-y-1"><Label htmlFor="su-tin">TIN</Label><Input id="su-tin" value={form.tin ?? ""} onChange={field("tin")} /></div>
              {ready && (
                <>
                  <div className="space-y-1"><Label htmlFor="su-email">Email</Label><Input id="su-email" type="email" value={form.email ?? ""} onChange={field("email")} /></div>
                  <div className="space-y-1"><Label htmlFor="su-terms">Payment terms (days)</Label>
                    <Input id="su-terms" inputMode="numeric" value={String(form.payment_terms_days ?? 0)}
                      onChange={(e) => setForm({ ...form, payment_terms_days: Number(e.target.value.replace(/\D/g, "")) || 0 })} /></div>
                  <div className="space-y-1 sm:col-span-2"><Label htmlFor="su-address">Address</Label><Input id="su-address" value={form.address ?? ""} onChange={field("address")} /></div>
                  <div className="space-y-1"><Label htmlFor="su-bank">Bank</Label><Input id="su-bank" value={form.bank_name ?? ""} onChange={field("bank_name")} /></div>
                  <div className="space-y-1"><Label htmlFor="su-acct">Account number</Label><Input id="su-acct" inputMode="numeric" value={form.bank_account_number ?? ""} onChange={field("bank_account_number")} /></div>
                  <div className="space-y-1 sm:col-span-2"><Label htmlFor="su-acct-name">Account name</Label><Input id="su-acct-name" value={form.bank_account_name ?? ""} onChange={field("bank_account_name")} /></div>
                </>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={mergeOpen} onOpenChange={setMergeOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Merge {selected.length} suppliers</DialogTitle>
            <DialogDescription>Their purchase orders and expenses move to the record you keep. The others are removed. This cannot be undone.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label>Keep</Label>
            <Select value={keepId} onValueChange={setKeepId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{all.filter((s) => selected.includes(s.id)).map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMergeOpen(false)}>Cancel</Button>
            <Button disabled={merge.isPending} onClick={() => merge.mutate()}>{merge.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Merge</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
