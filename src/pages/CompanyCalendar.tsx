// The company calendar: one month grid for everything with a date on it.
//
//   Public holidays    worked out for any year (src/lib/calendarDates.ts)
//   Recognised dates   Ramadan, Lent, Valentine's, Customer Service Week,
//                      Black Friday and the rest, worked out the same way
//   Booked events      event invoices and quotations with an event date; the
//                      database shows them only to people who can open Invoices
//   Company dates      what the company adds itself (calendar_events)
//   Birthdays          active staff
//
// A long period (Ramadan, Lent) is drawn as a stripe along the bottom of its
// days, with a label on the first and last, so a month of fasting does not
// bury everything else in the grid.

import { DateInput } from '@/components/ui/date-input';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2, Cake, CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, Flag, Pencil, Sparkles, Trash2,
  UtensilsCrossed, type LucideIcon,
} from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useRoles } from '@/hooks/useRoles';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FormSheet } from '@/components/ui/form-sheet';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState, PageHeader } from '@/components/shell/ui';
import { cn } from '@/lib/utils';
import { addDays, monthEnd, monthStart, todayLagos } from '@/lib/dates';
import { parseDob } from '@/lib/birthday';
import {
  KIND_LABEL, builtInDates, byStart, covers, daysBetween, expandCustom, mergeEntries, overlaps, weekdayOf, whenLabel,
  type CalendarEntry, type CalendarEventRow, type CalendarKind, type CustomCategory,
} from '@/lib/calendarDates';

const db = supabase as any;

// ── How each kind looks ──────────────────────────────────────────────────────

const KINDS: { kind: CalendarKind; label: string; icon: LucideIcon }[] = [
  { kind: 'holiday', label: 'Public holidays', icon: Flag },
  { kind: 'observance', label: 'Recognised dates', icon: Sparkles },
  { kind: 'event', label: 'Events', icon: UtensilsCrossed },
  { kind: 'company', label: 'Company', icon: Building2 },
  { kind: 'birthday', label: 'Birthdays', icon: Cake },
];
const ICON = Object.fromEntries(KINDS.map((k) => [k.kind, k.icon])) as Record<CalendarKind, LucideIcon>;

const CHIP: Record<CalendarKind, string> = {
  holiday: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300',
  observance: 'bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300',
  event: 'bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300',
  company: 'bg-orange-100 text-orange-800 dark:bg-orange-500/15 dark:text-orange-300',
  birthday: 'bg-pink-100 text-pink-800 dark:bg-pink-500/15 dark:text-pink-300',
};
const DOT: Record<CalendarKind, string> = {
  holiday: 'bg-red-500', observance: 'bg-violet-500', event: 'bg-blue-500', company: 'bg-orange-500', birthday: 'bg-pink-500',
};

// ── Words for dates ──────────────────────────────────────────────────────────

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const dayNum = (d: string) => Number(d.slice(8, 10));
const monthIdx = (d: string) => Number(d.slice(5, 7)) - 1;
const yearOf = (d: string) => Number(d.slice(0, 4));
const mon = (d: string) => MONTHS[monthIdx(d)].slice(0, 3);

/** "Friday, 27 November 2026" */
const longDay = (d: string) => `${DAY_NAMES[weekdayOf(d)]}, ${dayNum(d)} ${MONTHS[monthIdx(d)]} ${yearOf(d)}`;

/** "Fri 27 Nov", "5 to 9 Oct", "18 Feb to 4 Apr" */
function rangeLabel(e: CalendarEntry): string {
  if (e.start === e.end) return `${DAY_NAMES[weekdayOf(e.start)].slice(0, 3)} ${dayNum(e.start)} ${mon(e.start)}`;
  return monthIdx(e.start) === monthIdx(e.end) && yearOf(e.start) === yearOf(e.end)
    ? `${dayNum(e.start)} to ${dayNum(e.end)} ${mon(e.end)}`
    : `${dayNum(e.start)} ${mon(e.start)} to ${dayNum(e.end)} ${mon(e.end)}`;
}

