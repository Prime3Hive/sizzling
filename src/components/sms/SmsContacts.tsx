// Where the numbers come from: the portal's own customers and invoices (read
// fresh every time), lists imported from a file or pasted in, and the numbers
// that must never be texted.

import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Ban, ClipboardList, FileUp, Loader2, Plus, ReceiptText, Search, Trash2, Upload, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { FormSheet } from '@/components/ui/form-sheet';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState, SidePanel, ValueSkeleton } from '@/components/shell/ui';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { cn, plural } from '@/lib/utils';
import { formatDate } from '@/lib/dates';
import { loadXlsx } from '@/lib/exportLibs';
import { displayPhone, normalisePhone, parsePasted, parseSheet, type Audience, type ImportResult } from '@/lib/sms';
import { audienceSummary, smsDb, smsKeys, useRefreshSms, type SmsAccess, type SmsList } from '@/hooks/useSms';
import type { ComposerPreset } from './SmsComposer';

const PORTAL_SOURCES: { key: string; icon: React.ElementType; title: string; body: string; audience: Audience }[] = [
  { key: 'invoiced', icon: ReceiptText, title: 'People you have invoiced', body: 'Everyone on an issued invoice, by the number on the invoice or on their customer record.',
    audience: { sources: [{ kind: 'invoiced', owing: 'any' }] } },
  { key: 'owing', icon: ReceiptText, title: 'Customers who still owe', body: 'Anyone with an invoice not yet paid in full. The message can carry what they owe.',
    audience: { sources: [{ kind: 'invoiced', owing: 'owing' }] } },
  { key: 'customers', icon: Users, title: 'Customer records', body: 'Everyone on the Customers page who has a phone number.',
    audience: { sources: [{ kind: 'customers' }] } },
];

function PortalSource({ source, canSend, onCompose }: {
  source: (typeof PORTAL_SOURCES)[number]; canSend: boolean; onCompose: (preset?: ComposerPreset) => void;
}) {
  const q = useQuery({ queryKey: ['sms', 'source', source.key], queryFn: () => audienceSummary(source.audience, null) });
  const missing = (q.data?.no_phone ?? 0) + (q.data?.invalid ?? 0);
  return (
    <li className="flex flex-col gap-3 rounded-2xl border bg-card p-4 sm:p-5">
      <div className="flex items-center gap-2.5 text-[13px] font-semibold text-muted-foreground">
        <source.icon className="h-4 w-4" aria-hidden />{source.title}
      </div>
      <div>
        <div className="font-display text-2xl font-bold tabular-nums sm:text-[1.75rem]">
          {q.isLoading ? <ValueSkeleton className="h-6 w-16" /> : q.isError ? '—' : q.data!.recipients}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {q.isError ? 'Could not be counted.' : missing > 0 ? `can be texted · ${missing} more have no usable number` : 'can be texted'}
        </p>
      </div>
      <p className="flex-1 text-sm text-muted-foreground">{source.body}</p>
      {canSend && (
        <Button size="sm" variant="outline" className="self-start" disabled={!q.data?.recipients} onClick={() => onCompose({ audience: source.audience })}>
          Text them
        </Button>
      )}
    </li>
  );
}

