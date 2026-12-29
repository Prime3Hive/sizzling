import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ResponsiveTable, type ResponsiveColumn } from '@/components/ui/responsive-table';
import { TablePagination } from '@/components/ui/table-pagination';
import { FilterChips, StatusPill, EmptyState } from '@/components/shell/ui';
import { Search, Inbox, CheckCircle2 } from 'lucide-react';
import { formatDate } from '@/lib/dates';
import { formatMinor } from '@/lib/money';
import {
  KEY, TREATMENT_LABEL, fetchLinesPage, lineAmount,
  type BankLine, type LineCounts, type StatusFilter, type DirectionFilter,
} from './api';
import { STATUS_PILL, ErrorNote } from './LineActionPanel';

const PAGE_SIZE = 50;

export function LinesTab({ bankAccountId, from, to, counts, countsLoading, onOpen }: {
  bankAccountId: string;
  from: string;
  to: string;
  counts: LineCounts | undefined;
  countsLoading: boolean;
  onOpen: (line: BankLine) => void;
}) {
  const [status, setStatus] = useState<StatusFilter>('todo');
  const [direction, setDirection] = useState<DirectionFilter>('any');
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  // The search runs on the server, so wait for a pause in typing.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchText), 350);
    return () => clearTimeout(t);
  }, [searchText]);
  useEffect(() => { setPage(1); }, [bankAccountId, from, to, status, direction, search]);

  const q = useQuery({
    queryKey: [KEY, 'lines', bankAccountId, from, to, status, direction, search, page],
    queryFn: () => fetchLinesPage({ bankAccountId, from, to, status, direction, search, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  const rows = q.data?.rows ?? [];
  const total = q.data?.total ?? 0;

  const amountCell = (l: BankLine) => {
    const a = lineAmount(l);
    return (
      <span className={`whitespace-nowrap font-semibold tabular-nums ${a > 0 ? 'text-emerald-700 dark:text-emerald-400' : ''}`}>
        {a > 0 ? '+' : '-'}{formatMinor(Math.abs(a))}
      </span>
    );
  };

  const columns: ResponsiveColumn<BankLine>[] = [
    { key: 'date', header: 'Date', className: 'whitespace-nowrap', cell: (l) => formatDate(l.txn_date) },
    {
      key: 'narration', header: 'Narration', primary: true,
      cell: (l) => <span className="block max-w-[46ch] break-words md:line-clamp-2">{l.narration || 'No narration'}</span>,
    },
    { key: 'ref', header: 'Reference', hideOnMobile: true, cell: (l) => <span className="break-all text-xs text-muted-foreground">{l.reference || l.payment_id || '—'}</span> },
    {
      key: 'status', header: 'Status',
      cell: (l) => (
        <span className="inline-flex flex-wrap items-center gap-2">
          <StatusPill label={STATUS_PILL[l.status]?.label ?? l.status} tone={STATUS_PILL[l.status]?.tone ?? 'neutral'} />
          {l.treatment && l.status !== 'unmatched' && <span className="text-xs text-muted-foreground">{TREATMENT_LABEL[l.treatment] ?? l.treatment}</span>}
          {l.status === 'unmatched' && l.payee && <span className="text-xs text-muted-foreground">{l.payee}</span>}
        </span>
      ),
    },
    { key: 'amount', header: 'Amount', align: 'right', cell: amountCell },
  ];

  const num = (v: number | undefined) => (countsLoading || v === undefined ? undefined : v);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <FilterChips<StatusFilter>
          label="Status" value={status} onChange={setStatus}
          options={[
            { value: 'todo', label: 'To do', count: num(counts?.unmatched) },
            { value: 'done', label: 'Done', count: num(counts?.done) },
            { value: 'ignored', label: 'Ignored', count: num(counts?.ignored) },
            { value: 'reversals', label: 'Reversals', count: num(counts?.paired) },
            { value: 'all', label: 'All', count: num(counts ? counts.total - counts.paired : undefined) },
          ]}
        />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <FilterChips<DirectionFilter>
            label="Direction" value={direction} onChange={setDirection}
            options={[{ value: 'any', label: 'In and out' }, { value: 'in', label: 'Money in' }, { value: 'out', label: 'Money out' }]}
          />
          <div className="relative sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input aria-label="Search narration, reference or payee" placeholder="Search" className="pl-9"
              value={searchText} onChange={(e) => setSearchText(e.target.value)} />
          </div>
        </div>
      </div>

      {q.error ? <ErrorNote error={q.error} /> : q.isPending ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading statement lines">
          {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-12 w-full rounded-lg" />)}
        </div>
      ) : (
        <div className={q.isPlaceholderData ? 'opacity-60 transition-opacity' : undefined}>
          <ResponsiveTable
            columns={columns}
            data={rows}
            rowKey={(l) => l.id}
            onRowClick={onOpen}
            mobileSubtitle={(l) => `${l.payee ? `${l.payee} · ` : ''}${formatDate(l.txn_date)}`}
            // A phone row is two lines: narration and amount, then payee, date
            // and status. The reference and what to do with it are on the line's panel.
            mobileTitle={(l) => l.narration || 'No narration'}
            mobileCompact={(l) => <StatusPill label={STATUS_PILL[l.status]?.label ?? l.status} tone={STATUS_PILL[l.status]?.tone ?? 'neutral'} />}
            emptyState={
              status === 'todo' && !search && direction === 'any' && (counts?.total ?? 0) > 0
                ? <EmptyState icon={CheckCircle2} title="Nothing left to do" body="Every line in this month is matched, posted or ignored." />
                : <EmptyState icon={Inbox} tone="neutral" title="No lines"
                    body={(counts?.total ?? 0) === 0 && !search ? 'No statement has been imported for this month.' : 'Nothing matches these filters.'} />
            }
          />
          <TablePagination page={page} pageCount={Math.max(1, Math.ceil(total / PAGE_SIZE))} total={total} pageSize={PAGE_SIZE} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
