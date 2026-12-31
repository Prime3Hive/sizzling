// People & access: one place to decide who someone is (role, department,
// staff profile) and what they can reach. Access is chosen as a named level
// per area of the app; a person follows their department unless an admin
// sets something different for them.

import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Ban, Building2, Check, Loader2, Plus, RotateCcw, Search, ShieldCheck, UserRound, Users,
} from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { toast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveTable, type ResponsiveColumn } from '@/components/ui/responsive-table';
import {
  EmptyState, FilterChips, InitialsAvatar, PageHeader, SidePanel, StatusPill,
} from '@/components/shell/ui';
import { cn } from '@/lib/utils';
import { FEATURES } from '@/config/capabilities';
import { hasFeature } from '@/config/capabilities';
import type { AppRole, Module } from '@/config/modules';
import {
  FEATURE_LABEL, MODULE_ACCESS, NO_FLAGS, ROLE_EXTRAS, ROLE_INFO, ROLE_ORDER,
  accessSummary, levelOf, type AccessLevel, type Flags, type ModuleAccess,
} from '@/config/accessLevels';
import { ExportMenu } from '@/components/ExportMenu';

const db = supabase as any;
const INHERIT = '__inherit';
const NO_DEPT = '__none';

type PermRow = Flags & { module_name: string };
type Perms = Partial<Record<Module, Flags>>;

interface Person {
  user_id: string;
  name: string;
  role: AppRole;
  status: 'approved' | 'pending' | 'disabled' | 'rejected';
  hasRoleRecord: boolean;
  departmentId: string | null;
  /** Name on the linked staff record, which is also the name shown. */
  staffProfile: string | null;
  /** Department on the linked staff record; undefined when no record is linked. */
  staffDepartmentId?: string | null;
  disabledReason: string | null;
  overrides: Perms;
}

const isOff = (p: Person) => p.status === 'disabled' || p.status === 'rejected';
const STATUS_ORDER: Record<Person['status'], number> = { pending: 0, approved: 1, disabled: 2, rejected: 2 };
interface Department { id: string; name: string; description: string | null }
interface StaffProfile { id: string; full_name: string; linked_user_id: string | null; position: string | null; department_id: string | null }

const toPerms = (rows: PermRow[]): Perms =>
  Object.fromEntries(rows.map((r) => [r.module_name, {
    can_view: !!r.can_view, can_create: !!r.can_create, can_update: !!r.can_update, can_delete: !!r.can_delete,
  }]));

/** What someone can actually do in an area: their own setting, else their department's. */
const effective = (p: Person, deptPerms: Record<string, Perms>, m: Module): Flags | null =>
  p.role === 'admin'
    ? { can_view: true, can_create: true, can_update: true, can_delete: true }
    : p.overrides[m] ?? (p.departmentId ? deptPerms[p.departmentId]?.[m] ?? null : null);