export function SmsContacts({ lists, loading, access, onCompose }: {
  lists: SmsList[]; loading: boolean; access: SmsAccess; onCompose: (preset?: ComposerPreset) => void;
}) {
  const [importing, setImporting] = React.useState<{ listId?: string } | null>(null);
  const [openList, setOpenList] = React.useState<string | null>(null);
  const current = lists.find((l) => l.id === openList) ?? null;

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div>
          <h2 className="font-display text-xl font-bold">From the portal</h2>
          <p className="text-sm text-muted-foreground">Nothing to import: these are read from your invoices and customer records each time you send.</p>
        </div>
        <ul className="grid gap-3 md:grid-cols-3">
          {PORTAL_SOURCES.map((s) => <PortalSource key={s.key} source={s} canSend={access.send} onCompose={onCompose} />)}
        </ul>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-bold">Saved lists</h2>
            <p className="text-sm text-muted-foreground">Numbers from anywhere else: a spreadsheet, a sign-up sheet, your phone.</p>
          </div>
          {access.send && <Button onClick={() => setImporting({})}><Upload className="mr-2 h-4 w-4" aria-hidden />Import numbers</Button>}
        </div>

        {loading ? <Skeleton className="h-32 w-full" /> : lists.length === 0 ? (
          <EmptyState icon={ClipboardList} tone="neutral" title="No saved lists yet" className="rounded-2xl border border-dashed"
            body="Paste numbers or upload an Excel or CSV file. Repeats and numbers that cannot be read are taken out for you." />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {lists.map((l) => (
              <li key={l.id}>
                <button type="button" onClick={() => setOpenList(l.id)}
                  className="flex w-full items-center justify-between gap-4 rounded-2xl border bg-card p-4 text-left transition-colors hover:border-foreground/30 sm:p-5">
                  <span className="min-w-0">
                    <span className="block truncate font-bold">{l.name}</span>
                    <span className="block text-xs text-muted-foreground">Added {formatDate(l.created_at)}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block font-display text-xl font-bold tabular-nums">{l.count}</span>
                    <span className="block text-xs text-muted-foreground">{l.count === 1 ? 'number' : 'numbers'}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <OptOuts canEdit={access.send} />

      <ImportSheet open={!!importing} presetList={importing?.listId} lists={lists} onClose={() => setImporting(null)} />
      <ListPanel list={current} access={access} onClose={() => setOpenList(null)}
        onImport={(id) => { setOpenList(null); setImporting({ listId: id }); }} onCompose={onCompose} />
    </div>
  );
}

// ── Import ───────────────────────────────────────────────────────────────────

function ImportSheet({ open, presetList, lists, onClose }: {
  open: boolean; presetList?: string; lists: SmsList[]; onClose: () => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshSms();
  const [target, setTarget] = React.useState('new');
  const [name, setName] = React.useState('');
  const [mode, setMode] = React.useState<'paste' | 'file'>('paste');
  const [text, setText] = React.useState('');
  const [file, setFile] = React.useState<{ name: string; result: ImportResult; noPhoneColumn: boolean } | null>(null);
  const [reading, setReading] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!open) return;
    setTarget(presetList ?? 'new'); setName(''); setMode('paste'); setText(''); setFile(null);
  }, [open, presetList]);

  const pasted = React.useMemo(() => parsePasted(text), [text]);
  const result: ImportResult | null = mode === 'paste' ? (text.trim() ? pasted : null) : file?.result ?? null;

  const readFile = async (f: File) => {
    setReading(true);
    try {
      const XLSX = await loadXlsx();
      const book = XLSX.read(await f.arrayBuffer(), { type: 'array' });
      const rows = book.SheetNames.flatMap((n) => XLSX.utils.sheet_to_json(book.Sheets[n], { header: 1, defval: '', raw: true }) as unknown[][]);
      const parsed = parseSheet(rows);
      setFile({ name: f.name, result: parsed, noPhoneColumn: parsed.phoneColumn < 0 });
      if (target === 'new' && !name.trim()) setName(f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
    } catch (e) {
      toast({ title: 'That file could not be read', description: (e as Error).message, variant: 'destructive' });
    } finally {
      setReading(false);
      if (input.current) input.current.value = '';
    }
  };

  const save = useMutation({
    mutationFn: async () => {
      if (!result?.contacts.length) throw new Error('There are no numbers to save yet.');
      let listId = target;
      if (target === 'new') {
        if (!name.trim()) throw new Error('Give the list a name.');
        const { data, error } = await smsDb.from('sms_lists').insert({ name: name.trim(), created_by: user?.id ?? null }).select('id').single();
        if (error) throw new Error(error.code === '23505' ? 'A list with that name already exists. Add to it instead, or choose another name.' : error.message);
        listId = data.id;
      }
      for (let i = 0; i < result.contacts.length; i += 500) {
        const { error } = await smsDb.from('sms_contacts')
          .upsert(result.contacts.slice(i, i + 500).map((c) => ({ list_id: listId, name: c.name, phone: c.phone })),
            { onConflict: 'list_id,phone', ignoreDuplicates: true });
        if (error) throw error;
      }
      return result.contacts.length;
    },
    onSuccess: (n) => { toast({ title: `${plural(n, 'number')} saved`, description: 'Numbers already on the list were left as they were.' }); refresh(); onClose(); },
    onError: (e: Error) => { toast({ title: 'Could not save', description: e.message, variant: 'destructive' }); refresh(); },
  });

  return (
    <FormSheet open={open} onOpenChange={(o) => { if (!o && !save.isPending) onClose(); }} title="Import numbers"
      description="Paste them or upload a file. Nothing is sent by importing."
      dirty={!!result?.contacts.length && !save.isPending}
      footer={(
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {result ? <><span className="font-bold text-foreground tabular-nums">{plural(result.contacts.length, 'number')}</span> ready to save</> : 'Nothing read yet'}
          </p>
          <div className="flex gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
            <Button variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
            <Button disabled={!result?.contacts.length || save.isPending} onClick={() => save.mutate()}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}Save list
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label>Save to</Label>
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="new">A new list</SelectItem>
                {lists.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {target === 'new' && (
            <div className="space-y-1">
              <Label htmlFor="list-name">Name of the list</Label>
              <Input id="list-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Wedding fair, March" />
            </div>
          )}
        </div>

        <Tabs value={mode} onValueChange={(v) => setMode(v as 'paste' | 'file')}>
          <TabsList>
            <TabsTrigger value="paste">Paste</TabsTrigger>
            <TabsTrigger value="file">Excel or CSV file</TabsTrigger>
          </TabsList>
          <TabsContent value="paste" className="space-y-1.5">
            <Textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} aria-label="Numbers to import" className="font-mono text-sm"
              placeholder={'One person to a line. A name is optional:\n\nObi Foods, 0803 123 4567\n0805 555 0000\nAda Events  +234 701 000 0001'} />
            <p className="text-xs text-muted-foreground">Any way of writing a Nigerian number works. A number from another country needs its + and country code.</p>
          </TabsContent>
          <TabsContent value="file">
            <input ref={input} type="file" accept=".xlsx,.xls,.csv,text/csv" className="sr-only" id="sms-import-file"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void readFile(f); }} />
            <label htmlFor="sms-import-file"
              className={cn('flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-8 text-center transition-colors hover:border-foreground/40',
                reading && 'pointer-events-none opacity-60')}>
              {reading ? <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden /> : <FileUp className="h-6 w-6 text-muted-foreground" aria-hidden />}
              <span className="text-sm font-semibold">{file ? file.name : 'Choose a file'}</span>
              <span className="text-xs text-muted-foreground">
                {file ? 'Choose another to replace it' : 'The column of phone numbers is found for you, and a name column if there is one.'}
              </span>
            </label>
            {file?.noPhoneColumn && <p className="mt-2 text-sm text-destructive">No column of phone numbers was found in that file.</p>}
          </TabsContent>
        </Tabs>

        {result && (
          <div className="space-y-3">
            <dl className="grid grid-cols-3 gap-2.5">
              {[
                { label: 'Ready', value: result.contacts.length, alert: false },
                { label: 'Repeats removed', value: result.duplicates, alert: false },
                { label: 'Could not be read', value: result.invalid.length, alert: result.invalid.length > 0 },
              ].map((x) => (
                <div key={x.label} className="rounded-xl bg-muted/60 px-3 py-2.5">
                  <dt className="text-xs font-semibold text-muted-foreground">{x.label}</dt>
                  <dd className={cn('mt-0.5 text-lg font-bold tabular-nums', x.alert && 'text-destructive')}>{x.value}</dd>
                </div>
              ))}
            </dl>
            {result.invalid.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Not read: <span className="font-mono">{result.invalid.slice(0, 8).join(' · ')}</span>
                {result.invalid.length > 8 && ` and ${result.invalid.length - 8} more`}. These are left out; fix them in the source and import again if they matter.
              </p>
            )}
            {result.contacts.length > 0 && (
              <ul className="divide-y rounded-xl border text-sm">
                {result.contacts.slice(0, 5).map((c) => (
                  <li key={c.phone} className="flex items-center justify-between gap-3 px-3.5 py-2">
                    <span className="min-w-0 truncate">{c.name ?? <span className="text-muted-foreground">No name</span>}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">{displayPhone(c.phone)}</span>
                  </li>
                ))}
                {result.contacts.length > 5 && <li className="px-3.5 py-2 text-xs text-muted-foreground">and {result.contacts.length - 5} more</li>}
              </ul>
            )}
          </div>
        )}
      </div>
    </FormSheet>
  );
}

// ── One list ─────────────────────────────────────────────────────────────────

interface Contact { id: string; name: string | null; phone: string }

function ListPanel({ list, access, onClose, onImport, onCompose }: {
  list: SmsList | null; access: SmsAccess; onClose: () => void; onImport: (listId: string) => void; onCompose: (preset?: ComposerPreset) => void;
}) {
  const { toast } = useToast();
  const refresh = useRefreshSms();
  const [search, setSearch] = React.useState('');
  const [add, setAdd] = React.useState({ name: '', phone: '' });
  const [deleting, setDeleting] = React.useState(false);
  React.useEffect(() => { setSearch(''); setAdd({ name: '', phone: '' }); }, [list?.id]);

  const contacts = useQuery<Contact[]>({
    queryKey: ['sms', 'contacts', list?.id, list?.count],
    enabled: !!list,
    queryFn: async () => {
      const { data, error } = await smsDb.from('sms_contacts').select('id, name, phone').eq('list_id', list!.id).order('name', { nullsFirst: false }).limit(2000);
      if (error) throw error;
      return data ?? [];
    },
  });

  const addOne = useMutation({
    mutationFn: async () => {
      if (!normalisePhone(add.phone)) throw new Error('That is not a number a text can be sent to.');
      const { error } = await smsDb.from('sms_contacts').insert({ list_id: list!.id, name: add.name.trim() || null, phone: add.phone });
      if (error) throw new Error(error.code === '23505' ? 'That number is already on this list.' : error.message);
    },
    onSuccess: () => { setAdd({ name: '', phone: '' }); refresh(); },
    onError: (e: Error) => toast({ title: 'Could not add', description: e.message, variant: 'destructive' }),
  });
  const removeOne = useMutation({
    mutationFn: async (id: string) => { const { error } = await smsDb.from('sms_contacts').delete().eq('id', id); if (error) throw error; },
    onSuccess: refresh,
    onError: (e: Error) => toast({ title: 'Could not remove', description: e.message, variant: 'destructive' }),
  });
  const removeList = useMutation({
    mutationFn: async () => { const { error } = await smsDb.from('sms_lists').delete().eq('id', list!.id); if (error) throw error; },
    onSuccess: () => { toast({ title: 'List deleted' }); refresh(); onClose(); },
    onError: (e: Error) => toast({ title: 'Could not delete', description: e.message, variant: 'destructive' }),
  });

  if (!list) return <SidePanel open={false} onOpenChange={onClose} title="List">{null}</SidePanel>;

  const q = search.trim().toLowerCase();
  const digits = q.replace(/\D/g, '').replace(/^0/, '');
  const rows = (contacts.data ?? []).filter((c) => !q || (c.name ?? '').toLowerCase().includes(q) || (!!digits && c.phone.includes(digits)));

  return (
    <>
      <SidePanel open onOpenChange={(o) => { if (!o) onClose(); }} title={list.name} description="The numbers on this list"
        footer={access.send ? (
          <>
            <Button variant="ghost" className="mr-auto text-destructive hover:text-destructive" onClick={() => setDeleting(true)}>
              <Trash2 className="mr-2 h-4 w-4" aria-hidden />Delete list
            </Button>
            <Button variant="outline" onClick={() => onImport(list.id)}>Import more</Button>
            <Button disabled={!list.count} onClick={() => { onClose(); onCompose({ audience: { sources: [{ kind: 'lists', ids: [list.id] }] } }); }}>Text this list</Button>
          </>
        ) : undefined}
      >
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{plural(list.count, 'number')} · added {formatDate(list.created_at)}</p>

          {access.send && (
            <form className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]" onSubmit={(e) => { e.preventDefault(); addOne.mutate(); }}>
              <Input placeholder="Name (optional)" aria-label="Name" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} />
              <Input placeholder="0803 123 4567" aria-label="Phone number" inputMode="tel" value={add.phone} onChange={(e) => setAdd({ ...add, phone: e.target.value })} />
              <Button type="submit" variant="outline" disabled={!add.phone.trim() || addOne.isPending}><Plus className="mr-1.5 h-4 w-4" aria-hidden />Add</Button>
            </form>
          )}

          {list.count > 8 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input type="search" className="pl-9" placeholder="Search this list" aria-label="Search this list" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          )}

          {contacts.isLoading ? <Skeleton className="h-40 w-full" /> : (
            <ul className="divide-y rounded-xl border">
              {rows.slice(0, 300).map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 py-1.5 pl-3.5 pr-1.5">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">{c.name || displayPhone(c.phone)}</div>
                    {c.name && <div className="text-xs tabular-nums text-muted-foreground">{displayPhone(c.phone)}</div>}
                  </div>
                  {access.send && (
                    <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0 text-muted-foreground" aria-label={`Remove ${c.name || displayPhone(c.phone)}`}
                      onClick={() => removeOne.mutate(c.id)}>
                      <X className="h-4 w-4" aria-hidden />
                    </Button>
                  )}
                </li>
              ))}
              {rows.length === 0 && <li className="px-3.5 py-6 text-center text-sm text-muted-foreground">{q ? 'No one matches that search.' : 'This list is empty.'}</li>}
            </ul>
          )}
          {rows.length > 300 && <p className="text-xs text-muted-foreground">Showing 300 of {rows.length}. Search to find someone.</p>}
        </div>
      </SidePanel>

      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={`Delete "${list.name}"?`}
        description={`Its ${plural(list.count, 'number')} go with it. Messages already sent to them are kept.`} confirmLabel="Delete list"
        onConfirm={() => removeList.mutate()} />
    </>
  );
}

