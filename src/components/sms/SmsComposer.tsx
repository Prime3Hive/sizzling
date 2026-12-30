// Write a message and choose who gets it, by SMS (sent for you through Termii)
// or by WhatsApp (the portal types it into each chat; a person presses Send). Opened from the SMS page's "New
// message", from a template's "Use", from a list's "Text this list" and from
// "Send again" on an old message: `preset` carries whatever is already known.

import * as React from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, ClipboardList, Loader2, MessageCircle, MessageSquareText, ReceiptText, Send, Users, Keyboard } from 'lucide-react';
import { FormSheet } from '@/components/ui/form-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Meter } from '@/components/shell/ui';
import { useToast } from '@/hooks/use-toast';
import { cn, plural } from '@/lib/utils';
import { addDays, formatDateTime, periodRange, todayLagos } from '@/lib/dates';
import { formatNairaCompact } from '@/lib/currency';
import {
  invoiceFieldsIn, isQuietHour, parsePasted, renderSample,
  type Audience, type AudienceSource, type Owing,
} from '@/lib/sms';
import {
  audienceSummary, sendQueued, smsDb,
  type DispatchResult, type SmsBalance, type SmsChannel, type SmsList, type SmsSettings, type SmsTemplate,
} from '@/hooks/useSms';
import { MessageEditor, PhonePreview } from './MessageEditor';

export interface ComposerPreset {
  title?: string;
  body?: string;
  audience?: Audience | null;
  channel?: SmsChannel;
}

type Period = 'all' | 'year' | '90';

