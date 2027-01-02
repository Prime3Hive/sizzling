// Admin › Roles. The new access model (fix document v2, G5 to G14) in one
// place: who holds which role, what each role includes (read from the tables,
// never typed here), requests, invitations, approval limits and stand-ins,
// the access review, and the switch from the old model to the new.

import { DateInput } from '@/components/ui/date-input';
import { useReportedError } from '@/lib/reportError';
import { plural } from '@/lib/utils';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Copy, Loader2, ShieldCheck } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useRoles } from '@/hooks/useRoles';
import { toast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState, PageHeader, SidePanel, StatusPill } from '@/components/shell/ui';
import { ExportMenu } from '@/components/ExportMenu';
import { formatDate, formatDateTime } from '@/lib/dates';
import { formatNaira } from '@/lib/currency';
import {
  LEGACY_ROLE_LABEL, conflictsIn, describeRole,
  type RoleConflict, type RolePermission, type RoleRow,
} from '@/lib/roleModel';

const db = supabase as any;
const NONE = '__none';

interface PersonAccess {
  user_id: string; person_name: string | null; email: string | null; legacy_role: string; role_status: string;
  department_id: string | null; roles: string[]; conflicts: string[]; last_sign_in: string | null;
  is_shared: boolean; is_emergency: boolean;
}

/** Everything the screen reads, in one cached query. */
function useRoleData() {
  return useQuery({
    queryKey: ['roles-access'],
    retry: false,
    queryFn: async () => {
      const [roles, perms, conflicts, limits, people, depts, settings, requests, invites, exceptions, staff] = await Promise.all([
        db.from('rbac_roles').select('*').order('sort_order'),
        db.from('rbac_role_permissions').select('role_key, permission_key, scope'),
        db.from('rbac_role_conflicts').select('*'),
        db.from('approval_limits').select('*').order('tier'),
        db.rpc('fn_people_access'),
        db.from('departments').select('id, name, head_user_id').order('name'),
        db.from('access_settings').select('*').eq('id', 1).maybeSingle(),
        db.from('access_requests').select('*').in('status', ['pending', 'approved']).order('requested_at', { ascending: false }),
        db.from('user_invitations').select('*').is('accepted_at', null).is('cancelled_at', null).order('invited_at', { ascending: false }),
        db.from('rbac_conflict_exceptions').select('*').is('revoked_at', null),
        db.from('staff_profiles').select('id, full_name, linked_user_id').order('full_name'),
      ]);
      for (const r of [roles, perms, conflicts, limits, people, depts, settings]) if (r.error) throw r.error;
      return {
        roles: (roles.data ?? []) as RoleRow[],
        perms: (perms.data ?? []) as RolePermission[],
        conflicts: (conflicts.data ?? []) as RoleConflict[],
        limits: (limits.data ?? []) as { tier: number; label: string; max_amount: number | null; approver: string }[],
        people: ((people.data ?? []) as PersonAccess[]).filter((p) => p.role_status === 'approved'),
        departments: (depts.data ?? []) as { id: string; name: string; head_user_id: string | null }[],
        settings: settings.data as { mode: 'legacy' | 'shadow' | 'roles'; escalation_days: number; public_signup: boolean; shared_user_id: string | null; emergency_user_id: string | null },
        requests: (requests.data ?? []) as any[],
        invitations: (invites.data ?? []) as any[],
        exceptions: (exceptions.data ?? []) as any[],
        staff: (staff.data ?? []) as { id: string; full_name: string; linked_user_id: string | null }[],
      };
    },
  });
}
type RoleData = NonNullable<ReturnType<typeof useRoleData>['data']>;

const nameOf = (d: RoleData, id: string | null | undefined) =>
  d.people.find((p) => p.user_id === id)?.person_name ?? (id ? 'Someone' : '—');
const roleName = (d: RoleData, key: string) => d.roles.find((r) => r.key === key)?.name ?? key;

/** Run a database function, toast the result, refresh. */
function useAct() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (key: string, fn: () => PromiseLike<{ error: any }>, done: string) => {
    setBusy(key);
    const { error } = await fn();
    setBusy(null);
    if (error) { toast({ title: 'Could not do that', description: error.message, variant: 'destructive' }); return false; }
    toast({ title: done });
    qc.invalidateQueries({ queryKey: ['roles-access'] });
    qc.invalidateQueries({ queryKey: ['user-role-data'] });
    return true;
  };
  return { busy, act };
}

