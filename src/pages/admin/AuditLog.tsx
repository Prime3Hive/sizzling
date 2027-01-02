// Admin › Audit log. Who changed what, and when: roles and access, approvals,
// cancellations and exports. Rows are written by the database (triggers and
// log_export), never by this page, and cannot be edited through the app.

import { DateInput } from '@/components/ui/date-input';
import { useReportedError } from '@/lib/reportError';
import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { History, Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState, FilterChips, PageHeader } from '@/components/shell/ui';
import { ExportMenu } from '@/components/ExportMenu';
import { formatDateTime } from '@/lib/dates';
import { AUDIT_AREAS, describe, tableLabel, type AuditArea, type AuditRow } from '@/lib/auditLog';

const PAGE = 100;

export default function AuditLog() {
  const [area, setArea] = useState<AuditArea>('access');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const { data: departments = [] } = useQuery({
    queryKey: ['audit-departments'],
    queryFn: async () => (await supabase.from('departments').select('id, name')).data ?? [],
    staleTime: 10 * 60_000,
  });
  const ctx = { departmentName: (id: string) => departments.find((d) => d.id === id)?.name ?? null };

  const q = useInfiniteQuery({
    queryKey: ['audit-log', area, from, to],
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) => {
      const { data, error } = await (supabase as any).rpc('fn_audit_feed', {
        p_area: area,
        p_from: from ? new Date(`${from}T00:00:00`).toISOString() : null,
        // The "to" day is included.
        p_to: to ? new Date(new Date(`${to}T00:00:00`).getTime() + 86_400_000).toISOString() : null,
        p_before: pageParam,
        p_limit: PAGE,
      });
      if (error) throw error;
      return (data ?? []) as AuditRow[];
    },
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1].id : undefined),
    retry: false,
  });

  useReportedError(q.error);
  const rows = q.data?.pages.flat() ?? [];
  const who = (r: AuditRow) => r.actor_name ?? (r.actor ? 'A user' : 'The system');

  return (
    <div className="space-y-5">
      <PageHeader
        title="Audit log"
        description="Who changed what, and when. Written by the database; it cannot be edited."
        actions={
          <ExportMenu disabled={!rows.length} table={() => ({
            title: 'Audit log',
            subtitle: `${AUDIT_AREAS.find((a) => a.value === area)?.label}${from || to ? `, ${from || 'start'} to ${to || 'today'}` : ''}`,
            columns: [
              { header: 'When', value: (r: AuditRow) => formatDateTime(r.occurred_at) },
              { header: 'Who', value: who },
              { header: 'Record', value: (r: AuditRow) => tableLabel(r.table_name) },
              { header: 'What happened', value: (r: AuditRow) => describe(r, ctx) },
            ],
            rows,
          })} />
        }
      />

      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <FilterChips<AuditArea> label="Show" value={area} onChange={setArea} options={AUDIT_AREAS} />
        <div className="grid grid-cols-2 gap-3 sm:flex">
          <div className="min-w-0 space-y-1">
            <Label htmlFor="audit-from" className="text-xs">From</Label>
            <DateInput id="audit-from" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="min-w-0 space-y-1">
            <Label htmlFor="audit-to" className="text-xs">To</Label>
            <DateInput id="audit-to" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
      </div>

      {q.isPending ? <Skeleton className="h-72 w-full" />
        : q.error ? (
          <EmptyState icon={History} tone="neutral" title="The audit log could not be loaded"
            body="Something went wrong on our side and it has been reported. Try again." action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
        ) : rows.length === 0 ? (
          <EmptyState icon={History} tone="neutral" title="Nothing recorded here yet"
            body="Changes appear as soon as they are made." />
        ) : (
          <>
            <ol className="divide-y rounded-2xl border bg-card">
              {rows.map((r) => (
                <li key={r.id} className="grid gap-1 px-4 py-3 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4">
                  <div className="text-xs text-muted-foreground sm:pt-0.5">
                    <time dateTime={r.occurred_at}>{formatDateTime(r.occurred_at)}</time>
                    <div className="font-medium text-foreground">{who(r)}</div>
                  </div>
                  <p className="min-w-0 break-words text-sm">{describe(r, ctx)}</p>
                </li>
              ))}
            </ol>
            {q.hasNextPage && (
              <div className="flex justify-center">
                <Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                  {q.isFetchingNextPage && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}Show older
                </Button>
              </div>
            )}
          </>
        )}
    </div>
  );
}