export default function UserManagement() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'people';
  const setTab = (t: string) => setParams(t === 'people' ? {} : { tab: t }, { replace: true });

  // Cached, and refreshed when a sign-up is approved from the Inbox.
  const { data, isPending, error } = useQuery({
    queryKey: ['user-management'],
    queryFn: async () => {
      const [profiles, roles, depts, staff, deptPerms, userPerms] = await Promise.all([
        supabase.from('profiles').select('user_id, full_name'),
        // All columns: disabled_reason exists only after migration 20261226600000.
        supabase.from('user_roles').select('*'),
        supabase.from('departments').select('id, name, description').order('name'),
        supabase.from('staff_profiles').select('id, full_name, linked_user_id, position, department_id'),
        supabase.from('department_permissions').select('department_id, module_name, can_view, can_create, can_update, can_delete'),
        db.from('user_permissions').select('user_id, module_name, can_view, can_create, can_update, can_delete'),
      ]);
      for (const r of [profiles, roles, depts, staff, deptPerms, userPerms]) if (r.error) throw r.error;

      // Accounts that signed up but have not confirmed their email address.
      // The database hides their pending role row, so without this they would
      // be listed as people with no role. They appear once they verify.
      // (Migration 20261226400000_signup_verification; before it is applied
      // the function does not exist and nobody is left out.)
      const held = await db.rpc('fn_unverified_signups');
      const unverified = new Set<string>(held.error ? [] : ((held.data ?? []) as string[]));

      const roleBy = new Map((roles.data ?? []).map((r: any) => [r.user_id, r]));
      const staffBy = new Map((staff.data ?? []).filter((s: any) => s.linked_user_id).map((s: any) => [s.linked_user_id, s as StaffProfile]));
      const group = <T extends { module_name: string }>(rows: T[], key: (r: T) => string) => {
        const out: Record<string, T[]> = {};
        for (const r of rows) (out[key(r)] ??= []).push(r);
        return out;
      };
      const userPermsBy = group((userPerms.data ?? []) as (PermRow & { user_id: string })[], (r) => r.user_id);
      const deptPermsBy = group((deptPerms.data ?? []) as (PermRow & { department_id: string })[], (r) => r.department_id);

      const people: Person[] = (profiles.data ?? []).filter((p: any) => !unverified.has(p.user_id)).map((p: any) => {
        const r: any = roleBy.get(p.user_id);
        const sp = staffBy.get(p.user_id);
        const status = r?.role_status as string | undefined;
        return {
          user_id: p.user_id,
          // One name per person: the staff record's, once a record is linked.
          name: sp?.full_name || p.full_name || 'No name',
          role: (r?.role ?? 'employee') as AppRole,
          status: (status === 'pending' || status === 'disabled' || status === 'rejected' ? status : 'approved') as Person['status'],
          hasRoleRecord: !!r,
          departmentId: r?.department_id ?? null,
          staffProfile: sp?.full_name ?? null,
          staffDepartmentId: sp ? sp.department_id ?? null : undefined,
          disabledReason: r?.disabled_reason ?? null,
          overrides: toPerms(userPermsBy[p.user_id] ?? []),
        };
      }).sort((a: Person, b: Person) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name));

      return {
        people,
        departments: (depts.data ?? []) as Department[],
        staffProfiles: (staff.data ?? []) as StaffProfile[],
        deptPerms: Object.fromEntries(Object.entries(deptPermsBy).map(([k, v]) => [k, toPerms(v)])) as Record<string, Perms>,
      };
    },
  });

  useEffect(() => {
    if (error) toast({ title: 'Could not load people', description: (error as Error).message, variant: 'destructive' });
  }, [error]);

  const people = data?.people ?? [];
  const departments = data?.departments ?? [];
  const deptPerms = data?.deptPerms ?? {};
  const deptName = (id: string | null) => departments.find((d) => d.id === id)?.name ?? null;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['user-management'] });
    qc.invalidateQueries({ queryKey: ['user-role-data'] });
    qc.invalidateQueries({ queryKey: ['inbox'] });
  };

  const [personId, setPersonId] = useState<string | null>(null);
  const [deptId, setDeptId] = useState<string | null>(null);
  const person = people.find((p) => p.user_id === personId) ?? null;
  const dept = departments.find((d) => d.id === deptId) ?? null;

  const pendingCount = people.filter((p) => p.status === 'pending').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="People & access"
        description="Who someone is in the company, and what they can see and do."
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="people" className="gap-1.5">
            <Users className="h-4 w-4" />People
            {pendingCount > 0 && <span className="ml-1 rounded-full bg-amber-500 px-1.5 text-[11px] font-bold text-white">{pendingCount}</span>}
          </TabsTrigger>
          <TabsTrigger value="departments" className="gap-1.5"><Building2 className="h-4 w-4" />Departments</TabsTrigger>
          <TabsTrigger value="roles" className="gap-1.5"><ShieldCheck className="h-4 w-4" />What roles include</TabsTrigger>
        </TabsList>

        <HowItWorks />

        <TabsContent value="people">
          {isPending ? <Skeleton className="h-72 w-full" /> : (
            <PeopleTab people={people} departments={departments} deptName={deptName} deptPerms={deptPerms} onOpen={setPersonId} />
          )}
        </TabsContent>

        <TabsContent value="departments">
          {isPending ? <Skeleton className="h-72 w-full" /> : (
            <DepartmentsTab departments={departments} people={people} deptPerms={deptPerms}
              onOpen={setDeptId} onCreated={(id) => { refresh(); setDeptId(id); }} />
          )}
        </TabsContent>

        <TabsContent value="roles">
          <RolesTab people={people} />
        </TabsContent>
      </Tabs>

      <PersonPanel
        person={person} self={person?.user_id === user?.id}
        departments={departments} deptPerms={deptPerms} staffProfiles={data?.staffProfiles ?? []}
        onClose={() => setPersonId(null)} onSaved={refresh}
      />
      <DepartmentPanel
        dept={dept} perms={dept ? deptPerms[dept.id] ?? {} : {}}
        members={people.filter((p) => p.departmentId === deptId)}
        onClose={() => setDeptId(null)} onSaved={refresh}
        onOpenPerson={(id) => { setDeptId(null); setTab('people'); setPersonId(id); }}
      />
    </div>
  );
}

// ── How access works ─────────────────────────────────────────────────────────

function HowItWorks() {
  return (
    <ol className="my-4 grid gap-2 text-sm sm:grid-cols-3">
      {[
        ['Role', 'Staff, HR, Manager or Admin. Sets the people-side things they get, like staff records or stock approvals. Admins can do everything.'],
        ['Department', 'Sets what everyone in it can reach in Inventory, Production, Sales, Invoices, Expenses, Finance and Reports.'],
        ['Personal access', 'Only when one person needs more or less than their department. Most people won’t need any.'],
      ].map(([t, b], i) => (
        <li key={t} className="flex gap-3 rounded-xl border bg-card p-3">
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold">{i + 1}</span>
          <span><b>{t}.</b> <span className="text-muted-foreground">{b}</span></span>
        </li>
      ))}
    </ol>
  );
}