export default function RolesAccess() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'people';
  const { data, isPending, error, refetch } = useRoleData();
  useReportedError(error);

  if (error) {
    // PGRST205 / PGRST202 (PostgREST) and 42P01 / 42883 (Postgres) mean a
    // table or function is missing. Anything else is a fault, not a set-up
    // step, and the details belong in Sentry, not on the screen.
    const missing = ['PGRST205', 'PGRST202', '42P01', '42883'].includes((error as { code?: string }).code ?? '');
    return (
      <div className="space-y-6">
        <PageHeader title="Roles" description="Who holds which role, and what each role can do." />
        {missing ? (
          <EmptyState icon={ShieldCheck} tone="neutral" title="Roles are not set up yet"
            body="The database is missing the role tables. Ask whoever deploys the portal to finish the set-up. Until then the portal works as before." />
        ) : (
          <EmptyState icon={ShieldCheck} tone="neutral" title="Roles could not be loaded"
            body="Something went wrong on our side and it has been reported. Try again."
            action={<Button variant="outline" onClick={() => refetch()}>Try again</Button>} />
        )}
      </div>
    );
  }

  const waiting = data?.requests.filter((r) => r.status === 'pending').length ?? 0;
  return (
    <div className="space-y-5">
      <PageHeader title="Roles" description="Who holds which role, what each role can do, and how approvals pass between people." />
      {data && <ModeBanner d={data} />}
      <Tabs value={tab} onValueChange={(t) => setParams(t === 'people' ? {} : { tab: t }, { replace: true })}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="people">People</TabsTrigger>
          <TabsTrigger value="roles">What roles include</TabsTrigger>
          <TabsTrigger value="requests">Requests{waiting > 0 && <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-[11px] font-bold text-white">{waiting}</span>}</TabsTrigger>
          <TabsTrigger value="invitations">Invitations</TabsTrigger>
          <TabsTrigger value="limits">Limits &amp; stand-ins</TabsTrigger>
          <TabsTrigger value="review">Access review</TabsTrigger>
          <TabsTrigger value="switch">Switch-over</TabsTrigger>
        </TabsList>
        {isPending || !data ? <Skeleton className="mt-4 h-72 w-full" /> : (
          <>
            <TabsContent value="people"><PeopleTab d={data} /></TabsContent>
            <TabsContent value="roles"><MatrixTab d={data} /></TabsContent>
            <TabsContent value="requests"><RequestsTab d={data} /></TabsContent>
            <TabsContent value="invitations"><InvitationsTab d={data} /></TabsContent>
            <TabsContent value="limits"><LimitsTab d={data} /></TabsContent>
            <TabsContent value="review"><ReviewTab d={data} /></TabsContent>
            <TabsContent value="switch"><SwitchTab d={data} /></TabsContent>
          </>
        )}
      </Tabs>
    </div>
  );
}

const MODE_TEXT: Record<string, { label: string; body: string }> = {
  legacy: { label: 'Old model decides', body: 'Roles given here do nothing yet. Assign them, then start the side-by-side run on the Switch-over tab.' },
  shadow: { label: 'Side-by-side run', body: 'The old model still decides. Every difference from the new roles is being recorded on the Switch-over tab.' },
  roles: { label: 'New roles decide', body: 'Access and approvals follow the roles on this page.' },
};
function ModeBanner({ d }: { d: RoleData }) {
  const m = MODE_TEXT[d.settings.mode];
  return (
    <p className="rounded-xl border bg-card px-4 py-3 text-sm">
      <StatusPill tone={d.settings.mode === 'roles' ? 'good' : d.settings.mode === 'shadow' ? 'pending' : 'neutral'} label={m.label} className="mr-2 normal-case" />
      <span className="text-muted-foreground">{m.body}</span>
    </p>
  );
}

// ── People ───────────────────────────────────────────────────────────────────