/** Drawn as a stripe instead of a label on every day. */
const isLong = (e: CalendarEntry) => daysBetween(e.start, e.end) >= 7;

// ── The form for a company date ──────────────────────────────────────────────

interface FormState {
  id: string | null;
  title: string;
  starts_on: string;
  ends_on: string;
  category: CustomCategory;
  repeats_yearly: boolean;
  note: string;
}

const CATEGORY_HELP: Record<CustomCategory, string> = {
  company: 'A staff meeting, a closure, a promotion, a launch.',
  holiday: 'A holiday the government has declared, or the confirmed day of one shown as expected.',
  observance: 'Any other date worth marking.',
};

function DateForm({ state, onChange, onClose, onSave, saving }: {
  state: FormState | null;
  onChange: (s: FormState) => void;
  onClose: () => void;
  onSave: () => void;
  saving: boolean;
}) {
  const s = state;
  const ready = !!s && s.title.trim().length > 0 && !!s.starts_on && (!s.ends_on || s.ends_on >= s.starts_on);
  return (
    <FormSheet
      open={!!s}
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={s?.id ? 'Edit date' : 'Add a date'}
      description="Everyone in the company sees it on the calendar."
      footer={(
        <div className="flex w-full justify-end gap-2.5">
          <Button variant="outline" className="h-11 sm:h-10" onClick={onClose}>Cancel</Button>
          <Button className="h-11 flex-1 sm:h-10 sm:flex-none" disabled={!ready || saving} onClick={onSave}>
            {saving ? 'Saving…' : s?.id ? 'Save changes' : 'Add to calendar'}
          </Button>
        </div>
      )}
    >
      {s && (
        <div className="grid gap-5">
          <div className="grid gap-2">
            <Label htmlFor="cal-title">What is it?</Label>
            <Input id="cal-title" value={s.title} maxLength={120} placeholder="End-of-year staff party"
              onChange={(e) => onChange({ ...s, title: e.target.value })} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cal-kind">Kind</Label>
            <Select value={s.category} onValueChange={(v) => onChange({ ...s, category: v as CustomCategory })}>
              <SelectTrigger id="cal-kind"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="company">Company date</SelectItem>
                <SelectItem value="holiday">Public holiday</SelectItem>
                <SelectItem value="observance">Recognised date</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{CATEGORY_HELP[s.category]}</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="cal-start">Starts</Label>
              <DateInput id="cal-start" value={s.starts_on}
                onChange={(e) => onChange({
                  ...s, starts_on: e.target.value,
                  ends_on: s.ends_on && s.ends_on < e.target.value ? e.target.value : s.ends_on,
                })} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="cal-end">Ends</Label>
              <DateInput id="cal-end" value={s.ends_on} min={s.starts_on || undefined}
                onChange={(e) => onChange({ ...s, ends_on: e.target.value })} />
            </div>
          </div>
          <p className="-mt-3 text-xs text-muted-foreground">Leave Ends empty for a single day.</p>
          <label className="flex items-center justify-between gap-4 rounded-xl border px-4 py-3">
            <span>
              <span className="block text-sm font-semibold">Repeats every year</span>
              <span className="block text-xs text-muted-foreground">An anniversary, say. Leave off for a one-time date.</span>
            </span>
            <Switch checked={s.repeats_yearly} onCheckedChange={(v) => onChange({ ...s, repeats_yearly: v })} />
          </label>
          <div className="grid gap-2">
            <Label htmlFor="cal-note">Note (optional)</Label>
            <Textarea id="cal-note" rows={3} maxLength={500} value={s.note}
              placeholder="What people should know or prepare."
              onChange={(e) => onChange({ ...s, note: e.target.value })} />
          </div>
        </div>
      )}
    </FormSheet>
  );
}