// ── People ───────────────────────────────────────────────────────────────────

/**
 * Every access setting as it is stored: one row per person and area, with the
 * four switches. This is the list to go through with the Owner when mapping
 * each person, and each "Custom" combination, to a role.
 */
function accessExport(people: Person[], departments: Department[], deptPerms: Record<string, Perms>) {
  const dept = (id: string | null) => departments.find((d) => d.id === id)?.name ?? '';
  const yn = (b: boolean) => (b ? 'Yes' : 'No');
  type Row = { who: string; kind: string; role: string; dept: string; status: string; area: string; source: string; level: string; f: Flags };
  const rows: Row[] = [];
  for (const d of departments) {
    for (const m of MODULE_ACCESS) {
      const f = deptPerms[d.id]?.[m.key];
      if (!f?.can_view && !f?.can_create && !f?.can_update && !f?.can_delete) continue;
      rows.push({ who: d.name, kind: 'Department', role: '', dept: d.name, status: '', area: m.label, source: 'Department setting', level: levelOf(m, f).label, f });
    }
  }
  for (const p of people) {
    const base = { who: p.name, kind: 'Person', role: ROLE_INFO[p.role].label, dept: dept(p.departmentId), status: STATUS_LABEL[p.status] };
    if (p.role === 'admin') {
      rows.push({ ...base, area: 'Everything', source: 'Admin role', level: 'Full control', f: { can_view: true, can_create: true, can_update: true, can_delete: true } });
      continue;
    }
    let any = false;
    for (const m of MODULE_ACCESS) {
      const own = p.overrides[m.key];
      const f = own ?? (p.departmentId ? deptPerms[p.departmentId]?.[m.key] : undefined);
      // A personal "no access" is a setting too: it overrides the department.
      if (!own && !f?.can_view) continue;
      any = true;
      rows.push({ ...base, area: m.label, source: own ? 'Personal setting' : 'From department', level: levelOf(m, f).label, f: f ?? NO_FLAGS });
    }
    if (!any) rows.push({ ...base, area: 'None', source: '', level: 'Own pay, leave and requests only', f: NO_FLAGS });
  }
  return {
    title: 'Access settings',
    subtitle: 'Every department and person, with the stored see / add / edit / delete switches',
    columns: [
      { header: 'Name', value: (r: Row) => r.who },
      { header: 'Type', value: (r: Row) => r.kind },
      { header: 'Role', value: (r: Row) => r.role },
      { header: 'Department', value: (r: Row) => r.dept },
      { header: 'Login', value: (r: Row) => r.status },
      { header: 'Area', value: (r: Row) => r.area },
      { header: 'Set by', value: (r: Row) => r.source },
      { header: 'Level', value: (r: Row) => r.level },
      { header: 'See', value: (r: Row) => yn(r.f.can_view) },
      { header: 'Add', value: (r: Row) => yn(r.f.can_create) },
      { header: 'Edit', value: (r: Row) => yn(r.f.can_update) },
      { header: 'Delete', value: (r: Row) => yn(r.f.can_delete) },
    ],
    rows,
  };
}

const STATUS_LABEL: Record<Person['status'], string> = {
  approved: 'Active', pending: 'Waiting for approval', disabled: 'Disabled', rejected: 'Sign-up rejected',
};

