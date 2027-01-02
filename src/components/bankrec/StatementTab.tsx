import { DateInput } from '@/components/ui/date-input';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MoneyInput } from '@/components/ui/money-input';
import { StatusPill } from '@/components/shell/ui';
import { useToast } from '@/hooks/use-toast';
import { CheckCircle2, FileDown, FileSpreadsheet, Loader2, Lock, Pencil, RotateCcw } from 'lucide-react';
import { formatDate, todayLagos } from '@/lib/dates';
import { formatMinor, parseMoney, isMoneyError, formatAmountForTyping } from '@/lib/money';
import { bankRecSummaryRows, monthTitle, exportBankRecPdf, exportBankRecExcel, type BankRecExportData } from '@/lib/bankRecExport';
import {
  KEY, MIGRATION_HINT, fetchRecStatement, setOpening, setLedgerAccount, completeRec, reopenRec,
  type BankAccountInfo, type LedgerAccount, type RecStatement,
} from './api';
import { ErrorNote, STATUS_PILL } from './LineActionPanel';

const toExport = (s: RecStatement): BankRecExportData => ({
  bankName: s.bank_name, accountNumber: s.account_number, accountName: s.account_name,
  ledgerAccountCode: s.ledger_account_code, monthStart: s.month_start, monthEnd: s.month_end,
  openingMinor: s.opening_minor, clearedInMinor: s.cleared_in_minor, clearedOutMinor: s.cleared_out_minor,
  closingMinor: s.closing_minor, ledgerBalanceMinor: s.ledger_balance_minor,
  ledgerOutstandingMinor: s.ledger_outstanding_minor, ledgerOutstandingCount: s.ledger_outstanding_count,
  statementOutstandingMinor: s.statement_outstanding_minor, statementOutstandingCount: s.statement_outstanding_count,
  differenceMinor: s.difference_minor,
  ledgerOutstanding: s.ledger_outstanding.map((r) => ({ date: r.date, description: r.label, reference: `Entry #${r.entry_no}`, amountMinor: r.amount_minor })),
  statementOutstanding: s.statement_outstanding.map((r) => ({
    date: r.date, description: r.narration, reference: r.reference, amountMinor: r.amount_minor,
    note: r.status === 'unmatched' ? 'not dealt with' : r.status === 'ignored' ? 'ignored' : r.status === 'paired' ? 'reversal' : 'in the books later',
  })),
  completedAt: s.completed?.completed_at ?? null,
  note: s.completed?.note ?? null,
});

