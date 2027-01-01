import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Scale, BookOpen, ListTree, Plus, Trash2, Loader2, CheckCircle2, AlertTriangle, TrendingUp, Landmark, Receipt, Banknote } from "lucide-react";
import { formatNairaCompact } from "@/lib/currency";
import { safeFormat } from "@/lib/safeDate";
import { useProfitAndLoss } from "@/hooks/useProfitAndLoss";
import { fetchAll } from "@/lib/fetchAll";
import AmountCorrectionScreen from "@/components/expenses/AmountCorrectionScreen";
import { todayLagos, formatDate, formatRange } from "@/lib/dates";
import { ExportMenu } from "@/components/ExportMenu";
import { ControlAccountChecks } from "@/components/finance/ControlAccountChecks";
import { CashUp } from "@/components/finance/CashUp";
import { PeriodLockCard } from "@/components/finance/PeriodLockCard";
import { useRoles } from "@/hooks/useRoles";
import { statusLabel } from '@/components/shell/ui';

interface Account {
  id: string; code: string; name: string;
  type: "asset" | "liability" | "equity" | "income" | "expense";
  normal_balance: "debit" | "credit"; is_active: boolean; sort_order: number;
}
interface JournalLine { id: string; entry_id: string; account_id: string; debit: number; credit: number; description: string | null; reconciled_at?: string | null; }
interface LineWithMeta extends JournalLine { entry_date: string; memo?: string | null; chart_of_accounts: { code: string; name: string; type: string; normal_balance: string } | null; }

const typeLabels: Record<string, string> = {
  asset: "Assets", liability: "Liabilities", equity: "Equity", income: "Income", expense: "Expenses",
};
const typeOrder = ["asset", "liability", "equity", "income", "expense"];

const BLANK_LINE = () => ({ account_id: "", debit: "", credit: "", description: "" });

// Liability accounts tracked in the Remittances register, with the party each
// balance is owed to and its deadline (statutory where applicable).
const REMITTANCE_ACCOUNTS: { code: string; agency: string; deadline: string }[] = [
  // Suppliers are not paid from here. A payment posted straight to 2000 with no
  // bill behind it is what left Accounts Payable below zero; supplier payments
  // settle a recorded payable (Staff reports > Payables) instead.
  { code: "2100", agency: "NRS (VAT)", deadline: "21st of the following month" },
  { code: "2300", agency: "State IRS (PAYE)", deadline: "10th of the following month" },
  { code: "2310", agency: "Staff PFAs (Pension)", deadline: "7 working days after payday" },
  { code: "2320", agency: "Federal Mortgage Bank (NHF)", deadline: "Monthly" },
  { code: "2340", agency: "Per agreement (other deductions)", deadline: "—" },
];

// ── Ledger totals per account ────────────────────────────────────────────────
// The statements need one debit and one credit figure per account for a date
// range. The database adds them up (fn_account_totals); this page used to
// download every journal line and add them in the browser, which took longer
// with every posting.

interface AccountTotal { account_id: string; debit: number; credit: number; line_count: number; moved: boolean }
type Aggregate = {
  byAccount: Record<string, { account: any; debit: number; credit: number; moved: boolean }>;
  orphans: { lines: number; debit: number; credit: number };
};

const LINE_COLUMNS = "id, entry_id, account_id, debit, credit, description, reconciled_at, journal_entries!inner(entry_date, memo, source_type, is_reversed, reversal_of_id), chart_of_accounts(code, name, type, normal_balance)";
const withMeta = (r: any): LineWithMeta => ({
  ...r, entry_date: r.journal_entries?.entry_date, memo: r.journal_entries?.memo, source_type: r.journal_entries?.source_type,
  // An entry and its reversal are a cancelled pair (nil together).
  cancelled: !!(r.journal_entries?.is_reversed || r.journal_entries?.reversal_of_id),
});

/** Every posted line, by page. Only used where the database function is not installed yet. */
const downloadAllLines = () => fetchAll<any>((from, to) => (supabase as any)
  .from("journal_lines").select(LINE_COLUMNS).order("id", { ascending: true }).range(from, to))
  .then((rows) => rows.map(withMeta));

/**
 * The rules fn_account_totals applies, for the fallback. `from` null means
 * balances as at `to`: every line counts, and a reversed entry cancels itself.
 * With `from`, it is activity in a period: the year-end closing entry is left
 * out, and so is a cancelled pair, whose halves can fall in different months.
 */
function totalsFromLines(lines: LineWithMeta[], from: string | null, to: string): AccountTotal[] {
  const out = new Map<string, AccountTotal>();
  for (const l of lines) {
    if (!l.entry_date || l.entry_date > to) continue;
    if (from && (l.entry_date < from || (l as any).source_type === "year_close" || (l as any).cancelled)) continue;
    const debit = Number(l.debit) || 0, credit = Number(l.credit) || 0;
    const t = out.get(l.account_id) ?? { account_id: l.account_id, debit: 0, credit: 0, line_count: 0, moved: false };
    t.debit += debit; t.credit += credit; t.line_count += 1;
    if (debit > 0 || credit > 0) t.moved = true;
    out.set(l.account_id, t);
  }
  return [...out.values()];
}

/**
 * Totals laid over the chart of accounts, so every account is represented. An
 * account that was posted to but nets to nil still carries movement and must
 * still appear: Accounts Payable is the case that matters, since every goods
 * receipt credits it and every supplier payment debits it.
 *
 * A total whose account no longer resolves is counted as an orphan, not
 * dropped: dropping it would quietly unbalance the statements.
 */
function layOverAccounts(totals: AccountTotal[], accounts: Account[]): Aggregate {
  const byAccount: Aggregate["byAccount"] = {};
  for (const a of accounts) byAccount[a.id] = { account: a, debit: 0, credit: 0, moved: false };
  const orphans = { lines: 0, debit: 0, credit: 0 };
  for (const t of totals) {
    const slot = byAccount[t.account_id];
    if (!slot) { orphans.lines += t.line_count; orphans.debit += t.debit; orphans.credit += t.credit; continue; }
    slot.debit += t.debit; slot.credit += t.credit;
    if (t.moved) slot.moved = true;
  }
  return { byAccount, orphans };
}

function useAccountTotals(from: string | null, to: string) {
  const qc = useQueryClient();
  return useQuery<AccountTotal[]>({
    // Under "journal-all-lines" so every existing invalidation still refreshes it.
    queryKey: ["journal-all-lines", "totals", from, to],
    enabled: !!to,
    placeholderData: (previous) => previous,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("fn_account_totals", { p_from: from, p_to: to });
      if (!error) {
        return ((data ?? []) as any[]).map((r) => ({
          account_id: r.account_id, debit: Number(r.debit) || 0, credit: Number(r.credit) || 0,
          line_count: Number(r.line_count) || 0, moved: !!r.moved,
        }));
      }
      // PGRST202: the function is not installed (migration 20270102100000).
      // Anything else must fail loudly: a partial ledger is worse than none.
      if (error.code !== "PGRST202") throw error;
      const lines = await qc.fetchQuery({ queryKey: ["journal-all-lines", "download"], queryFn: downloadAllLines, staleTime: 60_000 });
      return totalsFromLines(lines, from, to);
    },
  });
}