// ── One entry, written out ───────────────────────────────────────────────────

function EntryRow({ entry, today, canManage, onEdit, onDelete, onPick }: {
  entry: CalendarEntry;
  today: string;
  canManage?: boolean;
  onEdit?: (e: CalendarEntry) => void;
  onDelete?: (e: CalendarEntry) => void;
  /** Makes the row a button that shows the entry's day in the grid. */
  onPick?: (e: CalendarEntry) => void;
}) {
  const Icon = ICON[entry.kind];
  const when = whenLabel(entry, today);
  const body = (
    <>
      <span className={cn('mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', CHIP[entry.kind])}>
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold leading-snug">{entry.title}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {KIND_LABEL[entry.kind]} · {rangeLabel(entry)}{entry.tentative ? (entry.kind === 'event' ? ' · quotation' : ' · expected') : ''}
        </span>
        {!onPick && entry.note && <span className="mt-1.5 block text-[13px] leading-relaxed text-foreground/80">{entry.note}</span>}
      </span>
      {when !== 'Past' && (
        <span className={cn(
          'shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold',
          when === 'Today' || when === 'Now' ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground',
        )}>{when}</span>
      )}
    </>
  );

  if (onPick) {
    return (
      <li>
        <button type="button" onClick={() => onPick(entry)}
          className="flex w-full items-start gap-3 rounded-xl px-2 py-2.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {body}
        </button>
      </li>
    );
  }
  return (
    <li className="rounded-xl border bg-card px-3 py-3">
      <div className="flex items-start gap-3">{body}</div>
      {(entry.href || (canManage && entry.customId)) && (
        <div className="mt-2.5 flex flex-wrap gap-2 pl-12">
          {entry.href && (
            <Button asChild variant="outline" size="sm" className="h-9">
              <Link to={entry.href}>Open invoices</Link>
            </Button>
          )}
          {canManage && entry.customId && onEdit && onDelete && (<>
            <Button variant="outline" size="sm" className="h-9" onClick={() => onEdit(entry)}>
              <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden />Edit
            </Button>
            <Button variant="outline" size="sm" className="h-9 text-destructive hover:text-destructive" onClick={() => onDelete(entry)}>
              <Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden />Remove
            </Button>
          </>)}
        </div>
      )}
    </li>
  );
}

// ── The page ─────────────────────────────────────────────────────────────────

interface BirthdayProfile { id: string; full_name: string; date_of_birth: string }
interface EventInvoice {
  id: string; event_name: string | null; customer_name: string; event_date: string;
  event_venue: string | null; number_of_guests: number | null; status: string;
}

const UPCOMING_DAYS = 120;

