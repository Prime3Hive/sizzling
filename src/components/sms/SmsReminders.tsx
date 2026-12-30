// Texts that send themselves: a rule says when (three days before an invoice
// is due, the day before an event) and what. Each rule texts an invoice once.

import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, BellRing, Loader2, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/shell/ui';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { cn, plural } from '@/lib/utils';
import { describeRule } from '@/lib/sms';
import { smsDb, useRefreshSms, type SmsAccess, type SmsRule, type SmsSettings } from '@/hooks/useSms';
import { MessageEditor } from './MessageEditor';

type Draft = { id?: string; trigger: SmsRule['trigger']; days: number; body: string };

const TRIGGERS: { value: SmsRule['trigger']; label: string }[] = [
  { value: 'before_due', label: 'Before payment is due' },
  { value: 'after_due', label: 'After payment was due' },
  { value: 'before_event', label: 'Before the event' },
];
const hourLabel = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? 'am' : 'pm'}`;

export function SmsReminders({ rules, loading, settings, connected, access }: {
  rules: SmsRule[]; loading: boolean; settings?: SmsSettings; connected: boolean; access: SmsAccess;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshSms();
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [removing, setRemoving] = React.useState<SmsRule | null>(null);
  const on = !!settings?.reminders_enabled;
  const canEdit = access.configure;

  const due = useQuery<Record<string, number>>({
    queryKey: ['sms', 'rules-due', rules.map((r) => `${r.id}:${r.trigger}:${r.days}`).join(',')],
    enabled: rules.length > 0,
    queryFn: async () => {
      const { data, error } = await smsDb.rpc('sms_reminders_due_today');
      if (error) throw error;
      return Object.fromEntries((data ?? []).map((d: { rule_id: string; due: number }) => [d.rule_id, d.due]));
    },
  });

  const setSetting = useMutation({
    mutationFn: async (patch: Partial<SmsSettings>) => {
      const { error } = await smsDb.from('sms_settings').update({ ...patch, updated_at: new Date().toISOString(), updated_by: user?.id ?? null }).eq('id', 1);
      if (error) throw error;
    },
    onSuccess: refresh,
    onError: (e: Error) => toast({ title: 'Could not save', description: e.message, variant: 'destructive' }),
  });

  const toggle = useMutation({
    mutationFn: async (r: SmsRule) => {
      const { error } = await smsDb.from('sms_reminder_rules').update({ is_active: !r.is_active, updated_at: new Date().toISOString() }).eq('id', r.id);
      if (error) throw error;
    },
    onSuccess: refresh,
    onError: (e: Error) => toast({ title: 'Could not save', description: e.message, variant: 'destructive' }),
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!draft) return;
      if (!draft.body.trim()) throw new Error('Write the message.');
      if (draft.trigger === 'after_due' && draft.days < 1) throw new Error('"After" needs at least 1 day.');
      const row = {
        // Named for when it goes, so the list of messages says which reminder it was.
        name: describeRule(draft.trigger, draft.days), trigger: draft.trigger, days: draft.days, body: draft.body.trim(),
      };
      const res = draft.id
        ? await smsDb.from('sms_reminder_rules').update({ ...row, updated_at: new Date().toISOString() }).eq('id', draft.id)
        : await smsDb.from('sms_reminder_rules').insert({ ...row, is_active: true, created_by: user?.id ?? null });
      if (res.error) throw res.error;
    },
    onSuccess: () => { toast({ title: 'Reminder saved' }); setDraft(null); refresh(); },
    onError: (e: Error) => toast({ title: 'Could not save', description: e.message, variant: 'destructive' }),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => { const { error } = await smsDb.from('sms_reminder_rules').delete().eq('id', id); if (error) throw error; },
    onSuccess: () => { toast({ title: 'Reminder deleted' }); refresh(); },
    onError: (e: Error) => toast({ title: 'Could not delete', description: e.message, variant: 'destructive' }),
  });

  if (loading) return <Skeleton className="h-64 w-full" />;
  const active = rules.filter((r) => r.is_active).length;

  return (
    <div className="space-y-6">
      {/* The one switch everything below depends on. */}
      <div className={cn('rounded-2xl border p-4 sm:p-5', on ? 'bg-card' : 'bg-muted/40')}>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <Label htmlFor="reminders-on" className="font-display text-lg font-bold">Send reminders automatically</Label>
            <p className="mt-1 max-w-xl text-sm text-muted-foreground">
              {on
                ? `On. Each day from ${hourLabel(settings!.reminder_hour)}, the ${active === 1 ? 'reminder' : `${active} reminders`} switched on below ${active === 1 ? 'texts' : 'text'} the invoices they apply to. No invoice gets the same reminder twice.`
                : 'Off. Nothing below is sent until this is switched on. Set the reminders up first, then switch on.'}
            </p>
          </div>
          <Switch id="reminders-on" checked={on} disabled={!canEdit || setSetting.isPending}
            onCheckedChange={(v) => setSetting.mutate({ reminders_enabled: v })} />
        </div>
        {on && canEdit && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-4 text-sm">
            <span className="text-muted-foreground">Start sending at</span>
            <Select value={String(settings!.reminder_hour)} onValueChange={(v) => setSetting.mutate({ reminder_hour: Number(v) })}>
              <SelectTrigger className="h-9 w-24" aria-label="Hour reminders start"><SelectValue /></SelectTrigger>
              <SelectContent>{Array.from({ length: 12 }, (_, i) => i + 8).map((h) => <SelectItem key={h} value={String(h)}>{hourLabel(h)}</SelectItem>)}</SelectContent>
            </Select>
            <span className="text-muted-foreground">Lagos time</span>
          </div>
        )}
        {on && !connected && (
          <p className="mt-4 flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            SMS is not connected to Termii yet, so reminders are not going out.
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold">Reminders</h2>
          <p className="text-sm text-muted-foreground">Payment reminders go only to invoices with something still owing.</p>
        </div>
        {canEdit && (
          <Button variant="outline" onClick={() => setDraft({ trigger: 'before_due', days: 3, body: '' })}>
            <Plus className="mr-2 h-4 w-4" aria-hidden />New reminder
          </Button>
        )}
      </div>

      {rules.length === 0 ? (
        <EmptyState icon={BellRing} tone="neutral" title="No reminders set up" body="Add one to text customers before a payment is due, after it is late, or before their event." />
      ) : (
        <ul className="space-y-3">
          {rules.map((r) => (
            <li key={r.id} className={cn('rounded-2xl border bg-card p-4 sm:p-5', !r.is_active && 'opacity-70')}>
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <h3 className="font-bold">{describeRule(r.trigger, r.days)}</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {r.is_active
                      ? (due.data ? `${plural(due.data[r.id] ?? 0, 'invoice')} today` : 'Switched on')
                      : 'Switched off'}
                    {r.is_active && !on && ' · waiting for the main switch'}
                  </p>
                </div>
                <Switch checked={r.is_active} disabled={!canEdit || toggle.isPending} aria-label={`${describeRule(r.trigger, r.days)}: on or off`}
                  onCheckedChange={() => toggle.mutate(r)} />
              </div>
              <p className="mt-3 whitespace-pre-wrap rounded-xl bg-muted/60 px-3.5 py-2.5 text-sm">{r.body}</p>
              {canEdit && (
                <div className="mt-3 flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setDraft({ id: r.id, trigger: r.trigger, days: r.days, body: r.body })}>Edit</Button>
                  <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setRemoving(r)}>Delete</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={!!draft} onOpenChange={(o) => { if (!o) setDraft(null); }}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{draft?.id ? 'Edit reminder' : 'New reminder'}</DialogTitle>
            <DialogDescription>Sent once for each invoice it applies to.</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-[7rem_1fr]">
                <div className="space-y-1">
                  <Label htmlFor="rule-days">Days</Label>
                  <Input id="rule-days" inputMode="numeric" value={String(draft.days)}
                    onChange={(e) => setDraft({ ...draft, days: Math.min(365, Number(e.target.value.replace(/\D/g, '')) || 0) })} />
                </div>
                <div className="space-y-1">
                  <Label>When</Label>
                  <Select value={draft.trigger} onValueChange={(v) => setDraft({ ...draft, trigger: v as SmsRule['trigger'] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{TRIGGERS.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <p className="-mt-1 text-sm font-semibold">{describeRule(draft.trigger, draft.days) || 'Choose when'}
                {draft.trigger !== 'after_due' && <span className="font-normal text-muted-foreground"> · 0 days means on the day itself</span>}
              </p>
              <div className="space-y-1">
                <Label htmlFor="rule-body">Message</Label>
                <MessageEditor id="rule-body" value={draft.body} onChange={(body) => setDraft({ ...draft, body })}
                  placeholder="Dear {name}, a reminder that {balance} on invoice {invoice_number} is due on {due_date}." />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)}>Cancel</Button>
            <Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog open={!!removing} onOpenChange={(o) => { if (!o) setRemoving(null); }}
        title="Delete this reminder?" description="It stops sending. Reminders it has already sent stay in the list of messages." confirmLabel="Delete"
        onConfirm={() => { if (removing) remove.mutate(removing.id); setRemoving(null); }} />
    </div>
  );
}
