import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PageHeader, StatTile, EmptyState } from '@/components/shell/ui';
import { PhoneSummary } from '@/components/shell/phone';
import { ChevronLeft, ChevronRight, Landmark, Upload } from 'lucide-react';
import { monthStart, monthEnd, todayLagos } from '@/lib/dates';
import { formatMinor } from '@/lib/money';
import { monthTitle } from '@/lib/bankRecExport';
import { KEY, MIGRATION_HINT, fetchOverview, fetchLineCounts, type BankLine } from '@/components/bankrec/api';
import { ImportDialog } from '@/components/bankrec/ImportDialog';
import { LinesTab } from '@/components/bankrec/LinesTab';
import { MatchesTab } from '@/components/bankrec/MatchesTab';
import { RulesTab } from '@/components/bankrec/RulesTab';
import { StatementTab } from '@/components/bankrec/StatementTab';
import { LineActionPanel, ErrorNote } from '@/components/bankrec/LineActionPanel';

const BankReconciliation = () => {
  const qc = useQueryClient();
  const overview = useQuery({ queryKey: [KEY, 'overview'], queryFn: fetchOverview });

  const [accountId, setAccountId] = useState<string | null>(null);
  const [month, setMonth] = useState(() => monthStart(todayLagos(), -1));
  const [tab, setTab] = useState('lines');
  const [importOpen, setImportOpen] = useState(false);
  const [openLine, setOpenLine] = useState<BankLine | null>(null);

  const accounts = useMemo(() => overview.data?.bank_accounts ?? [], [overview.data]);
  const account = accounts.find((a) => a.id === accountId) ?? null;
  const canWrite = overview.data?.can_write ?? false;
  const isAdmin = overview.data?.is_admin ?? false;

  // Start on the account that has a statement, and on its latest month.
  useEffect(() => {
    if (accountId || !accounts.length) return;
    const first = accounts.find((a) => a.line_count > 0) ?? accounts.find((a) => a.is_active) ?? accounts[0];
    setAccountId(first.id);
    if (first.last_date) setMonth(monthStart(first.last_date));
  }, [accounts, accountId]);

  const from = month;
  const to = monthEnd(month);
  const counts = useQuery({
    queryKey: [KEY, 'counts', accountId, from, to],
    enabled: !!accountId,
    queryFn: () => fetchLineCounts(accountId!, from, to),
  });

  const refresh = () => qc.invalidateQueries({ queryKey: [KEY] });

  if (overview.error) {
    return (
      <div className="space-y-4">
        <PageHeader eyebrow="Finance" title="Bank reconciliation" />
        <ErrorNote error={overview.error} />
        <p className="text-sm text-muted-foreground">{MIGRATION_HINT}</p>
      </div>
    );
  }

  const c = counts.data;
  const figure = (v: string | undefined) => (counts.isPending || v === undefined ? <Skeleton className="h-8 w-24" /> : v);

  return (
    <div className="min-w-0 space-y-6 max-md:space-y-4">
      <PageHeader
        eyebrow="Finance"
        title="Bank reconciliation"
        description="Match the bank statement to the books, deal with what is left, and sign off each month."
        actions={canWrite && accounts.length > 0 ? (
          <Button onClick={() => setImportOpen(true)}><Upload className="mr-2 h-4 w-4" />Import statement</Button>
        ) : undefined}
      />

      {overview.isPending ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading bank accounts">
          <Skeleton className="h-10 w-full max-w-md" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}</div>
          <Skeleton className="h-64 w-full rounded-2xl" />
        </div>
      ) : accounts.length === 0 ? (
        <EmptyState icon={Landmark} tone="neutral" title="No bank accounts yet"
          body="Add the company's bank accounts under Admin, Bank accounts. Then import a statement here." />
      ) : (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <Select value={accountId ?? ''} onValueChange={(v) => { setAccountId(v); const a = accounts.find((x) => x.id === v); if (a?.last_date) setMonth(monthStart(a.last_date)); }}>
              <SelectTrigger aria-label="Bank account" className="sm:w-72"><SelectValue placeholder="Choose a bank account" /></SelectTrigger>
              <SelectContent>
                {accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.bank_name} {a.account_number}{a.unmatched_count ? ` (${a.unmatched_count.toLocaleString('en-NG')} to do)` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="icon" aria-label="Previous month" onClick={() => setMonth((m) => monthStart(m, -1))}><ChevronLeft className="h-4 w-4" /></Button>
              <div className="min-w-[9.5rem] flex-1 text-center text-sm font-semibold sm:flex-none" aria-live="polite">{monthTitle(month)}</div>
              <Button variant="outline" size="icon" aria-label="Next month" disabled={monthStart(month, 1) > todayLagos()} onClick={() => setMonth((m) => monthStart(m, 1))}><ChevronRight className="h-4 w-4" /></Button>
            </div>
          </div>

          {/* The month's counts. One line on a phone, which opens to the tiles. */}
          <PhoneSummary figures={[
            { label: 'To do', value: counts.isPending || !c ? '…' : c.unmatched.toLocaleString('en-NG') },
            { label: 'Done', value: counts.isPending || !c ? '…' : c.done.toLocaleString('en-NG') },
          ]}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="To do" value={figure(c?.unmatched.toLocaleString('en-NG'))} sub={c ? `of ${(c.total - c.paired).toLocaleString('en-NG')} lines this month` : undefined} />
            <StatTile label="Done" value={figure(c?.done.toLocaleString('en-NG'))} sub={c ? `${c.ignored} ignored, ${c.paired} reversal lines` : undefined} />
            <StatTile label="Money in to do" value={figure(c ? formatMinor(c.unmatched_in_minor) : undefined)} className="[&>span:nth-child(2)]:text-xl sm:[&>span:nth-child(2)]:text-2xl" />
            <StatTile label="Money out to do" value={figure(c ? formatMinor(c.unmatched_out_minor) : undefined)} className="[&>span:nth-child(2)]:text-xl sm:[&>span:nth-child(2)]:text-2xl" />
          </div>
          </PhoneSummary>
          {counts.error && <ErrorNote error={counts.error} />}

          {account && (
            <Tabs value={tab} onValueChange={setTab} className="min-w-0">
              <TabsList>
                <TabsTrigger value="lines">Statement</TabsTrigger>
                <TabsTrigger value="matches">Matches</TabsTrigger>
                <TabsTrigger value="rules">Rules and payers</TabsTrigger>
                <TabsTrigger value="statement">Reconciliation</TabsTrigger>
              </TabsList>
              <TabsContent value="lines" className="mt-4">
                <LinesTab bankAccountId={account.id} from={from} to={to} counts={c} countsLoading={counts.isPending} onOpen={setOpenLine} />
              </TabsContent>
              <TabsContent value="matches" className="mt-4">
                <MatchesTab bankAccountId={account.id} from={from} to={to} canWrite={canWrite} onChanged={refresh} />
              </TabsContent>
              <TabsContent value="rules" className="mt-4">
                <RulesTab ledgerAccounts={overview.data?.ledger_accounts ?? []} isAdmin={isAdmin} canWrite={canWrite} />
              </TabsContent>
              <TabsContent value="statement" className="mt-4">
                <StatementTab key={`${account.id}-${month}`} account={account} monthStart={month}
                  ledgerAccounts={overview.data?.ledger_accounts ?? []} canWrite={canWrite} isAdmin={isAdmin} onChanged={refresh} />
              </TabsContent>
            </Tabs>
          )}
        </>
      )}

      {importOpen && (
        <ImportDialog open onOpenChange={setImportOpen} accounts={accounts} defaultAccountId={accountId}
          onImported={(id, firstDate) => { setAccountId(id); if (firstDate) setMonth(monthStart(firstDate)); setTab('lines'); refresh(); }} />
      )}

      <LineActionPanel line={openLine} account={account} accounts={accounts} ledgerAccounts={overview.data?.ledger_accounts ?? []}
        canWrite={canWrite} onClose={() => setOpenLine(null)} onChanged={refresh} />
    </div>
  );
};

export default BankReconciliation;