// ── Do not text ──────────────────────────────────────────────────────────────

function OptOuts({ canEdit }: { canEdit: boolean }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshSms();
  const [phone, setPhone] = React.useState('');

  const list = useQuery<{ phone: string; note: string | null; created_at: string }[]>({
    queryKey: smsKeys.optOuts,
    queryFn: async () => { const { data, error } = await smsDb.from('sms_opt_outs').select('phone, note, created_at').order('created_at', { ascending: false }); if (error) throw error; return data ?? []; },
  });
  const add = useMutation({
    mutationFn: async () => {
      if (!normalisePhone(phone)) throw new Error('That is not a phone number.');
      const { error } = await smsDb.from('sms_opt_outs').insert({ phone, created_by: user?.id ?? null });
      if (error) throw new Error(error.code === '23505' ? 'That number is already on the list.' : error.message);
    },
    onSuccess: () => { setPhone(''); refresh(); },
    onError: (e: Error) => toast({ title: 'Could not add', description: e.message, variant: 'destructive' }),
  });
  const remove = useMutation({
    mutationFn: async (p: string) => { const { error } = await smsDb.from('sms_opt_outs').delete().eq('phone', p); if (error) throw error; },
    onSuccess: refresh,
    onError: (e: Error) => toast({ title: 'Could not remove', description: e.message, variant: 'destructive' }),
  });

  return (
    <section className="space-y-3">
      <div>
        <h2 className="flex items-center gap-2 font-display text-xl font-bold"><Ban className="h-5 w-5 text-muted-foreground" aria-hidden />Do not text</h2>
        <p className="text-sm text-muted-foreground">Someone who asks you to stop goes here. They are left out of every message and reminder, whichever list they are on.</p>
      </div>
      {canEdit && (
        <form className="flex max-w-md gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <Input placeholder="0803 123 4567" aria-label="Number to stop texting" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Button type="submit" variant="outline" disabled={!phone.trim() || add.isPending}>Add</Button>
        </form>
      )}
      {(list.data?.length ?? 0) > 0 && (
        <ul className="flex flex-wrap gap-2">
          {list.data!.map((o) => (
            <li key={o.phone} className="inline-flex h-9 items-center gap-1 rounded-full border bg-card pl-3.5 pr-1 text-sm tabular-nums">
              {displayPhone(o.phone)}
              {canEdit && (
                <button type="button" onClick={() => remove.mutate(o.phone)} aria-label={`Allow texts to ${displayPhone(o.phone)} again`}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