function useDebounced<T>(value: T, ms = 400): T {
  const [v, setV] = React.useState(value);
  React.useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** One way of choosing people: a tick box that opens its own options. */
function Source({ icon: Icon, title, hint, checked, onChange, children }: {
  icon: React.ElementType; title: string; hint: string; checked: boolean;
  onChange: (on: boolean) => void; children?: React.ReactNode;
}) {
  const id = React.useId();
  return (
    <div className={cn('rounded-xl border transition-colors', checked ? 'border-foreground/40 bg-card' : 'bg-card/50')}>
      <label htmlFor={id} className="flex min-h-14 cursor-pointer items-center gap-3 px-3.5 py-2.5">
        <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{title}</span>
          <span className="block text-xs text-muted-foreground">{hint}</span>
        </span>
      </label>
      {checked && children && <div className="border-t px-3.5 py-3">{children}</div>}
    </div>
  );
}

export function SmsComposer({ open, onOpenChange, preset, templates, lists, settings, balance, onSent }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preset?: ComposerPreset | null;
  templates: SmsTemplate[];
  lists: SmsList[];
  settings?: SmsSettings;
  balance?: SmsBalance;
  /** Called with the new message once it is queued or sent. */
  onSent: (campaignId: string) => void;
}) {
  const { toast } = useToast();

  const [channel, setChannel] = React.useState<SmsChannel>('sms');
  const wa = channel === 'whatsapp';
  const [title, setTitle] = React.useState('');
  const [body, setBody] = React.useState('');
  const [customers, setCustomers] = React.useState(false);
  const [customerIds, setCustomerIds] = React.useState<string[] | undefined>();
  const [invoiced, setInvoiced] = React.useState(false);
  const [owing, setOwing] = React.useState<Owing>('any');
  const [period, setPeriod] = React.useState<Period>('all');
  const [useLists, setUseLists] = React.useState(false);
  const [listIds, setListIds] = React.useState<string[]>([]);
  const [typed, setTyped] = React.useState(false);
  const [pasted, setPasted] = React.useState('');
  const [when, setWhen] = React.useState<'now' | 'later'>('now');
  const [at, setAt] = React.useState('');
  const [confirm, setConfirm] = React.useState(false);
  const [busy, setBusy] = React.useState<null | 'queueing' | 'sending'>(null);
  const [progress, setProgress] = React.useState<DispatchResult | null>(null);

  // Start from the preset each time the sheet opens.
  React.useEffect(() => {
    if (!open) return;
    const src = (preset?.audience?.sources ?? []) as AudienceSource[];
    const c = src.find((s) => s.kind === 'customers') as Extract<AudienceSource, { kind: 'customers' }> | undefined;
    const i = src.find((s) => s.kind === 'invoiced') as Extract<AudienceSource, { kind: 'invoiced' }> | undefined;
    const l = src.find((s) => s.kind === 'lists') as Extract<AudienceSource, { kind: 'lists' }> | undefined;
    const n = src.find((s) => s.kind === 'numbers') as Extract<AudienceSource, { kind: 'numbers' }> | undefined;
    setChannel(preset?.channel ?? 'sms');
    setTitle(preset?.title ?? ''); setBody(preset?.body ?? '');
    setCustomers(!!c); setCustomerIds(c?.ids);
    setInvoiced(!!i); setOwing(i?.owing ?? 'any'); setPeriod('all');
    setUseLists(!!l); setListIds(l?.ids ?? []);
    setTyped(!!n); setPasted((n?.entries ?? []).map((e) => (e.name ? `${e.name}, ${e.phone}` : e.phone)).join('\n'));
    setWhen('now'); setAt(''); setConfirm(false); setBusy(null); setProgress(null);
  }, [open, preset]);

  const typedNumbers = React.useMemo(() => parsePasted(pasted), [pasted]);
  const liveLists = listIds.filter((id) => lists.some((l) => l.id === id));

  const audience = React.useMemo<Audience>(() => {
    const sources: AudienceSource[] = [];
    if (invoiced) {
      const from = period === 'year' ? periodRange('current-year').start : period === '90' ? addDays(todayLagos(), -90) : undefined;
      sources.push({ kind: 'invoiced', owing, ...(from ? { from } : {}) });
    }
    if (customers) sources.push(customerIds?.length ? { kind: 'customers', ids: customerIds } : { kind: 'customers' });
    if (useLists && liveLists.length) sources.push({ kind: 'lists', ids: liveLists });
    if (typed && typedNumbers.contacts.length) sources.push({ kind: 'numbers', entries: typedNumbers.contacts });
    return { sources };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customers, customerIds, invoiced, owing, period, useLists, liveLists.join(','), typed, typedNumbers]);

  const asked = useDebounced(React.useMemo(() => ({ audience, body }), [audience, body]));
  const summary = useQuery({
    queryKey: ['sms', 'summary', JSON.stringify(asked)],
    enabled: open && asked.audience.sources.length > 0,
    placeholderData: keepPreviousData,
    queryFn: () => audienceSummary(asked.audience, asked.body),
  });
  const chosen = audience.sources.length > 0;
  const s = chosen ? summary.data : undefined;
  const people = s?.recipients ?? 0;
  const counting = chosen && (summary.isFetching || asked.audience !== audience);

  const sender = settings?.sender_id ?? '';
  const connected = balance?.connected === true;
  const needsInvoice = invoiceFieldsIn(body);
  const laterAt = when === 'later' && at ? new Date(at) : null;
  const laterOk = !!laterAt && !isNaN(laterAt.getTime()) && laterAt.getTime() > Date.now() + 60_000;
  const quiet = !wa && settings?.channel !== 'dnd' && isQuietHour(when === 'later' && laterOk ? laterAt! : new Date());
  const leftOut = (s?.no_phone ?? 0) + (s?.invalid ?? 0) + (s?.opted_out ?? 0);

  const blocker =
    !body.trim() ? 'Write the message.'
    : !chosen ? 'Choose who gets it.'
    : counting ? null
    : people === 0 ? 'Nobody chosen has a number a text can go to.'
    : wa ? null
    : when === 'later' && !laterOk ? 'Choose a time that is still to come.'
    : !connected ? 'SMS is not connected to Termii yet.'
    : null;
  const ready = !blocker && !counting && people > 0;

  const send = async () => {
    setConfirm(false);
    setBusy('queueing');
    try {
      const { data: id, error } = await smsDb.rpc('sms_create_campaign', {
        p_title: title.trim() || null, p_body: body, p_audience: audience,
        p_scheduled_at: !wa && when === 'later' && laterAt ? laterAt.toISOString() : null,
        p_channel: channel,
      });
      if (error) throw error;

      if (wa) {
        // Nothing has gone anywhere yet: the list that opens next is where each one is sent.
        toast({ title: `Ready for ${plural(people, 'person', 'people')}`, description: 'Open each chat from the list and press Send in WhatsApp.' });
        onSent(id); onOpenChange(false);
        return;
      }

      if (when === 'later') {
        toast({ title: 'Scheduled', description: `${plural(people, 'person', 'people')} will get it on ${formatDateTime(laterAt!)}.` });
        onSent(id); onOpenChange(false);
        return;
      }

      setBusy('sending');
      setProgress({ sent: 0, failed: 0, remaining: people, stopped: null });
      try {
        const r = await sendQueued(id, setProgress);
        if (r.stopped) {
          toast({ title: 'Stopped before it finished', description: r.stopped, variant: 'destructive' });
        } else if (r.remaining > 0) {
          toast({ title: `${r.sent} sent so far`, description: `The other ${r.remaining} are going out in the background.` });
        } else if (r.failed > 0) {
          toast({ title: `${r.sent} sent, ${r.failed} failed`, description: 'Open the message to see why, and try those again.' });
        } else {
          toast({ title: `Sent to ${plural(r.sent, 'person', 'people')}`, description: 'Delivery shows against each person as the networks report it.' });
        }
      } catch (e) {
        // Queued but not handed over: say so plainly, the message is on the list to cancel or retry.
        toast({ title: 'Queued, but not sent yet', description: (e as Error).message, variant: 'destructive' });
      }
      onSent(id); onOpenChange(false);
    } catch (e) {
      toast({ title: 'Could not send', description: (e as Error).message, variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  const done = (progress?.sent ?? 0) + (progress?.failed ?? 0);
  const previewText = s?.sample?.[0]?.text || renderSample(body);

  return (
    <>
      <FormSheet
        open={open}
        onOpenChange={(o) => { if (!busy) onOpenChange(o); }}
        title="New message"
        description="A message to your customers. Each person gets their own copy."
        size="wide"
        dirty={!busy && (body.trim() !== (preset?.body ?? '').trim() || pasted.trim() !== '')}
        footer={busy === 'sending' ? (
          <div className="space-y-2" role="status" aria-live="polite">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="flex items-center gap-2 font-semibold"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Sending</span>
              <span className="tabular-nums text-muted-foreground">{done} of {people}</span>
            </div>
            <Meter value={people ? (done / people) * 100 : 0} />
            <p className="text-xs text-muted-foreground">You can leave this page: what is left goes out in the background.</p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 text-sm" aria-live="polite">
              {!chosen ? <span className="text-muted-foreground">Nobody chosen yet</span>
                : counting && !s ? <span className="text-muted-foreground">Counting…</span>
                : (
                  <>
                    <span className="font-bold tabular-nums">{plural(people, 'person', 'people')}</span>
                    <span className="text-muted-foreground">{wa ? ' · you send each one in WhatsApp' : ` · ${plural(s?.pages ?? 0, 'page')} to pay for`}</span>
                    {!wa && typeof balance?.balance === 'number' && (
                      <span className="text-muted-foreground max-sm:hidden"> · Termii balance {formatNairaCompact(balance.balance)}</span>
                    )}
                  </>
                )}
            </p>
            <div className="flex gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={!!busy}>Cancel</Button>
              <Button disabled={!ready || !!busy} onClick={() => (wa ? void send() : setConfirm(true))} title={blocker ?? undefined}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
                  : wa ? <MessageCircle className="mr-2 h-4 w-4" aria-hidden />
                  : when === 'later' ? <CalendarClock className="mr-2 h-4 w-4" aria-hidden /> : <Send className="mr-2 h-4 w-4" aria-hidden />}
                {wa ? 'Prepare' : when === 'later' ? 'Schedule' : 'Send'}{ready ? ` ${wa ? 'for' : 'to'} ${people}` : ''}
              </Button>
            </div>
          </div>
        )}
      >
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="space-y-8">
            {/* ── How ── */}
            <section className="space-y-3">
              <h3 className="font-display text-lg font-bold">Send by</h3>
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Send by">
                {([
                  { value: 'sms', icon: MessageSquareText, title: 'SMS', hint: 'Sent for you, all at once. Paid per page from your Termii balance.' },
                  { value: 'whatsapp', icon: MessageCircle, title: 'WhatsApp, by hand', hint: 'Free. Each chat opens with the message typed in; you press Send.' },
                ] as const).map((o) => (
                  <button key={o.value} type="button" role="radio" aria-checked={channel === o.value} onClick={() => setChannel(o.value)}
                    className={cn('flex items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors',
                      channel === o.value ? 'border-foreground bg-card' : 'bg-card/50 hover:border-foreground/30')}>
                    <o.icon className={cn('mt-0.5 h-4 w-4 shrink-0', channel === o.value ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{o.title}</span>
                      <span className="block text-xs text-muted-foreground">{o.hint}</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>

            {/* ── Who ── */}
            <section className="space-y-3">
              <div>
                <h3 className="font-display text-lg font-bold">Who gets it</h3>
                <p className="text-sm text-muted-foreground">Tick as many as you like. Someone in two of them still gets one message.</p>
              </div>
              <div className="space-y-2">
                <Source icon={ReceiptText} title="People you have invoiced" hint="Taken from your invoices each time, so new customers are included"
                  checked={invoiced} onChange={setInvoiced}>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label className="text-xs">Which of them</Label>
                      <Select value={owing} onValueChange={(v) => setOwing(v as Owing)}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="any">Everyone invoiced</SelectItem>
                          <SelectItem value="owing">Only those who still owe</SelectItem>
                          <SelectItem value="overdue">Only those overdue</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Invoiced</Label>
                      <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">At any time</SelectItem>
                          <SelectItem value="year">This year</SelectItem>
                          <SelectItem value="90">In the last 90 days</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </Source>

                <Source icon={Users} title="Customer records"
                  hint={customerIds?.length ? `The ${plural(customerIds.length, 'customer')} you picked` : 'Everyone on the Customers page with a phone number'}
                  checked={customers} onChange={(on) => { setCustomers(on); if (!on) setCustomerIds(undefined); }} />

                <Source icon={ClipboardList} title="A saved list" hint="Numbers you imported earlier" checked={useLists} onChange={setUseLists}>
                  {lists.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No saved lists yet. Import numbers on the Contacts tab and they will appear here.</p>
                  ) : (
                    <div className="grid gap-1 sm:grid-cols-2">
                      {lists.map((l) => (
                        <label key={l.id} className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-1 text-sm">
                          <Checkbox checked={listIds.includes(l.id)}
                            onCheckedChange={(v) => setListIds((ids) => (v === true ? [...ids, l.id] : ids.filter((x) => x !== l.id)))} />
                          <span className="min-w-0 flex-1 truncate">{l.name}</span>
                          <span className="text-xs tabular-nums text-muted-foreground">{l.count}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </Source>

                <Source icon={Keyboard} title="Numbers I type in" hint="For a one-off; they are not saved" checked={typed} onChange={setTyped}>
                  <Textarea rows={3} value={pasted} onChange={(e) => setPasted(e.target.value)} aria-label="Phone numbers"
                    placeholder={'One to a line. A name is optional:\nObi Foods, 0803 123 4567'} />
                  {pasted.trim() && (
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      {plural(typedNumbers.contacts.length, 'number')} read
                      {typedNumbers.invalid.length > 0 && <span className="text-destructive"> · {typedNumbers.invalid.length} not understood: {typedNumbers.invalid.slice(0, 3).join(', ')}</span>}
                    </p>
                  )}
                </Source>
              </div>

              {chosen && s && leftOut > 0 && (
                <p className="text-xs text-muted-foreground">
                  Left out:{' '}
                  {[s.no_phone > 0 && `${s.no_phone} with no phone number`,
                    s.invalid > 0 && `${s.invalid} whose number cannot be read`,
                    s.opted_out > 0 && `${s.opted_out} who asked not to be texted`].filter(Boolean).join(', ')}.
                </p>
              )}
            </section>

            {/* ── What ── */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h3 className="font-display text-lg font-bold">What it says</h3>
                {templates.length > 0 && (
                  <Select value="" onValueChange={(id) => { const t = templates.find((x) => x.id === id); if (t) setBody(t.body); }}>
                    <SelectTrigger className="h-9 w-auto min-w-44 gap-2" aria-label="Start from a template"><SelectValue placeholder="Start from a template" /></SelectTrigger>
                    <SelectContent>{templates.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}</SelectContent>
                  </Select>
                )}
              </div>
              <MessageEditor id="sms-body" value={body} onChange={setBody} whatsapp={wa} />
              {needsInvoice.length > 0 && s && s.no_invoice > 0 && (
                <p className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span>
                    {plural(s.no_invoice, 'person', 'people')} here {s.no_invoice === 1 ? 'is' : 'are'} not on an invoice, so
                    {' '}{needsInvoice.map((f) => f.label.toLowerCase()).join(', ')} will be blank for them. Send this one to people you have invoiced only.
                  </span>
                </p>
              )}
              <div className="space-y-1">
                <Label htmlFor="sms-title" className="text-xs">Name it, to find it later <span className="font-normal text-muted-foreground">(optional, customers never see this)</span></Label>
                <Input id="sms-title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="January price list" />
              </div>
            </section>

            {/* ── When ── */}
            {!wa && <section className="space-y-3">
              <h3 className="font-display text-lg font-bold">When</h3>
              <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="When to send">
                {(['now', 'later'] as const).map((w) => (
                  <button key={w} type="button" role="radio" aria-checked={when === w} onClick={() => setWhen(w)}
                    className={cn('inline-flex h-10 items-center rounded-full border px-4 text-sm font-semibold transition-colors',
                      when === w ? 'border-foreground bg-foreground text-background' : 'bg-card hover:border-foreground/30')}>
                    {w === 'now' ? 'Now' : 'Later'}
                  </button>
                ))}
                {when === 'later' && (
                  <Input type="datetime-local" className="h-10 w-auto" value={at} onChange={(e) => setAt(e.target.value)} aria-label="Date and time to send" />
                )}
              </div>
              {quiet && (
                <p className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span>MTN delivers no promotional texts between 8pm and 8am. MTN customers will get this late, or not at all. A time between 8am and 8pm is safer.</span>
                </p>
              )}
            </section>}
          </div>

          {/* ── Preview ── */}
          <aside className="space-y-3 lg:sticky lg:top-0 lg:self-start">
            <PhonePreview from={wa ? 'WhatsApp' : sender} text={previewText} />
            {s && s.sample.length > 0 && (
              <p className="text-center text-xs text-muted-foreground">
                As {s.sample[0].name || 'the first person'} will read it
                {!wa && s.longest > 1 && <> · up to {plural(s.longest, 'page')} each</>}
              </p>
            )}
            {!wa && !connected && balance && (
              <p className="rounded-lg border border-dashed px-3 py-2.5 text-xs text-muted-foreground">
                {balance.error ?? 'SMS is not connected to Termii yet, so nothing can be sent. An admin finishes the set-up in SMS settings.'}
              </p>
            )}
          </aside>
        </div>
      </FormSheet>

      <ConfirmDialog
        open={confirm} onOpenChange={setConfirm} variant="default"
        title={when === 'later' ? `Schedule for ${plural(people, 'person', 'people')}?` : `Send to ${plural(people, 'person', 'people')} now?`}
        description={when === 'later' && laterAt
          ? `It goes out on ${formatDateTime(laterAt)} and uses about ${plural(s?.pages ?? 0, 'page')} of your Termii balance. You can cancel it before then.`
          : `This uses about ${plural(s?.pages ?? 0, 'page')} of your Termii balance. A text that has gone cannot be called back.`}
        confirmLabel={when === 'later' ? 'Schedule' : 'Send'}
        onConfirm={send}
      />
    </>
  );
}