export default function CompanyCalendar() {
  const today = todayLagos();
  const { user } = useAuth();
  const { isAdmin, isHR, isManager, hasPermission, can } = useRoles();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const canManage = isAdmin || isHR || isManager;
  const seesAges = isAdmin || isHR;
  const seesEvents = can('invoice', 'view', hasPermission('invoices', 'view'));

  const [view, setView] = useState(() => monthStart(today));
  const [selected, setSelected] = useState(today);
  const [hidden, setHidden] = useState<Set<CalendarKind>>(() => new Set());
  const [form, setForm] = useState<FormState | null>(null);
  const [removing, setRemoving] = useState<CalendarEntry | null>(null);

  const viewYear = yearOf(view);
  const years = useMemo(() => {
    const set = new Set([viewYear - 1, viewYear, viewYear + 1, yearOf(today), yearOf(today) + 1]);
    return [...set].sort();
  }, [viewYear, today]);

  // ── What the database holds ────────────────────────────────────────────────

  const custom = useQuery({
    queryKey: ['calendar-events'],
    enabled: !!user,
    queryFn: async (): Promise<{ rows: CalendarEventRow[]; available: boolean }> => {
      const { data, error } = await db.from('calendar_events')
        .select('id, title, starts_on, ends_on, category, repeats_yearly, note')
        .order('starts_on');
      // Before the table exists the rest of the calendar still works.
      if (error) return { rows: [], available: false };
      return { rows: (data ?? []) as CalendarEventRow[], available: true };
    },
  });

  const birthdays = useQuery({
    queryKey: ['birthday-profiles'],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await db.rpc('get_birthday_profiles');
      if (error) return [] as BirthdayProfile[];
      return (data ?? []) as BirthdayProfile[];
    },
  });

  const eventsFrom = `${Math.min(viewYear, yearOf(today)) - 1}-01-01`;
  const events = useQuery({
    queryKey: ['calendar-booked-events', eventsFrom],
    enabled: !!user && seesEvents,
    queryFn: async () => {
      const { data, error } = await db.from('invoices')
        .select('id, event_name, customer_name, event_date, event_venue, number_of_guests, status')
        .eq('invoice_type', 'event').not('event_date', 'is', null).neq('status', 'cancelled')
        .gte('event_date', eventsFrom).order('event_date').limit(1000);
      if (error) return [] as EventInvoice[];
      return (data ?? []) as EventInvoice[];
    },
  });

  // ── Everything as one list ─────────────────────────────────────────────────

  const entries = useMemo(() => {
    const builtIn = years.flatMap((y) => builtInDates(y));
    const all = mergeEntries(builtIn, expandCustom(custom.data?.rows ?? [], years));

    for (const inv of events.data ?? []) {
      const date = inv.event_date.slice(0, 10);
      const quote = inv.status === 'quotation';
      const details = [
        inv.event_name ? inv.customer_name : null,
        inv.event_venue,
        inv.number_of_guests ? `${inv.number_of_guests.toLocaleString()} guests` : null,
        quote ? 'Quotation, not yet confirmed' : null,
      ].filter(Boolean).join(' · ');
      all.push({
        id: `event:${inv.id}`, kind: 'event', start: date, end: date,
        title: inv.event_name?.trim() || `Event for ${inv.customer_name}`,
        note: details || undefined, tentative: quote, href: '/business/invoices',
      });
    }

    for (const p of birthdays.data ?? []) {
      const dob = parseDob(p.date_of_birth);
      if (!dob) continue;
      for (const y of years) {
        const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
        const day = dob.month === 1 && dob.day === 29 && !leap ? 28 : dob.day;
        const date = `${y}-${String(dob.month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        all.push({
          id: `birthday:${p.id}:${y}`, kind: 'birthday', start: date, end: date,
          title: `${p.full_name}’s birthday`,
          note: seesAges && y > dob.year ? `Turns ${y - dob.year}.` : undefined,
        });
      }
    }
    return all.sort(byStart);
  }, [years, custom.data, events.data, birthdays.data, seesAges]);

  const kindsShown = KINDS.filter((k) => k.kind !== 'event' || seesEvents);
  const visible = useMemo(() => entries.filter((e) => !hidden.has(e.kind)), [entries, hidden]);

  // ── The month on screen ────────────────────────────────────────────────────

  const lastOfMonth = monthEnd(view);
  const cells = useMemo(() => {
    const lead = (weekdayOf(view) + 6) % 7; // Monday first
    const out: (string | null)[] = Array(lead).fill(null);
    for (let d = view; d <= lastOfMonth; d = addDays(d, 1)) out.push(d);
    while (out.length % 7 !== 0) out.push(null);
    return out;
  }, [view, lastOfMonth]);

  const inMonth = useMemo(() => visible.filter((e) => overlaps(e, view, lastOfMonth)), [visible, view, lastOfMonth]);
  const onDay = (date: string) => inMonth.filter((e) => covers(e, date));

  const goTo = (date: string) => { setView(monthStart(date)); setSelected(date); };
  const step = (by: number) => {
    const next = monthStart(view, by);
    setView(next);
    // Keep a day of the month in view selected: today if it is in it, else the 1st.
    setSelected(monthStart(today) === next ? today : next);
  };

  const selectedEntries = visible.filter((e) => covers(e, selected));
  const upcoming = useMemo(() => {
    const until = addDays(today, UPCOMING_DAYS);
    return visible.filter((e) => e.end >= today && e.start <= until)
      .sort((a, b) => (a.start < today ? today : a.start).localeCompare(b.start < today ? today : b.start) || byStart(a, b));
  }, [visible, today]);
  const nextHoliday = entries.find((e) => e.kind === 'holiday' && e.end >= today);
  const todays = entries.filter((e) => covers(e, today) && (e.kind !== 'event' || seesEvents));

  // ── Saving a company date ──────────────────────────────────────────────────

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['calendar-events'] });

  const save = useMutation({
    mutationFn: async (s: FormState) => {
      const row = {
        title: s.title.trim(), starts_on: s.starts_on, ends_on: s.ends_on || s.starts_on,
        category: s.category, repeats_yearly: s.repeats_yearly, note: s.note.trim() || null,
      };
      const { error } = s.id
        ? await db.from('calendar_events').update(row).eq('id', s.id)
        : await db.from('calendar_events').insert(row);
      if (error) throw error;
      return row;
    },
    onSuccess: (row) => {
      toast({ title: form?.id ? 'Date updated' : 'Added to the calendar' });
      setForm(null);
      refresh();
      goTo(row.starts_on);
    },
    onError: (e: Error) => toast({ title: 'Could not save the date', description: e.message, variant: 'destructive' }),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.from('calendar_events').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: 'Removed from the calendar' }); setRemoving(null); refresh(); },
    onError: (e: Error) => toast({ title: 'Could not remove the date', description: e.message, variant: 'destructive' }),
  });

  const openNew = () => setForm({
    id: null, title: '', starts_on: selected, ends_on: '', category: 'company', repeats_yearly: false, note: '',
  });
  const openEdit = (e: CalendarEntry) => {
    const row = custom.data?.rows.find((r) => r.id === e.customId);
    if (!row) return;
    setForm({
      id: row.id, title: row.title, starts_on: row.starts_on,
      ends_on: row.ends_on === row.starts_on ? '' : row.ends_on,
      category: row.category, repeats_yearly: row.repeats_yearly, note: row.note ?? '',
    });
  };

  const canAdd = canManage && custom.data?.available;
  const toggle = (kind: CalendarKind) => setHidden((prev) => {
    const next = new Set(prev);
    if (next.has(kind)) next.delete(kind); else next.add(kind);
    return next;
  });

  return (
    <div className="space-y-6 max-md:space-y-4">
      <PageHeader
        title="Calendar"
        description="Public holidays, recognised dates, booked events, company dates and birthdays in one place."
        actions={canAdd && (
          <Button className="h-11 sm:h-10" onClick={openNew}>
            <CalendarPlus className="mr-2 h-4 w-4" aria-hidden />Add date
          </Button>
        )}
      />

      {/* Today, and the next day off */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-2xl border bg-card p-4 sm:p-5">
          <div className="text-[13px] font-semibold text-muted-foreground">Today</div>
          <div className="mt-1 font-display text-lg font-bold sm:text-xl">{longDay(today)}</div>
          <div className="mt-1 text-sm text-muted-foreground">
            {todays.length ? todays.map((e) => e.title).join(' · ') : 'Nothing marked for today.'}
          </div>
        </div>
        <div className="rounded-2xl border bg-card p-4 sm:p-5">
          <div className="text-[13px] font-semibold text-muted-foreground">Next public holiday</div>
          {nextHoliday ? (<>
            <div className="mt-1 font-display text-lg font-bold sm:text-xl">{nextHoliday.title}</div>
            <div className="mt-1 text-sm text-muted-foreground">
              {rangeLabel(nextHoliday)} {yearOf(nextHoliday.start)} · {whenLabel(nextHoliday, today).toLowerCase()}
              {nextHoliday.tentative ? ' · expected' : ''}
            </div>
          </>) : <div className="mt-1 text-sm text-muted-foreground">None found.</div>}
        </div>
      </div>

      {/* What to show */}
      <div role="group" aria-label="Kinds of date to show"
        className="-mx-4 flex gap-2 overflow-x-auto px-4 scrollbar-none sm:mx-0 sm:flex-wrap sm:px-0">
        {kindsShown.map(({ kind, label }) => {
          const on = !hidden.has(kind);
          return (
            <button key={kind} type="button" aria-pressed={on} onClick={() => toggle(kind)}
              className={cn(
                'inline-flex h-9 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[13px] font-semibold transition-colors',
                on ? 'border-foreground/25 bg-card text-foreground' : 'border-border bg-transparent text-muted-foreground line-through decoration-muted-foreground/50',
              )}>
              <span aria-hidden className={cn('h-2.5 w-2.5 rounded-full', on ? DOT[kind] : 'bg-muted-foreground/30')} />
              {label}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-6 max-md:gap-4 lg:grid-cols-3">
        {/* ── Month ── */}
        <div className="space-y-4 lg:col-span-2">
          <section className="rounded-2xl border bg-card p-3 sm:p-5" aria-label={`${MONTHS[monthIdx(view)]} ${viewYear}`}>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="font-display text-xl font-bold">{MONTHS[monthIdx(view)]} {viewYear}</h2>
              <div className="flex gap-1.5">
                <Button variant="outline" size="icon" className="h-10 w-10 sm:h-9 sm:w-9" aria-label="Previous month" onClick={() => step(-1)}>
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </Button>
                <Button variant="outline" className="h-10 px-3 text-[13px] sm:h-9" onClick={() => goTo(today)}>Today</Button>
                <Button variant="outline" size="icon" className="h-10 w-10 sm:h-9 sm:w-9" aria-label="Next month" onClick={() => step(1)}>
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-7" aria-hidden>
              {WEEKDAYS.map((d) => (
                <div key={d} className="py-2 text-center text-xs font-semibold text-muted-foreground">{d}</div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1">
              {cells.map((date, i) => {
                if (!date) return <div key={`pad-${i}`} />;
                const all = onDay(date);
                const stripes = all.filter(isLong);
                // A long period is labelled where it starts and ends, and on the 1st so the month says what it is in.
                const labels = all.filter((e) => !isLong(e) || e.start === date || e.end === date || date === view);
                const isToday = date === today;
                const isSelected = date === selected;
                const off = all.some((e) => e.kind === 'holiday');
                const weekend = [0, 6].includes(weekdayOf(date));
                return (
                  <button
                    key={date}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${longDay(date)}${all.length ? `: ${all.map((e) => e.title).join(', ')}` : ''}`}
                    onClick={() => setSelected(date)}
                    className={cn(
                      'relative flex min-h-[54px] flex-col items-stretch overflow-hidden rounded-lg border p-1 pb-2 text-left transition-colors sm:min-h-[92px] sm:p-1.5 sm:pb-2.5',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      off ? 'border-red-200 bg-red-50/70 dark:border-red-500/25 dark:bg-red-500/10'
                        : weekend ? 'border-transparent bg-muted/40' : 'border-transparent',
                      isSelected ? 'border-foreground/60' : 'hover:border-foreground/20',
                    )}
                  >
                    <span className={cn(
                      'inline-flex h-6 min-w-6 items-center justify-center self-start rounded-full px-1 text-xs font-bold tabular-nums',
                      isToday ? 'bg-primary text-primary-foreground' : off ? 'text-red-700 dark:text-red-300' : 'text-foreground',
                    )}>{dayNum(date)}</span>

                    {/* Phones: dots. Names don't fit a 44px cell; the day panel below spells them out. */}
                    {labels.length > 0 && (
                      <span className="mt-1 flex flex-wrap gap-0.5 px-0.5 sm:hidden" aria-hidden>
                        {labels.slice(0, 4).map((e) => <span key={e.id} className={cn('h-1.5 w-1.5 rounded-full', DOT[e.kind])} />)}
                      </span>
                    )}
                    <span className="mt-1 hidden flex-col gap-0.5 sm:flex" aria-hidden>
                      {labels.slice(0, 2).map((e) => (
                        <span key={e.id} className={cn('truncate rounded px-1 py-0.5 text-[11px] font-semibold leading-tight', CHIP[e.kind])}>
                          {isLong(e) && e.end === date && e.start !== date ? `${e.title} ends` : e.title}
                        </span>
                      ))}
                      {labels.length > 2 && (
                        <span className="px-1 text-[11px] font-semibold text-muted-foreground">+{labels.length - 2} more</span>
                      )}
                    </span>

                    {stripes.length > 0 && (
                      <span className="absolute inset-x-0 bottom-0 flex flex-col" aria-hidden>
                        {stripes.slice(0, 2).map((e) => <span key={e.id} className={cn('h-1', DOT[e.kind], 'opacity-70')} />)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          {/* ── The day picked ── */}
          <section className="rounded-2xl border bg-card p-4 sm:p-5" aria-live="polite">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold">{longDay(selected)}</h2>
              {canAdd && (
                <Button variant="outline" size="sm" className="h-9" onClick={openNew}>
                  <CalendarPlus className="mr-1.5 h-3.5 w-3.5" aria-hidden />Add a date here
                </Button>
              )}
            </div>
            {selectedEntries.length ? (
              <ul className="mt-3 grid gap-2.5">
                {selectedEntries.map((e) => (
                  <EntryRow key={e.id} entry={e} today={today} canManage={canManage} onEdit={openEdit} onDelete={setRemoving} />
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">Nothing on this day.</p>
            )}
          </section>
        </div>

        {/* ── Coming up ── */}
        <section className="rounded-2xl border bg-card p-4 sm:p-5 lg:self-start">
          <h2 className="font-display text-lg font-bold">Coming up</h2>
          <p className="text-xs text-muted-foreground">The next four months. Pick one to see it in the month.</p>
          {upcoming.length ? (
            <ul className="-mx-2 mt-2 grid max-h-[720px] gap-0.5 overflow-y-auto">
              {upcoming.map((e) => (
                <EntryRow key={e.id} entry={e} today={today} onPick={(x) => goTo(x.start < today ? today : x.start)} />
              ))}
            </ul>
          ) : (
            <EmptyState icon={CalendarDays} tone="neutral" title="Nothing coming up"
              body="Turn a kind of date back on above to see it here." className="py-8" />
          )}
        </section>
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">
        Public holidays are Nigeria’s. Ramadan, the two Eids and Eid-el-Maulud follow the moon: they are shown on the
        expected day and can move by a day once the sighting is announced.
        {canManage && custom.data?.available && ' When the day is confirmed, add it as a public holiday with the same name and it replaces the expected one.'}
        {canManage && custom.data && !custom.data.available && ' Adding company dates needs the database update 20261231100000_company_calendar, which has not been applied yet.'}
      </p>

      <DateForm state={form} onChange={setForm} onClose={() => setForm(null)} saving={save.isPending}
        onSave={() => { if (form) save.mutate(form); }} />

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => { if (!o) setRemoving(null); }}
        title={`Remove “${removing?.title ?? ''}”?`}
        description={custom.data?.rows.find((r) => r.id === removing?.customId)?.repeats_yearly
          ? 'It repeats every year, and is removed from every year.'
          : 'It is taken off the calendar for everyone.'}
        confirmLabel="Remove"
        onConfirm={() => { if (removing?.customId) remove.mutate(removing.customId); }}
      />
    </div>
  );
}
