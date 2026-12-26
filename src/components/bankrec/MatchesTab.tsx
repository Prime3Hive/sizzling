import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState, StatusPill, type Tone } from '@/components/shell/ui';
import { useToast } from '@/hooks/use-toast';
import { CheckCheck, Loader2, Sparkles, Undo2, Wand2 } from 'lucide-react';
import { formatDate } from '@/lib/dates';
import { formatMinor } from '@/lib/money';
import { suggestMatches, applyRules, pairReversals, type Suggestion } from '@/lib/bankMatching';
import {
  KEY, fetchQueue, fetchCandidates, fetchRules, fetchAliases, toStatementLine, toRule, toAlias,
  confirmMatches, receiveInvoice, applyRuleHits, pairReversalLines, type BulkResult,
} from './api';
import { ErrorNote } from './LineActionPanel';

const SHOW = 60;

const confidenceOf = (c: number): { label: string; tone: Tone } =>
  c >= 0.85 ? { label: 'High', tone: 'good' } : c >= 0.6 ? { label: 'Medium', tone: 'pending' } : { label: 'Low', tone: 'neutral' };

const ACTION_WORD: Record<string, string> = {
  charge: 'to 5450 Bank charges', post_account: 'to account', transfer: 'as a transfer with account', payee: 'named as',
};

