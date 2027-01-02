import { isValidElement, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { format, formatDistanceToNow, parseISO } from 'date-fns';
import {
  CalendarCheck, CalendarDays, CheckCircle2, ChevronRight, Inbox as InboxIcon, Package, Plus, Receipt, Search, Users,
} from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useRoles } from '@/hooks/useRoles';
import { useInbox, type InboxKind } from '@/hooks/useInbox';
import { useMySummary } from '@/hooks/useMySummary';
import { useProfitAndLoss, useCashCollected, totalCost, monthChange } from '@/hooks/useProfitAndLoss';
import { useReceivables } from '@/hooks/useReceivables';
import { summariseAgeing } from '@/lib/invoiceAgeing';
import { needsReorder } from '@/lib/stockStatus';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatNairaShort, formatNairaCompact } from '@/lib/currency';
import { USAGE_MOVEMENT_TYPES } from '@/lib/stockUsage';
import { formatLongDate, todayLagos } from '@/lib/dates';
import { CASUAL_LIMIT } from '@/lib/leave';
import { weekStartOf } from '@/lib/attendance';
import { cn } from '@/lib/utils';
import { openCommandPalette } from '@/components/shell/CommandPalette';
import { useMe } from '@/components/shell/useNavAccess';
import { InitialsAvatar, Meter, StatTile, StatusPill } from '@/components/shell/ui';
import { WeekDots } from '@/components/shell/WeekDots';
import { Grow } from '@/components/charts/ChartMotion';

const db = supabase as any;

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function Greeting({ name, actions }: { name: string; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <div className="text-sm font-medium text-muted-foreground">{formatLongDate(todayLagos())}</div>
        <h1 className="mt-1 font-display text-[1.75rem] font-bold leading-tight sm:text-[2.125rem]">
          {greeting()}, {name}
        </h1>
      </div>
      {/* On a phone the tab bar's ＋ New does this job, one thumb away. */}
      {actions && <div className="flex flex-wrap gap-2.5 max-lg:hidden">{actions}</div>}
    </div>
  );
}

const APPROVAL_NOUN: Record<InboxKind, string> = {
  expense: 'expenses', leave: 'leave', attendance: 'attendance', inventory: 'stock', production: 'production', signup: 'sign-ups',
};

const isCalm = (c: React.ReactNode) => isValidElement<{ calm?: boolean }>(c) && !!c.props.calm;

function AttentionCard({ to, icon: Icon, title, sub, hot, tone }: {
  to: string; icon: React.ElementType; title: string; sub: string; hot?: boolean;
  tone: 'brand' | 'green' | 'red' | 'blue';
  /** Nothing to do here. Calm cards are gathered into one line under the others. */
  calm?: boolean;
}) {
  const iconTone = {
    brand: 'bg-primary text-primary-foreground',
    green: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300',
    red: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300',
    blue: 'bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300',
  }[tone];
  return (
    <Link
      to={to}
      className={cn(
        'flex items-center gap-4 rounded-2xl border p-4 transition-colors sm:p-5',
        hot ? 'border-orange-200 bg-brand-soft dark:border-orange-500/30' : 'bg-card hover:border-orange-300',
      )}
    >
      <span className={cn('inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', iconTone)}>
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[17px] font-bold [overflow-wrap:anywhere]">{title}</span>
        <span className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{sub}</span>
      </span>
      <ChevronRight className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  );
}

// ── Revenue chart: one series, so no legend; the title names it ──────────────

