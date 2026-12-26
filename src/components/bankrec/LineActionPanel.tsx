import { useEffect, useMemo, useState, type ElementType } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MoneyInput } from '@/components/ui/money-input';
import { SidePanel, FieldGrid, StatusPill } from '@/components/shell/ui';
import { useToast } from '@/hooks/use-toast';
import { ArrowLeft, BookCheck, Receipt, ArrowLeftRight, Landmark, Scissors, EyeOff, FileText, Loader2, Plus, Trash2, Undo2 } from 'lucide-react';
import { addDays, formatDate } from '@/lib/dates';
import { formatMinor, parseMoney, isMoneyError, formatAmountForTyping } from '@/lib/money';
import { extractPayerName, narrationNames } from '@/lib/bankMatching';
import {
  KEY, TREATMENT_LABEL, lineAmount, fetchCandidates, fetchExpenseCategories,
  confirmMatch, receiveInvoice, createExpense, recordTransfer, markCharge, splitLine, ignoreLine, undoLine,
  type BankLine, type BankAccountInfo, type LedgerAccount,
} from './api';

type Mode = 'menu' | 'match' | 'invoice' | 'expense' | 'transfer' | 'charge' | 'split' | 'ignore';

const toMinor = (raw: string): number | null => {
  const r = parseMoney(raw, { ceilingMinor: 100_000_000_000_000n });
  return isMoneyError(r) ? null : Number(r.minor);
};
const typed = (minor: number) => formatAmountForTyping((minor / 100).toFixed(2));

export const STATUS_PILL: Record<string, { label: string; tone: 'pending' | 'good' | 'neutral' | 'info' }> = {
  unmatched: { label: 'To do', tone: 'pending' },
  matched: { label: 'Matched', tone: 'good' },
  posted: { label: 'Posted', tone: 'good' },
  ignored: { label: 'Ignored', tone: 'neutral' },
  paired: { label: 'Reversal', tone: 'info' },
  split: { label: 'Split', tone: 'neutral' },
};

