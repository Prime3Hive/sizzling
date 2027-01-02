// People › Leave. Every leave request in the company, for whoever decides
// them. A person's own requests and balance stay under Me › Leave; this page
// used to be that same screen, which repeated the tabs under Me.

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { EmptyState, FieldGrid, FilterChips, PageHeader, SidePanel, StatusPill, statusLabel } from '@/components/shell/ui';
import { formatDate, formatRange } from '@/lib/dates';
import { leaveDays } from '@/lib/leave';
import { plural } from '@/lib/utils';
import { useReportedError } from '@/lib/reportError';

type Show = 'pending' | 'approved' | 'rejected' | 'all';

interface LeaveRequest {
  id: string; user_id: string; leave_type: string; start_date: string; end_date: string;
  reason: string | null; status: string; admin_response: string | null; created_at: string;
  staff_profiles: { full_name: string; position: string | null } | null;
}

export default function LeaveAdmin() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [show, setShow] = useState<Show>('pending');
  const [open, setOpen] = useState<LeaveRequest | null>(null);
  const [note, setNote] = useState('');

  const q = useQuery({
    // Shares the key prefix the staff screen invalidates, so both stay in step.
    queryKey: ['leave-requests', 'all'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('staff_leave_requests')
        .select('*, staff_profiles(full_name, position)')
        .order('created_at', { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as LeaveRequest[];
    },
    enabled: !!user,
  });
  useReportedError(q.error);

  const all = q.data ?? [];
  const waiting = all.filter((r) => r.status === 'pending').length;
  const rows = useMemo(() => (show === 'all' ? all : all.filter((r) => r.status === show)), [all, show]);
  const nameOf = (r: LeaveRequest) => r.staff_profiles?.full_name ?? 'A staff member';
  const daysOf = (r: LeaveRequest) => plural(leaveDays(r.start_date, r.end_date), 'day');

  const decide = useMutation({
    mutationFn: async ({ r, status }: { r: LeaveRequest; status: 'approved' | 'rejected' }) => {
      const { error } = await supabase
        .from('staff_leave_requests')
        .update({ status, admin_response: note.trim() || null, responded_by: user!.id, responded_at: new Date().toISOString() })
        .eq('id', r.id);
      if (error) throw error;
      // Telling the person is a courtesy: the decision stands even if this fails.
      await supabase.from('notifications').insert({
        user_id: r.user_id,
        title: `Leave request ${status}`,
        message: `Your ${statusLabel(r.leave_type).toLowerCase()} leave request has been ${status}.${note.trim() ? ` Response: ${note.trim()}` : ''}`,
        type: 'leave_request',
      });
    },
    onSuccess: (_d, { status }) => {
      qc.invalidateQueries({ queryKey: ['leave-requests'] });
      qc.invalidateQueries({ queryKey: ['inbox'] });
      setOpen(null);
      setNote('');
      toast({ title: status === 'approved' ? 'Leave approved' : 'Leave declined' });
    },
    onError: () => toast({ title: 'The decision could not be saved', description: 'Nothing was changed. Try again.', variant: 'destructive' }),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Leave"
        description="Every leave request, and the ones waiting for a decision."
        actions={<Button asChild variant="outline"><Link to="/staff-portal?tab=leave">My own leave</Link></Button>}
      />

      <FilterChips<Show> label="Show" value={show} onChange={setShow} options={[
        { value: 'pending', label: waiting ? `Waiting (${waiting})` : 'Waiting' },
        { value: 'approved', label: 'Approved' },
        { value: 'rejected', label: 'Declined' },
        { value: 'all', label: 'All' },
      ]} />

      {q.isPending ? <Skeleton className="h-72 w-full" />
        : q.error ? (
          <EmptyState icon={CalendarDays} tone="neutral" title="Leave requests could not be loaded"
            body="Something went wrong on our side and it has been reported. Try again."
            action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
        ) : rows.length === 0 ? (
          <EmptyState icon={CalendarDays} title={show === 'pending' ? 'No leave request is waiting' : 'Nothing here'}
            body={show === 'pending' ? 'New requests appear here, and in your Inbox, as soon as they are made.' : 'No request matches this filter.'} />
        ) : (
          <ul className="divide-y rounded-2xl border bg-card">
            {rows.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => { setNote(''); setOpen(r); }}
                  className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left hover:bg-accent/40 sm:px-5">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-semibold">{nameOf(r)}</span>
                    <span className="text-[13px] text-muted-foreground">
                      {statusLabel(r.leave_type)} leave · {formatRange(r.start_date, r.end_date)} · {daysOf(r)}
                    </span>
                  </span>
                  <StatusPill status={r.status} />
                </button>
              </li>
            ))}
          </ul>
        )}

      <SidePanel open={!!open} onOpenChange={(o) => { if (!o) setOpen(null); }}
        title={open ? `${nameOf(open)}: ${statusLabel(open.leave_type).toLowerCase()} leave` : ''}
        description={open ? `${formatRange(open.start_date, open.end_date)} · ${daysOf(open)}` : undefined}
        footer={open?.status === 'pending' ? (
          <div className="flex w-full gap-2">
            <Button variant="outline" className="flex-1" disabled={decide.isPending}
              onClick={() => decide.mutate({ r: open, status: 'rejected' })}>Decline</Button>
            <Button className="flex-1" disabled={decide.isPending}
              onClick={() => decide.mutate({ r: open, status: 'approved' })}>Approve</Button>
          </div>
        ) : undefined}>
        {open && (
          <div className="space-y-5">
            <FieldGrid fields={[
              { label: 'Status', value: <StatusPill status={open.status} /> },
              { label: 'Asked on', value: formatDate(open.created_at) },
              { label: 'Job', value: open.staff_profiles?.position ? statusLabel(open.staff_profiles.position) : '—' },
              { label: 'Days', value: daysOf(open) },
            ]} />
            <div>
              <p className="text-[13px] font-semibold text-muted-foreground">Reason</p>
              <p className="mt-1 text-sm [overflow-wrap:anywhere]">{open.reason || 'None given.'}</p>
            </div>
            {open.status === 'pending' ? (
              <div className="space-y-2">
                <Label htmlFor="leave-note">Note to {nameOf(open).split(' ')[0]} (optional)</Label>
                <Textarea id="leave-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Shown with the decision" />
              </div>
            ) : open.admin_response ? (
              <div>
                <p className="text-[13px] font-semibold text-muted-foreground">Response</p>
                <p className="mt-1 text-sm [overflow-wrap:anywhere]">{open.admin_response}</p>
              </div>
            ) : null}
          </div>
        )}
      </SidePanel>
    </div>
  );
}