function RevenueChart({ data }: { data: { label: string; value: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  // A round top for the axis so the gridlines land on readable numbers.
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step;
  const PLOT = 180;

  return (
    <div className="relative mt-5 h-[224px]">
      {[0, 0.5, 1].map((f) => (
        <div key={f} className="absolute left-12 right-0" style={{ bottom: 24 + f * PLOT }}>
          <div className={cn('border-t', f === 0 ? 'border-foreground/25' : 'border-dashed border-border')} />
          <span className="absolute -left-12 w-10 -translate-y-1/2 text-right text-[11.5px] tabular-nums text-muted-foreground">
            {formatNairaShort(top * f)}
          </span>
        </div>
      ))}
      <div className="absolute bottom-[25px] left-16 right-2 flex items-end gap-3 sm:gap-6" style={{ height: PLOT }}>
        {data.map((d, i) => {
          const h = Math.max(2, Math.round((d.value / top) * PLOT));
          const on = hover === i;
          return (
            <div
              key={d.label}
              className="relative flex h-full flex-1 flex-col items-center justify-end"
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              tabIndex={0}
              aria-label={`${d.label}: ${formatNairaCompact(d.value)}`}
            >
              {on && (
                <span className="absolute z-10 mb-2 whitespace-nowrap rounded-lg bg-foreground px-2.5 py-1.5 text-xs font-semibold tabular-nums text-background"
                  style={{ bottom: h }}>
                  {d.label} · {formatNairaCompact(d.value)}
                </span>
              )}
              <Grow
                from="bottom"
                order={i}
                className={cn('w-full max-w-[52px] rounded-t', on ? 'bg-primary' : 'bg-orange-500')}
                style={{ height: h }}
              />
            </div>
          );
        })}
      </div>
      <div className="absolute bottom-0 left-16 right-2 flex gap-3 sm:gap-6">
        {data.map((d) => (
          <span key={d.label} className="flex-1 text-center text-xs font-semibold text-muted-foreground">{d.label}</span>
        ))}
      </div>
      <table className="sr-only">
        <caption>Revenue by month</caption>
        <tbody>
          {data.map((d) => <tr key={d.label}><th>{d.label}</th><td>{formatNairaCompact(d.value)}</td></tr>)}
        </tbody>
      </table>
    </div>
  );
}

// ── Recent activity: the person's own notifications ──────────────────────────

function RecentActivity() {
  const { user } = useAuth();
  const { data = [], isLoading } = useQuery({
    queryKey: ['notifications', user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('notifications').select('*').eq('user_id', user!.id)
        .order('created_at', { ascending: false }).limit(20);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!user,
  });

  return (
    <section className="flex flex-col rounded-2xl border bg-card p-5 sm:p-6">
      <h2 className="mb-2 text-base font-bold">Recent activity</h2>
      {isLoading ? (
        <div className="space-y-3 pt-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
      ) : data.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">Nothing new. Approvals, requests and updates will show up here.</p>
      ) : (
        <ul>
          {data.slice(0, 6).map((n: any) => (
            <li key={n.id} className="flex gap-3 border-t py-2.5 first:border-t-0">
              <InitialsAvatar name={n.title} size={32} square />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[13.5px] font-semibold leading-snug [overflow-wrap:anywhere]">{n.title}</span>
                <span className="line-clamp-2 text-[12.5px] text-muted-foreground [overflow-wrap:anywhere]">{n.message}</span>
                <span className="text-xs text-muted-foreground">
                  {formatDistanceToNow(parseISO(n.created_at), { addSuffix: true })}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ── Lead home: admin, manager, HR ────────────────────────────────────────────

interface HomeSummary {
  finance: {
    months: { month: string; revenue: number; cost: number }[];
    to_date: { revenue: number; cost: number };
    last_to_date: { revenue: number; cost: number };
    cash: number;
    receivables: Record<string, number>;
  } | null;
  payroll: { pending_amount: number; pending_count: number } | null;
  stock: { low_count: number; low_names: string[] } | null;
}

/**
 * Home's figures in one request (fn_home_summary, migration 20270102200000).
 * `data` is null when the database does not have the function yet; the
 * separate requests below then run instead.
 */
function useHomeSummary(enabled: boolean) {
  return useQuery<HomeSummary | null>({
    queryKey: ['home-summary'],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await db.rpc('fn_home_summary');
      if (error) {
        if (error.code === 'PGRST202') return null;
        throw error;
      }
      return (data ?? null) as HomeSummary | null;
    },
  });
}

function useFinanceSnapshot(enabled: boolean, withPayroll: boolean, summary: ReturnType<typeof useHomeSummary>) {
  // The separate requests run only when the one-call summary is not there.
  const fallback = enabled && !summary.isPending && !summary.data?.finance;
  const now = new Date();
  const sixAgo = format(new Date(now.getFullYear(), now.getMonth() - 5, 1), 'yyyy-MM-dd');
  const monthStart = format(new Date(now.getFullYear(), now.getMonth(), 1), 'yyyy-MM-dd');
  const today = format(now, 'yyyy-MM-dd');
  // The same days of last month, so the month so far is compared like with
  // like. The 31st against a 30-day month stops at that month's last day.
  const lastStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastDays = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  const lastSameDay = format(new Date(lastStart.getFullYear(), lastStart.getMonth(), Math.min(now.getDate(), lastDays)), 'yyyy-MM-dd');

  // Revenue, spend and cash come from the ledger, like every finance page;
  // what customers owe comes from the one receivables function.
  const pl = useProfitAndLoss(sixAgo, today, fallback);
  const plToDate = useProfitAndLoss(monthStart, today, fallback);
  const plLastToDate = useProfitAndLoss(format(lastStart, 'yyyy-MM-dd'), lastSameDay, fallback);
  const cashIn = useCashCollected(monthStart, today, fallback);
  const owed = useReceivables(fallback);

  const q = useQuery({
    queryKey: ['home-finance', withPayroll],
    queryFn: async () => {
      const [outstanding, payroll] = await Promise.all([
        db.from('invoices')
          .select('status, payment_status, total_amount, amount_paid, amount_credited, issue_date, due_date, payment_terms_days')
          .eq('status', 'invoice').in('payment_status', ['unpaid', 'partial']),
        withPayroll
          ? supabase.from('payroll_records').select('net_pay, status').eq('status', 'pending').is('cancelled_at', null)
          : Promise.resolve({ data: [] as any[] }),
      ]);
      if ((outstanding as any).error) throw (outstanding as any).error;
      return {
        outstanding: (outstanding.data ?? []) as any[],
        payroll: ((payroll as any).data ?? []) as any[],
      };
    },
    enabled: fallback,
  });

  return useMemo(() => {
    const months = Array.from({ length: 6 }, (_, i) => {
      const m = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1);
      return { y: m.getFullYear(), m: m.getMonth(), label: format(m, 'MMM') };
    });
    const sameMonth = (iso: string, y: number, m: number) => Number(iso.slice(0, 4)) === y && Number(iso.slice(5, 7)) - 1 === m;

    const f = summary.data?.finance;
    if (f) {
      const row = (y: number, m: number) => f.months.find((r) => sameMonth(String(r.month), y, m));
      const r = f.receivables ?? {};
      const thisRow = row(now.getFullYear(), now.getMonth());
      return {
        revenue: months.map(({ y, m, label }) => ({ label, value: Number(row(y, m)?.revenue ?? 0) })),
        thisRevenue: Number(thisRow?.revenue ?? 0),
        thisSpend: Number(thisRow?.cost ?? 0),
        revenueToDate: Number(f.to_date.revenue), lastRevenueToDate: Number(f.last_to_date.revenue),
        spendToDate: Number(f.to_date.cost), lastSpendToDate: Number(f.last_to_date.cost),
        receivables: Number(r.total ?? 0),
        overdue: Number(r.overdue_count ?? 0), overdueAmount: Number(r.overdue_amount ?? 0),
        over30: Number(r.over_30_count ?? 0), over30Amount: Number(r.over_30_amount ?? 0),
        over90: Number(r.over_90_count ?? 0), over90Amount: Number(r.over_90_amount ?? 0),
        payrollPending: Number(summary.data?.payroll?.pending_amount ?? 0),
        payrollCount: Number(summary.data?.payroll?.pending_count ?? 0),
        cash: Number(f.cash ?? 0),
      };
    }

    const d = q.data;
    if (!d || owed.isPending) return null;
    const glRow = (y: number, m: number) => pl.rows.find((r) => sameMonth(r.month, y, m));
    const revenue = months.map(({ y, m, label }) => ({ label, value: glRow(y, m)?.revenue ?? 0 }));
    const thisRow = glRow(now.getFullYear(), now.getMonth());
    // Overdue is counted one way everywhere: past the due date with a balance
    // still owed (src/lib/invoiceAgeing.ts, and the database function).
    const ageing = summariseAgeing(d.outstanding, todayLagos());
    const late = owed.data?.overdue;
    const b = ageing.buckets;
    return {
      revenue,
      thisRevenue: thisRow?.revenue ?? 0,
      thisSpend: thisRow ? totalCost(thisRow) : 0,
      revenueToDate: plToDate.totals.revenue, lastRevenueToDate: plLastToDate.totals.revenue,
      spendToDate: totalCost(plToDate.totals), lastSpendToDate: totalCost(plLastToDate.totals),
      // Invoices, unpaid sales and NJC supplies together: the figure Finance shows.
      receivables: owed.data?.total ?? ageing.outstanding,
      overdue: late?.count ?? ageing.overdueCount,
      overdueAmount: late?.amount ?? ageing.overdueAmount,
      over30: late?.over30Count ?? b.d31_60.count + b.d61_90.count + b.d90_plus.count,
      over30Amount: late?.over30Amount ?? b.d31_60.amount + b.d61_90.amount + b.d90_plus.amount,
      over90: late?.over90Count ?? b.d90_plus.count,
      over90Amount: late?.over90Amount ?? b.d90_plus.amount,
      payrollPending: d.payroll.reduce((s, r) => s + Number(r.net_pay), 0),
      payrollCount: d.payroll.length,
      cash: cashIn.data ?? 0,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary.data, q.data, pl.rows, plToDate.rows, plLastToDate.rows, cashIn.data, owed.data, owed.isPending]);
}

function LeadHome() {
  const me = useMe();
  const { isAdmin, isManager, isHR, canFeature, hasPermission, can } = useRoles();
  const { canApproveAnything, waiting, myPending } = useInbox();
  // Company money is loaded only for people allowed to see it: nothing is
  // fetched and then hidden.
  const financials = can('financial_report', 'view', isAdmin || isManager, true);
  const canSeeStock = can('item', 'view', isAdmin || hasPermission('inventory', 'view'));
  const summary = useHomeSummary(financials || canSeeStock);
  const fin = useFinanceSnapshot(financials, can('payroll', 'view', isAdmin, true), summary);
  const monthName = format(new Date(), 'MMMM');

  const summaryStock = summary.data?.stock;
  const { data: lowList = [] } = useQuery({
    queryKey: ['home-low-stock'],
    queryFn: async () => {
      // Same rule as the Inventory page and the Finance overview.
      const { data } = await (supabase as any).from('skus').select('name, stock_quantity, reorder_level').eq('is_archived', false);
      return (data ?? []).filter((s: any) => needsReorder(s));
    },
    // Only when the one-call summary did not bring the stock line.
    enabled: canSeeStock && !summary.isPending && !summaryStock,
  });
  const lowCount = summaryStock ? Number(summaryStock.low_count) : lowList.length;
  const lowNames: string[] = summaryStock ? summaryStock.low_names : lowList.slice(0, 3).map((s: any) => s.name);

  // Stock figures are only right while usage keeps being recorded. Days since
  // the last usage, counted the way Inventory > Analytics counts it.
  const { data: daysSinceUsage = null } = useQuery<number | null>({
    queryKey: ['home-last-usage'],
    queryFn: async () => {
      const { data, error } = await (supabase as any).from('inventory_movements')
        .select('occurred_on')
        .in('movement_type', [...USAGE_MOVEMENT_TYPES])
        .order('occurred_on', { ascending: false }).limit(1);
      if (error) return null;
      const last = data?.[0]?.occurred_on;
      if (!last) return null;
      return Math.round((Date.parse(todayLagos()) - Date.parse(last)) / 86_400_000);
    },
    enabled: canSeeStock,
    staleTime: 5 * 60_000,
  });

  // HR marks the week; show where this week stands for them.
  const weekStart = weekStartOf(new Date());
  const { data: thisWeek } = useQuery({
    queryKey: ['attendance-week', weekStart],
    queryFn: async () => {
      const { data } = await db.from('attendance_weeks')
        .select('id, week_start, week_end, status, hr_comment, submitted_at, reviewed_at, review_note')
        .eq('week_start', weekStart).maybeSingle();
      return data ?? null;
    },
    enabled: canFeature('mark_attendance') && !canFeature('approve_attendance'),
  });

  const attendanceWaiting = waiting.filter((w) => w.kind === 'attendance').length;
  const stockWaiting = waiting.filter((w) => w.kind === 'inventory').length;

  const cards: React.ReactNode[] = [];
  if (canApproveAnything) {
    const n = waiting.length;
    const kinds = Array.from(new Set(waiting.map((w) => w.kind)));
    cards.push(
      <AttentionCard key="inbox" to="/inbox" icon={InboxIcon} tone="brand" hot={n > 0} calm={n === 0}
        title={n === 0 ? 'No approvals waiting' : `${n} approval${n === 1 ? '' : 's'} waiting`}
        sub={n === 0 ? 'You’re all caught up' : kinds.map((k) => APPROVAL_NOUN[k]).join(', ')} />,
    );
  } else {
    cards.push(
      <AttentionCard key="mine" to="/inbox" icon={InboxIcon} tone="brand"
        title={myPending.length ? `${myPending.length} of your requests pending` : 'No requests pending'}
        sub="Leave, expenses and stock you’ve asked for" />,
    );
  }
  if (canFeature('approve_attendance')) {
    cards.push(
      <AttentionCard key="att" to={attendanceWaiting ? '/inbox?kind=attendance' : '/attendance?tab=weeks'} icon={CalendarCheck} tone="green" calm={!attendanceWaiting}
        title={attendanceWaiting ? `${attendanceWaiting} attendance week${attendanceWaiting === 1 ? '' : 's'} to publish` : 'Attendance is up to date'}
        sub={attendanceWaiting ? 'Submitted by HR · ready to approve' : 'No submitted weeks waiting'} />,
    );
  } else if (canFeature('mark_attendance')) {
    const st = thisWeek?.status ?? 'draft';
    cards.push(
      <AttentionCard key="att" to="/attendance" icon={CalendarCheck} tone="green"
        title={st === 'submitted' ? 'This week is with the admin' : st === 'approved' ? 'This week is published' : st === 'rejected' ? 'This week was sent back' : 'Mark this week’s attendance'}
        sub={`Week of ${format(parseISO(weekStart), 'd MMM')}`} />,
    );
  }
  if (canSeeStock) {
    cards.push(
      <AttentionCard key="stock" to="/business/inventory" icon={Package} tone="red" calm={!lowCount}
        title={lowCount ? `${lowCount} item${lowCount === 1 ? '' : 's'} below reorder level` : 'Stock levels are healthy'}
        sub={lowCount ? lowNames.join(', ') : 'Nothing below its reorder level'} />,
    );
    if (daysSinceUsage != null && daysSinceUsage >= 7) {
      cards.push(
        <AttentionCard key="usage" to="/business/inventory" icon={Package} tone="red" hot
          title={`No stock usage recorded for ${daysSinceUsage} days`}
          sub="Do a stock count, or record what was used, so stock and cost stay right" />,
      );
    }
  } else if (isManager && stockWaiting) {
    cards.push(
      <AttentionCard key="stockreq" to="/inbox?kind=inventory" icon={Package} tone="red"
        title={`${stockWaiting} stock request${stockWaiting === 1 ? '' : 's'}`} sub="Waiting for your approval" />,
    );
  } else if (isHR) {
    cards.push(
      <AttentionCard key="people" to="/people" icon={Users} tone="blue" title="Staff directory" sub="Profiles, contacts and who is off today" />,
    );
  }

  // Invoices past their due date belong in the list of things to act on.
  if (financials && fin && fin.overdue > 0) {
    cards.push(
      <AttentionCard key="overdue" to="/business/invoices" icon={Receipt} tone="red" hot
        title={`${fin.overdue} invoice${fin.overdue === 1 ? '' : 's'} overdue · ${formatNairaShort(fin.overdueAmount)}`}
        sub={fin.over90
          ? `${formatNairaShort(fin.over90Amount)} is more than 90 days old (${fin.over90} invoice${fin.over90 === 1 ? '' : 's'})`
          : fin.over30
            ? `${fin.over30} more than 30 days past due (${formatNairaShort(fin.over30Amount)})`
            : 'Past their due date'} />,
    );
  }

  // The month so far against the same days of last month. No badge when
  // either side is empty, as on the 1st before anything is sold.
  const sales = fin ? monthChange(fin.revenueToDate, fin.lastRevenueToDate, 'same days last month') : null;
  const spend = fin ? monthChange(fin.spendToDate, fin.lastSpendToDate, 'same days last month') : null;

  return (
    <div className="flex flex-col gap-7">
      <Greeting
        name={me.firstName}
        actions={<>
          <Button variant="outline" className="h-10" onClick={openCommandPalette}>
            <Search className="mr-2 h-4 w-4" aria-hidden /> Jump to…
          </Button>
          {hasPermission('budgets', 'create') ? (
            <Button asChild className="h-10"><Link to="/expenses?new=1"><Plus className="mr-2 h-4 w-4" aria-hidden />New expense</Link></Button>
          ) : (
            <Button asChild className="h-10"><Link to="/staff-portal?tab=leave"><Plus className="mr-2 h-4 w-4" aria-hidden />Request leave</Link></Button>
          )}
        </>}
      />

      <section aria-label="Needs your attention" className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2 xl:grid-cols-3">
        {cards.filter((c) => !isCalm(c))}
      </section>
      {cards.some(isCalm) && (
        <p className="-mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
          {cards.filter(isCalm).map((c, i) => {
            const p = (c as React.ReactElement<{ to: string; title: string }>).props;
            return (
              <span key={p.to + p.title} className="inline-flex items-center gap-2">
                {i > 0 && <span aria-hidden>·</span>}
                <Link to={p.to} className="underline-offset-2 hover:text-foreground hover:underline">{p.title}</Link>
              </span>
            );
          })}
        </p>
      )}

      {financials && (
        <section className="flex flex-col gap-3.5">
          <div className="flex items-baseline justify-between">
            <h2 className="text-base font-bold">{monthName} at a glance</h2>
            {isAdmin && <Link to="/finance/overview" className="text-sm font-semibold text-primary hover:underline">Full overview</Link>}
          </div>
          {!fin ? (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[120px] rounded-2xl" />)}</div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
              <StatTile label="Revenue" value={formatNairaCompact(fin.thisRevenue)}
                sub={sales ? <b className={sales.up ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}>{sales.text}</b> : 'Net of VAT'} />
              <StatTile label="Expenses" value={formatNairaCompact(fin.thisSpend)}
                sub={spend ? <b className={spend.up ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}>{spend.text}</b> : 'Costs, payroll and commission'} />
              {isAdmin ? (
                <StatTile label="Payroll awaiting payment" value={formatNairaCompact(fin.payrollPending)}
                  sub={`${fin.payrollCount} payslip${fin.payrollCount === 1 ? '' : 's'} pending`} />
              ) : (
                <StatTile label="Cash collected" value={formatNairaCompact(fin.cash)} sub="Payments received this month" />
              )}
              <StatTile label="Receivables" value={formatNairaCompact(fin.receivables)}
                sub={fin.overdue
                  ? <><b className="text-red-700 dark:text-red-400">{fin.overdue}</b> invoice{fin.overdue === 1 ? '' : 's'} overdue{fin.over30 ? `, ${fin.over30} over 30 days` : ''}</>
                  : 'No invoice overdue'} />
            </div>
          )}
        </section>
      )}

      <div className={cn('grid grid-cols-1 gap-4', financials && 'xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]')}>
        {financials && (
          <section className="rounded-2xl border bg-card p-5 sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold">Revenue, last 6 months</h2>
                <p className="mt-1 text-[13px] text-muted-foreground">Sales and invoices, net of VAT</p>
              </div>
              {isAdmin && (
                <Button asChild variant="outline" size="sm"><Link to="/profit-loss">Open P&amp;L</Link></Button>
              )}
            </div>
            {fin ? <RevenueChart data={fin.revenue} /> : <Skeleton className="mt-5 h-[224px] w-full" />}
          </section>
        )}
        <RecentActivity />
      </div>
    </div>
  );
}

// ── Staff home ───────────────────────────────────────────────────────────────

function StaffHome() {
  const me = useMe();
  const { mine } = useInbox();
  const s = useMySummary();
  const casualLeft = Math.max(0, s.leave.casualDaysRemaining);

  const todos = [
    ...s.missing.slice(0, 3).map((m) => ({ title: m.label, sub: 'Your profile', to: '/my-profile', pill: 'Profile', tone: 'neutral' as const })),
    { title: 'Send your daily report', sub: 'Reports and expense claims', to: '/staff-portal?tab=reports', pill: 'Today', tone: 'pending' as const },
    { title: 'Check your checklists', sub: 'Tasks assigned to you', to: '/staff-portal?tab=checklists', pill: 'Open', tone: 'info' as const },
  ];

  return (
    <div className="flex flex-col gap-7">
      <Greeting
        name={me.firstName}
        actions={<>
          <Button asChild variant="outline" className="h-10"><Link to="/staff-portal?tab=leave"><CalendarDays className="mr-2 h-4 w-4" aria-hidden />Request leave</Link></Button>
          <Button asChild className="h-10"><Link to="/staff-portal?tab=reports"><Plus className="mr-2 h-4 w-4" aria-hidden />Submit expense</Link></Button>
        </>}
      />

      <div className="grid gap-3 sm:gap-4 md:grid-cols-3">
        <StatTile label="Casual leave left" loading={s.loading} value={<>{casualLeft} <span className="text-base font-semibold text-muted-foreground">of {CASUAL_LIMIT} days</span></>}
          sub={`${s.leave.sickRemaining} sick leave occurrence${s.leave.sickRemaining === 1 ? '' : 's'} left this year`}>
          <Meter value={(s.leave.casualDaysUsed / CASUAL_LIMIT) * 100} className="mt-1" />
        </StatTile>
        <StatTile label="Latest payslip" loading={s.payslipLoading}
          value={s.payslip ? formatNairaCompact(Number(s.payslip.net_pay)) : '—'}
          sub={s.payslip ? `${s.payslip.salary_period ?? format(parseISO(s.payslip.period_start), 'MMMM yyyy')} · ${s.payslip.status}` : 'No payslip yet'}>
          <Button asChild variant="outline" size="sm" className="mt-1 self-start"><Link to="/my-payslip">View payslips</Link></Button>
        </StatTile>
        <div className="flex flex-col gap-3 rounded-2xl border bg-card p-4 sm:p-5">
          <span className="text-[13px] font-semibold text-muted-foreground">This week’s attendance</span>
          <WeekDots days={s.week} />
          <span className="text-xs text-muted-foreground">Marked by HR · shows once the week is published</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section className="rounded-2xl border bg-card p-5 sm:p-6">
          <h2 className="mb-2 text-base font-bold">Your to-dos</h2>
          <ul>
            {todos.map((t) => (
              <li key={t.title}>
                <Link to={t.to} className="flex min-h-[60px] items-center gap-3 border-t py-2 first:border-t-0 hover:bg-accent/40">
                  <span aria-hidden className="h-[22px] w-[22px] shrink-0 rounded-[7px] border-2 border-border" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-semibold">{t.title}</span>
                    <span className="text-[12.5px] text-muted-foreground">{t.sub}</span>
                  </span>
                  <StatusPill label={t.pill} tone={t.tone} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
        <section className="rounded-2xl border bg-card p-5 sm:p-6">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-base font-bold">My requests</h2>
            <Button asChild variant="outline" size="sm"><Link to="/inbox">See all</Link></Button>
          </div>
          {mine.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">You haven’t made any requests yet.</p>
          ) : (
            <ul>
              {mine.slice(0, 4).map((m) => (
                <li key={m.key}>
                  <Link to={`/inbox?item=${encodeURIComponent(m.key)}`} className="flex items-center justify-between gap-3 border-t py-3 first:border-t-0">
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-semibold">{m.title}</span>
                      <span className="text-[12.5px] text-muted-foreground">
                        {formatDistanceToNow(parseISO(m.at), { addSuffix: true })}
                      </span>
                    </span>
                    {m.status && <StatusPill status={m.status} />}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

// ── Pending ──────────────────────────────────────────────────────────────────

function PendingHome() {
  const me = useMe();
  const { userRole } = useRoles();
  return (
    <div className="flex flex-col gap-7">
      <Greeting name={me.firstName} />
      <div className="rounded-2xl border bg-brand-soft p-6">
        <h2 className="font-display text-xl font-bold">Your access is waiting for approval</h2>
        <p className="mt-2 max-w-xl text-sm text-foreground/80">
          Your <b className="capitalize">{userRole?.role === 'hr' ? 'HR' : userRole?.role}</b> role has been requested and an
          administrator needs to approve it. You’ll get the rest of the portal as soon as they do. Meanwhile you can
          finish your profile.
        </p>
        <Button asChild className="mt-4 h-10"><Link to="/my-profile">Complete my profile</Link></Button>
      </div>
    </div>
  );
}

export default function Home() {
  const { isAdmin, isManager, isHR, isPending, loading } = useRoles();
  if (loading) return <Skeleton className="h-40 w-full rounded-2xl" />;
  if (isPending) return <PendingHome />;
  if (isAdmin || isManager || isHR) return <LeadHome />;
  return <StaffHome />;
}