function PeopleTab({ people, departments, deptName, deptPerms, onOpen }: {
  people: Person[];
  departments: Department[];
  deptName: (id: string | null) => string | null;
  deptPerms: Record<string, Perms>;
  onOpen: (id: string) => void;
}) {
  const [filter, setFilter] = useState<'all' | 'pending' | 'off' | AppRole>('all');
  const [q, setQ] = useState('');
  const search = useDeferredValue(q.trim().toLowerCase());

  const shown = useMemo(() => people.filter((p) =>
    (filter === 'all' ? true
      : filter === 'pending' ? p.status === 'pending'
      : filter === 'off' ? isOff(p)
      // The role filters count people who can sign in.
      : p.role === filter && !isOff(p))
    && (!search || p.name.toLowerCase().includes(search) || (deptName(p.departmentId) ?? '').toLowerCase().includes(search))),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [people, filter, search]);

  const columns: ResponsiveColumn<Person>[] = [
    {
      key: 'who', header: 'Person', primary: true,
      cell: (p) => (
        <div className="flex min-w-0 items-center gap-3">
          <InitialsAvatar name={p.name} size={32} />
          <div className="min-w-0">
            <div className="truncate font-semibold">{p.name}</div>
            <div className="truncate text-xs text-muted-foreground">
              {ROLE_INFO[p.role].label}{deptName(p.departmentId) ? ` · ${deptName(p.departmentId)}` : ' · No department'}
            </div>
          </div>
        </div>
      ),
    },
    {
      key: 'access', header: 'Can reach',
      cell: (p) => {
        if (isOff(p)) return <span className="text-sm text-muted-foreground">Nothing: cannot sign in</span>;
        if (p.role === 'admin') return <span className="text-sm">Everything</span>;
        const s = accessSummary((m) => effective(p, deptPerms, m));
        return (
          <span className="text-sm">
            {s || <span className="text-muted-foreground">Only their own pay, leave and requests</span>}
            {Object.keys(p.overrides).length > 0 && <StatusPill tone="violet" label="Personal" className="ml-2 normal-case" />}
          </span>
        );
      },
    },
    {
      key: 'status', header: 'Status', mobileFooter: true,
      cell: (p) => (
        <span className="flex flex-wrap gap-1.5">
          {p.status === 'pending' && <StatusPill tone="pending" label="Waiting for approval" className="normal-case" />}
          {isOff(p) && <StatusPill tone="bad" label={STATUS_LABEL[p.status]} className="normal-case" />}
          {!isOff(p) && p.staffDepartmentId !== undefined && p.staffDepartmentId !== p.departmentId && (
            <StatusPill tone="neutral" label="Department differs from staff record" className="normal-case" />
          )}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <FilterChips<typeof filter> label="Filter people" value={filter} onChange={setFilter} options={[
          { value: 'all', label: 'Everyone', count: people.length },
          { value: 'pending', label: 'Waiting', count: people.filter((p) => p.status === 'pending').length },
          ...ROLE_ORDER.map((r) => ({ value: r, label: ROLE_INFO[r].label, count: people.filter((p) => p.role === r && !isOff(p)).length })),
          { value: 'off', label: 'Disabled', count: people.filter(isOff).length },
        ]} />
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input aria-label="Search people" placeholder="Search name or department" className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <ExportMenu label="Access list" table={() => accessExport(people, departments, deptPerms)} />
        </div>
      </div>
      <ResponsiveTable
        columns={columns} data={shown} rowKey={(p) => p.user_id} onRowClick={(p) => onOpen(p.user_id)}
        // A phone row is two lines: the name, then role, department and the
        // one status that needs attention. What they can reach is on their panel.
        mobileTitle={(p) => p.name}
        mobileSubtitle={(p) => <>{ROLE_INFO[p.role].label} · {deptName(p.departmentId) ?? 'No department'}</>}
        mobileCompact={(p) =>
          p.status === 'pending' ? <StatusPill tone="pending" label="Waiting" className="normal-case" />
          : isOff(p) ? <StatusPill tone="bad" label={STATUS_LABEL[p.status]} className="normal-case" />
          : null}
        emptyState={<EmptyState icon={Users} tone="neutral" title="No one matches" />}
      />
    </div>
  );
}

/** The saved level when it is one the screen no longer offers, else null. */
function customLevel(p: Person, m: ModuleAccess): AccessLevel | null {
  const own = p.overrides[m.key];
  if (!own) return null;
  const level = levelOf(m, own);
  return level.key === 'custom' ? level : null;
}

/** The choice that stands for what is saved: the department's, or a personal level. */
const savedChoice = (p: Person, m: ModuleAccess): string =>
  p.overrides[m.key] ? levelOf(m, p.overrides[m.key]).key : INHERIT;

function PersonPanel({ person, self, departments, deptPerms, staffProfiles, onClose, onSaved }: {
  person: Person | null;
  self: boolean;
  departments: Department[];
  deptPerms: Record<string, Perms>;
  staffProfiles: StaffProfile[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { user } = useAuth();
  const [role, setRole] = useState<AppRole>('employee');
  const [deptId, setDeptId] = useState(NO_DEPT);
  const [profileId, setProfileId] = useState('');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!person) return;
    setRole(person.role);
    setDeptId(person.departmentId ?? NO_DEPT);
    setProfileId('');
    setDisabling(false);
    setReason('');
    setChoices(Object.fromEntries(MODULE_ACCESS.map((m) => [m.key, savedChoice(person, m)])));
  }, [person]);

  if (!person) return <SidePanel open={false} onOpenChange={onClose} title="" children={null} />;

  const dept = deptId === NO_DEPT ? null : deptId;
  const deptName = departments.find((d) => d.id === dept)?.name;
  const unlinked = staffProfiles.filter((s) => !s.linked_user_id);

  const off = isOff(person);
  const firstName = person.name.split(' ')[0];

  // What is chosen for an area. The form's state is filled by an effect, so
  // for one render after switching person it still holds the previous
  // person's choices. A choice this person cannot have ("Custom" with nothing
  // custom saved, or a level the area does not offer) is read as their saved
  // one, never trusted: trusting it was the "reading 'hint'" crash.
  const choiceFor = (m: ModuleAccess): string => {
    const c = choices[m.key];
    if (c === INHERIT) return INHERIT;
    if (c === 'custom') return customLevel(person, m) ? 'custom' : savedChoice(person, m);
    return c && m.levels.some((l) => l.key === c) ? c : savedChoice(person, m);
  };

  const dirty = role !== person.role || dept !== person.departmentId
    || MODULE_ACCESS.some((m) => choiceFor(m) !== savedChoice(person, m));
  const personalAreas = MODULE_ACCESS.filter((m) => choiceFor(m) !== INHERIT);
  const staffDeptDiffers = person.staffDepartmentId !== undefined && person.staffDepartmentId !== dept;
  const staffDeptName = departments.find((d) => d.id === person.staffDepartmentId)?.name;

  const run = async (key: string, fn: () => Promise<void>, msg: string, close = true) => {
    setBusy(key);
    try { await fn(); toast({ title: msg }); onSaved(); if (close) onClose(); }
    catch (e) { toast({ title: 'Could not save', description: (e as Error).message, variant: 'destructive' }); }
    finally { setBusy(null); }
  };

  const save = () => run('save', async () => {
    const roleRow = { role, department_id: dept, assigned_by: user!.id, assigned_at: new Date().toISOString() };
    if (person.hasRoleRecord) {
      // An admin's own decision needs no second approval; a waiting sign-up
      // stays waiting until someone presses Approve.
      const { error } = await supabase.from('user_roles').update(roleRow).eq('user_id', person.user_id);
      if (error) throw error;
    } else {
      const { error } = await supabase.from('user_roles').insert({ ...roleRow, user_id: person.user_id, role_status: 'approved' });
      if (error) throw error;
    }

    const upserts: any[] = [];
    const clear: string[] = [];
    for (const m of MODULE_ACCESS) {
      const c = choiceFor(m);
      if (c === INHERIT) { clear.push(m.key); continue; }
      if (c === 'custom') continue;   // left as it was
      const level = m.levels.find((l) => l.key === c);
      if (level) upserts.push({ user_id: person.user_id, module_name: m.key, ...level.flags, created_by: user!.id, updated_at: new Date().toISOString() });
    }
    if (upserts.length) {
      const { error } = await db.from('user_permissions').upsert(upserts, { onConflict: 'user_id,module_name' });
      if (error) throw error;
    }
    if (clear.length) {
      const { error } = await db.from('user_permissions').delete().eq('user_id', person.user_id).in('module_name', clear);
      if (error) throw error;
    }
  }, `Saved for ${person.name}`);

  const approve = () => run('approve', async () => {
    const { error } = await supabase.from('user_roles').update({ role_status: 'approved' }).eq('user_id', person.user_id);
    if (error) throw error;
  }, `${person.name} can now sign in`, false);

  // Disable a login, or reject a sign-up that is still waiting. The database
  // decides which, ends their sessions and blocks new sign-ins.
  const disable = async () => {
    setBusy('disable');
    const { data, error } = await db.rpc('disable_user', { p_user: person.user_id, p_reason: reason.trim() || null });
    setBusy(null);
    if (error) { toast({ title: 'Could not do that', description: error.message, variant: 'destructive' }); return; }
    const rejected = data?.status === 'rejected';
    toast({
      title: rejected ? `Sign-up from ${person.name} rejected` : `${person.name} can no longer sign in`,
      description: data?.sessions_ended && data?.sign_in_updated
        ? (rejected ? undefined : 'Any open session has been ended.')
        : 'They are shut out of all data now. An open session closes within a minute.',
    });
    onSaved(); onClose();
  };

  const enable = () => run('enable', async () => {
    const { error } = await db.rpc('enable_user', { p_user: person.user_id });
    if (error) throw error;
  }, `${person.name} can sign in again`, false);

  const link = () => run('link', async () => {
    const { error } = await supabase.from('staff_profiles').update({ linked_user_id: person.user_id }).eq('id', profileId);
    if (error) throw error;
  }, 'Staff profile linked', false);

  return (
    <SidePanel
      open={!!person} onOpenChange={(o) => { if (!o) onClose(); }}
      title={person.name} description="Role, department and access"
      footer={<>
        <Button variant="outline" className="flex-1 sm:flex-none" onClick={onClose}>Close</Button>
        <Button className="flex-[2] sm:flex-none" disabled={!dirty || !!busy || off} onClick={save}>
          {busy === 'save' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save changes
        </Button>
      </>}
    >
      <div className="space-y-7">
        {person.status === 'pending' && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            <span className="min-w-0 flex-1">Waiting for approval. They can’t use the app until approved.</span>
            <span className="flex gap-2">
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setDisabling(true)}>Reject</Button>
              <Button size="sm" disabled={!!busy} onClick={approve}>
                {busy === 'approve' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-1.5 h-4 w-4" />}Approve
              </Button>
            </span>
          </div>
        )}

        {off && (
          <div className="space-y-3 rounded-xl bg-red-50 p-4 text-sm text-red-900 dark:bg-red-500/10 dark:text-red-200">
            <p>
              <b>{person.status === 'rejected' ? 'Sign-up rejected.' : 'Login disabled.'}</b>{' '}
              {firstName} cannot sign in or reach any data. Their records and history are kept.
              {person.disabledReason && <span className="mt-1 block">Reason: {person.disabledReason}</span>}
            </p>
            {!self && (
              <Button size="sm" variant="outline" disabled={!!busy} onClick={enable}>
                {busy === 'enable' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-1.5 h-4 w-4" />}
                {person.status === 'rejected' ? 'Approve after all' : 'Enable login'}
              </Button>
            )}
          </div>
        )}

        {disabling && !off && (
          <div className="space-y-3 rounded-xl border border-destructive/40 p-4">
            <div className="space-y-1.5">
              <Label htmlFor="disable-reason" className="text-sm font-semibold">
                {person.status === 'pending' ? `Reject the sign-up from ${person.name}?` : `Disable the login for ${person.name}?`}
              </Label>
              <p className="text-xs text-muted-foreground">
                {person.status === 'pending'
                  ? 'They will not be able to use the portal. You can approve them later if this was a mistake.'
                  : 'They are signed out and cannot sign in again until an admin enables the login. Nothing they recorded is removed.'}
              </p>
              <Textarea id="disable-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="Reason, for the audit log (optional)" />
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="destructive" disabled={!!busy} onClick={disable}>
                {busy === 'disable' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {person.status === 'pending' ? 'Reject sign-up' : 'Disable login'}
              </Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setDisabling(false)}>Cancel</Button>
            </div>
          </div>
        )}

        <section className="space-y-2.5">
          <h3 className="text-sm font-semibold">Role</h3>
          {self && <p className="text-xs text-muted-foreground">You can’t change your own role.</p>}
          <div role="radiogroup" aria-label="Role" className="grid gap-2">
            {ROLE_ORDER.map((r) => (
              <button key={r} type="button" role="radio" aria-checked={role === r} disabled={self}
                onClick={() => setRole(r)}
                className={cn(
                  'flex items-start gap-3 rounded-xl border p-3 text-left transition-colors disabled:opacity-60',
                  role === r ? 'border-primary bg-primary/5' : 'hover:border-foreground/30',
                )}>
                <span className={cn('mt-0.5 h-4 w-4 shrink-0 rounded-full border-2', role === r ? 'border-primary bg-primary' : 'border-muted-foreground/40')} />
                <span>
                  <span className="block text-sm font-semibold">{ROLE_INFO[r].label}</span>
                  <span className="block text-xs text-muted-foreground">{ROLE_INFO[r].summary}</span>
                </span>
              </button>
            ))}
          </div>
        </section>

        {role !== person.role && personalAreas.length > 0 && (
          <div className="space-y-2 rounded-xl bg-amber-50 p-4 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            <p>
              Changing the role does not change {firstName}’s personal access. They keep:{' '}
              <b>{personalAreas.map((m) => m.label).join(', ')}</b>.
            </p>
            <Button size="sm" variant="outline"
              onClick={() => setChoices(Object.fromEntries(MODULE_ACCESS.map((m) => [m.key, INHERIT])))}>
              Clear personal access
            </Button>
          </div>
        )}

        <section className="space-y-2">
          <Label htmlFor="person-dept" className="text-sm font-semibold">Department</Label>
          {self && <p className="text-xs text-muted-foreground">You can’t change your own department.</p>}
          <Select value={deptId} onValueChange={setDeptId} disabled={self}>
            <SelectTrigger id="person-dept"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_DEPT}>No department</SelectItem>
              {departments.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {staffDeptDiffers && (
            <p className="text-xs text-muted-foreground">
              Their staff record says <b className="text-foreground">{staffDeptName ?? 'no department'}</b>.{' '}
              {!self && (
                <button type="button" className="font-semibold text-primary hover:underline"
                  onClick={() => setDeptId(person.staffDepartmentId ?? NO_DEPT)}>
                  Use {staffDeptName ?? 'no department'}
                </button>
              )}
              {role !== 'admin' && ' The department also decides what they can reach, so check the access below before saving.'}
            </p>
          )}
        </section>

        <section className="space-y-2.5">
          <div>
            <h3 className="text-sm font-semibold">Access</h3>
            <p className="text-xs text-muted-foreground">
              {role === 'admin'
                ? 'Admins can reach everything, so there’s nothing to set here.'
                : `Each area follows ${deptName ? `the ${deptName} department` : 'their department (none set, so no access)'} unless you choose something else for ${person.name.split(' ')[0]}.`}
            </p>
          </div>
          {role !== 'admin' && (
            <div className="divide-y rounded-xl border">
              {MODULE_ACCESS.map((m) => {
                const fromDept = levelOf(m, dept ? deptPerms[dept]?.[m.key] : null);
                const choice = choiceFor(m);
                const current = customLevel(person, m);
                const result = choice === INHERIT ? fromDept
                  : (choice === 'custom' ? current : m.levels.find((l) => l.key === choice)) ?? fromDept;
                return (
                  <div key={m.key} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_12rem] sm:items-center">
                    <div className="min-w-0">
                      <div className="text-sm font-medium">{m.label}</div>
                      <div className="text-xs text-muted-foreground">{result.hint}</div>
                    </div>
                    <Select value={choice} onValueChange={(v) => setChoices((c) => ({ ...c, [m.key]: v }))}>
                      <SelectTrigger aria-label={`${m.label} access`}
                        className={cn(choice !== INHERIT && 'border-violet-400 dark:border-violet-500')}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={INHERIT}>Department: {fromDept.label}</SelectItem>
                        {m.levels.map((l) => <SelectItem key={l.key} value={l.key}>{l.label}</SelectItem>)}
                        {current && <SelectItem value="custom">Keep: {current.label}</SelectItem>}
                      </SelectContent>
                    </Select>
                  </div>
                );
              })}
            </div>
          )}
          <p className="text-xs text-muted-foreground">Changes reach them within a minute, without signing in again.</p>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Staff profile</h3>
          {person.staffProfile ? (
            <p className="flex items-center gap-2 text-sm"><UserRound className="h-4 w-4 text-primary" />Linked to {person.staffProfile}</p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">Link their login to their staff record so payslips, leave and attendance show under Me.</p>
              <div className="flex gap-2">
                <Select value={profileId} onValueChange={setProfileId}>
                  <SelectTrigger aria-label="Staff profile" className="min-w-0 flex-1"><SelectValue placeholder={unlinked.length ? 'Choose a staff profile' : 'No unlinked profiles'} /></SelectTrigger>
                  <SelectContent>
                    {unlinked.map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.full_name}{s.position ? ` (${s.position.replace(/_/g, ' ')})` : ''}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button variant="outline" disabled={!profileId || !!busy} onClick={link}>
                  {busy === 'link' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Link
                </Button>
              </div>
            </>
          )}
        </section>

        {person.status === 'approved' && !self && !disabling && (
          <section className="space-y-2 border-t pt-5">
            <h3 className="text-sm font-semibold">Login</h3>
            <p className="text-xs text-muted-foreground">
              When someone leaves, or a login may be in the wrong hands, disable it. Marking their staff record as left does this for you.
            </p>
            <Button variant="outline" className="text-destructive hover:text-destructive" disabled={!!busy} onClick={() => setDisabling(true)}>
              <Ban className="mr-2 h-4 w-4" aria-hidden />Disable login
            </Button>
          </section>
        )}
      </div>
    </SidePanel>
  );
}

// ── Departments ──────────────────────────────────────────────────────────────

function DepartmentsTab({ departments, people, deptPerms, onOpen, onCreated }: {
  departments: Department[];
  people: Person[];
  deptPerms: Record<string, Perms>;
  onOpen: (id: string) => void;
  onCreated: (id: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const create = async () => {
    if (!name.trim()) return;
    setSaving(true);
    const { data, error } = await supabase.from('departments').insert({ name: name.trim() }).select('id').single();
    setSaving(false);
    if (error) { toast({ title: 'Could not create the department', description: error.message, variant: 'destructive' }); return; }
    setName(''); setAdding(false);
    onCreated(data.id);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">Open a department to set what its people can reach.</p>
        {adding ? (
          <div className="flex gap-2">
            <Input autoFocus aria-label="Department name" placeholder="Department name" value={name}
              className="min-w-0 flex-1 sm:w-56" onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') create(); if (e.key === 'Escape') setAdding(false); }} />
            <Button onClick={create} disabled={saving || !name.trim()}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add</Button>
            <Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        ) : (
          <Button variant="outline" onClick={() => setAdding(true)}><Plus className="mr-2 h-4 w-4" />New department</Button>
        )}
      </div>

      {departments.length === 0 ? (
        <EmptyState icon={Building2} tone="neutral" title="No departments yet" body="Create one, then put people in it." />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {departments.map((d) => {
            const members = people.filter((p) => p.departmentId === d.id).length;
            const summary = accessSummary((m) => deptPerms[d.id]?.[m]);
            return (
              <button key={d.id} type="button" onClick={() => onOpen(d.id)}
                className="flex flex-col gap-2 rounded-2xl border bg-card p-4 text-left transition-colors hover:border-foreground/30">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-semibold">{d.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{members} {members === 1 ? 'person' : 'people'}</span>
                </div>
                {d.description && <span className="text-xs text-muted-foreground">{d.description}</span>}
                <span className="text-sm">{summary || <span className="text-muted-foreground">No business areas yet</span>}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function DepartmentPanel({ dept, perms, members, onClose, onSaved, onOpenPerson }: {
  dept: Department | null;
  perms: Perms;
  members: Person[];
  onClose: () => void;
  onSaved: () => void;
  onOpenPerson: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [local, setLocal] = useState<Perms>({});
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    if (!dept) return;
    setName(dept.name); setDesc(dept.description ?? ''); setLocal(perms);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dept?.id]);

  if (!dept) return <SidePanel open={false} onOpenChange={onClose} title="" children={null} />;

  // Access saves as soon as it's chosen, like a switch.
  const setLevel = async (m: (typeof MODULE_ACCESS)[number], key: string) => {
    const level = m.levels.find((l) => l.key === key);
    if (!level) return;
    const prev = local[m.key];
    setLocal((p) => ({ ...p, [m.key]: level.flags }));
    setSaving(m.key);
    const { error } = await supabase.from('department_permissions').upsert(
      { department_id: dept.id, module_name: m.key, ...level.flags },
      { onConflict: 'department_id,module_name' },
    );
    setSaving(null);
    if (error) {
      setLocal((p) => ({ ...p, [m.key]: prev ?? NO_FLAGS }));
      toast({ title: 'Could not save', description: error.message, variant: 'destructive' });
      return;
    }
    onSaved();
  };

  const detailsDirty = name.trim() !== dept.name || (desc.trim() || null) !== (dept.description || null);
  const saveDetails = async () => {
    if (!name.trim()) return;
    setSaving('details');
    const { error } = await supabase.from('departments').update({ name: name.trim(), description: desc.trim() || null }).eq('id', dept.id);
    setSaving(null);
    if (error) { toast({ title: 'Could not save', description: error.message, variant: 'destructive' }); return; }
    toast({ title: 'Department updated' });
    onSaved();
  };

  return (
    <SidePanel open={!!dept} onOpenChange={(o) => { if (!o) onClose(); }} title={dept.name} description="Department access">
      <div className="space-y-7">
        <section className="space-y-2.5">
          <div>
            <h3 className="text-sm font-semibold">What {dept.name} can reach</h3>
            <p className="text-xs text-muted-foreground">Saved as you choose. Applies to everyone in the department except admins and anyone with personal access set.</p>
          </div>
          <div className="divide-y rounded-xl border">
            {MODULE_ACCESS.map((m) => {
              const level = levelOf(m, local[m.key]);
              return (
                <div key={m.key} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_12rem] sm:items-center">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      {m.label}{saving === m.key && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
                    </div>
                    <div className="text-xs text-muted-foreground">{level.key === 'none' ? m.description : level.hint}</div>
                  </div>
                  <Select value={level.key} onValueChange={(v) => setLevel(m, v)}>
                    <SelectTrigger aria-label={`${m.label} access for ${dept.name}`}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {m.levels.map((l) => <SelectItem key={l.key} value={l.key}>{l.label}</SelectItem>)}
                      {level.key === 'custom' && <SelectItem value="custom" disabled>{level.label}</SelectItem>}
                    </SelectContent>
                  </Select>
                </div>
              );
            })}
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">People ({members.length})</h3>
          {members.length === 0 ? (
            <p className="text-sm text-muted-foreground">No one yet. Set someone’s department from the People tab.</p>
          ) : (
            <ul className="divide-y rounded-xl border">
              {members.map((p) => (
                <li key={p.user_id}>
                  <button type="button" onClick={() => onOpenPerson(p.user_id)}
                    className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted/40">
                    <InitialsAvatar name={p.name} size={28} />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <span className="text-xs text-muted-foreground">{ROLE_INFO[p.role].label}</span>
                    {Object.keys(p.overrides).length > 0 && p.role !== 'admin' && <StatusPill tone="violet" label="Personal" className="normal-case" />}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Details</h3>
          <div className="space-y-1.5">
            <Label htmlFor="dept-name">Name</Label>
            <Input id="dept-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dept-desc">Description</Label>
            <Textarea id="dept-desc" rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />
          </div>
          <Button variant="outline" disabled={!detailsDirty || !name.trim() || saving === 'details'} onClick={saveDetails}>
            {saving === 'details' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save details
          </Button>
        </section>
      </div>
    </SidePanel>
  );
}

// ── Roles ────────────────────────────────────────────────────────────────────

function RolesTab({ people }: { people: Person[] }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        A role decides the people-side things someone gets. It doesn’t open business areas like Inventory or Sales; departments do that.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        {ROLE_ORDER.map((r) => {
          const features = FEATURES.filter((f) => hasFeature(r, f));
          const count = people.filter((p) => p.role === r).length;
          return (
            <div key={r} className="space-y-3 rounded-2xl border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <span className="font-display text-lg font-bold">{ROLE_INFO[r].label}</span>
                <span className="text-xs text-muted-foreground">{count} {count === 1 ? 'person' : 'people'}</span>
              </div>
              <p className="text-sm text-muted-foreground">{ROLE_INFO[r].summary}</p>
              <ul className="grid gap-1 text-sm sm:grid-cols-2">
                {[...features.map((f) => FEATURE_LABEL[f]), ...ROLE_EXTRAS[r]].map((t) => (
                  <li key={t} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />{t}</li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}