export default function Accounting() {
  const { user } = useAuth();
  const { isAdmin, access } = useRoles();
  // With the new roles deciding, a journal is prepared here and posted when
  // someone else approves it (Inbox). Until then it posts at once, as before.
  const journalsNeedApproval = access.mode === 'roles';
  const { toast } = useToast();
  const qc = useQueryClient();

  const today = todayLagos();
  const yearStart = `${new Date().getFullYear()}-01-01`;
  const [tab, setTab] = useState("trial-balance");
  const [asOf, setAsOf] = useState(today);
  const [isFrom, setIsFrom] = useState(yearStart);
  const [isTo, setIsTo] = useState(today);
  const [bsAsOf, setBsAsOf] = useState(today);
  const [entryOpen, setEntryOpen] = useState(false);
  const [entryDate, setEntryDate] = useState(todayLagos());
  const [entryMemo, setEntryMemo] = useState("");
  const [lines, setLines] = useState([BLANK_LINE(), BLANK_LINE()]);
  const [saving, setSaving] = useState(false);

  // ── Queries ──
  const { data: accounts = [] } = useQuery<Account[]>({
    queryKey: ["coa"],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("chart_of_accounts").select("*").order("sort_order");
      if (error) throw error;
      return data ?? [];
    },
  });

  // Debit and credit per account for each range a statement needs. Ranges that
  // coincide (as at today, on first load) share one request.
  const totalsToday = useAccountTotals(null, today);
  const totalsAsOf = useAccountTotals(null, asOf);
  const totalsPeriod = useAccountTotals(isFrom, isTo);
  const totalsBs = useAccountTotals(null, bsAsOf);
  const tbLoading = totalsToday.isLoading || totalsAsOf.isLoading || totalsPeriod.isLoading || totalsBs.isLoading;
  const ledgerError = totalsToday.error ?? totalsAsOf.error ?? totalsPeriod.error ?? totalsBs.error;

  const { data: entries = [], isLoading: entriesLoading } = useQuery<any[]>({
    queryKey: ["journal-entries"],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("journal_entries")
        .select("id, entry_no, entry_date, memo, source_type, journal_lines(id, debit, credit, description, chart_of_accounts(code, name))")
        .order("entry_date", { ascending: false })
        .order("entry_no", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data ?? [];
    },
  });

  // Cash and bank accounts (1000 to 1099) with today's balance, for the Cash tab.
  const moneyAccounts = useMemo(() => {
    const { byAccount } = layOverAccounts(totalsToday.data ?? [], accounts);
    return Object.values(byAccount)
      .filter((r) => r.account.type === "asset" && r.account.code >= "1000" && r.account.code <= "1099")
      .map((r) => ({ code: r.account.code, name: r.account.name, balance: r.debit - r.credit }))
      .sort((a, b) => a.code.localeCompare(b.code));
  }, [totalsToday.data, accounts]);

  // ── Trial balance (as of date) ──
  const trialBalance = useMemo(() => {
    const { byAccount, orphans } = layOverAccounts(totalsAsOf.data ?? [], accounts);
    const rows = Object.values(byAccount).map((r) => {
      const net = r.debit - r.credit;
      return { ...r, balanceDebit: net > 0 ? net : 0, balanceCredit: net < 0 ? -net : 0 };
    })
      // An account earns its row by having been posted to, not by closing on a
      // number. Filtering on the closing balance alone hides every account that
      // nets to nil over the period, which is exactly how a live Accounts
      // Payable account disappeared off the face of the trial balance.
      .filter((r) => r.moved || r.balanceDebit > 0.005 || r.balanceCredit > 0.005);
    rows.sort((a, b) => a.account.code.localeCompare(b.account.code));
    const totalDebit = rows.reduce((s, r) => s + r.balanceDebit, 0) + orphans.debit;
    const totalCredit = rows.reduce((s, r) => s + r.balanceCredit, 0) + orphans.credit;
    return {
      rows, orphans, totalDebit, totalCredit,
      balanced: Math.abs(totalDebit - totalCredit) < 0.01,
    };
  }, [totalsAsOf.data, accounts]);

  // ── Income statement (period) ──
  const incomeStatement = useMemo(() => {
    const { byAccount } = layOverAccounts(totalsPeriod.data ?? [], accounts);
    const income: any[] = [], expense: any[] = [];
    for (const r of Object.values(byAccount)) {
      if (r.account.type === "income") {
        const bal = r.credit - r.debit; // credit-normal
        if (Math.abs(bal) > 0.005) income.push({ ...r, balance: bal });
      } else if (r.account.type === "expense") {
        const bal = r.debit - r.credit; // debit-normal
        if (Math.abs(bal) > 0.005) expense.push({ ...r, balance: bal });
      }
    }
    income.sort((a, b) => a.account.code.localeCompare(b.account.code));
    expense.sort((a, b) => a.account.code.localeCompare(b.account.code));
    const totalIncome = income.reduce((s, r) => s + r.balance, 0);
    const totalExpense = expense.reduce((s, r) => s + r.balance, 0);
    return { income, expense, totalIncome, totalExpense, netIncome: totalIncome - totalExpense };
  }, [totalsPeriod.data, accounts]);

  // ── Balance sheet (as of date) ──
  const balanceSheet = useMemo(() => {
    const { byAccount } = layOverAccounts(totalsBs.data ?? [], accounts);
    const assets: any[] = [], liabilities: any[] = [], equity: any[] = [];
    let incomeToDate = 0, expenseToDate = 0;
    for (const r of Object.values(byAccount)) {
      const t = r.account.type;
      if (t === "asset") {
        const bal = r.debit - r.credit;
        // A cash account in credit is not an asset worth less than nothing —
        // it is money owed to the bank. Presenting it as a negative asset
        // understates both sides of the sheet and hides an overdraft from the
        // one statement whose job is to show what the business owes.
        if (bal < -0.005) {
          liabilities.push({ ...r, balance: -bal, overdraft: true });
        } else if (Math.abs(bal) > 0.005) {
          assets.push({ ...r, balance: bal });
        }
      } else if (t === "liability") {
        const bal = r.credit - r.debit;
        if (Math.abs(bal) > 0.005) liabilities.push({ ...r, balance: bal });
      } else if (t === "equity") {
        const bal = r.credit - r.debit;
        if (Math.abs(bal) > 0.005) equity.push({ ...r, balance: bal });
      } else if (t === "income") {
        incomeToDate += r.credit - r.debit;
      } else if (t === "expense") {
        expenseToDate += r.debit - r.credit;
      }
    }
    [assets, liabilities, equity].forEach((g) => g.sort((a, b) => a.account.code.localeCompare(b.account.code)));
    const retainedEarnings = incomeToDate - expenseToDate; // cumulative net profit to date
    const totalAssets = assets.reduce((s, r) => s + r.balance, 0);
    const totalLiabilities = liabilities.reduce((s, r) => s + r.balance, 0);
    const totalEquityPosted = equity.reduce((s, r) => s + r.balance, 0);
    const totalEquity = totalEquityPosted + retainedEarnings;
    const totalLiabEquity = totalLiabilities + totalEquity;
    return {
      assets, liabilities, equity, retainedEarnings,
      totalAssets, totalLiabilities, totalEquity, totalLiabEquity,
      balanced: Math.abs(totalAssets - totalLiabEquity) < 0.01,
    };
  }, [totalsBs.data, accounts]);

  // ── New entry helpers ──
  const lineTotals = useMemo(() => {
    const d = lines.reduce((s, l) => s + (parseFloat(l.debit) || 0), 0);
    const c = lines.reduce((s, l) => s + (parseFloat(l.credit) || 0), 0);
    return { d, c, balanced: Math.abs(d - c) < 0.01 && d > 0 };
  }, [lines]);

  const resetEntry = () => {
    setEntryDate(todayLagos());
    setEntryMemo("");
    setLines([BLANK_LINE(), BLANK_LINE()]);
  };

  const saveEntry = useMutation({
    mutationFn: async () => {
      const validLines = lines.filter((l) => l.account_id && ((parseFloat(l.debit) || 0) > 0 || (parseFloat(l.credit) || 0) > 0));
      if (validLines.length < 2) throw new Error("Add at least two lines");
      if (!lineTotals.balanced) throw new Error("Entry must balance (debits = credits)");

      if (journalsNeedApproval) {
        const { error } = await (supabase as any).rpc("submit_journal", {
          p_date: entryDate,
          p_memo: entryMemo.trim(),
          p_lines: validLines.map((l) => ({
            code: accounts.find((a) => a.id === l.account_id)?.code,
            debit: parseFloat(l.debit) || 0,
            credit: parseFloat(l.credit) || 0,
            desc: l.description.trim() || null,
          })),
        });
        if (error) throw error;
        return;
      }

      const { data: entry, error: eErr } = await (supabase as any)
        .from("journal_entries")
        .insert({ entry_date: entryDate, memo: entryMemo.trim() || null, source_type: "manual", created_by: user?.id })
        .select("id").single();
      if (eErr) throw eErr;

      const rows = validLines.map((l) => ({
        entry_id: entry.id,
        account_id: l.account_id,
        debit: parseFloat(l.debit) || 0,
        credit: parseFloat(l.credit) || 0,
        description: l.description.trim() || null,
      }));
      const { error: lErr } = await (supabase as any).from("journal_lines").insert(rows);
      if (lErr) throw lErr;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["journal-entries"] });
      qc.invalidateQueries({ queryKey: ["tb-lines"] });
      toast(journalsNeedApproval
        ? { title: "Journal sent for approval", description: "It is posted to the ledger when the Finance Manager approves it." }
        : { title: "Journal entry posted" });
      setEntryOpen(false);
      resetEntry();
    },
    onError: (e: any) => toast({ title: "Could not post entry", description: e.message, variant: "destructive" }),
  });

  const setLine = (i: number, field: string, value: string) =>
    setLines((prev) => prev.map((l, idx) => idx === i ? { ...l, [field]: value } : l));
  const addLine = () => setLines((prev) => [...prev, BLANK_LINE()]);
  const removeLine = (i: number) => setLines((prev) => prev.length > 2 ? prev.filter((_, idx) => idx !== i) : prev);

  // ── Statutory remittances ────────────────────────────────────────────────────
  // Outstanding balance per statutory liability account (2100 VAT, 2300 PAYE,
  // 2310 Pension, 2320 NHF, 2340 Other) as of today, straight from the ledger.
  const remittanceRows = useMemo(() => {
    const { byAccount } = layOverAccounts(totalsToday.data ?? [], accounts);
    return REMITTANCE_ACCOUNTS.map((meta) => {
      const entry = Object.entries(byAccount).find(([, r]) => (r.account as any)?.code === meta.code);
      const accountId = entry?.[0] ?? accounts.find((a) => a.code === meta.code)?.id ?? null;
      const r = entry?.[1];
      const balance = r ? r.credit - r.debit : 0; // credit-normal liability
      const name = (r?.account as any)?.name ?? accounts.find((a) => a.code === meta.code)?.name ?? meta.code;
      return { ...meta, accountId, name, balance };
    });
  }, [totalsToday.data, accounts]);

  const [remitOpen, setRemitOpen] = useState(false);
  const [remitTarget, setRemitTarget] = useState<{ code: string; name: string; accountId: string | null; balance: number } | null>(null);
  const [remitAmount, setRemitAmount] = useState("");
  const [remitDate, setRemitDate] = useState(today);
  const [remitRef, setRemitRef] = useState("");

  const bankAccountId = accounts.find((a) => a.code === "1010")?.id ?? null;

  // ── Books Check: GL vs operational reports ───────────────────────────────────
  // The operational pages (Finance, P&L, Dashboard) aggregate raw tables; the
  // statements here derive from the journal. This check compares the two so any
  // drift between the books is surfaced instead of silently diverging.
  // These reads serve the Books check tab alone, so they wait for it.
  const onBooksCheck = tab === "books-check";
  const [bcFrom, setBcFrom] = useState(yearStart);
  const [bcTo, setBcTo] = useState(today);

  const { data: bcInvoices = [] } = useQuery<any[]>({
    queryKey: ["bc-invoices", bcFrom, bcTo],
    enabled: onBooksCheck,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("invoices")
        .select("total_amount, tax_amount, issue_date")
        .eq("status", "invoice")
        .gte("issue_date", bcFrom).lte("issue_date", bcTo);
      if (error) throw error;
      return data ?? [];
    },
  });
  const { data: bcSales = [] } = useQuery<any[]>({
    queryKey: ["bc-sales", bcFrom, bcTo],
    enabled: onBooksCheck,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sales")
        .select("total_amount, vat_amount, sale_date")
        .neq("status", "cancelled")
        .gte("sale_date", bcFrom).lte("sale_date", bcTo);
      if (error) throw error;
      return data ?? [];
    },
  });
  const { data: bcExpenses = [] } = useQuery<any[]>({
    queryKey: ["bc-expenses", bcFrom, bcTo],
    enabled: onBooksCheck,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("expenses")
        .select("amount, date")
        .eq("status", "approved")
        .gte("date", bcFrom).lte("date", bcTo);
      if (error) throw error;
      return data ?? [];
    },
  });
  const { data: bcPayroll = [] } = useQuery<any[]>({
    queryKey: ["bc-payroll", bcFrom, bcTo],
    enabled: onBooksCheck,
    queryFn: () => fetchAll<any>((from, to) => (supabase as any)
      .from("payroll_records")
      .select("id, basic_salary, allowances, pension_employer, net_pay")
      .eq("status", "paid")
      .gte("period_start", bcFrom).lte("period_start", bcTo)
      .order("id").range(from, to)),
  });
  const { data: bcCommissionRows = [] } = useQuery<any[]>({
    queryKey: ["bc-commission", bcFrom, bcTo],
    enabled: onBooksCheck,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("commission_periods")
        .select("total_allocated, period_end, status")
        .eq("status", "approved")
        .gte("period_end", bcFrom).lte("period_end", bcTo);
      if (error) return [];
      return data ?? [];
    },
  });

  // The ledger side is THE P&L — the same function every page uses.
  const bcGl = useProfitAndLoss(bcFrom, bcTo, onBooksCheck);

  const { data: invCheck, refetch: refetchInvCheck } = useQuery<{ stock_value: number; ledger_value: number; difference: number } | null>({
    queryKey: ["inventory-ledger-check"],
    enabled: onBooksCheck,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("fn_inventory_ledger_check");
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      return row ? { stock_value: Number(row.stock_value), ledger_value: Number(row.ledger_value), difference: Number(row.difference) } : null;
    },
  });
  const [syncOffset, setSyncOffset] = useState<"5010" | "3000">("5010");
  const [syncDate, setSyncDate] = useState(today);
  const syncInventory = useMutation({
    mutationFn: async () => {
      const { data, error } = await (supabase as any).rpc("fn_sync_inventory_ledger", { p_date: syncDate, p_offset: syncOffset });
      if (error) throw error;
      return Number(data ?? 0);
    },
    onSuccess: (d) => {
      toast({ title: d === 0 ? "Already matching" : "Ledger inventory updated", description: d === 0 ? undefined : `Posted ${formatNairaCompact(Math.abs(d))} ${d > 0 ? "into" : "out of"} inventory.` });
      refetchInvCheck();
      qc.invalidateQueries({ queryKey: ["journal-all-lines"] });
      qc.invalidateQueries({ queryKey: ["journal-entries"] });
      qc.invalidateQueries({ queryKey: ["profit-and-loss"] });
    },
    onError: (e: any) => toast({ title: "Could not update inventory", description: e.message, variant: "destructive" }),
  });
  const [closeYear, setCloseYear] = useState(String(new Date().getFullYear() - 1));
  const closeYearMut = useMutation({
    mutationFn: async () => {
      const { data, error } = await (supabase as any).rpc("fn_close_year", { p_year: Number(closeYear) });
      if (error) throw error;
      return Number(data ?? 0);
    },
    onSuccess: (net) => {
      toast({ title: `${closeYear} closed`, description: `${net >= 0 ? "Profit" : "Loss"} of ${formatNairaCompact(Math.abs(net))} moved to 3100 Retained Earnings.` });
      qc.invalidateQueries({ queryKey: ["journal-all-lines"] });
      qc.invalidateQueries({ queryKey: ["journal-entries"] });
    },
    onError: (e: any) => toast({ title: "Could not close the year", description: e.message, variant: "destructive" }),
  });

  const booksCheck = useMemo(() => {
    const t = bcGl.totals;
    const glRevenue = t.revenue;
    const glExpense = t.cogs + t.opex + t.payroll + t.commission;

    const opsRevenue =
      bcInvoices.reduce((s, i) => s + Number(i.total_amount) - Number(i.tax_amount ?? 0), 0) +
      bcSales.reduce((s, x) => s + Number(x.total_amount) - Number(x.vat_amount ?? 0), 0);
    const opsExpenses = bcExpenses.reduce((s, e) => s + Number(e.amount), 0);
    // Same payroll basis as the ledger: gross (basic, or net for legacy rows)
    // + allowances + employer pension.
    const opsPayrollGross = bcPayroll.reduce(
      (s, p) => s + Number(p.basic_salary ?? p.net_pay ?? 0) + Number(p.allowances ?? 0) + Number(p.pension_employer ?? 0), 0);
    const opsCommission = bcCommissionRows.reduce((s, c) => s + Number(c.total_allocated ?? 0), 0);
    const opsCosts = opsExpenses + opsPayrollGross + opsCommission;

    return {
      glRevenue, glExpense,
      glNet: glRevenue - glExpense,
      opsRevenue, opsCosts,
      opsNet: opsRevenue - opsCosts,
      revDelta: glRevenue - opsRevenue,
      expDelta: glExpense - opsCosts,
    };
  }, [bcGl.rows, bcInvoices, bcSales, bcExpenses, bcPayroll, bcCommissionRows]);

  // ── Bank reconciliation ──────────────────────────────────────────────────────
  const [recAccountCode, setRecAccountCode] = useState("1010");
  const [recTo, setRecTo] = useState(today);
  const [recStatementBal, setRecStatementBal] = useState("");

  const recAccount = accounts.find((a) => a.code === recAccountCode) ?? null;

  // The lines of the one account being reconciled, fetched when the tab is opened.
  const { data: recLines = [], isLoading: recLoading } = useQuery<LineWithMeta[]>({
    queryKey: ["journal-all-lines", "account", recAccount?.id, recTo],
    enabled: tab === "bank-rec" && !!recAccount,
    placeholderData: (previous) => previous,
    queryFn: async () => {
      const rows = await fetchAll<any>((from, to) => (supabase as any)
        .from("journal_lines").select(LINE_COLUMNS)
        .eq("account_id", recAccount!.id)
        .lte("journal_entries.entry_date", recTo)
        .order("id", { ascending: true }).range(from, to));
      return rows.map(withMeta)
        .sort((a, b) => (a.entry_date < b.entry_date ? -1 : a.entry_date > b.entry_date ? 1 : 0));
    },
  });

  const recTotals = useMemo(() => {
    const ledger = recLines.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0);
    const reconciled = recLines
      .filter((l) => l.reconciled_at)
      .reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0);
    const statement = parseFloat(recStatementBal);
    return {
      ledger,
      reconciled,
      unreconciledCount: recLines.filter((l) => !l.reconciled_at).length,
      statement: isNaN(statement) ? null : statement,
      difference: isNaN(statement) ? null : statement - reconciled,
    };
  }, [recLines, recStatementBal]);

  const toggleReconciled = useMutation({
    mutationFn: async (line: LineWithMeta) => {
      const { error } = await (supabase as any)
        .from("journal_lines")
        .update(line.reconciled_at
          ? { reconciled_at: null, reconciled_by: null }
          : { reconciled_at: new Date().toISOString(), reconciled_by: user?.id ?? null })
        .eq("id", line.id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["journal-all-lines"] }),
    onError: (e: any) => toast({ title: "Could not update line", description: e.message, variant: "destructive" }),
  });

  const saveRemittance = useMutation({
    mutationFn: async () => {
      if (!remitTarget?.accountId) throw new Error("Liability account not found in the chart of accounts");
      if (!bankAccountId) throw new Error("Bank account (1010) not found in the chart of accounts");
      const amt = parseFloat(remitAmount) || 0;
      if (amt <= 0) throw new Error("Enter the amount remitted");
      if (amt > remitTarget.balance + 0.005) {
        throw new Error(`Amount exceeds the outstanding balance of ${formatNairaCompact(remitTarget.balance)}`);
      }

      const memo = `Remittance — ${remitTarget.name}${remitRef.trim() ? ` (ref ${remitRef.trim()})` : ""}`;
      const { data: entry, error: eErr } = await (supabase as any)
        .from("journal_entries")
        .insert({ entry_date: remitDate, memo, source_type: "remittance", created_by: user?.id })
        .select("id").single();
      if (eErr) throw eErr;

      const { error: lErr } = await (supabase as any).from("journal_lines").insert([
        { entry_id: entry.id, account_id: remitTarget.accountId, debit: amt, credit: 0, description: "Liability settled" },
        { entry_id: entry.id, account_id: bankAccountId, debit: 0, credit: amt, description: remitRef.trim() || "Bank remittance" },
      ]);
      if (lErr) throw lErr;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["journal-all-lines"] });
      qc.invalidateQueries({ queryKey: ["journal-entries"] });
      toast({ title: "Remittance recorded", description: "The liability balance has been reduced." });
      setRemitOpen(false); setRemitTarget(null); setRemitAmount(""); setRemitRef("");
    },
    onError: (e: any) => toast({ title: "Could not record remittance", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-6 max-md:space-y-4">
      {/* On a phone the top bar already names the page. */}
      <div className="max-lg:hidden">
        <h1 className="text-2xl font-bold flex items-center gap-2"><Scale className="h-6 w-6" /> Accounting</h1>
        <p className="text-sm text-muted-foreground mt-1">Double-entry ledger, trial balance and chart of accounts.</p>
      </div>

      {/* A ledger that did not load must not pass for an empty one. */}
      {ledgerError && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">The ledger totals could not be loaded</p>
            <p className="text-muted-foreground">The statements below are not complete. Try again.</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => qc.invalidateQueries({ queryKey: ["journal-all-lines"] })}>Try again</Button>
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="trial-balance" className="gap-2"><Scale className="h-4 w-4" /> Trial balance</TabsTrigger>
          <TabsTrigger value="income" className="gap-2"><TrendingUp className="h-4 w-4" /> Income statement</TabsTrigger>
          <TabsTrigger value="balance-sheet" className="gap-2"><Landmark className="h-4 w-4" /> Balance sheet</TabsTrigger>
          <TabsTrigger value="remittances" className="gap-2"><Receipt className="h-4 w-4" /> Remittances</TabsTrigger>
          <TabsTrigger value="bank-rec" className="gap-2"><Banknote className="h-4 w-4" /> Bank rec</TabsTrigger>
          <TabsTrigger value="cash" className="gap-2"><Banknote className="h-4 w-4" /> Cash</TabsTrigger>
          <TabsTrigger value="books-check" className="gap-2"><CheckCircle2 className="h-4 w-4" /> Books check</TabsTrigger>
          <TabsTrigger value="journal" className="gap-2"><BookOpen className="h-4 w-4" /> Journal</TabsTrigger>
          <TabsTrigger value="accounts" className="gap-2"><ListTree className="h-4 w-4" /> Chart of accounts</TabsTrigger>
          <TabsTrigger value="corrections" className="gap-2"><AlertTriangle className="h-4 w-4" /> Amount corrections</TabsTrigger>
        </TabsList>

        {/* ── Trial Balance ── */}
        {/* Migration M-03: re-capture the amounts the old parser corrupted. */}
        <TabsContent value="corrections" className="space-y-4">
          <AmountCorrectionScreen />
        </TabsContent>

        <TabsContent value="trial-balance" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div>
                  <CardTitle className="text-base">Trial balance</CardTitle>
                  <CardDescription>Account balances as of the selected date</CardDescription>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <Label className="text-xs">As of</Label>
                    <Input type="date" aria-label="Trial balance as of" className="h-9 w-40" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
                  </div>
                  <ExportMenu size="sm" className="h-9" disabled={tbLoading} table={() => ({
                    title: "Trial balance",
                    subtitle: `As of ${formatDate(asOf)}`,
                    columns: [
                      { header: "Code", value: (r: any) => r.code },
                      { header: "Account", value: (r: any) => r.name },
                      { header: "Debit (NGN)", value: (r: any) => r.debit || null, kind: "money" as const },
                      { header: "Credit (NGN)", value: (r: any) => r.credit || null, kind: "money" as const },
                    ],
                    rows: [
                      ...trialBalance.rows.map((r) => ({ code: r.account.code, name: r.account.name, debit: r.balanceDebit, credit: r.balanceCredit })),
                      // Lines whose account is missing still count, so the rows add up to the total.
                      ...(trialBalance.orphans.lines > 0
                        ? [{ code: "", name: "Lines with no account", debit: trialBalance.orphans.debit, credit: trialBalance.orphans.credit }]
                        : []),
                    ],
                    footer: ["", "Total", trialBalance.totalDebit, trialBalance.totalCredit],
                  })} />
                  <Badge variant="outline" className={trialBalance.balanced ? "bg-green-50 text-green-700 border-green-200 h-9 px-3" : "bg-red-50 text-red-700 border-red-200 h-9 px-3"}>
                    {trialBalance.balanced ? <><CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Balanced</> : <><AlertTriangle className="h-3.5 w-3.5 mr-1" /> Out of balance</>}
                  </Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {tbLoading ? (
                <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : trialBalance.rows.length === 0 ? (
                <div className="py-12 text-center text-muted-foreground">
                  <Scale className="h-8 w-8 mx-auto mb-2 opacity-40" />
                  <p>No journal activity yet. Post entries in the Journal tab.</p>
                </div>
              ) : (
                <Table stack>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-20">Code</TableHead>
                      <TableHead>Account</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="text-right">Debit</TableHead>
                      <TableHead className="text-right">Credit</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {trialBalance.rows.map((r) => (
                      <TableRow key={r.account.code}>
                        <TableCell className="font-mono text-xs">{r.account.code}</TableCell>
                        <TableCell className="font-medium">{r.account.name}</TableCell>
                        <TableCell><span className="text-xs text-muted-foreground">{statusLabel(r.account.type)}</span></TableCell>
                        <TableCell className="text-right">{r.balanceDebit > 0 ? formatNairaCompact(r.balanceDebit) : "—"}</TableCell>
                        <TableCell className="text-right">{r.balanceCredit > 0 ? formatNairaCompact(r.balanceCredit) : "—"}</TableCell>
                      </TableRow>
                    ))}
                    <TableRow className="border-t-2 font-bold">
                      <TableCell colSpan={3}>Total</TableCell>
                      <TableCell className="text-right">{formatNairaCompact(trialBalance.totalDebit)}</TableCell>
                      <TableCell className="text-right">{formatNairaCompact(trialBalance.totalCredit)}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Income Statement ── */}
        <TabsContent value="income" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div>
                  <CardTitle className="text-base">Income statement</CardTitle>
                  <CardDescription>Revenue and expenses over the selected period</CardDescription>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1"><Label className="text-xs">From</Label><Input type="date" aria-label="Income statement from" className="h-9 w-36" value={isFrom} onChange={(e) => setIsFrom(e.target.value)} /></div>
                  <div className="space-y-1"><Label className="text-xs">To</Label><Input type="date" aria-label="Income statement to" className="h-9 w-36" value={isTo} onChange={(e) => setIsTo(e.target.value)} /></div>
                  <ExportMenu size="sm" className="h-9" disabled={tbLoading} table={() => ({
                    title: "Income statement",
                    subtitle: formatRange(isFrom, isTo),
                    columns: [
                      { header: "Code", value: (l: any) => l.code },
                      { header: "Line", value: (l: any) => l.label },
                      { header: "Amount (NGN)", value: (l: any) => l.amount, kind: "money" as const },
                    ],
                    rowStyle: (l: any) => l.style,
                    rows: [
                      { label: "Revenue", amount: null, style: "heading" },
                      ...incomeStatement.income.map((r: any) => ({ code: r.account.code, label: r.account.name, amount: r.balance })),
                      { label: "Total revenue", amount: incomeStatement.totalIncome, style: "total" },
                      { label: "Expenses", amount: null, style: "heading" },
                      ...incomeStatement.expense.map((r: any) => ({ code: r.account.code, label: r.account.name, amount: r.balance })),
                      { label: "Total expenses", amount: incomeStatement.totalExpense, style: "total" },
                      { label: incomeStatement.netIncome >= 0 ? "Net profit" : "Net loss", amount: incomeStatement.netIncome, style: "total" },
                    ] as any[],
                  })} />
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {tbLoading ? (
                <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <div className="space-y-5 max-w-xl">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">Revenue</p>
                    {incomeStatement.income.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No revenue in this period.</p>
                    ) : incomeStatement.income.map((r) => (
                      <div key={r.account.code} className="flex justify-between text-sm py-0.5">
                        <span className="text-muted-foreground">{r.account.name}</span>
                        <span>{formatNairaCompact(r.balance)}</span>
                      </div>
                    ))}
                    <div className="flex justify-between border-t pt-1 mt-1 text-sm font-semibold">
                      <span>Total revenue</span><span>{formatNairaCompact(incomeStatement.totalIncome)}</span>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">Expenses</p>
                    {incomeStatement.expense.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No expenses in this period.</p>
                    ) : incomeStatement.expense.map((r) => (
                      <div key={r.account.code} className="flex justify-between text-sm py-0.5">
                        <span className="text-muted-foreground">{r.account.name}</span>
                        <span className="text-destructive">−{formatNairaCompact(r.balance)}</span>
                      </div>
                    ))}
                    <div className="flex justify-between border-t pt-1 mt-1 text-sm font-semibold">
                      <span>Total expenses</span><span className="text-destructive">−{formatNairaCompact(incomeStatement.totalExpense)}</span>
                    </div>
                  </div>
                  <div className="rounded-lg bg-muted p-3 flex items-center justify-between font-bold">
                    <span>Net {incomeStatement.netIncome >= 0 ? "Profit" : "Loss"}</span>
                    <span className={incomeStatement.netIncome >= 0 ? "text-success" : "text-destructive"}>
                      {incomeStatement.netIncome < 0 ? "−" : ""}{formatNairaCompact(Math.abs(incomeStatement.netIncome))}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Net margin: {incomeStatement.totalIncome > 0 ? ((incomeStatement.netIncome / incomeStatement.totalIncome) * 100).toFixed(1) : "0.0"}%
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Balance Sheet ── */}
        <TabsContent value="balance-sheet" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div>
                  <CardTitle className="text-base">Balance sheet</CardTitle>
                  <CardDescription>Financial position as of the selected date</CardDescription>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1"><Label className="text-xs">As of</Label><Input type="date" aria-label="Balance sheet as of" className="h-9 w-40" value={bsAsOf} onChange={(e) => setBsAsOf(e.target.value)} /></div>
                  <ExportMenu size="sm" className="h-9" disabled={tbLoading} table={() => ({
                    title: "Balance sheet",
                    subtitle: `As of ${formatDate(bsAsOf)}`,
                    columns: [
                      { header: "Code", value: (l: any) => l.code },
                      { header: "Line", value: (l: any) => l.label },
                      { header: "Amount (NGN)", value: (l: any) => l.amount, kind: "money" as const },
                    ],
                    rowStyle: (l: any) => l.style,
                    rows: [
                      { label: "Assets", amount: null, style: "heading" },
                      ...balanceSheet.assets.map((r: any) => ({ code: r.account.code, label: r.account.name, amount: r.balance })),
                      { label: "Total assets", amount: balanceSheet.totalAssets, style: "total" },
                      { label: "Liabilities", amount: null, style: "heading" },
                      ...balanceSheet.liabilities.map((r: any) => ({ code: r.account.code, label: r.overdraft ? `${r.account.name} (overdraft)` : r.account.name, amount: r.balance })),
                      { label: "Total liabilities", amount: balanceSheet.totalLiabilities, style: "total" },
                      { label: "Equity", amount: null, style: "heading" },
                      ...balanceSheet.equity.map((r: any) => ({ code: r.account.code, label: r.account.name, amount: r.balance })),
                      { label: "Retained earnings to date", amount: balanceSheet.retainedEarnings },
                      { label: "Total equity", amount: balanceSheet.totalEquity, style: "total" },
                      { label: "Liabilities and equity", amount: balanceSheet.totalLiabEquity, style: "total" },
                    ] as any[],
                  })} />
                  <Badge variant="outline" className={balanceSheet.balanced ? "bg-green-50 text-green-700 border-green-200 h-9 px-3" : "bg-red-50 text-red-700 border-red-200 h-9 px-3"}>
                    {balanceSheet.balanced ? <><CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Balanced</> : <><AlertTriangle className="h-3.5 w-3.5 mr-1" /> Out of balance</>}
                  </Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {tbLoading ? (
                <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <div className="grid md:grid-cols-2 gap-6">
                  {/* Assets */}
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">Assets</p>
                    {balanceSheet.assets.map((r) => (
                      <div key={r.account.code} className="flex justify-between text-sm py-0.5">
                        <span className="text-muted-foreground">{r.account.name}</span>
                        <span>{formatNairaCompact(r.balance)}</span>
                      </div>
                    ))}
                    {balanceSheet.assets.length === 0 && <p className="text-sm text-muted-foreground">—</p>}
                    <div className="flex justify-between border-t pt-1 mt-1 text-sm font-bold">
                      <span>Total assets</span><span>{formatNairaCompact(balanceSheet.totalAssets)}</span>
                    </div>
                  </div>

                  {/* Liabilities + Equity */}
                  <div className="space-y-4">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">Liabilities</p>
                      {balanceSheet.liabilities.map((r) => (
                        <div key={r.account.code} className="flex justify-between text-sm py-0.5">
                          <span className="text-muted-foreground">
                            {r.account.name}
                            {r.overdraft && <span className="ml-1.5 text-xs text-destructive">overdraft</span>}
                          </span>
                          <span>{formatNairaCompact(r.balance)}</span>
                        </div>
                      ))}
                      {balanceSheet.liabilities.length === 0 && <p className="text-sm text-muted-foreground">—</p>}
                      <div className="flex justify-between border-t pt-1 mt-1 text-sm font-semibold">
                        <span>Total liabilities</span><span>{formatNairaCompact(balanceSheet.totalLiabilities)}</span>
                      </div>
                    </div>
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">Equity</p>
                      {balanceSheet.equity.map((r) => (
                        <div key={r.account.code} className="flex justify-between text-sm py-0.5">
                          <span className="text-muted-foreground">{r.account.name}</span>
                          <span>{formatNairaCompact(r.balance)}</span>
                        </div>
                      ))}
                      <div className="flex justify-between text-sm py-0.5">
                        <span className="text-muted-foreground">Retained earnings</span>
                        <span>{balanceSheet.retainedEarnings < 0 ? "−" : ""}{formatNairaCompact(Math.abs(balanceSheet.retainedEarnings))}</span>
                      </div>
                      <div className="flex justify-between border-t pt-1 mt-1 text-sm font-semibold">
                        <span>Total equity</span><span>{formatNairaCompact(balanceSheet.totalEquity)}</span>
                      </div>
                    </div>
                    <div className="rounded-lg bg-muted p-3 flex justify-between font-bold text-sm">
                      <span>Liabilities + Equity</span><span>{formatNairaCompact(balanceSheet.totalLiabEquity)}</span>
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Statutory Remittances ── */}
        <TabsContent value="remittances" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Liabilities &amp; remittance register</CardTitle>
              <CardDescription>
                Supplier payables and amounts withheld or collected on behalf of government agencies,
                straight from the ledger. Record each payment when it is made — the entry debits the
                liability and credits Bank.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {tbLoading ? (
                <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <Table stack>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-16">Code</TableHead>
                      <TableHead>Liability</TableHead>
                      <TableHead>Remit to</TableHead>
                      <TableHead>Deadline</TableHead>
                      <TableHead className="text-right">Outstanding</TableHead>
                      <TableHead className="w-28" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {remittanceRows.map((r) => (
                      <TableRow key={r.code}>
                        <TableCell className="font-mono text-xs">{r.code}</TableCell>
                        <TableCell className="font-medium">{r.name}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{r.agency}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{r.deadline}</TableCell>
                        <TableCell className="text-right font-semibold">
                          {r.balance > 0.005
                            ? <span className="text-amber-600">{formatNairaCompact(r.balance)}</span>
                            : <span className="text-muted-foreground">—</span>}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm" variant="outline" disabled={r.balance <= 0.005}
                            onClick={() => {
                              setRemitTarget(r);
                              setRemitAmount(r.balance > 0 ? r.balance.toFixed(2) : "");
                              setRemitDate(today);
                              setRemitRef("");
                              setRemitOpen(true);
                            }}
                          >
                            Remit
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <p className="text-xs text-muted-foreground mt-3">
                PAYE is due to the relevant State IRS by the 10th, VAT to the NRS by the 21st of the month
                following the deduction; pension contributions must reach the PFAs within 7 working days of
                salary payment. Late remittance attracts penalties and interest, and directors can be held
                personally liable for unremitted PAYE/VAT.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Cash: deposits, transfers and the daily count ── */}
        <TabsContent value="cash" className="space-y-4">
          <CashUp
            accounts={moneyAccounts}
            isAdmin={isAdmin}
            onPosted={() => {
              qc.invalidateQueries({ queryKey: ["journal-all-lines"] });
              qc.invalidateQueries({ queryKey: ["journal-entries"] });
            }}
          />
        </TabsContent>

        {/* ── Books Check ── */}
        <TabsContent value="books-check" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div>
                  <CardTitle className="text-base">Books check — Ledger vs operational reports</CardTitle>
                  <CardDescription>
                    The general ledger is the book of record; Finance / P&amp;L aggregate the raw tables.
                    Differences beyond the known timing items below indicate drift worth investigating.
                  </CardDescription>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1"><Label className="text-xs">From</Label><Input type="date" aria-label="Books check from" className="h-9 w-36" value={bcFrom} onChange={(e) => setBcFrom(e.target.value)} /></div>
                  <div className="space-y-1"><Label className="text-xs">To</Label><Input type="date" aria-label="Books check to" className="h-9 w-36" value={bcTo} onChange={(e) => setBcTo(e.target.value)} /></div>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <Table stack>
                <TableHeader>
                  <TableRow>
                    <TableHead />
                    <TableHead className="text-right">General ledger</TableHead>
                    <TableHead className="text-right">Operational reports</TableHead>
                    <TableHead className="text-right">Difference</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell className="font-medium">Revenue (net of VAT)</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNairaCompact(booksCheck.glRevenue)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNairaCompact(booksCheck.opsRevenue)}</TableCell>
                    <TableCell className={`text-right tabular-nums font-semibold ${Math.abs(booksCheck.revDelta) < 1 ? "text-green-600" : "text-amber-600"}`}>
                      {Math.abs(booksCheck.revDelta) < 1 ? "✓ agrees" : formatNairaCompact(booksCheck.revDelta)}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Expenses &amp; payroll</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNairaCompact(booksCheck.glExpense)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNairaCompact(booksCheck.opsCosts)}</TableCell>
                    <TableCell className={`text-right tabular-nums font-semibold ${Math.abs(booksCheck.expDelta) < 1 ? "text-green-600" : "text-amber-600"}`}>
                      {Math.abs(booksCheck.expDelta) < 1 ? "✓ agrees" : formatNairaCompact(booksCheck.expDelta)}
                    </TableCell>
                  </TableRow>
                  <TableRow className="border-t-2 font-bold">
                    <TableCell>Net profit</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNairaCompact(booksCheck.glNet)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNairaCompact(booksCheck.opsNet)}</TableCell>
                    <TableCell className={`text-right tabular-nums ${Math.abs(booksCheck.glNet - booksCheck.opsNet) < 1 ? "text-green-600" : "text-amber-600"}`}>
                      {Math.abs(booksCheck.glNet - booksCheck.opsNet) < 1 ? "✓ agrees" : formatNairaCompact(booksCheck.glNet - booksCheck.opsNet)}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              <div className="text-xs text-muted-foreground mt-4 space-y-1">
                <p className="font-medium text-foreground">Known, expected differences:</p>
                <p>• Purchases are costed when bought (expense, including one per goods receipt). Stock movements carry quantities only; the stock-count posting below (5010) is ledger-only.</p>
                <p>• Payroll: the ledger books gross pay + employer pension; the comparison uses the same gross figure, but legacy pre-statutory records may differ by their deduction treatment.</p>
                <p>• Sales commission is expensed (5120) when a month is approved, dated to its last Sunday; payroll later clears 2350 Commission Payable, so paying it adds no further cost.</p>
                <p>• Journal entries posted manually (or remittances) have no counterpart in the operational tables.</p>
                <p>• Cancelled documents in a locked period may be excluded on one side only.</p>
              </div>
            </CardContent>
          </Card>

          <ControlAccountChecks />

          <PeriodLockCard isAdmin={isAdmin} />

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Inventory — stock value vs ledger</CardTitle>
              <CardDescription>
                Stock is costed when bought. To carry what is still on the shelves as an asset, post the
                difference between the Inventory page's stock value and ledger 1200/1210.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3 text-sm">
                <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Inventory page stock value</p><p className="text-lg font-semibold tabular-nums">{invCheck ? formatNairaCompact(invCheck.stock_value) : "—"}</p></div>
                <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Ledger 1200 + 1210</p><p className="text-lg font-semibold tabular-nums">{invCheck ? formatNairaCompact(invCheck.ledger_value) : "—"}</p></div>
                <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Difference</p><p className={`text-lg font-semibold tabular-nums ${invCheck && Math.abs(invCheck.difference) < 1 ? "text-green-600" : "text-amber-600"}`}>{invCheck ? (Math.abs(invCheck.difference) < 1 ? "✓ agrees" : formatNairaCompact(invCheck.difference)) : "—"}</p></div>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1"><Label className="text-xs">Date</Label><Input type="date" aria-label="Date" className="h-9 w-40" value={syncDate} onChange={(e) => setSyncDate(e.target.value)} /></div>
                <div className="space-y-1">
                  <Label className="text-xs">Offset</Label>
                  <Select value={syncOffset} onValueChange={(v) => setSyncOffset(v as "5010" | "3000")}>
                    <SelectTrigger className="h-9 w-[300px]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="5010">5010 — month-end stock count (adjusts cost of sales)</SelectItem>
                      <SelectItem value="3000">3000 — first time: stock already on hand (equity)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button onClick={() => syncInventory.mutate()} disabled={syncInventory.isPending || !invCheck || Math.abs(invCheck.difference) < 1}>
                  {syncInventory.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Match ledger to stock value
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Year-end close</CardTitle>
              <CardDescription>
                Moves the year's income and expenses into 3100 Retained Earnings (dated 31 December) so the
                balance sheet balances against equity. P&amp;L reports ignore the closing entry. Safe to re-run.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-end gap-3">
              <div className="space-y-1"><Label className="text-xs">Year</Label><Input type="number" className="h-9 w-28" value={closeYear} onChange={(e) => setCloseYear(e.target.value)} /></div>
              <Button variant="outline" onClick={() => closeYearMut.mutate()} disabled={closeYearMut.isPending}>
                {closeYearMut.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Close {closeYear}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Bank Reconciliation ── */}
        <TabsContent value="bank-rec" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div>
                  <CardTitle className="text-base">Bank reconciliation</CardTitle>
                  <CardDescription>Tick each ledger line off against the bank/cash statement. To import a bank statement and match it, use <a href="/business/bank-reconciliation" className="font-medium underline">Bank reconciliation</a>.</CardDescription>
                </div>
                <div className="flex items-end gap-2 flex-wrap">
                  <div className="space-y-1">
                    <Label className="text-xs">Account</Label>
                    <Select value={recAccountCode} onValueChange={setRecAccountCode}>
                      <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {accounts.filter((a) => a.code === "1000" || a.code === "1010").map((a) => (
                          <SelectItem key={a.code} value={a.code}>
                            <span className="font-mono text-xs mr-2">{a.code}</span>{a.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Up to</Label>
                    <Input type="date" aria-label="Up to" className="h-9 w-40" value={recTo} onChange={(e) => setRecTo(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Statement balance (₦)</Label>
                    <Input type="number" step="0.01" className="h-9 w-44" placeholder="From bank statement"
                      value={recStatementBal} onChange={(e) => setRecStatementBal(e.target.value)} />
                  </div>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid sm:grid-cols-4 gap-3 mb-4">
                <div className="rounded-lg bg-muted p-3">
                  <p className="text-xs text-muted-foreground">Ledger balance</p>
                  <p className="font-bold">{formatNairaCompact(recTotals.ledger)}</p>
                </div>
                <div className="rounded-lg bg-muted p-3">
                  <p className="text-xs text-muted-foreground">Reconciled balance</p>
                  <p className="font-bold">{formatNairaCompact(recTotals.reconciled)}</p>
                </div>
                <div className="rounded-lg bg-muted p-3">
                  <p className="text-xs text-muted-foreground">Unreconciled lines</p>
                  <p className="font-bold">{recTotals.unreconciledCount}</p>
                </div>
                <div className={`rounded-lg p-3 ${recTotals.difference == null ? "bg-muted" : Math.abs(recTotals.difference) < 0.01 ? "bg-green-50 dark:bg-green-950/30" : "bg-red-50 dark:bg-red-950/30"}`}>
                  <p className="text-xs text-muted-foreground">Statement vs reconciled</p>
                  <p className={`font-bold ${recTotals.difference == null ? "" : Math.abs(recTotals.difference) < 0.01 ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}`}>
                    {recTotals.difference == null ? "—" : Math.abs(recTotals.difference) < 0.01 ? "Reconciled ✓" : formatNairaCompact(recTotals.difference)}
                  </p>
                </div>
              </div>

              {recLoading ? (
                <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : recLines.length === 0 ? (
                <p className="py-8 text-center text-muted-foreground text-sm">No ledger activity on this account up to the selected date.</p>
              ) : (
                <div className="rounded-md border divide-y max-h-[28rem] overflow-y-auto">
                  {recLines.map((l) => (
                    <label key={l.id} className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-muted/40">
                      <input
                        type="checkbox"
                        checked={!!l.reconciled_at}
                        onChange={() => toggleReconciled.mutate(l)}
                        disabled={toggleReconciled.isPending}
                      />
                      <span className="w-24 shrink-0 text-xs text-muted-foreground">{safeFormat(l.entry_date, "d MMM yyyy")}</span>
                      <span className="min-w-0 flex-1 truncate">
                        {l.memo || l.description || "—"}
                        {l.description && l.memo && <span className="text-muted-foreground"> · {l.description}</span>}
                      </span>
                      <span className="shrink-0 tabular-nums font-medium">
                        {Number(l.debit) > 0
                          ? <span className="text-emerald-600">+{formatNairaCompact(Number(l.debit))}</span>
                          : <span className="text-destructive">−{formatNairaCompact(Number(l.credit))}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground mt-3">
                A clean reconciliation means the reconciled balance equals the bank statement balance and every
                statement line has a matching ledger line. Unreconciled ledger lines are un-cleared items;
                statement lines with no ledger match indicate unrecorded transactions.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Journal ── */}
        <TabsContent value="journal" className="space-y-4">
          <div className="flex justify-between items-center">
            <p className="text-sm text-muted-foreground">{entries.length} most recent entries</p>
            <Button size="sm" className="gap-2" onClick={() => { resetEntry(); setEntryOpen(true); }}>
              <Plus className="h-4 w-4" /> New Entry
            </Button>
          </div>

          {entriesLoading ? (
            <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : entries.length === 0 ? (
            <Card><CardContent className="py-12 text-center text-muted-foreground">
              <BookOpen className="h-8 w-8 mx-auto mb-2 opacity-40" /><p>No journal entries yet.</p>
            </CardContent></Card>
          ) : (
            <div className="space-y-3">
              {entries.map((en: any) => {
                const total = (en.journal_lines ?? []).reduce((s: number, l: any) => s + Number(l.debit), 0);
                return (
                  <Card key={en.id}>
                    <CardContent className="py-3">
                      <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className="font-mono text-[10px]">#{en.entry_no}</Badge>
                          <span className="text-sm text-muted-foreground">{safeFormat(en.entry_date, "d MMM yyyy")}</span>
                          {en.memo && <span className="text-sm font-medium">{en.memo}</span>}
                          {en.source_type !== "manual" && <Badge variant="secondary" className="text-[10px]">{statusLabel(en.source_type)}</Badge>}
                        </div>
                        <span className="text-sm font-semibold">{formatNairaCompact(total)}</span>
                      </div>
                      <div className="rounded-md border divide-y text-sm">
                        {(en.journal_lines ?? []).map((l: any) => (
                          <div key={l.id} className="flex items-center justify-between px-3 py-1.5 gap-2">
                            <span className="min-w-0 truncate">
                              <span className="font-mono text-xs text-muted-foreground mr-2">{l.chart_of_accounts?.code}</span>
                              {l.chart_of_accounts?.name}
                              {l.description && <span className="text-muted-foreground"> · {l.description}</span>}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              {Number(l.debit) > 0
                                ? <span className="text-foreground">Dr {formatNairaCompact(Number(l.debit))}</span>
                                : <span className="text-muted-foreground">Cr {formatNairaCompact(Number(l.credit))}</span>}
                            </span>
                          </div>
                        ))}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* ── Chart of Accounts ── */}
        <TabsContent value="accounts" className="space-y-4">
          {typeOrder.map((t) => {
            const group = accounts.filter((a) => a.type === t);
            if (group.length === 0) return null;
            return (
              <Card key={t}>
                <CardHeader className="pb-2"><CardTitle className="text-sm">{typeLabels[t]}</CardTitle></CardHeader>
                <CardContent className="p-0">
                  <Table>
                    <TableBody>
                      {group.map((a) => (
                        <TableRow key={a.id}>
                          <TableCell className="font-mono text-xs w-20">{a.code}</TableCell>
                          <TableCell className="font-medium">{a.name}</TableCell>
                          <TableCell className="text-right">
                            <Badge variant="outline" className="text-[10px] capitalize">{a.normal_balance}</Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            );
          })}
        </TabsContent>
      </Tabs>

      {/* ── Record Remittance dialog ── */}
      <Dialog open={remitOpen} onOpenChange={(o) => { setRemitOpen(o); if (!o) setRemitTarget(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Record remittance — {remitTarget?.name}</DialogTitle>
            <DialogDescription>
              Outstanding: {formatNairaCompact(remitTarget?.balance ?? 0)}. Posts Dr {remitTarget?.code} / Cr 1010 Bank.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Amount remitted (₦)</Label>
                <Input type="number" min="0" step="0.01" className="h-9" value={remitAmount} onChange={(e) => setRemitAmount(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Date paid</Label>
                <Input type="date" aria-label="Date paid" className="h-9" value={remitDate} onChange={(e) => setRemitDate(e.target.value)} />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Receipt / reference number</Label>
              <Input className="h-9" placeholder="e.g. NRS receipt no., PFA schedule ref" value={remitRef} onChange={(e) => setRemitRef(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemitOpen(false)}>Cancel</Button>
            <Button onClick={() => saveRemittance.mutate()} disabled={saveRemittance.isPending}>
              {saveRemittance.isPending && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              Record Remittance
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── New Journal Entry dialog ── */}
      <Dialog open={entryOpen} onOpenChange={setEntryOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New journal entry</DialogTitle>
            <DialogDescription>Every entry must balance — total debits equal total credits.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Date</Label>
                <Input type="date" className="h-9" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Memo</Label>
                <Input className="h-9" placeholder="e.g. Owner capital injection" value={entryMemo} onChange={(e) => setEntryMemo(e.target.value)} />
              </div>
            </div>

            <div className="space-y-2">
              {lines.map((l, i) => (
                <div key={i} className="grid grid-cols-12 gap-2 items-center">
                  <div className="col-span-5">
                    <Select value={l.account_id} onValueChange={(v) => setLine(i, "account_id", v)}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Account" /></SelectTrigger>
                      <SelectContent>
                        {accounts.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            <span className="font-mono text-xs mr-2">{a.code}</span>{a.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Input
                    className="col-span-3 h-8 text-xs text-right" type="number" min="0" step="0.01" placeholder="Debit"
                    value={l.debit} onChange={(e) => { setLine(i, "debit", e.target.value); if (e.target.value) setLine(i, "credit", ""); }}
                  />
                  <Input
                    className="col-span-3 h-8 text-xs text-right" type="number" min="0" step="0.01" placeholder="Credit"
                    value={l.credit} onChange={(e) => { setLine(i, "credit", e.target.value); if (e.target.value) setLine(i, "debit", ""); }}
                  />
                  <Button variant="ghost" size="icon" className="col-span-1 h-9 w-9 md:h-8 md:w-8 text-destructive" onClick={() => removeLine(i)} disabled={lines.length <= 2}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
              <Button variant="outline" size="sm" className="gap-1.5" onClick={addLine}>
                <Plus className="h-3.5 w-3.5" /> Add line
              </Button>
            </div>

            <div className="rounded-lg bg-muted p-3 flex items-center justify-between text-sm">
              <span className="text-muted-foreground">Totals</span>
              <div className="flex items-center gap-4">
                <span>Dr <span className="font-semibold tabular-nums">{formatNairaCompact(lineTotals.d)}</span></span>
                <span>Cr <span className="font-semibold tabular-nums">{formatNairaCompact(lineTotals.c)}</span></span>
                {lineTotals.balanced
                  ? <Badge className="bg-green-100 text-green-700">Balanced</Badge>
                  : <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">Δ {formatNairaCompact(Math.abs(lineTotals.d - lineTotals.c))}</Badge>}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEntryOpen(false)}>Cancel</Button>
            <Button onClick={() => { setSaving(true); saveEntry.mutate(undefined, { onSettled: () => setSaving(false) }); }} disabled={!lineTotals.balanced || saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              Post Entry
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
