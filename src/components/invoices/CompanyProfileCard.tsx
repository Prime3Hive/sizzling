import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// The seller's details printed on every invoice and quotation and sent in the
// structured export: one row in company_profile, edited by an admin.

const FIELDS: { key: Field; label: string; hint?: string }[] = [
  { key: "name", label: "Company name" },
  { key: "tin", label: "TIN", hint: "Tax Identification Number, as registered with the NRS" },
  { key: "rc_number", label: "RC number", hint: "CAC registration number" },
  { key: "address", label: "Address" },
  { key: "phone", label: "Phone" },
  { key: "email", label: "Email" },
  { key: "tagline", label: "Tagline" },
];
type Field = "name" | "tin" | "rc_number" | "address" | "phone" | "email" | "tagline";
type Profile = Record<Field, string>;
const EMPTY: Profile = { name: "", tin: "", rc_number: "", address: "", phone: "", email: "", tagline: "" };

export default function CompanyProfileCard() {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Profile>(EMPTY);
  const [saving, setSaving] = useState(false);

  // null = the table is not there yet (migration 20261226300000 not applied).
  const { data, isLoading } = useQuery<Profile | null>({
    queryKey: ["company-profile-row"],
    retry: false,
    queryFn: async () => {
      const { data: row, error } = await (supabase as any)
        .from("company_profile").select("name, tin, rc_number, address, phone, email, tagline").limit(1).maybeSingle();
      if (error) return null;
      const out = { ...EMPTY };
      FIELDS.forEach(({ key }) => { out[key] = row?.[key] ?? ""; });
      return out;
    },
  });

  useEffect(() => { if (data) setForm(data); }, [data]);

  const dirty = !!data && FIELDS.some(({ key }) => form[key] !== data[key]);

  const save = async () => {
    if (!form.name.trim()) {
      toast({ title: "Enter the company name", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const row: Record<string, unknown> = { id: true, updated_at: new Date().toISOString(), updated_by: user?.id ?? null };
      FIELDS.forEach(({ key }) => { row[key] = form[key].trim() || null; });
      const { error } = await (supabase as any).from("company_profile").upsert(row, { onConflict: "id" });
      if (error) throw error;
      await queryClient.invalidateQueries({ queryKey: ["company-profile-row"] });
      await queryClient.invalidateQueries({ queryKey: ["company-profile"] });
      toast({ title: "Company details saved" });
    } catch (e: any) {
      toast({ title: "Could not save", description: e.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Building2 className="h-4 w-4" /> Company details
        </CardTitle>
        <CardDescription>
          Printed on every invoice and quotation, and sent in the invoice data export.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading</p>
        ) : data === null ? (
          <p className="text-sm text-muted-foreground">
            Not available yet. Apply database migration 20261226300000_invoicing_inventory_p1 to set the company TIN here.
          </p>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {FIELDS.map(({ key, label, hint }) => (
                <div key={key} className={`space-y-1.5 ${key === "address" ? "sm:col-span-2" : ""}`}>
                  <Label htmlFor={`company-${key}`}>{label}</Label>
                  <Input id={`company-${key}`} value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
                  {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
                </div>
              ))}
            </div>
            <Button onClick={save} disabled={saving || !dirty}>
              {saving ? "Saving…" : "Save company details"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
