// Every message sent, scheduled or going out, and who got each one.

import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ExternalLink, Loader2, MessageCircle, MessageSquareText, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ResponsiveTable, type ResponsiveColumn } from '@/components/ui/responsive-table';
import { EmptyState, FieldGrid, FilterChips, Meter, SidePanel, StatusPill, type Tone } from '@/components/shell/ui';
import { useToast } from '@/hooks/use-toast';
import { plural } from '@/lib/utils';
import { formatDateTime } from '@/lib/dates';
import { formatNairaCompact } from '@/lib/currency';
import { displayPhone, whatsappLink, type Audience } from '@/lib/sms';
import { callSms, sendQueued, smsDb, useRefreshSms, type SmsAccess, type SmsCampaign, type SmsMessage } from '@/hooks/useSms';
import type { ComposerPreset } from './SmsComposer';

type Filter = 'all' | 'sent' | 'scheduled' | 'reminders';

/** One word for where a message has got to, never colour alone. */
function campaignState(c: SmsCampaign): { label: string; tone: Tone } {
  if (c.status === 'scheduled') return { label: 'Scheduled', tone: 'info' };
  if (c.status === 'cancelled') return { label: 'Cancelled', tone: 'neutral' };
  if (c.channel === 'whatsapp') return c.status === 'sending' ? { label: `${c.queued} to send`, tone: 'pending' } : { label: 'Done', tone: 'good' };
  if (c.status === 'sending') return { label: 'Sending', tone: 'pending' };
  if (c.total > 0 && c.failed === c.total) return { label: 'Failed', tone: 'bad' };
  if (c.failed > 0) return { label: `${c.failed} failed`, tone: 'pending' };
  return { label: 'Sent', tone: 'good' };
}

