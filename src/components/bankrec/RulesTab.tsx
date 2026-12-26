import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MoneyInput } from '@/components/ui/money-input';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ResponsiveTable, type ResponsiveColumn } from '@/components/ui/responsive-table';
import { StatusPill } from '@/components/shell/ui';
import { useToast } from '@/hooks/use-toast';
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { formatMinor, parseMoney, isMoneyError, formatAmountForTyping } from '@/lib/money';
import { ruleMatches } from '@/lib/bankMatching';
import {
  KEY, fetchRules, fetchAliases, saveRule, deleteRule, saveAlias, deleteAlias, toRule,
  type RuleRow, type AliasRow, type LedgerAccount,
} from './api';
import { ErrorNote } from './LineActionPanel';

const MATCH_LABEL = { contains: 'Contains', starts_with: 'Starts with', regex: 'Regular expression' } as const;
const DIRECTION_LABEL = { debit: 'Money out', credit: 'Money in', any: 'In or out' } as const;
const ACTION_LABEL = {
  charge: 'Post to 5450 Bank charges', post_account: 'Post to an account',
  transfer: 'Mark as a transfer', payee: 'Name the payee',
} as const;

type Draft = Omit<RuleRow, 'id' | 'max_amount_minor'> & { id?: string; max: string };

const BLANK: Draft = {
  pattern: '', match_type: 'contains', direction: 'debit', action: 'charge',
  account_code: null, payee: null, max: '', priority: 100, is_active: true,
};

