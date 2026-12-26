import { useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Loader2, Upload, FileSpreadsheet, CheckCircle2 } from 'lucide-react';
import { formatDate } from '@/lib/dates';
import { formatMinor } from '@/lib/money';
import {
  readStatementFile, findHeaderRow, detectColumns, buildLines, withDedupeKeys, mappingProblems, fileKind,
  EMPTY_MAPPING, type ColumnMapping,
} from '@/lib/bankStatementImport';
import { importLines, type BankAccountInfo, type ImportResult } from './api';

const FIELDS: Array<{ key: keyof ColumnMapping; label: string; hint?: string }> = [
  { key: 'date', label: 'Date' },
  { key: 'valueDate', label: 'Value date' },
  { key: 'narration', label: 'Narration' },
  { key: 'debit', label: 'Debit (money out)' },
  { key: 'credit', label: 'Credit (money in)' },
  { key: 'amount', label: 'Amount (one column)', hint: 'Only when the file has no separate debit and credit columns.' },
  { key: 'drcr', label: 'DR or CR marker' },
  { key: 'balance', label: 'Balance' },
  { key: 'reference', label: 'Reference' },
  { key: 'paymentId', label: 'Payment ID' },
];

const NONE = '-1';

export function ImportDialog({ open, onOpenChange, accounts, defaultAccountId, onImported }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: BankAccountInfo[];
  defaultAccountId: string | null;
  onImported: (accountId: string, firstDate: string | null) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [accountId, setAccountId] = useState(defaultAccountId ?? '');
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<unknown[][] | null>(null);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<ColumnMapping>(EMPTY_MAPPING);
  const [positiveIs, setPositiveIs] = useState<'credit' | 'debit'>('credit');
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const reset = () => {
    setFileName(''); setRows(null); setHeaderRow(0); setMapping(EMPTY_MAPPING);
    setError(null); setProgress(null); setResult(null); setPositiveIs('credit');
    if (fileRef.current) fileRef.current.value = '';
  };

  const close = (next: boolean) => {
    if (progress !== null && !result) return; // mid-import
    if (!next) reset();
    onOpenChange(next);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    reset();
    setFileName(file.name);
    setReading(true);
    try {
      const all = await readStatementFile(file);
      if (!all.length) throw new Error('The file is empty.');
      const h = findHeaderRow(all);
      setRows(all);
      setHeaderRow(h);
      setMapping(detectColumns(all[h] ?? []));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The file could not be read.');
    } finally {
      setReading(false);
    }
  };

  const headers = useMemo(() => (rows ? (rows[headerRow] ?? []).map((h, i) => String(h ?? '').trim() || `Column ${i + 1}`) : []), [rows, headerRow]);
  const problems = mappingProblems(mapping);
  const parsed = useMemo(() => {
    if (!rows || problems.length) return null;
    return buildLines(rows.slice(headerRow + 1), mapping, { positiveIs });
  }, [rows, headerRow, mapping, positiveIs, problems.length]);

  const totals = useMemo(() => {
    if (!parsed) return null;
    let inn = 0; let out = 0;
    for (const l of parsed.lines) { inn += l.creditMinor; out += l.debitMinor; }
    const dates = parsed.lines.map((l) => l.date).sort();
    return { inn, out, first: dates[0] ?? null, last: dates[dates.length - 1] ?? null };
  }, [parsed]);

  const setField = (key: keyof ColumnMapping, value: string) =>
    setMapping((m) => ({ ...m, [key]: value === NONE ? null : Number(value) }));

  const run = async () => {
    if (!parsed || !accountId) return;
    setError(null);
    setProgress(0);
    try {
      const keyed = withDedupeKeys(accountId, parsed.lines);
      const r = await importLines(accountId, fileName, keyed, setProgress);
      setResult(r);
      onImported(accountId, totals?.first ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The import failed.');
      setProgress(null);
    }
  };

  const importing = progress !== null && !result;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import a bank statement</DialogTitle>
          <DialogDescription>
            CSV or Excel, as downloaded from the bank. Lines already imported are skipped, so the same file can be uploaded twice safely.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="space-y-4 py-2">
            <div className="flex items-start gap-3 rounded-xl bg-emerald-50 p-4 text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
              <div className="text-sm">
                <p className="font-semibold">{result.imported.toLocaleString('en-NG')} line{result.imported === 1 ? '' : 's'} imported</p>
                <p>{result.duplicates.toLocaleString('en-NG')} skipped as already imported.</p>
                {result.closedPeriod > 0 && (
                  <p>{result.closedPeriod.toLocaleString('en-NG')} skipped because their month is already reconciled.</p>
                )}
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={reset}>Import another file</Button>
              <Button onClick={() => close(false)}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-5 py-2">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="imp-account">Bank account</Label>
                <Select value={accountId} onValueChange={setAccountId} disabled={importing}>
                  <SelectTrigger id="imp-account"><SelectValue placeholder="Choose the account" /></SelectTrigger>
                  <SelectContent>
                    {accounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>{a.bank_name} {a.account_number}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="imp-file">Statement file</Label>
                <input
                  ref={fileRef} id="imp-file" type="file" className="sr-only"
                  accept=".csv,.txt,.tsv,.xlsx,.xls,.xlsm,.pdf"
                  onChange={(e) => onFile(e.target.files?.[0])}
                />
                <Button type="button" variant="outline" className="justify-start" disabled={importing || reading}
                  onClick={() => fileRef.current?.click()}>
                  {reading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
                  <span className="truncate">{fileName || 'Choose a file'}</span>
                </Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              PDF statements cannot be read yet. Ask the bank for CSV or Excel, or download one from internet banking.
            </p>

            {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

            {rows && fileKind(fileName) !== 'pdf' && (
              <>
                <div className="space-y-3">
                  <div className="flex flex-wrap items-end justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold">Match the columns</p>
                      <p className="text-xs text-muted-foreground">Check each one against the file. Dates are read day first.</p>
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="imp-header" className="text-xs">Header is on row</Label>
                      <Select value={String(headerRow)} onValueChange={(v) => { const h = Number(v); setHeaderRow(h); setMapping(detectColumns(rows[h] ?? [])); }}>
                        <SelectTrigger id="imp-header" className="h-9 w-24"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {rows.slice(0, 40).map((_, i) => <SelectItem key={i} value={String(i)}>{i + 1}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {FIELDS.map((f) => (
                      <div key={f.key} className="grid gap-1">
                        <Label htmlFor={`imp-${f.key}`} className="text-xs">{f.label}</Label>
                        <Select value={mapping[f.key] === null ? NONE : String(mapping[f.key])} onValueChange={(v) => setField(f.key, v)}>
                          <SelectTrigger id={`imp-${f.key}`} className="h-9"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE}>Not in this file</SelectItem>
                            {headers.map((h, i) => <SelectItem key={i} value={String(i)}>{h}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        {f.hint && <p className="text-[11px] text-muted-foreground">{f.hint}</p>}
                      </div>
                    ))}
                    {mapping.amount !== null && mapping.debit === null && mapping.credit === null && mapping.drcr === null && (
                      <div className="grid gap-1">
                        <Label htmlFor="imp-sign" className="text-xs">A positive amount is</Label>
                        <Select value={positiveIs} onValueChange={(v) => setPositiveIs(v as 'credit' | 'debit')}>
                          <SelectTrigger id="imp-sign" className="h-9"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="credit">Money in</SelectItem>
                            <SelectItem value="debit">Money out</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                  {problems.map((p) => <p key={p} className="text-sm text-amber-700 dark:text-amber-300">{p}</p>)}
                </div>

                {parsed && totals && (
                  <div className="space-y-3 rounded-xl border p-4">
                    <div className="flex items-center gap-2 text-sm font-semibold">
                      <FileSpreadsheet className="h-4 w-4" aria-hidden />
                      {parsed.lines.length.toLocaleString('en-NG')} line{parsed.lines.length === 1 ? '' : 's'} found
                      {totals.first && <span className="font-normal text-muted-foreground">, {formatDate(totals.first)} to {formatDate(totals.last)}</span>}
                    </div>
                    <dl className="grid grid-cols-2 gap-2 text-sm">
                      <div className="rounded-lg bg-muted/60 px-3 py-2"><dt className="text-xs text-muted-foreground">Money in</dt><dd className="font-semibold tabular-nums">{formatMinor(totals.inn)}</dd></div>
                      <div className="rounded-lg bg-muted/60 px-3 py-2"><dt className="text-xs text-muted-foreground">Money out</dt><dd className="font-semibold tabular-nums">{formatMinor(totals.out)}</dd></div>
                    </dl>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[420px] text-xs">
                        <thead className="text-left text-muted-foreground">
                          <tr><th className="py-1 pr-3 font-medium">Date</th><th className="py-1 pr-3 font-medium">Narration</th><th className="py-1 pr-3 text-right font-medium">Out</th><th className="py-1 text-right font-medium">In</th></tr>
                        </thead>
                        <tbody>
                          {parsed.lines.slice(0, 5).map((l) => (
                            <tr key={l.lineNo} className="border-t">
                              <td className="whitespace-nowrap py-1 pr-3">{formatDate(l.date)}</td>
                              <td className="max-w-[220px] truncate py-1 pr-3">{l.narration || '—'}</td>
                              <td className="py-1 pr-3 text-right tabular-nums">{l.debitMinor ? formatMinor(l.debitMinor) : ''}</td>
                              <td className="py-1 text-right tabular-nums">{l.creditMinor ? formatMinor(l.creditMinor) : ''}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {parsed.errors.length > 0 && (
                      <div className="text-xs text-amber-700 dark:text-amber-300">
                        <p className="font-semibold">{parsed.errors.length} row{parsed.errors.length === 1 ? '' : 's'} will be left out:</p>
                        <ul className="mt-1 list-disc pl-4">
                          {parsed.errors.slice(0, 4).map((e) => <li key={e.row}>Row {headerRow + 1 + e.row}: {e.reason}</li>)}
                          {parsed.errors.length > 4 && <li>and {parsed.errors.length - 4} more</li>}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            <DialogFooter>
              <Button variant="outline" onClick={() => close(false)} disabled={importing}>Cancel</Button>
              <Button onClick={run} disabled={!parsed || !parsed.lines.length || !accountId || importing}>
                {importing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {importing ? `Importing ${progress?.toLocaleString('en-NG')} of ${parsed?.lines.length.toLocaleString('en-NG')}` : 'Import'}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