export function LineActionPanel({ line, account, accounts, ledgerAccounts, canWrite, onClose, onChanged }: {
  line: BankLine | null;
  account: BankAccountInfo | null;
  accounts: BankAccountInfo[];
  ledgerAccounts: LedgerAccount[];
  canWrite: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const [mode, setMode] = useState<Mode>('menu');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  // Match to the books
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Invoices
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [remember, setRemember] = useState(false);
  const [alias, setAlias] = useState('');
  // Expense
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [payee, setPayee] = useState('');
  // Transfer
  const [counter, setCounter] = useState('');
  // Split
  const [parts, setParts] = useState<Array<{ amount: string; note: string }>>([]);
  // Ignore
  const [reason, setReason] = useState('');

  const amount = line ? lineAmount(line) : 0;
  const abs = Math.abs(amount);
  const isIn = amount > 0;

  useEffect(() => {
    if (!line) return;
    setMode('menu'); setBusy(false); setNote(''); setPicked(new Set()); setAlloc({}); setInvoiceSearch('');
    setRemember(false); setAlias(extractPayerName(line.narration) ?? '');
    setCategory(''); setPayee(line.payee ?? '');
    setDescription(line.narration.replace(/\d/g, '').replace(/[/|_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120));
    setCounter(''); setReason('');
    const half = Math.floor(Math.abs(lineAmount(line)) / 2);
    setParts([{ amount: typed(half), note: '' }, { amount: typed(Math.abs(lineAmount(line)) - half), note: '' }]);
  }, [line]);

  const needCandidates = !!line && (mode === 'match' || mode === 'invoice');
  const candidates = useQuery({
    queryKey: [KEY, 'candidates-line', line?.bank_account_id, line?.txn_date],
    enabled: needCandidates,
    queryFn: () => fetchCandidates(line!.bank_account_id, addDays(line!.txn_date, -14), addDays(line!.txn_date, 14), 0),
  });
  const categories = useQuery({
    queryKey: [KEY, 'expense-categories'], enabled: mode === 'expense', staleTime: 600_000,
    queryFn: fetchExpenseCategories,
  });

  const ledgerOptions = useMemo(
    () => (candidates.data?.ledger ?? []).filter((g) => Math.sign(g.amountMinor) === Math.sign(amount)),
    [candidates.data, amount]);
  const pickedTotal = ledgerOptions.filter((g) => picked.has(g.id)).reduce((t, g) => t + g.amountMinor, 0);

  const invoiceOptions = useMemo(() => {
    const q = invoiceSearch.trim().toLowerCase();
    const all = candidates.data?.invoices ?? [];
    const list = q
      ? all.filter((i) => i.customer.toLowerCase().includes(q) || i.number.toLowerCase().includes(q))
      : all.slice().sort((a, b) =>
          Number(narrationNames(line?.narration ?? '', b.customer)) - Number(narrationNames(line?.narration ?? '', a.customer))
          || Number(b.balanceMinor === abs) - Number(a.balanceMinor === abs));
    // Chosen invoices stay visible whatever the search says.
    const chosen = all.filter((i) => alloc[i.id] !== undefined && !list.includes(i));
    return [...chosen, ...list].slice(0, 60);
  }, [candidates.data, invoiceSearch, alloc, line, abs]);
  const allocTotal = Object.values(alloc).reduce((t, raw) => t + (toMinor(raw) ?? 0), 0);
  const allocBad = Object.values(alloc).some((raw) => toMinor(raw) === null);
  const allocCustomer = useMemo(() => {
    const names = new Set((candidates.data?.invoices ?? []).filter((i) => alloc[i.id] !== undefined).map((i) => i.customer));
    return names.size === 1 ? [...names][0] : null;
  }, [candidates.data, alloc]);

  const transferOptions = useMemo(() => {
    const own = account?.ledger_account_code ?? '1010';
    const bankFor = (code: string) => accounts.filter((a) => a.ledger_account_code === code).map((a) => a.bank_name).join(', ');
    return ledgerAccounts
      .filter((a) => ['asset', 'liability', 'equity'].includes(a.type) && a.code !== own && a.code !== '1100' && a.code !== '2000')
      .map((a) => ({ code: a.code, label: `${a.code} ${a.name}${bankFor(a.code) ? ` (${bankFor(a.code)})` : ''}` }));
  }, [ledgerAccounts, accounts, account]);

  const partsTotal = parts.reduce((t, p) => t + (toMinor(p.amount) ?? 0), 0);

  const run = async (what: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      toast({ title: what });
      onChanged();
      onClose();
    } catch (e) {
      toast({ title: 'That did not go through', description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  const noteOrNull = note.trim() || null;
  const title = !line ? '' : mode === 'menu' ? 'Statement line'
    : mode === 'match' ? 'Match to the books' : mode === 'invoice' ? 'Receive against invoice'
    : mode === 'expense' ? 'Create expense' : mode === 'transfer' ? 'Record transfer'
    : mode === 'charge' ? 'Bank charge' : mode === 'split' ? 'Split the line' : 'Ignore the line';

  const footer = !line || !canWrite ? undefined
    : line.status !== 'unmatched'
      ? (
        <Button variant="outline" disabled={busy} onClick={() => run('Line put back in the queue', () => undoLine(line.id))}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Undo2 className="mr-2 h-4 w-4" />}Undo
        </Button>
      )
      : mode === 'menu' ? undefined
      : (
        <>
          <Button variant="outline" onClick={() => setMode('menu')} disabled={busy}><ArrowLeft className="mr-2 h-4 w-4" />Back</Button>
          {mode === 'match' && (
            <Button disabled={busy || !picked.size || pickedTotal !== amount}
              onClick={() => run('Matched', () => confirmMatch([line.id], [...picked]))}>Confirm match</Button>
          )}
          {mode === 'invoice' && (
            <Button disabled={busy || allocBad || allocTotal !== abs}
              onClick={() => run('Payment recorded on the invoice', () => receiveInvoice(
                line.id,
                Object.entries(alloc).map(([invoiceId, raw]) => ({ invoiceId, amountMinor: toMinor(raw) ?? 0 })),
                noteOrNull, remember && allocCustomer && alias.trim().length >= 3 ? alias.trim() : null))}>Record payment</Button>
          )}
          {mode === 'expense' && (
            <Button disabled={busy || !category || !payee.trim() || !description.trim()}
              onClick={() => run('Expense created', () => createExpense(line.id, category, description.trim(), payee.trim(), noteOrNull))}>Create expense</Button>
          )}
          {mode === 'transfer' && (
            <Button disabled={busy || !counter}
              onClick={() => run('Transfer recorded', () => recordTransfer(line.id, counter, noteOrNull))}>Record transfer</Button>
          )}
          {mode === 'charge' && (
            <Button disabled={busy} onClick={() => run('Posted to bank charges', () => markCharge(line.id, noteOrNull))}>Post to bank charges</Button>
          )}
          {mode === 'split' && (
            <Button disabled={busy || parts.length < 2 || partsTotal !== abs || parts.some((p) => !toMinor(p.amount))}
              onClick={() => run('Line split', () => splitLine(line.id, parts.map((p) => ({ amountMinor: toMinor(p.amount) ?? 0, note: p.note.trim() }))))}>Split</Button>
          )}
          {mode === 'ignore' && (
            <Button disabled={busy || reason.trim().length < 5} onClick={() => run('Line ignored', () => ignoreLine(line.id, reason.trim()))}>Ignore</Button>
          )}
        </>
      );

  const menu: Array<{ mode: Mode; icon: ElementType; label: string; hint: string; show: boolean }> = [
    { mode: 'match', icon: BookCheck, label: 'Match to the books', hint: 'It is already recorded. Pick the entry.', show: true },
    { mode: 'invoice', icon: Receipt, label: 'Receive against invoice', hint: 'A customer paid one or more invoices.', show: isIn },
    { mode: 'expense', icon: FileText, label: 'Create expense', hint: 'A purchase or bill that was not recorded.', show: !isIn },
    { mode: 'transfer', icon: ArrowLeftRight, label: 'Record transfer', hint: 'Between bank accounts, cash or the director.', show: true },
    { mode: 'charge', icon: Landmark, label: isIn ? 'Bank charge refund' : 'Bank charge', hint: 'Fees, stamp duty, VAT on fees.', show: true },
    { mode: 'split', icon: Scissors, label: 'Split', hint: 'One line that covers different things.', show: !line?.parent_line_id },
    { mode: 'ignore', icon: EyeOff, label: 'Ignore', hint: 'Leave it out, with a reason.', show: true },
  ];

  const pill = line ? STATUS_PILL[line.status] : null;

  return (
    <SidePanel open={!!line} onOpenChange={(o) => { if (!o && !busy) onClose(); }} title={title}
      description="Details of a bank statement line and what to do with it" footer={footer}>
      {line && (
        <div className="space-y-5">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={`font-display text-2xl font-bold tabular-nums ${isIn ? 'text-emerald-700 dark:text-emerald-400' : ''}`}>
                {isIn ? '+' : '-'}{formatMinor(abs)}
              </span>
              {pill && <StatusPill label={pill.label} tone={pill.tone} />}
            </div>
            <p className="mt-1 break-words text-sm text-muted-foreground">{line.narration || 'No narration'}</p>
          </div>

          {mode === 'menu' && (
            <>
              <FieldGrid fields={[
                { label: 'Date', value: formatDate(line.txn_date) },
                { label: 'Value date', value: formatDate(line.value_date) },
                { label: 'Reference', value: line.reference || '—' },
                { label: 'Payment ID', value: line.payment_id || '—' },
                ...(line.payee ? [{ label: 'Payee', value: line.payee }] : []),
                ...(line.treatment ? [{ label: 'Treatment', value: TREATMENT_LABEL[line.treatment] ?? line.treatment }] : []),
                ...(line.counter_account_code ? [{ label: 'Account', value: line.counter_account_code }] : []),
                ...(line.handled_at ? [{ label: 'Done on', value: formatDate(line.handled_at) }] : []),
              ]} />
              {line.ignore_reason && <p className="rounded-xl bg-muted/60 px-4 py-3 text-sm"><span className="font-semibold">Reason: </span>{line.ignore_reason}</p>}
              {line.note && <p className="rounded-xl bg-muted/60 px-4 py-3 text-sm"><span className="font-semibold">Note: </span>{line.note}</p>}
              {line.parent_line_id && <p className="text-xs text-muted-foreground">This is one part of a split line.</p>}

              {line.status === 'unmatched' && canWrite && (
                <div className="grid gap-2">
                  {menu.filter((m) => m.show).map((m) => (
                    <button key={m.mode} type="button" onClick={() => setMode(m.mode)}
                      className="flex min-h-14 items-center gap-3 rounded-xl border bg-card px-4 py-3 text-left transition-colors hover:border-foreground/30">
                      <m.icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold">{m.label}</span>
                        <span className="block text-xs text-muted-foreground">{m.hint}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {line.status === 'unmatched' && !canWrite && (
                <p className="text-sm text-muted-foreground">Only Finance can deal with statement lines.</p>
              )}
              {line.status === 'posted' && (line.treatment === 'invoice_payment' || line.treatment === 'expense') && canWrite && (
                <p className="text-xs text-muted-foreground">
                  Undo unlinks this line. The {line.treatment === 'expense' ? 'expense' : 'invoice payment'} it created stays; cancel that on its own page if it is wrong.
                </p>
              )}
            </>
          )}

          {mode === 'match' && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Entries on this bank account within 14 days that are not yet reconciled. Tick the ones this line pays for; they must add up to it.
              </p>
              {candidates.isPending ? <ListSkeleton /> : candidates.error ? <ErrorNote error={candidates.error} /> : ledgerOptions.length === 0 ? (
                <p className="rounded-xl bg-muted/60 px-4 py-6 text-center text-sm text-muted-foreground">Nothing unreconciled near this date.</p>
              ) : (
                <ul className="divide-y rounded-xl border">
                  {ledgerOptions.map((g) => (
                    <li key={g.id}>
                      <label className="flex min-h-12 cursor-pointer items-start gap-3 px-3 py-2.5">
                        <Checkbox className="mt-0.5" checked={picked.has(g.id)}
                          onCheckedChange={(c) => setPicked((s) => { const next = new Set(s); if (c) next.add(g.id); else next.delete(g.id); return next; })} />
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm">{g.label}</span>
                          <span className="block text-xs text-muted-foreground">{formatDate(g.date)}{g.party ? ` · ${g.party}` : ''}</span>
                        </span>
                        <span className={`shrink-0 text-sm font-semibold tabular-nums ${g.amountMinor === amount ? 'text-emerald-700 dark:text-emerald-400' : ''}`}>
                          {formatMinor(Math.abs(g.amountMinor))}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <Tally label="Ticked" have={Math.abs(pickedTotal)} want={abs} />
            </div>
          )}

          {mode === 'invoice' && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">Tick the invoices this money pays. For a bulk payment, tick several; the amounts must add up to the line.</p>
              <Input placeholder="Search customer or invoice number" value={invoiceSearch} onChange={(e) => setInvoiceSearch(e.target.value)} />
              {candidates.isPending ? <ListSkeleton /> : candidates.error ? <ErrorNote error={candidates.error} /> : invoiceOptions.length === 0 ? (
                <p className="rounded-xl bg-muted/60 px-4 py-6 text-center text-sm text-muted-foreground">No open invoices found.</p>
              ) : (
                <ul className="divide-y rounded-xl border">
                  {invoiceOptions.map((i) => {
                    const on = alloc[i.id] !== undefined;
                    return (
                      <li key={i.id} className="px-3 py-2.5">
                        <label className="flex min-h-10 cursor-pointer items-start gap-3">
                          <Checkbox className="mt-0.5" checked={on}
                            onCheckedChange={(c) => setAlloc((a) => {
                              const next = { ...a };
                              if (c) next[i.id] = typed(Math.max(0, Math.min(i.balanceMinor, abs - allocTotal)) || i.balanceMinor);
                              else delete next[i.id];
                              return next;
                            })} />
                          <span className="min-w-0 flex-1">
                            <span className="block break-words text-sm font-medium">{i.customer || 'No name'}</span>
                            <span className="block text-xs text-muted-foreground">{i.number} · {formatDate(i.issueDate)}</span>
                          </span>
                          <span className={`shrink-0 text-sm tabular-nums ${i.balanceMinor === abs ? 'font-semibold text-emerald-700 dark:text-emerald-400' : ''}`}>
                            {formatMinor(i.balanceMinor)}
                          </span>
                        </label>
                        {on && (
                          <div className="mt-2 pl-7">
                            <MoneyInput aria-label={`Amount for ${i.number}`} value={alloc[i.id]} showPreview={false}
                              onChange={(raw) => setAlloc((a) => ({ ...a, [i.id]: raw }))} />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <Tally label="Allocated" have={allocTotal} want={abs} />
              {allocCustomer && (
                <div className="space-y-2 rounded-xl border p-3">
                  <label className="flex cursor-pointer items-start gap-3 text-sm">
                    <Checkbox className="mt-0.5" checked={remember} onCheckedChange={(c) => setRemember(!!c)} />
                    <span>Remember that this payer pays for {allocCustomer}</span>
                  </label>
                  {remember && (
                    <div className="grid gap-1 pl-7">
                      <Label htmlFor="line-alias" className="text-xs">Payer name as the bank writes it</Label>
                      <Input id="line-alias" value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="NGOZI OKAFOR" />
                    </div>
                  )}
                </div>
              )}
              <NoteField value={note} onChange={setNote} />
            </div>
          )}

          {mode === 'expense' && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Creates an approved expense of {formatMinor(abs)} dated {formatDate(line.txn_date)}, paid by transfer from this account.
              </p>
              <div className="grid gap-1.5">
                <Label htmlFor="line-cat">Category</Label>
                {categories.isPending ? <Skeleton className="h-10 w-full" /> : (
                  <Select value={category} onValueChange={setCategory}>
                    <SelectTrigger id="line-cat"><SelectValue placeholder="Choose a category" /></SelectTrigger>
                    <SelectContent>{(categories.data ?? []).map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                  </Select>
                )}
                {categories.error && <ErrorNote error={categories.error} />}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="line-payee">Paid to</Label>
                <Input id="line-payee" value={payee} onChange={(e) => setPayee(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="line-desc">Description</Label>
                <Textarea id="line-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
                <p className="text-xs text-muted-foreground">Say what was bought. Leave reference numbers out.</p>
              </div>
              <NoteField value={note} onChange={setNote} />
            </div>
          )}

          {mode === 'transfer' && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                {isIn ? 'Money that came from another account of the business or from the director. It is not income.'
                  : 'Money moved to another account of the business or to the director. It is not an expense.'}
              </p>
              <div className="grid gap-1.5">
                <Label htmlFor="line-counter">{isIn ? 'Came from' : 'Went to'}</Label>
                <Select value={counter} onValueChange={setCounter}>
                  <SelectTrigger id="line-counter"><SelectValue placeholder="Choose the account" /></SelectTrigger>
                  <SelectContent>{transferOptions.map((a) => <SelectItem key={a.code} value={a.code}>{a.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <NoteField value={note} onChange={setNote} />
            </div>
          )}

          {mode === 'charge' && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                {isIn ? `Posts ${formatMinor(abs)} back out of 5450 Bank charges.` : `Posts ${formatMinor(abs)} to 5450 Bank charges.`} A narration rule can do this for every line like it.
              </p>
              <NoteField value={note} onChange={setNote} />
            </div>
          )}

          {mode === 'split' && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">Each part goes back to the queue as its own line.</p>
              {parts.map((p, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_auto] items-start gap-2">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <MoneyInput aria-label={`Part ${idx + 1} amount`} value={p.amount} showPreview={false}
                      onChange={(raw) => setParts((ps) => ps.map((x, i) => (i === idx ? { ...x, amount: raw } : x)))} />
                    <Input aria-label={`Part ${idx + 1} note`} placeholder="What it is for" value={p.note}
                      onChange={(e) => setParts((ps) => ps.map((x, i) => (i === idx ? { ...x, note: e.target.value } : x)))} />
                  </div>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove part ${idx + 1}`} disabled={parts.length <= 2}
                    onClick={() => setParts((ps) => ps.filter((_, i) => i !== idx))}><Trash2 className="h-4 w-4" /></Button>
                </div>
              ))}
              <Button type="button" variant="outline" size="sm"
                onClick={() => setParts((ps) => [...ps, { amount: abs > partsTotal ? typed(abs - partsTotal) : '', note: '' }])}>
                <Plus className="mr-2 h-4 w-4" />Add a part
              </Button>
              <Tally label="Parts" have={partsTotal} want={abs} />
            </div>
          )}

          {mode === 'ignore' && (
            <div className="grid gap-1.5">
              <Label htmlFor="line-reason">Why is it left out?</Label>
              <Textarea id="line-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
              <p className="text-xs text-muted-foreground">An ignored line stays on the reconciliation statement as an item not in the books.</p>
            </div>
          )}
        </div>
      )}
    </SidePanel>
  );
}

function NoteField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="line-note">Note (optional)</Label>
      <Input id="line-note" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function Tally({ label, have, want }: { label: string; have: number; want: number }) {
  const ok = have === want;
  return (
    <p className={`rounded-lg px-3 py-2 text-sm tabular-nums ${ok ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200' : 'bg-muted/60'}`}>
      {label} {formatMinor(have)} of {formatMinor(want)}
      {!ok && <span className="text-muted-foreground">, {formatMinor(Math.abs(want - have))} {have > want ? 'too much' : 'to go'}</span>}
    </p>
  );
}

function ListSkeleton() {
  return <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full rounded-xl" />)}</div>;
}

export function ErrorNote({ error }: { error: unknown }) {
  return (
    <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {error instanceof Error ? error.message : String(error)}
    </p>
  );
}