export function StatementTab({ account, monthStart, ledgerAccounts, canWrite, isAdmin, onChanged }: {
  account: BankAccountInfo;
  monthStart: string;
  ledgerAccounts: LedgerAccount[];
  canWrite: boolean;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const q = useQuery({ queryKey: [KEY, 'statement', account.id, monthStart], queryFn: () => fetchRecStatement(account.id, monthStart) });
  const s = q.data;

  const [busy, setBusy] = useState<string | null>(null);
  const [openingOpen, setOpeningOpen] = useState(false);
  const [openDate, setOpenDate] = useState('');
  const [openBalance, setOpenBalance] = useState('');
  const [overdrawn, setOverdrawn] = useState(false);
  const [completeOpen, setCompleteOpen] = useState(false);
  const [note, setNote] = useState('');
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [ledgerCode, setLedgerCode] = useState(account.ledger_account_code);

  const run = async (key: string, ok: string, fn: () => Promise<unknown>, after?: () => void) => {
    if (busy) return;
    setBusy(key);
    try { await fn(); toast({ title: ok }); after?.(); onChanged(); }
    catch (e) { toast({ title: 'That did not go through', description: e instanceof Error ? e.message : String(e), variant: 'destructive' }); }
    finally { setBusy(null); }
  };

  const parsedOpening = (() => {
    const r = parseMoney(openBalance, { allowZero: true, ceilingMinor: 100_000_000_000_000n });
    return isMoneyError(r) ? null : Number(r.minor) * (overdrawn ? -1 : 1);
  })();

  const startOpening = () => {
    setOpenDate(account.opening_date ?? `${monthStart.slice(0, 4)}-01-01`);
    const m = account.opening_minor;
    setOpenBalance(m == null ? '' : formatAmountForTyping((Math.abs(m) / 100).toFixed(2)));
    setOverdrawn((m ?? 0) < 0);
    setOpeningOpen(true);
  };

  if (q.error) {
    return <div className="space-y-2"><ErrorNote error={q.error} /><p className="text-xs text-muted-foreground">{MIGRATION_HINT}</p></div>;
  }
  if (!s) {
    return (
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" aria-busy="true" aria-label="Loading the reconciliation statement">
        <Skeleton className="h-[420px] w-full rounded-2xl" />
        <div className="space-y-4"><Skeleton className="h-48 w-full rounded-2xl" /><Skeleton className="h-48 w-full rounded-2xl" /></div>
      </div>
    );
  }

  const data = toExport(s);
  const rows = bankRecSummaryRows(data);
  const agrees = s.difference_minor === 0;
  const monthEnded = s.month_end < todayLagos();
  const canComplete = canWrite && !s.completed && s.has_opening && !s.before_opening && monthEnded && s.unmatched_count === 0 && (agrees || isAdmin);
  const blockers = [
    !s.has_opening && 'Enter the opening statement balance.',
    s.before_opening && `This month is before the opening balance date, ${formatDate(s.opening_date)}.`,
    !monthEnded && 'The month has not ended.',
    s.unmatched_count > 0 && `${s.unmatched_count.toLocaleString('en-NG')} statement line${s.unmatched_count === 1 ? ' is' : 's are'} still in the queue up to ${formatDate(s.month_end)}.`,
    !agrees && (isAdmin ? 'There is a difference. You can complete it by writing why.' : 'There is a difference. Only an admin can complete a reconciliation that does not agree.'),
  ].filter(Boolean) as string[];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {s.completed
            ? <StatusPill label={`Completed ${formatDate(s.completed.completed_at)}`} tone="good" className="normal-case" />
            : <StatusPill label="Not completed" tone="pending" className="normal-case" />}
          {s.books_locked && <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Lock className="h-3.5 w-3.5" aria-hidden />Books closed through this month</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={!!busy}
            onClick={() => run('pdf', 'PDF downloaded', () => exportBankRecPdf(data))}>
            {busy === 'pdf' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileDown className="mr-2 h-4 w-4" />}PDF
          </Button>
          <Button variant="outline" size="sm" disabled={!!busy}
            onClick={() => run('xlsx', 'Excel file downloaded', () => exportBankRecExcel(data))}>
            {busy === 'xlsx' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileSpreadsheet className="mr-2 h-4 w-4" />}Excel
          </Button>
          {s.completed && isAdmin && (
            <Button variant="outline" size="sm" onClick={() => { setReason(''); setReopenOpen(true); }}><RotateCcw className="mr-2 h-4 w-4" />Reopen</Button>
          )}
          {!s.completed && canWrite && (
            <Button size="sm" disabled={!canComplete || !!busy} onClick={() => { setNote(''); setCompleteOpen(true); }}>
              <CheckCircle2 className="mr-2 h-4 w-4" />Complete
            </Button>
          )}
        </div>
      </div>

      {!s.completed && blockers.length > 0 && (
        <ul className="space-y-1 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          {blockers.map((b) => <li key={b}>{b}</li>)}
        </ul>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <section className="rounded-2xl border bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-bold">{monthTitle(s.month_start)}</h2>
              <p className="text-sm text-muted-foreground">{s.bank_name} {s.account_number}, ledger account {s.ledger_account_code}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {canWrite && !s.completed && (
                <Button variant="ghost" size="sm" onClick={startOpening}><Pencil className="mr-2 h-3.5 w-3.5" />{s.has_opening ? 'Opening balance' : 'Enter opening balance'}</Button>
              )}
              {isAdmin && !s.completed && (
                <Button variant="ghost" size="sm" onClick={() => { setLedgerCode(account.ledger_account_code); setLedgerOpen(true); }}><Pencil className="mr-2 h-3.5 w-3.5" />Ledger account</Button>
              )}
            </div>
          </div>
          <dl className="mt-4 divide-y text-sm">
            {rows.map((r) => (
              <div key={r.label} className={`flex items-baseline justify-between gap-4 py-2.5 ${r.strong ? 'font-bold' : ''}`}>
                <dt className="min-w-0">{r.label}</dt>
                <dd className={`shrink-0 tabular-nums ${r.label === 'Difference' ? (agrees ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive') : ''}`}>
                  {r.minor < 0 ? '-' : ''}{formatMinor(Math.abs(r.minor))}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">
            {s.line_count.toLocaleString('en-NG')} statement line{s.line_count === 1 ? '' : 's'} in the month.
            {s.has_opening && ` Opening balance entered as at ${formatDate(s.opening_date)}.`}
          </p>
          {!agrees && s.opening_difference_minor !== null && s.opening_difference_minor !== 0 && (
            <p className="mt-3 rounded-lg bg-muted/60 px-3 py-2 text-xs">
              On {formatDate(s.opening_date)} the statement and the ledger were already {formatMinor(Math.abs(s.opening_difference_minor))} apart.
              {s.opening_difference_minor === s.difference_minor
                ? ' That is the whole difference. Post an opening balance journal in Accounting to clear it.'
                : ' That is part of the difference.'}
            </p>
          )}
          {s.completed?.note && <p className="mt-3 rounded-lg bg-muted/60 px-3 py-2 text-xs"><span className="font-semibold">Note: </span>{s.completed.note}</p>}
        </section>

        <div className="space-y-5">
          <Outstanding title="In the books, not yet on the statement" total={s.ledger_outstanding_minor} count={s.ledger_outstanding_count}
            empty="Every ledger entry up to this month end is on the statement."
            items={s.ledger_outstanding.map((r) => ({ id: r.id, date: r.date, text: r.label || `Entry #${r.entry_no}`, sub: `Entry #${r.entry_no}`, amount: r.amount_minor }))} />
          <Outstanding title="On the statement, not yet in the books" total={s.statement_outstanding_minor} count={s.statement_outstanding_count}
            empty="Every statement line up to this month end is in the books."
            items={s.statement_outstanding.map((r) => ({ id: r.id, date: r.date, text: r.narration || 'No narration', sub: STATUS_PILL[r.status]?.label ?? r.status, amount: r.amount_minor }))} />
        </div>
      </div>

      <Dialog open={openingOpen} onOpenChange={(o) => { if (!busy) setOpeningOpen(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Opening statement balance</DialogTitle>
            <DialogDescription>The balance on the bank statement at the start of a day. Enter it once; every month after is carried from it.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-1.5">
              <Label htmlFor="open-date">As at the start of</Label>
              <DateInput id="open-date" value={openDate} onChange={(e) => setOpenDate(e.target.value)} />
              <p className="text-xs text-muted-foreground">Statement lines dated before this are left out of the reconciliation.</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="open-balance">Balance</Label>
              <MoneyInput id="open-balance" value={openBalance} onChange={setOpenBalance} parseOptions={{ allowZero: true, ceilingMinor: 100_000_000_000_000n }} />
            </div>
            <label className="flex items-center gap-3 text-sm">
              <input type="checkbox" className="h-4 w-4" checked={overdrawn} onChange={(e) => setOverdrawn(e.target.checked)} />
              The account was overdrawn
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpeningOpen(false)} disabled={!!busy}>Cancel</Button>
            <Button disabled={!!busy || !openDate || parsedOpening === null}
              onClick={() => run('opening', 'Opening balance saved', () => setOpening(account.id, openDate, parsedOpening ?? 0), () => setOpeningOpen(false))}>
              {busy === 'opening' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={ledgerOpen} onOpenChange={(o) => { if (!busy) setLedgerOpen(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Ledger account</DialogTitle>
            <DialogDescription>The account in the chart of accounts that stands for {account.bank_name} {account.account_number}. Each bank account needs its own.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="ledger-code">Account</Label>
            <Select value={ledgerCode} onValueChange={setLedgerCode}>
              <SelectTrigger id="ledger-code"><SelectValue /></SelectTrigger>
              <SelectContent>
                {ledgerAccounts.filter((a) => a.type === 'asset' && a.code >= '1000' && a.code <= '1099').map((a) => <SelectItem key={a.code} value={a.code}>{a.code} {a.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">It can only be changed while no line on this account is matched or posted.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLedgerOpen(false)} disabled={!!busy}>Cancel</Button>
            <Button disabled={!!busy || ledgerCode === account.ledger_account_code}
              onClick={() => run('ledger', 'Ledger account changed', () => setLedgerAccount(account.id, ledgerCode), () => setLedgerOpen(false))}>
              {busy === 'ledger' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={completeOpen} onOpenChange={(o) => { if (!busy) setCompleteOpen(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Complete {monthTitle(s.month_start)}</DialogTitle>
            <DialogDescription>
              The statement is stored as it stands today. Once every bank account with lines in this month is complete, the books are closed through {formatDate(s.month_end)} and nothing dated in the month can be posted or changed.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="complete-note">{agrees ? 'Note (optional)' : `Why is a difference of ${formatMinor(Math.abs(s.difference_minor))} being accepted?`}</Label>
            <Textarea id="complete-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCompleteOpen(false)} disabled={!!busy}>Cancel</Button>
            <Button disabled={!!busy || (!agrees && note.trim().length < 10)}
              onClick={() => run('complete', 'Reconciliation completed', async () => {
                const r = await completeRec(account.id, s.month_start, note.trim() || null);
                if (!r.period_locked && r.waiting_for) {
                  toast({ title: 'Books not closed yet', description: `Still waiting for ${r.waiting_for} for this month.` });
                }
              }, () => setCompleteOpen(false))}>
              {busy === 'complete' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Complete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reopenOpen} onOpenChange={(o) => { if (!busy) setReopenOpen(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reopen {monthTitle(s.month_start)}</DialogTitle>
            <DialogDescription>
              The stored statement is kept and marked reopened. If the books are closed through this month, reopen the period in Accounting as well before changing lines.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="reopen-reason">Why is it being reopened?</Label>
            <Textarea id="reopen-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReopenOpen(false)} disabled={!!busy}>Cancel</Button>
            <Button variant="destructive" disabled={!!busy || reason.trim().length < 10 || !s.completed}
              onClick={() => run('reopen', 'Reconciliation reopened', () => reopenRec(s.completed!.id, reason.trim()), () => setReopenOpen(false))}>
              {busy === 'reopen' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Reopen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Outstanding({ title, total, count, items, empty }: {
  title: string;
  total: number;
  count: number;
  empty: string;
  items: Array<{ id: string; date: string; text: string; sub: string; amount: number }>;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, 8);
  return (
    <section className="rounded-2xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[15px] font-bold">{title}</h2>
        <span className="text-sm font-bold tabular-nums">{total < 0 ? '-' : ''}{formatMinor(Math.abs(total))}</span>
      </div>
      {count === 0 ? <p className="mt-3 text-sm text-muted-foreground">{empty}</p> : (
        <>
          <ul className="mt-3 divide-y text-sm">
            {shown.map((i) => (
              <li key={i.id} className="flex items-start justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block break-words">{i.text}</span>
                  <span className="block text-xs text-muted-foreground">{formatDate(i.date)} · {i.sub}</span>
                </span>
                <span className="shrink-0 tabular-nums">{i.amount < 0 ? '-' : ''}{formatMinor(Math.abs(i.amount))}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{count.toLocaleString('en-NG')} item{count === 1 ? '' : 's'}{count > items.length ? `, first ${items.length} listed` : ''}</span>
            {items.length > 8 && <Button variant="ghost" size="sm" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show all ${items.length}`}</Button>}
          </div>
        </>
      )}
    </section>
  );
}