export function MatchesTab({ bankAccountId, from, to, canWrite, onChanged }: {
  bankAccountId: string;
  from: string;
  to: string;
  canWrite: boolean;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [shown, setShown] = useState(SHOW);

  const queue = useQuery({ queryKey: [KEY, 'queue', bankAccountId, from, to], queryFn: () => fetchQueue(bankAccountId, from, to) });
  const candidates = useQuery({ queryKey: [KEY, 'candidates', bankAccountId, from, to], queryFn: () => fetchCandidates(bankAccountId, from, to, 3) });
  const rules = useQuery({ queryKey: [KEY, 'rules'], queryFn: fetchRules });
  const aliases = useQuery({ queryKey: [KEY, 'aliases'], queryFn: fetchAliases });

  const work = useMemo(() => {
    if (!queue.data || !candidates.data || !rules.data || !aliases.data) return null;
    const lines = queue.data.map(toStatementLine);
    const byId = new Map(queue.data.map((l) => [l.id, l]));
    const ruleById = new Map(rules.data.map((r) => [r.id, r]));

    // A payee rule that has already named the line has nothing left to do.
    const hits = applyRules(lines, rules.data.map(toRule))
      .filter((h) => !(h.action === 'payee' && (byId.get(h.lineId)?.payee ?? '') === (h.payee ?? '')));
    const posting = new Set(hits.filter((h) => h.action !== 'payee').map((h) => h.lineId));
    const byRule = new Map<string, { count: number; total: number }>();
    for (const h of hits) {
      const g = byRule.get(h.ruleId) ?? { count: 0, total: 0 };
      g.count += 1; g.total += Math.abs(h.amountMinor);
      byRule.set(h.ruleId, g);
    }

    const pairs = pairReversals(lines.filter((l) => !posting.has(l.id)));
    const paired = new Set(pairs.flatMap((p) => [p.a, p.b]));

    const suggestions = suggestMatches({
      lines: lines.filter((l) => !posting.has(l.id) && !paired.has(l.id)),
      ledger: candidates.data.ledger,
      invoices: candidates.data.invoices,
      aliases: aliases.data.map(toAlias),
    });
    return {
      hits, byRule, ruleById, pairs, suggestions, byId,
      ledgerById: new Map(candidates.data.ledger.map((g) => [g.id, g])),
      exact: suggestions.filter((s) => s.type === 'ledger' && s.exactUnique),
    };
  }, [queue.data, candidates.data, rules.data, aliases.data]);

  const report = (what: string, r: BulkResult) => {
    toast({
      title: `${r.ok.toLocaleString('en-NG')} ${what}`,
      description: r.failed ? `${r.failed} did not go through. ${r.errors[0] ?? ''}` : undefined,
      variant: r.failed && !r.ok ? 'destructive' : undefined,
    });
  };

  const run = async (key: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try { await fn(); onChanged(); }
    catch (e) { toast({ title: 'That did not go through', description: e instanceof Error ? e.message : String(e), variant: 'destructive' }); }
    finally { setBusy(null); setProgress(null); }
  };

  const confirmOne = (s: Suggestion, key: string) => run(key, async () => {
    if (s.type === 'ledger') {
      const r = await confirmMatches([{ lineIds: s.lineIds, ledgerIds: s.ledgerIds }]);
      if (r.failed) throw new Error(r.errors[0] ?? 'The match was refused.');
      toast({ title: 'Matched' });
    } else {
      await receiveInvoice(s.lineId, s.allocations.map((a) => ({ invoiceId: a.invoiceId, amountMinor: a.amountMinor })), null, null);
      toast({ title: 'Payment recorded on the invoice' });
    }
  });

  const error = queue.error ?? candidates.error ?? rules.error ?? aliases.error;
  if (error) return <ErrorNote error={error} />;
  if (!work) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Working out matches">
        <Skeleton className="h-24 w-full rounded-2xl" />
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full rounded-2xl" />)}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {(work.hits.length > 0 || work.pairs.length > 0) && (
        <div className="grid gap-3 lg:grid-cols-2">
          {work.hits.length > 0 && (
            <section className="rounded-2xl border bg-card p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-[15px] font-bold">Narration rules</h2>
                  <p className="text-sm text-muted-foreground">{work.hits.length.toLocaleString('en-NG')} line{work.hits.length === 1 ? '' : 's'} match a rule.</p>
                </div>
                {canWrite && (
                  <Button size="sm" disabled={!!busy}
                    onClick={() => run('rules', async () => {
                      setProgress(0);
                      report('lines handled by rules', await applyRuleHits(work.hits.map((h) => ({ lineId: h.lineId, ruleId: h.ruleId })), setProgress));
                    })}>
                    {busy === 'rules' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Wand2 className="mr-2 h-4 w-4" />}
                    {busy === 'rules' && progress !== null ? `${progress} of ${work.hits.length}` : 'Apply rules'}
                  </Button>
                )}
              </div>
              <ul className="mt-3 divide-y text-sm">
                {[...work.byRule.entries()].map(([ruleId, g]) => {
                  const r = work.ruleById.get(ruleId);
                  return (
                    <li key={ruleId} className="flex items-start justify-between gap-3 py-2">
                      <span className="min-w-0">
                        <span className="block break-words font-medium">{r?.pattern}</span>
                        <span className="block text-xs text-muted-foreground">
                          {g.count} line{g.count === 1 ? '' : 's'} {ACTION_WORD[r?.action ?? 'charge']}{r?.action === 'payee' ? ` ${r.payee}` : r?.action !== 'charge' ? ` ${r?.account_code}` : ''}
                        </span>
                      </span>
                      <span className="shrink-0 tabular-nums">{formatMinor(g.total)}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {work.pairs.length > 0 && (
            <section className="rounded-2xl border bg-card p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-[15px] font-bold">Reversals</h2>
                  <p className="text-sm text-muted-foreground">
                    {work.pairs.length} payment{work.pairs.length === 1 ? '' : 's'} the bank reversed. Each pair cancels and leaves the queue.
                  </p>
                </div>
                {canWrite && (
                  <Button size="sm" variant="outline" disabled={!!busy}
                    onClick={() => run('pairs', async () => {
                      const n = await pairReversalLines(work.pairs.map((p) => ({ a: p.a, b: p.b })));
                      toast({ title: `${n} reversal${n === 1 ? '' : 's'} paired` });
                    })}>
                    {busy === 'pairs' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Undo2 className="mr-2 h-4 w-4" />}Pair reversals
                  </Button>
                )}
              </div>
              <ul className="mt-3 divide-y text-sm">
                {work.pairs.slice(0, 5).map((p) => (
                  <li key={p.a} className="flex items-start justify-between gap-3 py-2">
                    <span className="min-w-0 break-words">{work.byId.get(p.a)?.narration || 'No narration'}</span>
                    <span className="shrink-0 tabular-nums">{formatMinor(p.amountMinor)}</span>
                  </li>
                ))}
                {work.pairs.length > 5 && <li className="py-2 text-xs text-muted-foreground">and {work.pairs.length - 5} more</li>}
              </ul>
            </section>
          )}
        </div>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">Suggested matches</h2>
            <p className="text-sm text-muted-foreground">
              {work.suggestions.length.toLocaleString('en-NG')} suggestion{work.suggestions.length === 1 ? '' : 's'} from {queue.data?.length.toLocaleString('en-NG')} line{queue.data?.length === 1 ? '' : 's'} in the queue. Nothing is matched until you confirm it.
            </p>
          </div>
          {canWrite && work.exact.length > 0 && (
            <Button disabled={!!busy}
              onClick={() => run('exact', async () => {
                report('exact matches confirmed', await confirmMatches(work.exact.map((s) =>
                  (s.type === 'ledger' ? { lineIds: s.lineIds, ledgerIds: s.ledgerIds } : { lineIds: [], ledgerIds: [] }))));
              })}>
              {busy === 'exact' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCheck className="mr-2 h-4 w-4" />}
              Confirm {work.exact.length.toLocaleString('en-NG')} exact match{work.exact.length === 1 ? '' : 'es'}
            </Button>
          )}
        </div>

        {work.suggestions.length === 0 ? (
          <EmptyState icon={Sparkles} tone="neutral" title="No suggestions"
            body={queue.data?.length ? 'Nothing in the books has the same amount near these dates. Open a line on the Statement tab to deal with it by hand.' : 'The queue for this month is empty.'} />
        ) : (
          <ul className="space-y-3">
            {work.suggestions.slice(0, shown).map((s, idx) => {
              const key = s.type === 'ledger' ? `l-${s.lineIds[0]}-${s.ledgerIds[0]}` : `i-${s.lineId}`;
              const lineIds = s.type === 'ledger' ? s.lineIds : [s.lineId];
              const conf = confidenceOf(s.confidence);
              return (
                <li key={key} className="rounded-2xl border bg-card p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={`font-display text-lg font-bold tabular-nums ${s.amountMinor > 0 ? 'text-emerald-700 dark:text-emerald-400' : ''}`}>
                      {s.amountMinor > 0 ? '+' : '-'}{formatMinor(Math.abs(s.amountMinor))}
                    </span>
                    <StatusPill label={`${conf.label} confidence`} tone={conf.tone} className="normal-case" />
                  </div>
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-muted-foreground">On the statement</p>
                      <ul className="mt-1 space-y-1 text-sm">
                        {lineIds.slice(0, 6).map((id) => {
                          const l = work.byId.get(id);
                          return (
                            <li key={id} className="flex justify-between gap-3">
                              <span className="min-w-0 break-words">{formatDate(l?.txn_date)} · {l?.narration || 'No narration'}</span>
                              {lineIds.length > 1 && <span className="shrink-0 tabular-nums">{formatMinor((l?.credit_minor ?? 0) + (l?.debit_minor ?? 0))}</span>}
                            </li>
                          );
                        })}
                        {lineIds.length > 6 && <li className="text-xs text-muted-foreground">and {lineIds.length - 6} more lines</li>}
                      </ul>
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-muted-foreground">{s.type === 'ledger' ? 'In the books' : `Open invoices, ${s.customer}`}</p>
                      <ul className="mt-1 space-y-1 text-sm">
                        {s.type === 'ledger'
                          ? s.ledgerIds.slice(0, 6).map((id) => {
                              const g = work.ledgerById.get(id);
                              return (
                                <li key={id} className="flex justify-between gap-3">
                                  <span className="min-w-0 break-words">{formatDate(g?.date)} · {g?.label}</span>
                                  {s.ledgerIds.length > 1 && <span className="shrink-0 tabular-nums">{formatMinor(Math.abs(g?.amountMinor ?? 0))}</span>}
                                </li>
                              );
                            })
                          : s.allocations.map((a) => (
                              <li key={a.invoiceId} className="flex justify-between gap-3">
                                <span className="min-w-0 break-words">{a.number}</span>
                                <span className="shrink-0 tabular-nums">{formatMinor(a.amountMinor)}</span>
                              </li>
                            ))}
                        {s.type === 'ledger' && s.ledgerIds.length > 6 && <li className="text-xs text-muted-foreground">and {s.ledgerIds.length - 6} more entries</li>}
                      </ul>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                    <p className="min-w-0 flex-1 text-xs text-muted-foreground">{s.reason}.</p>
                    {canWrite && (
                      <Button size="sm" variant={s.confidence >= 0.85 ? 'default' : 'outline'} disabled={!!busy} onClick={() => confirmOne(s, `one-${idx}`)}>
                        {busy === `one-${idx}` && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                        {s.type === 'ledger' ? 'Confirm match' : 'Record payment'}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {work.suggestions.length > shown && (
          <Button variant="outline" onClick={() => setShown((n) => n + SHOW)}>Show {Math.min(SHOW, work.suggestions.length - shown)} more</Button>
        )}
      </section>
    </div>
  );
}
