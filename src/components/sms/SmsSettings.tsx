// The name texts arrive from, the route they take, and whether the portal is
// connected to Termii. The API key itself is never shown or entered here: it
// lives with the Edge Function.

import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { StatusPill } from '@/components/shell/ui';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { formatNairaCompact } from '@/lib/currency';
import { callSms, smsDb, useRefreshSms, type SmsBalance, type SmsSettings as Settings } from '@/hooks/useSms';

const ROUTES: { value: Settings['channel']; title: string; body: string }[] = [
  { value: 'generic', title: 'Promotional', body: 'For offers and news. Does not reach numbers with Do-Not-Disturb on, and MTN holds it between 8pm and 8am.' },
  { value: 'dnd', title: 'Transactional', body: 'For reminders and notices. Reaches every number at any hour. Termii has to switch this route on for your account first.' },
];

interface Senders { connected: boolean; senders: { sender_id: string; status: string }[]; fallback: string | null }

export function SmsSettingsDialog({ open, onOpenChange, settings, balance }: {
  open: boolean; onOpenChange: (open: boolean) => void; settings?: Settings; balance?: SmsBalance;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshSms();
  const [sender, setSender] = React.useState('');
  const [channel, setChannel] = React.useState<Settings['channel']>('generic');

  React.useEffect(() => {
    if (open) { setSender(settings?.sender_id ?? ''); setChannel(settings?.channel ?? 'generic'); }
  }, [open, settings]);

  const senders = useQuery<Senders>({
    queryKey: ['sms', 'senders'], enabled: open && balance?.connected === true, retry: false, staleTime: 5 * 60_000,
    queryFn: () => callSms<Senders>({ action: 'senders' }),
  });
  const approved = (senders.data?.senders ?? []).filter((s) => s.status.toLowerCase() === 'active');
  const waiting = (senders.data?.senders ?? []).filter((s) => s.status.toLowerCase() !== 'active');
  const typed = sender.trim();
  const senderOk = typed === '' || /^[A-Za-z0-9 ._-]{3,11}$/.test(typed);
  const notApproved = !!typed && !!senders.data?.connected && !approved.some((s) => s.sender_id.toLowerCase() === typed.toLowerCase());

  const save = useMutation({
    mutationFn: async () => {
      if (!senderOk) throw new Error('A sender name is 3 to 11 letters or numbers.');
      const { error } = await smsDb.from('sms_settings')
        .update({ sender_id: typed || null, channel, updated_at: new Date().toISOString(), updated_by: user?.id ?? null }).eq('id', 1);
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: 'Settings saved' }); refresh(); onOpenChange(false); },
    onError: (e: Error) => toast({ title: 'Could not save', description: e.message, variant: 'destructive' }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>SMS settings</DialogTitle>
          <DialogDescription>Who texts appear to come from, and how they are sent.</DialogDescription>
        </DialogHeader>

        <div className="space-y-6">
          {/* Connection */}
          <div className={cn('flex gap-3 rounded-xl border p-3.5', balance?.connected ? 'bg-card' : 'border-dashed')}>
            {balance?.connected
              ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" aria-hidden />
              : <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden />}
            <div className="min-w-0 text-sm">
              {balance?.connected ? (
                <>
                  <p className="font-semibold">Connected to Termii</p>
                  <p className="text-muted-foreground">Balance {formatNairaCompact(balance.balance ?? 0)}. Top up from your Termii dashboard.</p>
                </>
              ) : (
                <>
                  <p className="font-semibold">Not connected to Termii</p>
                  <p className="text-muted-foreground">
                    {balance?.error ?? 'The Termii API key and base URL have not been added to the portal yet.'} Whoever deploys the portal adds them as server settings.
                  </p>
                </>
              )}
            </div>
          </div>

          {/* Sender name */}
          <div className="space-y-2">
            <Label htmlFor="sms-sender">Sender name</Label>
            <Input id="sms-sender" value={sender} maxLength={11} onChange={(e) => setSender(e.target.value)}
              placeholder={senders.data?.fallback ?? 'Sizzling'} aria-invalid={!senderOk} />
            <p className={cn('text-xs', senderOk ? 'text-muted-foreground' : 'text-destructive')}>
              3 to 11 letters or numbers. Termii must approve a name before texts can use it.
            </p>
            {approved.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted-foreground">Approved on your account:</span>
                {approved.map((s) => (
                  <button key={s.sender_id} type="button" onClick={() => setSender(s.sender_id)} aria-pressed={typed === s.sender_id}
                    className={cn('inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-semibold transition-colors',
                      typed === s.sender_id ? 'border-foreground bg-foreground text-background' : 'bg-card hover:border-foreground/40')}>
                    {s.sender_id}
                  </button>
                ))}
              </div>
            )}
            {waiting.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                Not yet approved:
                {waiting.map((s) => <StatusPill key={s.sender_id} label={`${s.sender_id} · ${s.status}`} tone="pending" className="normal-case" />)}
              </div>
            )}
            {notApproved && senderOk && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
                "{typed}" is not an approved sender name on your Termii account, so texts from it will be refused. Request it in the Termii dashboard first.
              </p>
            )}
            {senders.isLoading && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" aria-hidden />Checking your Termii sender names</p>}
          </div>

          {/* Route */}
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">Route</legend>
            {ROUTES.map((r) => (
              <label key={r.value} className={cn('flex cursor-pointer gap-3 rounded-xl border p-3.5 transition-colors', channel === r.value ? 'border-foreground/50 bg-card' : 'hover:border-foreground/20')}>
                <input type="radio" name="sms-route" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={channel === r.value} onChange={() => setChannel(r.value)} />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">{r.title}</span>
                  <span className="block text-xs text-muted-foreground">{r.body}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={save.isPending || !senderOk} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
