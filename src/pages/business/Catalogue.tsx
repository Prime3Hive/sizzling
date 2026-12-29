import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Package, Search, Upload } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRoles } from "@/hooks/useRoles";
import { useToast } from "@/hooks/use-toast";
import { PageHeader, EmptyState } from "@/components/shell/ui";
import { formatNairaCompact } from "@/lib/currency";
import {
  BUNDLE_CATEGORY, MENU_BUNDLES, MENU_COMPONENT_ONLY, MENU_PRODUCTS, OPEN_QUESTIONS,
  addVat, splitVatInclusive, validateCatalogue,
} from "@/lib/menuCatalogue";

const db = supabase as any;

interface CatalogueProduct {
  id: string; name: string; category: string | null; price: number; cost_price: number | null;
  uom: string | null; item_type: string | null; item_class: string | null;
  tax_code?: string | null; price_includes_vat?: boolean | null; pack_quantity?: number | null;
}
interface TaxCode { code: string; name: string; rate: number }

const FALLBACK_TAX: TaxCode[] = [
  { code: "STD", name: "Standard rate (7.5%)", rate: 7.5 },
  { code: "ZERO", name: "Zero-rated", rate: 0 },
  { code: "EXEMPT", name: "Exempt", rate: 0 },
];
const NEW_COLUMNS = "tax_code, price_includes_vat, pack_quantity";
const BASE_COLUMNS = "id, name, category, price, cost_price, uom, item_type, item_class";

/** Net price, VAT and price to the customer for one pack. */
function priceParts(p: CatalogueProduct, rate: number) {
  if (p.price_includes_vat ?? true) {
    const { net, vat } = splitVatInclusive(Number(p.price), rate);
    return { net, vat, gross: Number(p.price) };
  }
  const { vat, gross } = addVat(Number(p.price), rate);
  return { net: Number(p.price), vat, gross };
}