const MESSAGE_STATE: Record<SmsMessage['status'], { label: string; tone: Tone }> = {
  queued: { label: 'Waiting', tone: 'neutral' },
  sending: { label: 'Sending', tone: 'pending' },
  sent: { label: 'Sent', tone: 'info' },
  delivered: { label: 'Delivered', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  skipped: { label: 'Not sent', tone: 'neutral' },
};

const when = (c: SmsCampaign) => (c.status === 'scheduled' && c.scheduled_at ? c.scheduled_at : c.started_at ?? c.created_at);

export function SmsHistory({ campaigns, loading, access, openId, onOpen, onCompose }: {
  campaigns: SmsCampaign[];
  loading: boolean;
  access: SmsAccess;
  /** The message whose detail panel is open. */
  openId: string | null;
  onOpen: (id: string | null) => void;
  onCompose: (preset?: ComposerPreset) => void;
}) {
  const [filter, setFilter] = React.useState<Filter>('all');
  const rows = campaigns.filter((c) =>
    filter === 'all' ? true
      : filter === 'scheduled' ? c.status === 'scheduled'
      : filter === 'reminders' ? c.kind === 'reminder'
      : c.kind === 'campaign' && c.status !== 'scheduled');
  const count = (f: Filter) => campaigns.filter((c) =>
    f === 'scheduled' ? c.status === 'scheduled' : f === 'reminders' ? c.kind === 'reminder' : c.kind === 'campaign' && c.status !== 'scheduled').length;
  const open = campaigns.find((c) => c.id === openId) ?? null;

  const columns: ResponsiveColumn<SmsCampaign>[] = [
    {
      key: 'title', header: 'Message', primary: true,
      cell: (c) => (
        <div className="min-w-0 max-w-md">
          <div className="flex items-center gap-2">
            <span className="truncate font-semibold">{c.title}</span>
            {c.channel === 'whatsapp' && <span className="shrink-0 rounded-md bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300">WhatsApp</span>}
          </div>
          <div className="truncate text-xs text-muted-foreground">{c.body}</div>
        </div>
      ),
    },
    { key: 'when', header: 'When', className: 'whitespace-nowrap text-muted-foreground', cell: (c) => formatDateTime(when(c)) },
    { key: 'people', header: 'People', align: 'right', className: 'tabular-nums', cell: (c) => c.total },
    {
      key: 'delivered', header: 'Delivered', align: 'right', className: 'tabular-nums text-muted-foreground', hideOnMobile: true,
      cell: (c) => (c.channel === 'sms' && c.sent > 0 ? `${c.delivered} of ${c.sent}` : '—'),
    },
    { key: 'state', header: 'Status', cell: (c) => { const st = campaignState(c); return <StatusPill label={st.label} tone={st.tone} />; } },
  ];

  if (loading) return <Skeleton className="h-64 w-full" />;

  return (
    <div className="space-y-4">
      {campaigns.length > 0 && (
        <FilterChips<Filter> label="Which messages" value={filter} onChange={setFilter} options={[
          { value: 'all', label: 'All', count: campaigns.length },
          { value: 'sent', label: 'Sent by hand', count: count('sent') },
          { value: 'scheduled', label: 'Scheduled', count: count('scheduled') },
          { value: 'reminders', label: 'Reminders', count: count('reminders') },
        ]} />
      )}

      <ResponsiveTable
        columns={columns} data={rows} rowKey={(c) => c.id} onRowClick={(c) => onOpen(c.id)}
        className="rounded-2xl border bg-card max-md:border-0 max-md:bg-transparent"
        mobileTitle={(c) => c.title}
        mobileSubtitle={(c) => <>{c.channel === 'whatsapp' && 'WhatsApp · '}{formatDateTime(when(c))}</>}
        mobileCompact={(c) => { const st = campaignState(c); return <StatusPill label={st.label} tone={st.tone} />; }}
        emptyState={campaigns.length === 0 ? (
          <EmptyState icon={MessageSquareText} tone="neutral" title="No messages yet"
            body="Write a message, choose who gets it, and it will be listed here with who received it."
            action={access.send ? <Button onClick={() => onCompose()}>Write the first one</Button> : undefined} />
        ) : (
          <EmptyState icon={MessageSquareText} tone="neutral" title="Nothing under this filter" body="Choose All to see every message." />
        )}
      />

      <CampaignPanel campaign={open} access={access} onClose={() => onOpen(null)} onCompose={onCompose} />
    </div>
  );
}

function CampaignPanel({ campaign: c, access, onClose, onCompose }: {
  campaign: SmsCampaign | null; access: SmsAccess; onClose: () => void; onCompose: (preset?: ComposerPreset) => void;
}) {
  const { toast } = useToast();
  const refresh = useRefreshSms();
  const [only, setOnly] = React.useState<'all' | 'failed'>('all');
  const [cancelOpen, setCancelOpen] = React.useState(false);
  React.useEffect(() => { setOnly('all'); }, [c?.id]);

  const messages = useQuery<SmsMessage[]>({
    queryKey: ['sms', 'messages', c?.id, c?.sent, c?.failed, c?.delivered, c?.queued],
    enabled: !!c,
    queryFn: async () => {
      const { data, error } = await smsDb.from('sms_messages')
        .select('id, phone, name, body, segments, status, error, sent_at, delivered_at')
        .eq('campaign_id', c!.id).order('status').order('name').limit(1000);
      if (error) throw error;
      return data ?? [];
    },
  });

  const retry = useMutation({
    mutationFn: async () => {
      const { data, error } = await smsDb.rpc('sms_retry_failed', { p_id: c!.id });
      if (error) throw error;
      if (!data) throw new Error('There is nothing to try again.');
      refresh();
      return sendQueued(c!.id);
    },
    onSuccess: (r) => {
      toast(r.stopped ? { title: 'Stopped again', description: r.stopped, variant: 'destructive' as const }
        : { title: `${r.sent} sent`, description: r.failed ? `${r.failed} failed again.` : undefined });
      refresh();
    },
    onError: (e: Error) => { toast({ title: 'Could not try again', description: e.message, variant: 'destructive' }); refresh(); },
  });

  // For when no delivery report has come in: ask Termii about each text still showing as sent.
  const check = useMutation({
    mutationFn: () => callSms<{ asked: number; checked: number; updated: number }>({ action: 'status', campaign_id: c!.id }),
    onSuccess: (r) => {
      toast(r.updated > 0 ? { title: `${plural(r.updated, 'text')} updated`, description: 'Termii has reported what became of them.' }
        : { title: 'No news yet', description: r.checked > 0 ? 'The networks have not reported on these yet. Try again in a few minutes.' : 'Termii could not be asked just now.' });
      refresh();
    },
    onError: (e: Error) => toast({ title: 'Could not check', description: e.message, variant: 'destructive' }),
  });

  // WhatsApp, by hand: opening someone's chat counts them as sent; Undo puts them back.
  const mark = useMutation({
    mutationFn: async ({ id, sent }: { id: string; sent: boolean }) => {
      const { error } = await smsDb.rpc('sms_mark_whatsapp', { p_message: id, p_sent: sent });
      if (error) throw error;
    },
    onSuccess: refresh,
    onError: (e: Error) => toast({ title: 'Could not save', description: e.message, variant: 'destructive' }),
  });

  const cancel = useMutation({
    mutationFn: async () => {
      const { data, error } = await smsDb.rpc('sms_cancel_campaign', { p_id: c!.id });
      if (error) throw error;
      return data as number;
    },
    onSuccess: (n) => { toast({ title: 'Stopped', description: `${plural(n, 'message')} will not be sent.` }); refresh(); },
    onError: (e: Error) => toast({ title: 'Could not cancel', description: e.message, variant: 'destructive' }),
  });

  if (!c) return <SidePanel open={false} onOpenChange={onClose} title="Message">{null}</SidePanel>;

  const st = campaignState(c);
  const list = (messages.data ?? []).filter((m) => only === 'all' || m.status === 'failed');
  const isAudience = Array.isArray((c.audience as Audience)?.sources);
  const wa = c.channel === 'whatsapp';
  const unreported = !wa && c.status === 'sent' ? c.sent - c.delivered : 0;
  const nextUp = wa && c.status === 'sending' ? (messages.data ?? []).find((m) => m.status === 'queued') : undefined;
  const openChat = (m: SmsMessage) => {
    // The link itself opens WhatsApp; this records that it was opened.
    if (m.status === 'queued') mark.mutate({ id: m.id, sent: true });
  };

  return (
    <>
      <SidePanel open onOpenChange={(o) => { if (!o) onClose(); }} title={c.title} description="Who this message went to"
        footer={access.send ? (
          <>
            {(c.status === 'scheduled' || c.status === 'sending') && (
              <Button variant="outline" onClick={() => setCancelOpen(true)} disabled={cancel.isPending}>
                {c.status === 'scheduled' ? 'Cancel it' : wa ? 'Skip the rest' : 'Stop sending'}
              </Button>
            )}
            {unreported > 0 && (
              <Button variant="outline" onClick={() => check.mutate()} disabled={check.isPending}>
                {check.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="mr-2 h-4 w-4" aria-hidden />}
                Check delivery
              </Button>
            )}
            {!wa && c.failed > 0 && c.status === 'sent' && (
              <Button variant="outline" onClick={() => retry.mutate()} disabled={retry.isPending}>
                {retry.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <RotateCcw className="mr-2 h-4 w-4" aria-hidden />}
                Try the {c.failed} failed again
              </Button>
            )}
            {c.kind === 'campaign' && (
              <Button variant={nextUp ? 'outline' : 'default'} onClick={() => { onClose(); onCompose({ title: c.title, body: c.body, audience: isAudience ? (c.audience as Audience) : null, channel: c.channel }); }}>
                Send again
              </Button>
            )}
          </>
        ) : undefined}
      >
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill label={st.label} tone={st.tone} />
            <span className="text-sm text-muted-foreground">
              {c.status === 'scheduled' ? `Goes out ${formatDateTime(c.scheduled_at)}` : formatDateTime(when(c))}
              {c.kind === 'reminder' && ' · automatic reminder'}{wa && ' · WhatsApp, by hand'}
            </span>
          </div>

          <p className="whitespace-pre-wrap rounded-xl bg-muted/60 px-4 py-3 text-sm leading-relaxed">{c.body}</p>

          {wa ? (
            <div className="space-y-3 rounded-xl border p-4">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="font-bold">{c.sent} of {c.total} sent</span>
                <span className="text-muted-foreground">{c.queued > 0 ? `${c.queued} to go` : c.skipped > 0 ? `${c.skipped} skipped` : 'All done'}</span>
              </div>
              <Meter value={c.total ? (c.sent / c.total) * 100 : 0} />
              {nextUp ? (
                <>
                  <Button asChild className="w-full">
                    <a href={whatsappLink(nextUp.phone, nextUp.body)} target="_blank" rel="noopener noreferrer" onClick={() => openChat(nextUp)}>
                      <MessageCircle className="mr-2 h-4 w-4" aria-hidden />
                      <span className="truncate">Open WhatsApp for {nextUp.name || displayPhone(nextUp.phone)}</span>
                    </a>
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    Their chat opens with the message typed in. Press Send in WhatsApp, come back, and the next person is ready. Someone who is not on WhatsApp: WhatsApp will say so; use Undo and text them instead.
                  </p>
                </>
              ) : c.status === 'sending' && <p className="text-xs text-muted-foreground">Loading the list.</p>}
            </div>
          ) : (
            <FieldGrid fields={[
              { label: 'People', value: c.total },
              { label: 'Delivered', value: c.sent > 0 ? `${c.delivered} of ${c.sent}` : '—' },
              { label: 'Failed', value: c.failed },
              { label: c.cost > 0 ? 'Cost' : 'Pages', value: c.cost > 0 ? formatNairaCompact(Number(c.cost)) : c.pages },
            ]} />
          )}
          {unreported > 0 && c.delivered === 0 && (
            <p className="text-xs text-muted-foreground">
              No delivery reports yet. They usually arrive within a few minutes. Check delivery asks Termii directly.
            </p>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-bold">Who</h3>
              {!wa && c.failed > 0 && (
                <FilterChips<'all' | 'failed'> label="Which people" value={only} onChange={setOnly}
                  options={[{ value: 'all', label: 'All' }, { value: 'failed', label: 'Failed', count: c.failed }]} />
              )}
            </div>
            {messages.isLoading ? <Skeleton className="h-32 w-full" /> : (
              <ul className="divide-y rounded-xl border">
                {list.map((m) => (
                  <li key={m.id} className="px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold">{m.name || displayPhone(m.phone)}</div>
                        {m.name && <div className="text-xs tabular-nums text-muted-foreground">{displayPhone(m.phone)}</div>}
                      </div>
                      {wa && c.status === 'sending' && m.status === 'queued' ? (
                        <Button asChild size="sm" variant="outline" className="shrink-0">
                          <a href={whatsappLink(m.phone, m.body)} target="_blank" rel="noopener noreferrer" onClick={() => openChat(m)}
                            aria-label={`Open WhatsApp for ${m.name || displayPhone(m.phone)}`}>
                            Open<ExternalLink className="ml-1.5 h-3.5 w-3.5" aria-hidden />
                          </a>
                        </Button>
                      ) : wa && m.status === 'sent' ? (
                        <span className="flex shrink-0 items-center gap-1">
                          <StatusPill label="Sent" tone="good" />
                          {c.status !== 'cancelled' && (
                            <Button size="sm" variant="ghost" className="h-8 px-2 text-xs text-muted-foreground" disabled={mark.isPending}
                              onClick={() => mark.mutate({ id: m.id, sent: false })}>Undo</Button>
                          )}
                        </span>
                      ) : (
                        <StatusPill label={wa && m.status === 'queued' ? 'To send' : MESSAGE_STATE[m.status].label} tone={MESSAGE_STATE[m.status].tone} />
                      )}
                    </div>
                    {m.error && m.status !== 'delivered' && <p className="mt-1 text-xs text-destructive">{m.error}</p>}
                  </li>
                ))}
                {list.length === 0 && <li className="px-3.5 py-6 text-center text-sm text-muted-foreground">Nobody to show.</li>}
              </ul>
            )}
            {(messages.data?.length ?? 0) >= 1000 && <p className="text-xs text-muted-foreground">Showing the first 1,000.</p>}
          </div>
        </div>
      </SidePanel>

      <ConfirmDialog open={cancelOpen} onOpenChange={setCancelOpen}
        title={c.status === 'scheduled' ? 'Cancel this message?' : wa ? 'Skip the rest?' : 'Stop sending?'}
        description={c.status === 'scheduled' ? 'Nobody will get it.' : wa ? 'The people not yet sent to are skipped, and this message is closed.' : 'The texts still waiting will not be sent. Those already gone cannot be called back.'}
        confirmLabel={c.status === 'scheduled' ? 'Cancel it' : wa ? 'Skip the rest' : 'Stop'} cancelLabel="Keep it"
        onConfirm={() => cancel.mutate()} />
    </>
  );
}