function PeopleTab({ d }: { d: RoleData }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const person = d.people.find((p) => p.user_id === openId) ?? null;
  const unassigned = d.people.filter((p) => p.roles.length === 0 && !p.is_shared && !p.is_emergency).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Everyone who can sign in is Staff. Open a person to add the roles their job needs.
          {unassigned > 0 && ` ${unassigned} ${unassigned === 1 ? 'person has' : 'people have'} Staff only.`}
        </p>
        <ExportMenu label="Export" table={() => ({
          title: 'People and roles',
          columns: [
            { header: 'Name', value: (p: PersonAccess) => p.person_name ?? '' },
            { header: 'Email', value: (p: PersonAccess) => p.email ?? '' },
            { header: 'Today', value: (p: PersonAccess) => LEGACY_ROLE_LABEL[p.legacy_role] ?? p.legacy_role },
            { header: 'Roles', value: (p: PersonAccess) => ['Staff', ...p.roles.map((k) => roleName(d, k))].join(', ') },
            { header: 'Conflicts', value: (p: PersonAccess) => p.conflicts.join('; ') },
            { header: 'Last sign-in', value: (p: PersonAccess) => (p.last_sign_in ? formatDateTime(p.last_sign_in) : 'Never') },
          ],
          rows: d.people,
        })} />
      </div>
      <ul className="divide-y rounded-2xl border bg-card">
        {d.people.map((p) => (
          <li key={p.user_id}>
            <button type="button" onClick={() => setOpenId(p.user_id)}
              className="grid w-full gap-1 px-4 py-3 text-left hover:bg-muted/40 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_9rem] sm:items-center sm:gap-4">
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{p.person_name ?? p.email ?? 'No name'}</span>
                <span className="block text-xs text-muted-foreground">Today: {LEGACY_ROLE_LABEL[p.legacy_role] ?? p.legacy_role}</span>
              </span>
              <span className="flex flex-wrap gap-1.5">
                {p.is_shared && <StatusPill tone="pending" label="Shared login" className="normal-case" />}
                {p.is_emergency && <StatusPill tone="pending" label="Emergency account" className="normal-case" />}
                {p.roles.length === 0 && !p.is_shared && <span className="text-sm text-muted-foreground">Staff only</span>}
                {p.roles.map((k) => <StatusPill key={k} tone="info" label={roleName(d, k)} className="normal-case" />)}
                {p.conflicts.length > 0 && <StatusPill tone="bad" label="Conflict" className="normal-case" />}
              </span>
              <span className="text-xs text-muted-foreground sm:text-right">
                {p.last_sign_in ? `Signed in ${formatDate(p.last_sign_in)}` : 'Never signed in'}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <PersonRolesPanel d={d} person={person} onClose={() => setOpenId(null)} />
    </div>
  );
}

function PersonRolesPanel({ d, person, onClose }: { d: RoleData; person: PersonAccess | null; onClose: () => void }) {
  const { user } = useAuth();
  const { busy, act } = useAct();
  const [picked, setPicked] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [excReason, setExcReason] = useState('');
  const [excEnds, setExcEnds] = useState('');

  useEffect(() => {
    setPicked(person?.roles ?? []); setReason(''); setExcReason(''); setExcEnds('');
  }, [person]);

  if (!person) return <SidePanel open={false} onOpenChange={onClose} title="" children={null} />;

  const byRoles = d.settings.mode === 'roles';
  const self = person.user_id === user?.id;
  const live = d.exceptions.filter((e) => e.user_id === person.user_id && e.ends_on >= new Date().toISOString().slice(0, 10));
  const clashes = conflictsIn(picked, d.conflicts)
    .filter((c) => !live.some((e) => e.role_a === c.role_a && e.role_b === c.role_b));
  const dirty = [...picked].sort().join() !== [...person.roles].sort().join();
  const toggle = (key: string, on: boolean) => setPicked((p) => (on ? [...p, key] : p.filter((k) => k !== key)));

  const save = async () => {
    const ok = byRoles
      ? await act('save', () => db.rpc('request_access', { p_user: person.user_id, p_roles: picked, p_reason: reason.trim() || null }),
          'Request sent to the Owner')
      : await act('save', () => db.rpc('set_user_roles', { p_user: person.user_id, p_roles: picked }), `Roles saved for ${person.person_name ?? 'them'}`);
    if (ok) onClose();
  };

  return (
    <SidePanel open onOpenChange={(o) => { if (!o) onClose(); }} title={person.person_name ?? person.email ?? 'Person'} description="Roles"
      footer={<>
        <Button variant="outline" onClick={onClose}>Close</Button>
        <Button disabled={!dirty || !!busy || clashes.length > 0 || person.is_shared || (byRoles && self)} onClick={save}>
          {busy === 'save' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{byRoles ? 'Request these roles' : 'Save roles'}
        </Button>
      </>}>
      <div className="space-y-6">
        {person.is_shared && (
          <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            This is the shared company login. It cannot be given roles: give them to the named people who use it.
          </p>
        )}
        {byRoles && (
          <p className="text-sm text-muted-foreground">
            {self ? 'You cannot change your own access. Another System Administrator must request it.'
              : 'A change of roles is a request: the Owner approves it, then a System Administrator sets it from the Requests tab.'}
          </p>
        )}

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Roles</h3>
          <ul className="divide-y rounded-xl border">
            <li className="flex items-start gap-3 p-3 opacity-70">
              <Checkbox checked disabled aria-label="Staff" className="mt-0.5" />
              <span><span className="block text-sm font-medium">Staff</span>
                <span className="block text-xs text-muted-foreground">Everyone who can sign in has this.</span></span>
            </li>
            {d.roles.filter((r) => r.key !== 'staff').map((r) => (
              <li key={r.key} className="flex items-start gap-3 p-3">
                <Checkbox id={`role-${r.key}`} className="mt-0.5" checked={picked.includes(r.key)} disabled={person.is_shared}
                  onCheckedChange={(v) => toggle(r.key, v === true)} />
                <label htmlFor={`role-${r.key}`} className="cursor-pointer">
                  <span className="block text-sm font-medium">{r.name}{r.is_addon && <span className="ml-1.5 text-xs font-normal text-muted-foreground">add-on</span>}</span>
                  <span className="block text-xs text-muted-foreground">{r.purpose}{r.requires_mfa ? ' Needs the second sign-in step.' : ''}</span>
                </label>
              </li>
            ))}
          </ul>
        </section>

        {clashes.length > 0 && (
          <section className="space-y-3 rounded-xl border border-destructive/40 p-4">
            <div className="flex gap-2 text-sm">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
              <div>
                <p className="font-semibold">These roles cannot be held by one person</p>
                <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                  {clashes.map((c) => <li key={c.role_a + c.role_b}>{roleName(d, c.role_a)} with {roleName(d, c.role_b)}: {c.reason}</li>)}
                </ul>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Where the business is too small to avoid it, the Owner can allow it for a limited time. The Owner then reviews this person’s transactions.
            </p>
            <div className="space-y-2">
              <Label htmlFor="exc-reason" className="text-xs">Reason</Label>
              <Textarea id="exc-reason" rows={2} value={excReason} onChange={(e) => setExcReason(e.target.value)} />
              <Label htmlFor="exc-ends" className="text-xs">Until</Label>
              <DateInput id="exc-ends" value={excEnds} onChange={(e) => setExcEnds(e.target.value)} className="max-w-44" />
              <Button size="sm" variant="outline" disabled={!!busy || excReason.trim().length < 10 || !excEnds}
                onClick={async () => {
                  for (const c of clashes) {
                    const ok = await act('exc', () => db.rpc('grant_conflict_exception', {
                      p_user: person.user_id, p_role_a: c.role_a, p_role_b: c.role_b, p_reason: excReason.trim(), p_ends_on: excEnds,
                    }), 'Exception recorded');
                    if (!ok) break;
                  }
                }}>
                Record the Owner’s exception
              </Button>
            </div>
          </section>
        )}

        {live.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Exceptions in force</h3>
            <ul className="divide-y rounded-xl border text-sm">
              {live.map((e) => (
                <li key={e.id} className="flex items-start justify-between gap-3 p-3">
                  <span>{roleName(d, e.role_a)} with {roleName(d, e.role_b)}, until {formatDate(e.ends_on)}
                    <span className="block text-xs text-muted-foreground">{e.reason}</span></span>
                  <Button size="sm" variant="ghost" disabled={!!busy}
                    onClick={() => act('rev', () => db.rpc('revoke_conflict_exception', { p_id: e.id }), 'Exception ended')}>End</Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {byRoles && !self && (
          <section className="space-y-2">
            <Label htmlFor="req-reason" className="text-sm font-semibold">Why (for the Owner)</Label>
            <Textarea id="req-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </section>
        )}
      </div>
    </SidePanel>
  );
}

// ── What roles include ───────────────────────────────────────────────────────

function MatrixTab({ d }: { d: RoleData }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Read from the role tables. This is exactly what the portal and the database check.</p>
      <div className="grid gap-3 lg:grid-cols-2">
        {d.roles.map((r) => {
          const lines = describeRole(r.key, d.perms);
          const acts = lines.filter((l) => !l.viewOnly);
          const views = lines.filter((l) => l.viewOnly);
          const holders = d.people.filter((p) => p.roles.includes(r.key)).length;
          const clash = d.conflicts.filter((c) => c.role_a === r.key || c.role_b === r.key)
            .map((c) => roleName(d, c.role_a === r.key ? c.role_b : c.role_a));
          return (
            <div key={r.key} className="space-y-3 rounded-2xl border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <span className="font-display text-lg font-bold">{r.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{r.key === 'staff' ? 'Everyone' : `${holders} ${holders === 1 ? 'person' : 'people'}`}</span>
              </div>
              <p className="text-sm text-muted-foreground">{r.purpose}</p>
              {acts.length > 0 && (
                <ul className="space-y-1 text-sm">
                  {acts.map((l) => <li key={l.resource}><span className="font-medium">{l.resource}:</span> {l.text}</li>)}
                </ul>
              )}
              {views.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  <span className="font-medium">Can also see:</span> {views.length > 14 ? 'everything else' : views.map((l) => l.resource + (l.text.includes('own') ? ' (own)' : '')).join(', ')}.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {r.approval_tier > 0 && <>Approves up to: {d.limits.find((l) => l.tier === r.approval_tier)?.label.replace(/^Up to |^Above /, (m) => m.toLowerCase()) ?? `tier ${r.approval_tier}`}. </>}
                {r.requires_mfa && 'Second sign-in step required. '}
                {clash.length > 0 && <>Cannot be combined with: {clash.join(', ')}.</>}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Requests ─────────────────────────────────────────────────────────────────

function RequestsTab({ d }: { d: RoleData }) {
  const { busy, act } = useAct();
  if (d.requests.length === 0) {
    return <EmptyState icon={Check} tone="neutral" title="No requests waiting" body="A request appears here when someone asks for a person’s roles to change." />;
  }
  return (
    <ul className="divide-y rounded-2xl border bg-card">
      {d.requests.map((r) => (
        <li key={r.id} className="space-y-2 px-4 py-3">
          <p className="text-sm">
            <b>{nameOf(d, r.user_id)}</b>: {r.roles.length ? r.roles.map((k: string) => roleName(d, k)).join(', ') : 'Staff only'}
            <span className="block text-xs text-muted-foreground">
              Asked by {nameOf(d, r.requested_by)} on {formatDate(r.requested_at)}{r.reason ? `. ${r.reason}` : ''}
            </span>
          </p>
          {r.status === 'pending' ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Waiting for the Owner.</span>
              <Button size="sm" disabled={!!busy} onClick={() => act(r.id, () => db.rpc('decide_access_request', { p_id: r.id, p_approve: true }), 'Request approved')}>Approve</Button>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act(r.id, () => db.rpc('decide_access_request', { p_id: r.id, p_approve: false }), 'Request refused')}>Refuse</Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Approved by {nameOf(d, r.decided_by)}. A System Administrator sets it.</span>
              <Button size="sm" disabled={!!busy}
                onClick={() => act(r.id, () => db.rpc('set_user_roles', { p_user: r.user_id, p_roles: r.roles, p_request: r.id }), 'Roles set')}>Set these roles</Button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

// ── Invitations ──────────────────────────────────────────────────────────────

function InvitationsTab({ d }: { d: RoleData }) {
  const { busy, act } = useAct();
  const [email, setEmail] = useState('');
  const [roles, setRoles] = useState<string[]>([]);
  const [staffId, setStaffId] = useState(NONE);
  const [deptId, setDeptId] = useState(NONE);
  const link = (e: string) => `${window.location.origin}/auth?invite=${encodeURIComponent(e)}`;
  const clashes = conflictsIn(roles, d.conflicts);
  const copy = async (e: string) => {
    try { await navigator.clipboard.writeText(link(e)); toast({ title: 'Link copied', description: 'Send it to them. It works only for that email address.' }); }
    catch { toast({ title: 'Copy this link', description: link(e) }); }
  };

  return (
    <div className="space-y-6">
      <section className="flex items-start justify-between gap-4 rounded-2xl border bg-card p-4">
        <div className="space-y-1 text-sm">
          <Label htmlFor="public-signup" className="font-semibold">Anyone can create an account</Label>
          <p className="text-muted-foreground">
            {d.settings.public_signup
              ? 'On: the sign-in page has a “Create one” link, and new accounts wait for approval. Switch off to make joining by invitation only.'
              : 'Off: an account can be created only for an invited email address. The database refuses any other.'}
          </p>
        </div>
        <Switch id="public-signup" checked={d.settings.public_signup} disabled={!!busy}
          onCheckedChange={(v) => act('signup', () => db.rpc('set_public_signup', { p_on: v }), v ? 'Public sign-up is on' : 'Joining is now by invitation only')} />
      </section>

      <section className="space-y-3 rounded-2xl border bg-card p-4">
        <h3 className="text-sm font-semibold">Invite someone</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="inv-email">Their email address</Label>
            <Input id="inv-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="inv-staff">Staff record</Label>
            <Select value={staffId} onValueChange={setStaffId}>
              <SelectTrigger id="inv-staff"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Link later</SelectItem>
                {d.staff.filter((s) => !s.linked_user_id).map((s) => <SelectItem key={s.id} value={s.id}>{s.full_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="inv-dept">Department</Label>
            <Select value={deptId} onValueChange={setDeptId}>
              <SelectTrigger id="inv-dept"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>None</SelectItem>
                {d.departments.map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">Roles beside Staff</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {d.roles.filter((r) => r.key !== 'staff').map((r) => (
              <label key={r.key} className="flex items-center gap-2 text-sm">
                <Checkbox checked={roles.includes(r.key)} onCheckedChange={(v) => setRoles((p) => (v === true ? [...p, r.key] : p.filter((k) => k !== r.key)))} />
                {r.name}
              </label>
            ))}
          </div>
        </fieldset>
        {clashes.length > 0 && <p role="alert" className="text-sm text-destructive">{roleName(d, clashes[0].role_a)} and {roleName(d, clashes[0].role_b)} cannot be held by one person.</p>}
        <Button disabled={!!busy || !email.includes('@') || clashes.length > 0}
          onClick={async () => {
            const e = email.trim().toLowerCase();
            const ok = await act('invite', () => db.rpc('invite_user', {
              p_email: e, p_roles: roles, p_staff_profile: staffId === NONE ? null : staffId, p_department: deptId === NONE ? null : deptId,
            }), 'Invitation created');
            if (ok) { setEmail(''); setRoles([]); setStaffId(NONE); setDeptId(NONE); await copy(e); }
          }}>
          {busy === 'invite' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create invitation and copy the link
        </Button>
        <p className="text-xs text-muted-foreground">
          The portal does not send the email: send them the link. They choose their own password, confirm their email, and their roles are attached at first sign-in. An invitation lasts 14 days.
        </p>
      </section>

      {d.invitations.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Open invitations</h3>
          <ul className="divide-y rounded-2xl border bg-card">
            {d.invitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <span><b>{i.email}</b>
                  <span className="block text-xs text-muted-foreground">
                    {i.roles.length ? i.roles.map((k: string) => roleName(d, k)).join(', ') : 'Staff only'} · expires {formatDate(i.expires_at)}
                  </span></span>
                <span className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => copy(i.email)}><Copy className="mr-1.5 h-3.5 w-3.5" />Copy link</Button>
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act(i.id, () => db.rpc('cancel_invitation', { p_id: i.id }), 'Invitation cancelled')}>Cancel</Button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// ── Limits, department heads, stand-ins ──────────────────────────────────────

function LimitsTab({ d }: { d: RoleData }) {
  const { user } = useAuth();
  const { busy, act } = useAct();
  const [edit, setEdit] = useState<Record<number, string>>({});
  const [delegate, setDelegate] = useState(NONE);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { data: delegations = [] } = useQuery({
    queryKey: ['roles-access', 'delegations'],
    queryFn: async () => (await db.from('approval_delegations').select('*').is('cancelled_at', null)
      .gte('ends_on', new Date().toISOString().slice(0, 10)).order('starts_on')).data ?? [],
  });
  const top = Math.max(...d.limits.map((l) => l.tier));

  return (
    <div className="space-y-6">
      <section className="space-y-3 rounded-2xl border bg-card p-4">
        <div>
          <h3 className="text-sm font-semibold">Approval limits</h3>
          <p className="text-xs text-muted-foreground">Per transaction. Set by the Owner. An approver can decide anything up to their tier, and never their own.</p>
        </div>
        <ul className="divide-y rounded-xl border">
          {d.limits.map((l) => (
            <li key={l.tier} className="grid gap-2 p-3 sm:grid-cols-[4rem_minmax(0,1fr)_auto] sm:items-center">
              <span className="text-sm font-semibold">Tier {l.tier}</span>
              <span className="text-sm">{l.label}<span className="block text-xs text-muted-foreground">{l.approver}</span></span>
              {l.tier < top && (
                <span className="flex items-center gap-2">
                  <Input aria-label={`Tier ${l.tier} limit in naira`} inputMode="numeric" className="w-36"
                    value={edit[l.tier] ?? String(l.max_amount ?? '')}
                    onChange={(e) => setEdit((p) => ({ ...p, [l.tier]: e.target.value.replace(/[^\d]/g, '') }))} />
                  <Button size="sm" variant="outline" disabled={!!busy || !edit[l.tier] || Number(edit[l.tier]) === Number(l.max_amount)}
                    onClick={async () => { if (await act(`lim${l.tier}`, () => db.rpc('set_approval_limit', { p_tier: l.tier, p_max_amount: Number(edit[l.tier]) }), 'Limit changed')) setEdit({}); }}>
                    Save
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3 rounded-2xl border bg-card p-4">
        <div>
          <h3 className="text-sm font-semibold">Department heads</h3>
          <p className="text-xs text-muted-foreground">A head approves their own team’s leave, attendance and expense claims up to tier 1. It is not a role.</p>
        </div>
        <ul className="divide-y rounded-xl border">
          {d.departments.map((x) => (
            <li key={x.id} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_16rem] sm:items-center">
              <span className="text-sm font-medium">{x.name}</span>
              <Select value={x.head_user_id ?? NONE} disabled={!!busy}
                onValueChange={(v) => act(`head${x.id}`, () => db.rpc('set_department_head', { p_department: x.id, p_user: v === NONE ? null : v }), 'Department head saved')}>
                <SelectTrigger aria-label={`Head of ${x.name}`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No head</SelectItem>
                  {d.people.filter((p) => !p.is_shared).map((p) => <SelectItem key={p.user_id} value={p.user_id}>{p.person_name ?? p.email}</SelectItem>)}
                </SelectContent>
              </Select>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3 rounded-2xl border bg-card p-4">
        <div>
          <h3 className="text-sm font-semibold">Your stand-in</h3>
          <p className="text-xs text-muted-foreground">When you are away, name someone to approve in your place. Their approvals are marked as made for you, and they still cannot approve their own work.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_10rem_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="del-who">Stand-in</Label>
            <Select value={delegate} onValueChange={setDelegate}>
              <SelectTrigger id="del-who"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Choose a person</SelectItem>
                {d.people.filter((p) => p.user_id !== user?.id && !p.is_shared).map((p) => <SelectItem key={p.user_id} value={p.user_id}>{p.person_name ?? p.email}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5"><Label htmlFor="del-from">From</Label><DateInput id="del-from" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="del-to">To</Label><DateInput id="del-to" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></div>
          <Button disabled={!!busy || delegate === NONE || !from || !to}
            onClick={async () => { if (await act('del', () => db.rpc('set_delegation', { p_delegate: delegate, p_starts_on: from, p_ends_on: to }), 'Stand-in saved')) { setDelegate(NONE); setFrom(''); setTo(''); } }}>
            Save
          </Button>
        </div>
        {delegations.length > 0 && (
          <ul className="divide-y rounded-xl border text-sm">
            {delegations.map((x: any) => (
              <li key={x.id} className="flex items-center justify-between gap-3 p-3">
                <span>{nameOf(d, x.delegate)} stands in for {nameOf(d, x.approver)}, {formatDate(x.starts_on)} to {formatDate(x.ends_on)}</span>
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act(x.id, () => db.rpc('cancel_delegation', { p_id: x.id }), 'Stand-in ended')}>End</Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// ── Access review ────────────────────────────────────────────────────────────

function ReviewTab({ d }: { d: RoleData }) {
  const { busy, act } = useAct();
  const qc = useQueryClient();
  const { data, isPending } = useQuery({
    queryKey: ['roles-access', 'review'],
    queryFn: async () => {
      const reviews = (await db.from('access_reviews').select('*').order('started_at', { ascending: false }).limit(5)).data ?? [];
      const open = reviews.find((r: any) => !r.completed_at);
      const items = open ? (await db.from('access_review_items').select('*').eq('review_id', open.id).order('person_name')).data ?? [] : [];
      return { reviews, open, items };
    },
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['roles-access', 'review'] });
  if (isPending || !data) return <Skeleton className="h-48 w-full" />;
  const last = data.reviews.find((r: any) => r.completed_at);
  const left = data.items.filter((i: any) => !i.decision).length;

  if (!data.open) {
    return (
      <div className="space-y-4 rounded-2xl border bg-card p-5">
        <p className="text-sm">
          Every quarter the Owner goes through each person’s roles, conflicts and last sign-in, and confirms or removes them.
          {last ? ` Last completed ${formatDate(last.completed_at)}.` : ' No review has been completed yet.'}
        </p>
        <Button disabled={!!busy} onClick={async () => { if (await act('start', () => db.rpc('start_access_review'), 'Review started')) refresh(); }}>Start a review</Button>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Started {formatDate(data.open.started_at)}. {left > 0 ? `${left} still to decide.` : 'Everyone decided.'}</p>
        <Button disabled={!!busy || left > 0}
          onClick={async () => { if (await act('done', () => db.rpc('complete_access_review', { p_review: data.open.id }), 'Review completed')) refresh(); }}>Complete the review</Button>
      </div>
      <ul className="divide-y rounded-2xl border bg-card">
        {data.items.map((i: any) => (
          <li key={i.user_id} className="grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <span className="min-w-0 text-sm">
              <b>{i.person_name ?? 'No name'}</b>
              <span className="block text-xs text-muted-foreground">
                {['Staff', ...i.roles.map((k: string) => roleName(d, k))].join(', ')} · {i.last_sign_in ? `last signed in ${formatDate(i.last_sign_in)}` : 'never signed in'}
              </span>
              {i.conflicts.length > 0 && <span className="block text-xs text-destructive">{i.conflicts.join('; ')}</span>}
            </span>
            {i.decision ? (
              <StatusPill tone={i.decision === 'keep' ? 'good' : 'bad'} label={i.decision === 'keep' ? 'Confirmed' : 'Roles removed'} className="normal-case" />
            ) : (
              <span className="flex gap-2">
                <Button size="sm" variant="outline" disabled={!!busy}
                  onClick={async () => { if (await act(i.user_id, () => db.rpc('decide_access_review_item', { p_review: data.open.id, p_user: i.user_id, p_keep: true }), 'Confirmed')) refresh(); }}>Confirm</Button>
                <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={!!busy}
                  onClick={async () => { if (await act(i.user_id, () => db.rpc('decide_access_review_item', { p_review: data.open.id, p_user: i.user_id, p_keep: false }), 'Roles removed')) refresh(); }}>Remove roles</Button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Switch-over ──────────────────────────────────────────────────────────────

function SwitchTab({ d }: { d: RoleData }) {
  const { access } = useRoles();
  const { busy, act } = useAct();
  const { data: log = [] } = useQuery({
    queryKey: ['roles-access', 'shadow'],
    queryFn: async () => (await db.from('access_shadow_log').select('*').order('last_at', { ascending: false }).limit(200)).data ?? [],
  });
  const holders = (k: string) => d.people.filter((p) => p.roles.includes(k)).map((p) => p.person_name ?? p.email);
  const conflicted = d.people.filter((p) => p.conflicts.length > 0);
  const checks = useMemo(() => [
    ...(['owner', 'sysadmin', 'finance_manager'] as const).map((k) => ({
      ok: holders(k).length > 0, text: `${roleName(d, k)}: ${holders(k).join(', ') || 'nobody yet'}`,
    })),
    { ok: conflicted.length === 0, text: conflicted.length ? `Conflicting roles with no exception: ${conflicted.map((p) => p.person_name).join(', ')}` : 'No unapproved role conflicts' },
    { ok: !!d.settings.shared_user_id, text: d.settings.shared_user_id ? `Shared login marked: ${nameOf(d, d.settings.shared_user_id)}` : 'The shared company login is not marked yet (below)' },
    { ok: access.roles.some((r) => r.key === 'sysadmin'), text: 'You hold System Administrator, so you will not lock yourself out' },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [d, access]);
  const ready = checks.filter((c, i) => i !== 4).every((c) => c.ok);
  const mode = d.settings.mode;

  return (
    <div className="space-y-6">
      <section className="space-y-3 rounded-2xl border bg-card p-4">
        <h3 className="text-sm font-semibold">Before switching</h3>
        <ul className="space-y-1.5 text-sm">
          {checks.map((c) => (
            <li key={c.text} className="flex gap-2">
              {c.ok ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-label="Done" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-label="To do" />}
              {c.text}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2 border-t pt-3">
          {mode !== 'shadow' && (
            <Button variant={mode === 'legacy' ? 'default' : 'outline'} disabled={!!busy}
              onClick={() => act('mode', () => db.rpc('set_access_mode', { p_mode: 'shadow' }), 'Side-by-side run started')}>
              {mode === 'legacy' ? 'Start the side-by-side run' : 'Go back to the side-by-side run'}
            </Button>
          )}
          {mode !== 'roles' && (
            <Button variant={mode === 'shadow' ? 'default' : 'outline'} disabled={!!busy || !ready}
              onClick={() => { if (window.confirm('Switch to the new roles now? Everyone’s access and every approval will follow the roles on this page. You can switch back.')) void act('mode', () => db.rpc('set_access_mode', { p_mode: 'roles' }), 'The new roles now decide'); }}>
              Switch to the new roles
            </Button>
          )}
          {mode !== 'legacy' && (
            <Button variant="ghost" disabled={!!busy}
              onClick={() => { if (window.confirm('Go back to the old model? Each person gets their old role back.')) void act('mode', () => db.rpc('set_access_mode', { p_mode: 'legacy' }), 'Back on the old model'); }}>
              Back to the old model
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Run side by side for one pay cycle. Switch when the list below is empty or every line is one you expect.
        </p>
      </section>

      <section className="space-y-3 rounded-2xl border bg-card p-4">
        <h3 className="text-sm font-semibold">Special logins</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {([['shared', 'Shared company login', d.settings.shared_user_id, 'Shown a reminder to use a named account; cannot be given roles. Disable it in People & access once nobody has used it for 30 days.'],
             ['emergency', 'Emergency account', d.settings.emergency_user_id, 'A sealed Owner-level login for emergencies. Each use is logged and the Owners are told.']] as const).map(([k, label, value, hint]) => (
            <div key={k} className="space-y-1.5">
              <Label htmlFor={`special-${k}`}>{label}</Label>
              <Select value={value ?? NONE} disabled={!!busy}
                onValueChange={(v) => act(`sp${k}`, () => db.rpc('set_special_accounts', {
                  p_shared: k === 'shared' ? (v === NONE ? null : v) : d.settings.shared_user_id,
                  p_emergency: k === 'emergency' ? (v === NONE ? null : v) : d.settings.emergency_user_id,
                }), 'Saved')}>
                <SelectTrigger id={`special-${k}`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>None</SelectItem>
                  {d.people.map((p) => <SelectItem key={p.user_id} value={p.user_id}>{p.person_name ?? p.email}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{hint}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">What the new roles would decide differently</h3>
        {log.length === 0 ? (
          <p className="rounded-2xl border bg-card p-4 text-sm text-muted-foreground">
            {mode === 'shadow' ? 'Nothing recorded yet. Lines appear as people use the portal.' : 'Recorded during the side-by-side run.'}
          </p>
        ) : (
          <ul className="divide-y rounded-2xl border bg-card text-sm">
            {log.map((l: any) => (
              <li key={l.id} className="grid gap-1 px-4 py-2.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
                <span className="text-xs text-muted-foreground">{formatDate(l.day)}<span className="block font-medium text-foreground">{nameOf(d, l.user_id)}</span></span>
                <span className="min-w-0 break-words">
                  {l.check_key.startsWith('rule:')
                    ? <>Would be refused: {l.detail}</>
                    : <>{l.check_key.replace(/^screen:/, '')}: {l.legacy ? 'has it today, would lose it' : 'does not have it today, would gain it'}</>}
                  {l.hits > 1 && <span className="text-xs text-muted-foreground"> ({l.hits} times)</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {d.limits.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Limits in force: {d.limits.map((l) => `tier ${l.tier} ${l.max_amount ? formatNaira(Number(l.max_amount)) : 'no ceiling'}`).join(', ')}. Escalation after {plural(d.settings.escalation_days, 'day')}.
        </p>
      )}
    </div>
  );
}