export function RulesTab({ ledgerAccounts, isAdmin, canWrite }: {
  ledgerAccounts: LedgerAccount[];
  isAdmin: boolean;
  canWrite: boolean;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: [KEY, 'rules'], queryFn: fetchRules });
  const aliases = useQuery({ queryKey: [KEY, 'aliases'], queryFn: fetchAliases });

  const [draft, setDraft] = useState<Draft | null>(null);
  const [sample, setSample] = useState('');
  const [saving, setSaving] = useState(false);
  const [removeRule, setRemoveRule] = useState<RuleRow | null>(null);
  const [aliasOpen, setAliasOpen] = useState(false);
  const [aliasForm, setAliasForm] = useState({ alias: '', customer: '' });
  const [removeAlias, setRemoveAlias] = useState<AliasRow | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: [KEY] });
  const fail = (e: unknown) => toast({ title: 'That did not save', description: e instanceof Error ? e.message : String(e), variant: 'destructive' });

  const maxMinor = (raw: string): number | null | undefined => {
    if (!raw.trim()) return null;
    const r = parseMoney(raw, { ceilingMinor: 100_000_000_000_000n });
    return isMoneyError(r) ? undefined : Number(r.minor);
  };

  const needsAccount = draft?.action === 'post_account' || draft?.action === 'transfer';
  const accountChoices = ledgerAccounts.filter((a) =>
    a.code !== '1100' && a.code !== '2000'
    && (draft?.action === 'transfer' ? ['asset', 'liability', 'equity'].includes(a.type) : true));
  let regexError: string | null = null;
  if (draft?.match_type === 'regex' && draft.pattern.trim()) {
    try { new RegExp(draft.pattern, 'i'); } catch (e) { regexError = e instanceof Error ? e.message : 'Not a valid expression'; }
  }
  const draftOk = !!draft && draft.pattern.trim() !== '' && !regexError && maxMinor(draft.max) !== undefined
    && (!needsAccount || !!draft.account_code) && (draft.action !== 'payee' || !!draft.payee?.trim());
  const sampleHit = draft && sample.trim()
    ? ruleMatches(toRule({ ...draft, id: 'x', max_amount_minor: null, direction: 'any' }), { narration: sample, amountMinor: -1 })
    : null;

  const submitRule = async () => {
    if (!draft || !draftOk || saving) return;
    setSaving(true);
    try {
      await saveRule({
        id: draft.id, pattern: draft.pattern, match_type: draft.match_type, direction: draft.direction, action: draft.action,
        account_code: needsAccount ? draft.account_code : null, payee: draft.action === 'payee' ? draft.payee : null,
        max_amount_minor: maxMinor(draft.max) ?? null, priority: draft.priority, is_active: draft.is_active,
      });
      toast({ title: 'Rule saved' });
      setDraft(null);
      refresh();
    } catch (e) { fail(e); } finally { setSaving(false); }
  };

  const ruleColumns: ResponsiveColumn<RuleRow>[] = [
    { key: 'pattern', header: 'Narration', primary: true, cell: (r) => <span className="break-all font-medium">{r.pattern}</span> },
    { key: 'match', header: 'Match', cell: (r) => MATCH_LABEL[r.match_type] },
    { key: 'dir', header: 'Direction', cell: (r) => DIRECTION_LABEL[r.direction] },
    {
      key: 'action', header: 'What happens',
      cell: (r) => r.action === 'charge' ? ACTION_LABEL.charge
        : r.action === 'payee' ? `Name the payee: ${r.payee}`
        : `${r.action === 'transfer' ? 'Transfer, account' : 'Post to'} ${r.account_code} ${ledgerAccounts.find((a) => a.code === r.account_code)?.name ?? ''}`,
    },
    { key: 'max', header: 'Up to', align: 'right', cell: (r) => (r.max_amount_minor == null ? 'Any amount' : formatMinor(r.max_amount_minor)) },
    { key: 'on', header: 'State', cell: (r) => <StatusPill label={r.is_active ? 'On' : 'Off'} tone={r.is_active ? 'good' : 'neutral'} /> },
    ...(isAdmin ? [{
      key: 'actions', header: '', align: 'right' as const, mobileFooter: true,
      cell: (r: RuleRow) => (
        <span className="flex gap-1 md:justify-end">
          <Button variant="ghost" size="icon" aria-label={`Edit rule ${r.pattern}`}
            onClick={() => { setSample(''); setDraft({ ...r, max: r.max_amount_minor == null ? '' : formatAmountForTyping((r.max_amount_minor / 100).toFixed(2)) }); }}>
            <Pencil className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" aria-label={`Delete rule ${r.pattern}`} onClick={() => setRemoveRule(r)}><Trash2 className="h-4 w-4" /></Button>
        </span>
      ),
    }] : []),
  ];

  const aliasColumns: ResponsiveColumn<AliasRow>[] = [
    { key: 'alias', header: 'Payer on the statement', primary: true, cell: (a) => <span className="break-words font-medium">{a.alias}</span> },
    { key: 'customer', header: 'Pays for', cell: (a) => a.customer_name },
    ...(canWrite ? [{
      key: 'actions', header: '', align: 'right' as const, mobileFooter: true,
      cell: (a: AliasRow) => (
        <Button variant="ghost" size="icon" aria-label={`Delete payer ${a.alias}`} onClick={() => setRemoveAlias(a)}><Trash2 className="h-4 w-4" /></Button>
      ),
    }] : []),
  ];

  const tableSkeleton = <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-11 w-full rounded-lg" />)}</div>;

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">Narration rules</h2>
            <p className="max-w-prose text-sm text-muted-foreground">
              A rule deals with every statement line whose narration matches. Fee lines go to bank charges this way. Rules run from the Matches tab, lowest order first.
              {!isAdmin && ' Only an admin can change them.'}
            </p>
          </div>
          {isAdmin && <Button size="sm" onClick={() => { setSample(''); setDraft(BLANK); }}><Plus className="mr-2 h-4 w-4" />Add rule</Button>}
        </div>
        {rules.error ? <ErrorNote error={rules.error} /> : rules.isPending ? tableSkeleton : (
          <ResponsiveTable columns={ruleColumns} data={rules.data} rowKey={(r) => r.id}
            mobileSubtitle={(r) => `${MATCH_LABEL[r.match_type]} · ${DIRECTION_LABEL[r.direction]}`}
            emptyState={<p className="py-8 text-center text-sm text-muted-foreground">No rules yet.</p>} />
        )}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">Payers</h2>
            <p className="max-w-prose text-sm text-muted-foreground">
              People who pay on behalf of an organisation. When their name is in a narration, that customer's open invoices are suggested.
            </p>
          </div>
          {canWrite && <Button size="sm" variant="outline" onClick={() => { setAliasForm({ alias: '', customer: '' }); setAliasOpen(true); }}><Plus className="mr-2 h-4 w-4" />Add payer</Button>}
        </div>
        {aliases.error ? <ErrorNote error={aliases.error} /> : aliases.isPending ? tableSkeleton : (
          <ResponsiveTable columns={aliasColumns} data={aliases.data} rowKey={(a) => a.id}
            emptyState={<p className="py-8 text-center text-sm text-muted-foreground">No payers saved yet. Tick "Remember" when you receive money against an invoice, or add one here.</p>} />
        )}
      </section>

      <Dialog open={!!draft} onOpenChange={(o) => { if (!o && !saving) setDraft(null); }}>
        <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{draft?.id ? 'Edit rule' : 'Add rule'}</DialogTitle>
            <DialogDescription>Case and extra spaces in the narration are ignored.</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="grid gap-4 py-2">
              <div className="grid gap-1.5">
                <Label htmlFor="rule-pattern">Narration text</Label>
                <Input id="rule-pattern" value={draft.pattern} onChange={(e) => setDraft({ ...draft, pattern: e.target.value })} placeholder="NIP CHARGE" />
                {regexError && <p role="alert" className="text-sm text-destructive">{regexError}</p>}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-match">Match</Label>
                  <Select value={draft.match_type} onValueChange={(v) => setDraft({ ...draft, match_type: v as RuleRow['match_type'] })}>
                    <SelectTrigger id="rule-match"><SelectValue /></SelectTrigger>
                    <SelectContent>{Object.entries(MATCH_LABEL).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-dir">Direction</Label>
                  <Select value={draft.direction} onValueChange={(v) => setDraft({ ...draft, direction: v as RuleRow['direction'] })}>
                    <SelectTrigger id="rule-dir"><SelectValue /></SelectTrigger>
                    <SelectContent>{Object.entries(DIRECTION_LABEL).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="rule-action">What happens</Label>
                <Select value={draft.action} onValueChange={(v) => setDraft({ ...draft, action: v as RuleRow['action'], account_code: null })}>
                  <SelectTrigger id="rule-action"><SelectValue /></SelectTrigger>
                  <SelectContent>{Object.entries(ACTION_LABEL).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {needsAccount && (
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-account">{draft.action === 'transfer' ? 'Other account of the transfer' : 'Account'}</Label>
                  <Select value={draft.account_code ?? ''} onValueChange={(v) => setDraft({ ...draft, account_code: v })}>
                    <SelectTrigger id="rule-account"><SelectValue placeholder="Choose an account" /></SelectTrigger>
                    <SelectContent>{accountChoices.map((a) => <SelectItem key={a.code} value={a.code}>{a.code} {a.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              )}
              {draft.action === 'payee' && (
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-payee">Payee name</Label>
                  <Input id="rule-payee" value={draft.payee ?? ''} onChange={(e) => setDraft({ ...draft, payee: e.target.value })} />
                  <p className="text-xs text-muted-foreground">The line stays in the queue with this name on it.</p>
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-max">Only up to (optional)</Label>
                  <MoneyInput id="rule-max" value={draft.max} onChange={(raw) => setDraft({ ...draft, max: raw })} showPreview={false} />
                  <p className="text-xs text-muted-foreground">Larger lines are left for a person.</p>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-priority">Order</Label>
                  <Input id="rule-priority" inputMode="numeric" value={String(draft.priority)}
                    onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value.replace(/\D/g, '')) || 0 })} />
                </div>
              </div>
              <label className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm">
                <span>Rule is on</span>
                <Switch checked={draft.is_active} onCheckedChange={(c) => setDraft({ ...draft, is_active: c })} />
              </label>
              <div className="grid gap-1.5">
                <Label htmlFor="rule-sample">Try it on a narration</Label>
                <Input id="rule-sample" value={sample} onChange={(e) => setSample(e.target.value)} placeholder="Paste a narration from a statement" />
                {sampleHit !== null && (
                  <p className={`text-sm ${sampleHit ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}`}>
                    {sampleHit ? 'The rule matches this narration.' : 'The rule does not match this narration.'}
                  </p>
                )}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)} disabled={saving}>Cancel</Button>
            <Button onClick={submitRule} disabled={!draftOk || saving}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save rule</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={aliasOpen} onOpenChange={(o) => { if (!saving) setAliasOpen(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add payer</DialogTitle>
            <DialogDescription>Write the customer exactly as on their invoices.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-1.5">
              <Label htmlFor="alias-name">Payer name as the bank writes it</Label>
              <Input id="alias-name" value={aliasForm.alias} onChange={(e) => setAliasForm({ ...aliasForm, alias: e.target.value })} placeholder="NGOZI OKAFOR" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="alias-customer">Customer they pay for</Label>
              <Input id="alias-customer" value={aliasForm.customer} onChange={(e) => setAliasForm({ ...aliasForm, customer: e.target.value })} placeholder="Lagos Tech Hub" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAliasOpen(false)} disabled={saving}>Cancel</Button>
            <Button disabled={saving || aliasForm.alias.trim().length < 3 || !aliasForm.customer.trim()}
              onClick={async () => {
                setSaving(true);
                try { await saveAlias(aliasForm.alias, aliasForm.customer); toast({ title: 'Payer saved' }); setAliasOpen(false); refresh(); }
                catch (e) { fail(e); } finally { setSaving(false); }
              }}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save payer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog open={!!removeRule} onOpenChange={(o) => { if (!o) setRemoveRule(null); }}
        title="Delete this rule?" description={`"${removeRule?.pattern ?? ''}" will stop running. Lines it already posted stay posted.`} confirmLabel="Delete rule"
        onConfirm={async () => { const r = removeRule; setRemoveRule(null); if (!r) return; try { await deleteRule(r.id); toast({ title: 'Rule deleted' }); refresh(); } catch (e) { fail(e); } }} />
      <ConfirmDialog open={!!removeAlias} onOpenChange={(o) => { if (!o) setRemoveAlias(null); }}
        title="Delete this payer?" description={`"${removeAlias?.alias ?? ''}" will no longer suggest ${removeAlias?.customer_name ?? 'their'} invoices.`} confirmLabel="Delete payer"
        onConfirm={async () => { const a = removeAlias; setRemoveAlias(null); if (!a) return; try { await deleteAlias(a.id); toast({ title: 'Payer deleted' }); refresh(); } catch (e) { fail(e); } }} />
    </div>
  );
}