export default function Catalogue() {
  const { user } = useAuth();
  const { isAdmin, hasPermission } = useRoles() as any;
  const canEdit = isAdmin || hasPermission?.("inventory", "update");
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<CatalogueProduct | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  // `ready` is false until the master-data update is applied; the page then
  // lists products but cannot store tax codes or pack quantities.
  const products = useQuery<{ rows: CatalogueProduct[]; ready: boolean }>({
    queryKey: ["catalogue-products"],
    queryFn: async () => {
      const run = (cols: string) => db.from("products").select(cols).eq("item_type", "sellable").order("category").order("name");
      const full = await run(`${BASE_COLUMNS}, ${NEW_COLUMNS}`);
      if (!full.error) return { rows: full.data ?? [], ready: true };
      const base = await run(BASE_COLUMNS);
      if (base.error) throw base.error;
      return { rows: base.data ?? [], ready: false };
    },
  });
  const taxCodes = useQuery<TaxCode[]>({
    queryKey: ["tax-codes"],
    queryFn: async () => {
      const { data, error } = await db.from("tax_codes").select("code, name, rate").eq("is_active", true).order("sort_order");
      if (error || !data?.length) return FALLBACK_TAX;
      return data.map((t: any) => ({ ...t, rate: Number(t.rate) }));
    },
  });
  const bundles = useQuery<Record<string, number>>({
    queryKey: ["catalogue-bundles"],
    queryFn: async () => {
      const { data, error } = await db.from("product_bundle_items").select("bundle_product_id");
      if (error) return {};
      const out: Record<string, number> = {};
      for (const r of data ?? []) out[r.bundle_product_id] = (out[r.bundle_product_id] ?? 0) + 1;
      return out;
    },
  });

  const ready = products.data?.ready ?? false;
  const rateOf = (code?: string | null) => (taxCodes.data ?? FALLBACK_TAX).find((t) => t.code === (code ?? "STD"))?.rate ?? 7.5;
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (products.data?.rows ?? []).filter((p) => !q || p.name.toLowerCase().includes(q) || (p.category ?? "").toLowerCase().includes(q));
  }, [products.data, search]);

  const save = useMutation({
    mutationFn: async (p: CatalogueProduct) => {
      if (!(Number(p.price) >= 0)) throw new Error("Enter a selling price.");
      if (!(Number(p.pack_quantity ?? 1) > 0)) throw new Error("Pack quantity must be above zero.");
      const patch: Record<string, unknown> = { price: Number(p.price) };
      if (ready) Object.assign(patch, {
        tax_code: p.tax_code ?? "STD", price_includes_vat: p.price_includes_vat ?? true, pack_quantity: Number(p.pack_quantity ?? 1),
      });
      const { error } = await db.from("products").update(patch).eq("id", p.id);
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "Saved" }); setEditing(null); qc.invalidateQueries({ queryKey: ["catalogue-products"] }); },
    onError: (e: any) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-6 max-md:space-y-4">
      <PageHeader
        title="Sales catalogue"
        description="What is sold, at what price, in what pack, and how it is taxed. Invoices and the till read prices from here."
        actions={canEdit && (
          <Button onClick={() => setImportOpen(true)}><Upload className="h-4 w-4 mr-2" />Load the menu</Button>
        )}
      />

      {!products.isLoading && !ready && (
        <Card><CardContent className="pt-6 text-sm text-muted-foreground">
          Tax codes, pack quantities and bundles need the database update of 26 Dec 2026 (master_data). Until an admin applies it,
          only the selling price can be changed here and the menu cannot be loaded.
        </CardContent></Card>
      )}

      <div className="relative max-w-sm">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input className="pl-9" placeholder="Search products" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search products" />
      </div>

      {products.isLoading ? <Skeleton className="h-64 w-full" /> : products.error ? (
        <p className="text-sm text-destructive">The catalogue could not be loaded. Refresh the page to try again.</p>
      ) : rows.length === 0 ? (
        <EmptyState icon={Package} title={search ? "No product matches that search" : "No products for sale yet"}
          body={search ? "Try a shorter word." : "Load the menu, or mark an item as sold in Inventory."} />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Product</th>
                <th className="px-3 py-2 font-medium">Category</th>
                <th className="px-3 py-2 font-medium text-right">Pack</th>
                <th className="px-3 py-2 font-medium text-right">Price to customer</th>
                <th className="px-3 py-2 font-medium text-right">Net of VAT</th>
                <th className="px-3 py-2 font-medium">Tax</th>
                <th className="px-3 py-2 font-medium text-right">Cost per pack</th>
                <th className="px-3 py-2 font-medium text-right">Margin</th>
                {canEdit && <th className="px-3 py-2" />}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const parts = priceParts(p, rateOf(p.tax_code));
                const packCost = Number(p.cost_price ?? 0) * Number(p.pack_quantity ?? 1);
                const isBundle = !!bundles.data?.[p.id];
                const margin = parts.net > 0 && packCost > 0 ? ((parts.net - packCost) / parts.net) * 100 : null;
                return (
                  <tr key={p.id} className="border-t">
                    <td className="px-3 py-2 font-medium">
                      {p.name} {isBundle && <Badge variant="secondary" className="ml-1">Bundle</Badge>}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{p.category ?? "—"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{Number(p.pack_quantity ?? 1)} {p.uom ?? ""}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{Number(p.price) > 0 ? formatNairaCompact(parts.gross) : "Not priced"}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap text-muted-foreground">{Number(p.price) > 0 ? formatNairaCompact(parts.net) : "—"}</td>
                    <td className="px-3 py-2">{p.tax_code ?? "STD"}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{isBundle ? "From contents" : packCost > 0 ? formatNairaCompact(packCost) : "No cost yet"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{margin === null ? "—" : `${margin.toFixed(0)}%`}</td>
                    {canEdit && <td className="px-3 py-2 text-right"><Button size="sm" variant="ghost" onClick={() => setEditing({ ...p })}>Edit</Button></td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Edit price, tax and pack */}
      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editing?.name}</DialogTitle>
            <DialogDescription>Selling price, tax and pack size. Cost is set by goods received and production, not here.</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label htmlFor="cat-price">Selling price (₦)</Label>
                  <Input id="cat-price" inputMode="decimal" value={String(editing.price ?? "")}
                    onChange={(e) => setEditing({ ...editing, price: e.target.value as any })} /></div>
                <div className="space-y-1"><Label htmlFor="cat-pack">Pieces in a pack</Label>
                  <Input id="cat-pack" inputMode="decimal" disabled={!ready} value={String(editing.pack_quantity ?? 1)}
                    onChange={(e) => setEditing({ ...editing, pack_quantity: e.target.value as any })} /></div>
              </div>
              <div className="space-y-1"><Label>Tax code</Label>
                <Select disabled={!ready} value={editing.tax_code ?? "STD"} onValueChange={(v) => setEditing({ ...editing, tax_code: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{(taxCodes.data ?? FALLBACK_TAX).map((t) => <SelectItem key={t.code} value={t.code}>{t.name}</SelectItem>)}</SelectContent>
                </Select></div>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox disabled={!ready} checked={editing.price_includes_vat ?? true}
                  onCheckedChange={(v) => setEditing({ ...editing, price_includes_vat: v === true })} />
                The price already includes VAT
              </label>
              {Number(editing.price) > 0 && (() => {
                const parts = priceParts({ ...editing, price: Number(editing.price) }, rateOf(editing.tax_code));
                return <p className="text-sm text-muted-foreground">
                  Customer pays {formatNairaCompact(parts.gross)}: {formatNairaCompact(parts.net)} plus {formatNairaCompact(parts.vat)} VAT.
                </p>;
              })()}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button disabled={save.isPending} onClick={() => editing && save.mutate(editing)}>
              {save.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <MenuImportDialog
        open={importOpen} onOpenChange={setImportOpen} ready={ready} userId={user?.id ?? null}
        onDone={() => { qc.invalidateQueries({ queryKey: ["catalogue-products"] }); qc.invalidateQueries({ queryKey: ["catalogue-bundles"] }); }}
      />
    </div>
  );
}

// ── Loading the menu ─────────────────────────────────────────────────────────

function MenuImportDialog({ open, onOpenChange, ready, userId, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; ready: boolean; userId: string | null; onDone: () => void;
}) {
  const { toast } = useToast();
  const [confirmed, setConfirmed] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const problems = useMemo(() => validateCatalogue(), []);

  // Every product by name, so nothing is created twice.
  const existing = useQuery<Record<string, string>>({
    queryKey: ["catalogue-existing-names"],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await db.from("products").select("id, name").limit(5000);
      if (error) throw error;
      return Object.fromEntries((data ?? []).map((p: any) => [String(p.name).trim().toLowerCase(), p.id]));
    },
  });
  const have = (name: string) => existing.data?.[name.trim().toLowerCase()];
  const toCreate = MENU_PRODUCTS.filter((p) => !have(p.name)).length
    + MENU_COMPONENT_ONLY.filter((p) => !have(p.name)).length
    + MENU_BUNDLES.filter((b) => !have(b.name)).length;

  const run = useMutation({
    mutationFn: async () => {
      if (!userId) throw new Error("Sign in again.");
      const ids: Record<string, string> = { ...(existing.data ?? {}) };
      const key = (n: string) => n.trim().toLowerCase();
      let created = 0;

      const create = async (row: Record<string, unknown>, name: string) => {
        if (ids[key(name)]) return ids[key(name)];
        setProgress(name);
        const { data, error } = await db.from("products").insert({
          name, uom: "pcs", item_class: "finished_good", tax_code: "STD", price_includes_vat: true,
          // Cost comes from production or goods received, never from the selling price.
          cost_price: 0, user_id: userId, created_by: userId, ...row,
        }).select("id").single();
        if (error) throw new Error(`${name}: ${error.message}`);
        ids[key(name)] = data.id;
        created += 1;
        return data.id as string;
      };

      for (const p of MENU_PRODUCTS) {
        const isNew = !ids[key(p.name)];
        const id = await create({ category: p.category, item_type: "sellable", price: p.price, pack_quantity: p.packQuantity, description: p.note ?? null }, p.name);
        if (isNew && p.packQuantity > 1) {
          // Stock is held in pieces; a pack is the larger unit it is sold in.
          await db.from("product_units").insert({ product_id: id, unit_name: "pack", factor: p.packQuantity, created_by: userId });
        }
      }
      for (const p of MENU_COMPONENT_ONLY) {
        await create({ category: p.category, item_type: "non_sellable", price: 0, pack_quantity: 1, description: p.note }, p.name);
      }
      for (const b of MENU_BUNDLES) {
        const isNew = !ids[key(b.name)];
        const id = await create({ category: BUNDLE_CATEGORY, item_type: "sellable", price: b.price, pack_quantity: 1 }, b.name);
        if (!isNew) continue;
        const items = b.contents.map((c) => ({ bundle_product_id: id, component_product_id: ids[key(c.product)], quantity: c.quantity }));
        const { error } = await db.from("product_bundle_items").insert(items);
        if (error) throw new Error(`${b.name}: ${error.message}`);
      }
      return created;
    },
    onSuccess: (n) => {
      setProgress(null);
      toast({ title: n === 0 ? "The menu is already loaded" : `${n} products added`, description: n === 0 ? undefined : "Stock starts at zero. Production runs and goods received add to it." });
      onDone(); onOpenChange(false);
    },
    onError: (e: any) => {
      setProgress(null);
      toast({ title: "The menu was only partly loaded", description: `${e.message} Products already added are kept. Fix the cause and load again; nothing is added twice.`, variant: "destructive" });
      onDone();
    },
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!run.isPending) onOpenChange(o); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Load the menu</DialogTitle>
          <DialogDescription>
            {MENU_PRODUCTS.length} priced products and {MENU_BUNDLES.length} combos, read from the menu images. Prices include VAT.
            Each is added as a finished good with no stock and no cost.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
            <p className="font-medium">Confirm with the owner before loading</p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">{OPEN_QUESTIONS.map((q) => <li key={q}>{q}</li>)}</ul>
          </div>

          {problems.length > 0 && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3">
              <p className="font-medium">The menu data has problems and cannot be loaded</p>
              <ul className="mt-1 list-disc pl-5">{problems.map((p, i) => <li key={i}>{p.where}: {p.problem}</li>)}</ul>
            </div>
          )}

          <div className="max-h-64 overflow-y-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted text-left text-xs text-muted-foreground">
                <tr><th className="px-3 py-1.5 font-medium">Product</th><th className="px-3 py-1.5 font-medium text-right">Pack</th>
                  <th className="px-3 py-1.5 font-medium text-right">Price</th><th className="px-3 py-1.5 font-medium">Status</th></tr>
              </thead>
              <tbody>
                {MENU_PRODUCTS.map((p) => (
                  <tr key={p.name} className="border-t">
                    <td className="px-3 py-1.5">{p.name}<span className="text-muted-foreground"> · {p.category}</span></td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{p.packQuantity}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap">{formatNairaCompact(p.price)}</td>
                    <td className="px-3 py-1.5">{have(p.name) ? "Already there" : "New"}</td>
                  </tr>
                ))}
                {MENU_BUNDLES.map((b) => (
                  <tr key={b.name} className="border-t">
                    <td className="px-3 py-1.5">{b.name}<span className="text-muted-foreground"> · {b.contents.map((c) => `${c.quantity} ${c.product}`).join(", ")}</span></td>
                    <td className="px-3 py-1.5 text-right">1</td>
                    <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap">{formatNairaCompact(b.price)}</td>
                    <td className="px-3 py-1.5">{have(b.name) ? "Already there" : "New"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <label className="flex items-start gap-2">
            <Checkbox className="mt-0.5" checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} />
            <span>The owner has confirmed these prices and answered the questions above.</span>
          </label>
          {!ready && <p className="text-muted-foreground">Loading needs the database update of 26 Dec 2026 (master_data).</p>}
          {progress && <p className="text-muted-foreground">Adding {progress}…</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={run.isPending} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!ready || !confirmed || problems.length > 0 || run.isPending || existing.isLoading || toCreate === 0} onClick={() => run.mutate()}>
            {run.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {toCreate === 0 && !existing.isLoading ? "Already loaded" : `Add ${toCreate} products`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
