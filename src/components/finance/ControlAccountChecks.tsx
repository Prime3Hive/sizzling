import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { formatNairaCompact } from "@/lib/currency";

const db = supabase as any;
const num = (v: unknown) => Number(v ?? 0);
const agrees = (d: number) => Math.abs(d) < 0.01;

const SOURCE_LABEL: Record<string, string> = {
  invoice: "Invoices", invoice_payment: "Invoice payments", sale: "Sales", payment: "Sale payments",
  njc_supply: "NJC supplies", njc_supply_payment: "NJC payments", credit_note: "Credit notes",
  credit_refund: "Refunds", expense: "Expenses", payable_settlement: "Supplier payments",
  manual: "Manual journals", payroll: "Payroll", bank_line: "Bank statement lines",
};

function Figure({ label, value, tone }: { label: string; value: string; tone?: "ok" | "warn" }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`text-lg font-semibold tabular-nums whitespace-nowrap ${tone === "ok" ? "text-green-600" : tone === "warn" ? "text-amber-600" : ""}`}>{value}</p>
    </div>
  );
}

function BySource({ code }: { code: string }) {
  const { data, isLoading, error } = useQuery<any[]>({
    queryKey: ["account-by-source", code],
    queryFn: async () => {
      const { data, error } = await db.rpc("fn_account_by_source", { p_code: code });
      if (error) throw error;
      return data ?? [];
    },
  });
  if (isLoading) return <Skeleton className="h-24 w-full" />;
  if (error) return <p className="text-sm text-destructive">The breakdown could not be loaded.</p>;
  if (!data?.length) return <p className="text-sm text-muted-foreground">Nothing has been posted to {code}.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="py-1 pr-3 font-medium">Posted by</th>
            <th className="py-1 px-3 font-medium text-right">Entries</th>
            <th className="py-1 px-3 font-medium text-right">Debits</th>
            <th className="py-1 px-3 font-medium text-right">Credits</th>
            <th className="py-1 pl-3 font-medium text-right">Balance</th>
          </tr>
        </thead>
        <tbody>
          {data.map((r) => (
            <tr key={r.source_type} className="border-t">
              <td className="py-1.5 pr-3">{SOURCE_LABEL[r.source_type] ?? r.source_type}</td>
              <td className="py-1.5 px-3 text-right tabular-nums">{num(r.entries).toLocaleString("en-NG")}</td>
              <td className="py-1.5 px-3 text-right tabular-nums whitespace-nowrap">{formatNairaCompact(num(r.debits))}</td>
              <td className="py-1.5 px-3 text-right tabular-nums whitespace-nowrap">{formatNairaCompact(num(r.credits))}</td>
              <td className="py-1.5 pl-3 text-right tabular-nums whitespace-nowrap font-medium">{formatNairaCompact(num(r.balance))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const NOT_READY = "This check needs the database update of 26 Dec 2026 (books_reconcile). Ask an admin to apply it.";

/** Receivables and payables: the documents beside the ledger account they should equal. */
export function ControlAccountChecks() {
  const [showAr, setShowAr] = useState(false);
  const [showAp, setShowAp] = useState(false);

  const ar = useQuery<any | null>({
    queryKey: ["receivables-check"],
    queryFn: async () => {
      const { data, error } = await db.rpc("fn_receivables_check");
      if (error) throw error;
      return Array.isArray(data) ? data[0] ?? null : data;
    },
    retry: false,
  });
  const ap = useQuery<any | null>({
    queryKey: ["payables-check"],
    queryFn: async () => {
      const { data, error } = await db.rpc("fn_payables_check");
      if (error) throw error;
      return Array.isArray(data) ? data[0] ?? null : data;
    },
    retry: false,
  });

  const arDiff = num(ar.data?.difference);
  const apDiff = num(ap.data?.difference);

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Receivables: what customers owe vs ledger 1100</CardTitle>
          <CardDescription>
            Unpaid invoices, sales and NJC supplies should add up to Accounts Receivable. This is the figure
            Invoices, the Finance overview and the balance sheet show.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {ar.isLoading ? <Skeleton className="h-20 w-full" /> : ar.error ? (
            <p className="text-sm text-muted-foreground">{NOT_READY}</p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-sm">
                <Figure label="Unpaid invoices" value={formatNairaCompact(num(ar.data?.invoices_outstanding))} />
                <Figure label="Unpaid sales" value={formatNairaCompact(num(ar.data?.sales_outstanding))} />
                <Figure label="Unpaid NJC supplies" value={formatNairaCompact(num(ar.data?.njc_outstanding))} />
                <Figure label="Owed by customers" value={formatNairaCompact(num(ar.data?.documents_total))} />
                <Figure label="Ledger 1100" value={formatNairaCompact(num(ar.data?.ledger_balance))} />
                <Figure label="Difference" tone={agrees(arDiff) ? "ok" : "warn"}
                  value={agrees(arDiff) ? "Agrees" : formatNairaCompact(arDiff)} />
              </div>
              {!agrees(arDiff) && (
                <p className="text-sm text-muted-foreground">
                  The ledger holds {formatNairaCompact(Math.abs(arDiff))} {arDiff > 0 ? "more" : "less"} than the documents explain.
                  The breakdown shows which kind of posting it comes from.
                </p>
              )}
              <Button variant="outline" size="sm" onClick={() => setShowAr((v) => !v)}>
                {showAr ? "Hide" : "Show"} where 1100 comes from
              </Button>
              {showAr && <BySource code="1100" />}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Payables: unpaid supplier bills vs ledger 2000</CardTitle>
          <CardDescription>
            Accounts Payable should equal the unpaid bills and never fall below zero. A supplier payment with
            no bill behind it is held in 1310 Supplier Prepayments until the bill is recorded.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {ap.isLoading ? <Skeleton className="h-20 w-full" /> : ap.error ? (
            <p className="text-sm text-muted-foreground">{NOT_READY}</p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
                <Figure label="Unpaid bills" value={formatNairaCompact(num(ap.data?.unpaid_bills))} />
                <Figure label="Ledger 2000" tone={num(ap.data?.ledger_balance) < 0 ? "warn" : undefined}
                  value={formatNairaCompact(num(ap.data?.ledger_balance))} />
                <Figure label="Difference" tone={agrees(apDiff) ? "ok" : "warn"}
                  value={agrees(apDiff) ? "Agrees" : formatNairaCompact(apDiff)} />
                <Figure label="Supplier prepayments (1310)" tone={num(ap.data?.supplier_prepayments) > 0 ? "warn" : undefined}
                  value={formatNairaCompact(num(ap.data?.supplier_prepayments))} />
              </div>
              <Button variant="outline" size="sm" onClick={() => setShowAp((v) => !v)}>
                {showAp ? "Hide" : "Show"} where 2000 comes from
              </Button>
              {showAp && <BySource code="2000" />}
            </>
          )}
        </CardContent>
      </Card>
    </>
  );
}
