import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { format, parseISO } from 'date-fns';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, CheckCircle2, XCircle, Loader2, ClipboardList, Wallet, ClipboardCheck, TrendingUp, FileText, ListChecks } from 'lucide-react';
import {
  REPORT_TYPES, REPORT_STATUS_COLOR, CADENCES, gradeColor, gradeFromScore,
  combinePerformance, summarizePerformance, describeCreditItems, OPERATIONS_FIELDS,
  type ReportType,
} from '@/lib/reports';
import { formatNairaCompact } from '@/lib/currency';
import { nairaToMinor } from '@/lib/money';
import { checkExpenseClaim } from '@/lib/expenseValidation';
import { parseMoney, isMoneyError } from '@/lib/money';
import ApprovalLineEditor, {
  linesFromReport, lineIssues, type EditableLine,
} from '@/components/expenses/ApprovalLineEditor';
import { useExpenseCategories } from '@/hooks/useExpenseReference';
import { guessExpenseCategory } from '@/lib/expenseCategories';
import ChecklistAdmin from '@/components/reports/ChecklistAdmin';
import ReportDetailsDialog, { type StaffReportRecord } from '@/components/reports/ReportDetailsDialog';
import { statusLabel } from '@/components/shell/ui';

type Report = StaffReportRecord;
interface Assignment { id: string; user_id: string; report_type: ReportType; cadence: string; due_time: string | null; active: boolean; }
interface Payable { id: string; supplier: string; description: string | null; category: string | null; amount: number; incurred_date: string; due_date: string | null; status: string; paid_at: string | null; expense_id: string | null; }
interface Profile { user_id: string; full_name: string; }

export default function StaffReportsAdmin() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: categories = [] } = useExpenseCategories();

  const [review, setReview] = useState<Report | null>(null);
  const [quality, setQuality] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  // Editable copy of an expense report's lines, so the approver can correct a
  // figure instead of being refused by the implausibility check with no way out.
  const [editLines, setEditLines] = useState<EditableLine[]>([]);

  /** Open a report for review, loading its lines for editing. */
  const openReview = (r: Report) => {
    setReview(r);
    setQuality(r.quality_score?.toString() ?? '');
    setReviewNote(r.review_note ?? '');
    setEditLines(r.report_type === 'expense' ? linesFromReport(r.details) : []);
  };
  const closeReview = () => {
    setReview(null); setQuality(''); setReviewNote(''); setEditLines([]);
  };

  const [assignOpen, setAssignOpen] = useState(false);
  const [assignForm, setAssignForm] = useState({ user_id: '', report_type: 'sales' as ReportType, cadence: 'daily', due_time: '' });

  const [payOpen, setPayOpen] = useState(false);
  const [payTarget, setPayTarget] = useState<Payable | null>(null);
  const [payMethod, setPayMethod] = useState('cash');

  const { data: reports = [] } = useQuery<Report[]>({
    queryKey: ['admin-staff-reports'],
    queryFn: async () => {
      const { data, error } = await supabase.from('staff_reports').select('*').order('submitted_at', { ascending: false });
      if (error) throw error;
      return (data ?? []) as Report[];
    },
  });
  const { data: assignments = [] } = useQuery<Assignment[]>({
    queryKey: ['admin-report-assignments'],
    queryFn: async () => {
      const { data, error } = await supabase.from('report_assignments').select('*').order('created_at', { ascending: false });
      if (error) throw error;
      return (data ?? []) as Assignment[];
    },
  });
  const { data: payables = [] } = useQuery<Payable[]>({
    queryKey: ['admin-payables'],
    queryFn: async () => {
      const { data, error } = await supabase.from('payables').select('*').order('created_at', { ascending: false });
      if (error) throw error;
      return (data ?? []) as Payable[];
    },
  });
  const { data: profiles = [] } = useQuery<Profile[]>({
    queryKey: ['profiles-min'],
    queryFn: async () => {
      const { data, error } = await supabase.from('profiles').select('user_id, full_name');
      if (error) throw error;
      return (data ?? []) as Profile[];
    },
  });

  const nameOf = useMemo(() => {
    const m = Object.fromEntries(profiles.map(p => [p.user_id, p.full_name]));
    return (id: string) => m[id] ?? `${id.slice(0, 8)}…`;
  }, [profiles]);

  const pending = reports.filter(r => r.status === 'submitted');
  const operationsReports = reports.filter(r => r.report_type === 'operations');

  // Per-staff performance roll-up for the Performance tab.
  const staffSummaries = useMemo(() => {
    const byUser = new Map<string, Report[]>();
    for (const r of reports) {
      const list = byUser.get(r.user_id) ?? [];
      list.push(r);
      byUser.set(r.user_id, list);
    }
    return Array.from(byUser.entries())
      .map(([user_id, rows]) => ({ user_id, name: nameOf(user_id), summary: summarizePerformance(rows) }))
      .sort((a, b) => (b.summary.avgScore ?? -1) - (a.summary.avgScore ?? -1));
  }, [reports, nameOf]);

  // ── Approve + grade + convert to financial records ──────────────────────────
  const approve = useMutation({
    mutationFn: async (r: Report) => {
      const q = quality === '' ? null : Math.max(0, Math.min(100, parseFloat(quality)));
      const performance = combinePerformance(r.timeliness_score ?? null, q);
      let convertedRef: string | null = null;
      let status: 'approved' | 'converted' = 'approved';
      let amendedLines: unknown[] | null = null;
      let amendedTotalMinor: number | null = null;

      if (r.report_type === 'expense') {
        // The approver may not be the submitter. The database enforces this
        // too; this is the message a human can act on.
        if (r.user_id === user!.id) {
          throw new Error('You cannot approve an expense report you submitted yourself.');
        }

        // The approver's edited lines are authoritative — that is the whole
        // point of letting them correct a figure before approving.
        if (editLines.length === 0) {
          throw new Error('This report has no expense lines. Reject it and ask for them to be entered.');
        }
        const blocking = lineIssues(editLines);
        if (blocking.length > 0) throw new Error(blocking[0].message);

        const withMinor = editLines.map(l => {
          const parsed = parseMoney(l.amount);
          if (isMoneyError(parsed)) throw new Error(`"${l.description}": ${parsed.error}`);
          return {
            description: l.description,
            // Only a category from the list. Free text (an item name such as
            // "Parsley") is never a category; it stays in the description.
            category: categories.find(c => c.id === l.categoryId)?.name ?? '',
            category_id: l.categoryId || null,
            receipt_path: l.receiptPath ?? null,
            minor: Number(parsed.minor),
            original_minor: l.originalMinor,
          };
        }).filter(l => l.minor > 0);

        const stated = r.details?.stated_total_minor ?? null;
        const check = checkExpenseClaim({
          lines: withMinor.map(l => ({ amount_minor: BigInt(l.minor) })),
          statedTotalMinor: stated === null ? null : BigInt(stated),
          submittedBy: r.user_id,
          approvedBy: user!.id,
        });
        if (check.errors.length > 0) throw new Error(check.errors[0].message);

        const rows = withMinor.map(l => ({
          amount_minor: l.minor,
          description: l.description || r.title || 'Staff expense report',
          category: l.category,
          category_id: l.category_id ?? null,
          date: r.report_date,
          budget_id: null,
          account_type: 'COGS',
          cost_center: 'Daily Orders',
          payment_method: 'Cash',
          receipt_path: l.receipt_path ?? null,
          payee_name: nameOf(r.user_id),
          // Keeps the correction screen able to open the report behind a row.
          source_report_id: r.id,
          // Posted from a report that has already been reviewed, so the
          // capture-time rules (receipt threshold, pasted-list) do not apply.
          source: 'report',
          // Identity carried THROUGH the approval boundary: the staff member
          // stays the submitter, the approver is recorded separately. That
          // link used to be lost here.
          submitted_by: r.user_id,
          submitted_at: r.submitted_at,
          created_by: user!.id,
          approved_by: user!.id,
          approved_at: new Date().toISOString(),
          status: 'approved',
        }));

        const { data, error } = await supabase.from('expenses').insert(rows as any).select('id');
        if (error) throw error;
        convertedRef = data?.[0]?.id ?? null;
        status = 'converted';

        amendedTotalMinor = withMinor.reduce((t, l) => t + l.minor, 0);
        amendedLines = withMinor.map(l => ({
          description: l.description,
          category: l.category,
          category_id: l.category_id,
          amount_minor: l.minor,
          amount: l.minor / 100,
          receipt_path: l.receipt_path,
          ...(l.original_minor !== null && l.original_minor !== l.minor
            ? { amended_from_minor: l.original_minor }
            : {}),
        }));
      } else if (r.report_type === 'sales') {
        // Record under Weekly Sales (the `sales` table drives revenue & the weekly view).
        const saleType = r.details?.sale_type === 'event' ? 'event' : 'daily';
        const ref = `WS-${r.report_date.replace(/-/g, '')}-${r.id.slice(0, 8).toUpperCase()}`;
        const { data, error } = await supabase.from('sales').insert({
          user_id: user!.id, created_by: user!.id,
          sale_number: ref, sale_date: r.report_date, sale_type: saleType,
          total_amount: r.amount ?? 0,
          // Carries how the takings came in, so they post to Cash or Bank and
          // show under Payments as money received.
          payment_method: (r.payment_method ?? '').trim().toLowerCase() || 'cash',
          customer_name: r.title ?? `Sales report — ${nameOf(r.user_id)}`,
          notes: [`Staff sales report by ${nameOf(r.user_id)}`, r.payment_method, r.summary].filter(Boolean).join(' · '),
          status: 'completed',
        }).select('id');
        if (error) throw error;
        const saleId = data?.[0]?.id ?? null;
        convertedRef = saleId;
        status = 'converted';

        // The finance ledger's revenue entry is now posted automatically by a
        // DB trigger on `sales` (see fn_ledger_post_sale), so no manual mirror
        // is written here — doing so would create a duplicate Feed row.
      } else if (r.report_type === 'credit') {
        // Legacy reports stored a flat `supplier`; new ones carry item lines + an optional source.
        const items = describeCreditItems(r.details?.lines ?? []);
        const supplier = r.details?.is_supplier && r.details?.source
          ? r.details.source
          : (r.details?.source ?? r.details?.supplier ?? 'Miscellaneous');

        // Accrual basis (audit fix A7): the cost is recognised when incurred,
        // not when the supplier is eventually paid — so the expense record is
        // created NOW, dated to the report date, alongside the payable.
        const creditMinor = (r as any).amount_minor ?? Number(nairaToMinor(r.amount ?? 0));
        // "Credit" is how it was paid, not what was bought: the category comes
        // from the items (Proteins, Fresh Produce …).
        const creditCategory = guessExpenseCategory(`${items} ${r.title ?? ''}`) ?? 'Dry Goods & Seasonings';
        const { data: exp, error: expErr } = await supabase.from('expenses').insert({
          amount_minor: creditMinor,
          description: `Credit purchase — ${supplier}${items ? `: ${items}` : ''}`,
          category: creditCategory,
          date: r.report_date,
          budget_id: null,
          account_type: 'COGS',
          cost_center: 'Daily Orders',
          // Bought on credit, so the journal credits 2000 Accounts Payable
          // rather than Bank.
          payment_method: 'Credit',
          payee_name: supplier,
          source: 'report',
          submitted_by: r.user_id,
          submitted_at: r.submitted_at,
          created_by: user!.id,
          approved_by: user!.id,
          approved_at: new Date().toISOString(),
        } as any).select('id').single();
        if (expErr) throw expErr;

        const { data, error } = await supabase.from('payables').insert({
          supplier,
          description: items || r.title || null, category: creditCategory,
          amount_minor: creditMinor, incurred_date: r.report_date,
          due_date: r.details?.due_date ?? null, status: 'unpaid',
          expense_id: exp!.id,
          source_report_id: r.id, created_by: user!.id,
        }).select('id');
        if (error) throw error;
        convertedRef = data?.[0]?.id ?? null;
        status = 'converted';
      }

      // When the approver amended a line, keep BOTH versions: what the staff
      // member submitted and what was approved, with who changed it.
      const amendedDetails = amendedLines
        ? {
            ...(r.details ?? {}),
            lines: amendedLines,
            submitted_lines: r.details?.submitted_lines ?? r.details?.lines ?? null,
            amended_by: user!.id,
            amended_at: new Date().toISOString(),
          }
        : undefined;

      const { error: upErr } = await supabase.from('staff_reports').update({
        status, quality_score: q, performance_score: performance, grade: gradeFromScore(performance),
        review_note: reviewNote || null, reviewed_by: user!.id, reviewed_at: new Date().toISOString(),
        converted_ref: convertedRef,
        ...(amendedDetails ? { details: amendedDetails, amount_minor: amendedTotalMinor, amount: (amendedTotalMinor ?? 0) / 100 } : {}),
      } as any).eq('id', r.id);
      if (upErr) throw upErr;
    },
    onSuccess: () => {
      toast({ title: 'Report approved', description: 'Converted to financial records where applicable.' });
      closeReview();
      qc.invalidateQueries({ queryKey: ['admin-staff-reports'] });
      qc.invalidateQueries({ queryKey: ['admin-payables'] });
      qc.invalidateQueries({ queryKey: ['expenses'] });
      qc.invalidateQueries({ queryKey: ['suspect-amounts'] });
    },
    onError: (e: Error) => toast({ title: 'Failed', description: e.message, variant: 'destructive' }),
  });

  const reject = useMutation({
    mutationFn: async (r: Report) => {
      const { error } = await supabase.from('staff_reports').update({
        status: 'rejected', review_note: reviewNote || null,
        reviewed_by: user!.id, reviewed_at: new Date().toISOString(),
      }).eq('id', r.id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast({ title: 'Report rejected' });
      closeReview();
      qc.invalidateQueries({ queryKey: ['admin-staff-reports'] });
    },
    onError: (e: Error) => toast({ title: 'Failed', description: e.message, variant: 'destructive' }),
  });

  const saveAssignment = useMutation({
    mutationFn: async () => {
      if (!assignForm.user_id) throw new Error('Select a staff member');
      const { error } = await supabase.from('report_assignments').upsert({
        user_id: assignForm.user_id, report_type: assignForm.report_type,
        cadence: assignForm.cadence, due_time: assignForm.due_time || null,
        active: true, created_by: user!.id,
      }, { onConflict: 'user_id,report_type' });
      if (error) throw error;
    },
    onSuccess: () => {
      toast({ title: 'Assignment saved' });
      setAssignOpen(false);
      setAssignForm({ user_id: '', report_type: 'sales', cadence: 'daily', due_time: '' });
      qc.invalidateQueries({ queryKey: ['admin-report-assignments'] });
    },
    onError: (e: Error) => toast({ title: 'Failed', description: e.message, variant: 'destructive' }),
  });

  const toggleAssignment = useMutation({
    mutationFn: async (a: Assignment) => {
      const { error } = await supabase.from('report_assignments').update({ active: !a.active }).eq('id', a.id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-report-assignments'] }),
  });

  const markPaid = useMutation({
    mutationFn: async (p: Payable) => {
      // Accrual basis (audit fix A7): the expense was already recorded when
      // the credit was approved (dated to when it was incurred). Settling the
      // payable only clears the liability — recording another expense here
      // would double-count the cost.
      // Legacy payables created before that change have no linked expense yet,
      // so record one, dated to the incurred date (the correct P&L period).
      // Settling a payable moves money; it does not incur a new cost. The
      // journal Dr 2000 / Cr Cash|Bank is posted by fn_post_payable_settlement
      // on this update, so nothing is written to `expenses` for the payment.
      //
      // Legacy payables created before the accrual fix have no linked expense,
      // meaning the cost was never recognised at all. Record it, dated to when
      // it was incurred, marked as on credit so it credits Accounts Payable —
      // which the settlement below then clears.
      // Settling records a PAYMENT only (Dr 2000 / Cr Cash|Bank, posted by
      // fn_post_payable_settlement). It never creates an expense: the cost was
      // recorded when the credit purchase (or goods receipt) was approved, and
      // a second expense here is what double-counted credit purchases.
      const expenseId = p.expense_id ?? null;
      const { error } = await supabase.from('payables').update({
        status: 'paid', paid_at: new Date().toISOString(), payment_method: payMethod, expense_id: expenseId,
      }).eq('id', p.id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast({ title: 'Marked paid', description: 'Payable settled.' });
      setPayOpen(false); setPayTarget(null);
      qc.invalidateQueries({ queryKey: ['admin-payables'] });
    },
    onError: (e: Error) => toast({ title: 'Failed', description: e.message, variant: 'destructive' }),
  });

  const outstanding = payables.filter(p => p.status === 'unpaid').reduce((s, p) => s + Number(p.amount), 0);

  return (
    <div className="space-y-6 max-md:space-y-4">
      {/* On a phone the top bar already names the page. */}
      <div className="max-lg:hidden">
        <h1 className="text-2xl sm:text-3xl font-bold">Staff reports</h1>
        <p className="text-muted-foreground text-sm mt-1">Review and grade staff reports, assign required reports, and manage the credit (payables) register.</p>
      </div>

      <Tabs defaultValue="review">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="review">Review{pending.length > 0 && <Badge className="ml-2 text-xs">{pending.length}</Badge>}</TabsTrigger>
          <TabsTrigger value="all">All reports</TabsTrigger>
          <TabsTrigger value="general"><FileText className="h-4 w-4 mr-1.5" />General report</TabsTrigger>
          <TabsTrigger value="checklists"><ListChecks className="h-4 w-4 mr-1.5" />Checklists</TabsTrigger>
          <TabsTrigger value="performance">Performance</TabsTrigger>
          <TabsTrigger value="assignments">Assignments</TabsTrigger>
          <TabsTrigger value="payables">Payables{outstanding > 0 && <Badge className="ml-2 text-xs">{formatNairaCompact(outstanding)}</Badge>}</TabsTrigger>
        </TabsList>

        {/* Review queue */}
        <TabsContent value="review" className="mt-4">
          <ReportTable rows={pending} nameOf={nameOf} emptyMsg="No reports awaiting review." onRow={openReview} actionLabel="Review" />
        </TabsContent>

        <TabsContent value="all" className="mt-4">
          <ReportTable rows={reports} nameOf={nameOf} emptyMsg="No reports yet." onRow={openReview} actionLabel="View" />
        </TabsContent>

        {/* General (operations) report — a running log of key activities, challenges,
            observations and suggestions across the team. */}
        <TabsContent value="general" className="mt-4 space-y-3">
          {operationsReports.length === 0 ? (
            <Card><CardContent className="p-0"><Empty icon={FileText} msg="No operations reports submitted yet." /></CardContent></Card>
          ) : (
            operationsReports.map(r => {
              const ops = r.details?.operations ?? {};
              return (
                <Card key={r.id}>
                  <CardContent className="p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-medium">{nameOf(r.user_id)}</p>
                        <p className="text-xs text-muted-foreground">For {format(parseISO(r.report_date), 'd MMM yyyy')} · submitted {format(parseISO(r.submitted_at), 'd MMM, HH:mm')}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge className={`text-xs border ${REPORT_STATUS_COLOR[r.status as keyof typeof REPORT_STATUS_COLOR] ?? ''}`}>{statusLabel(r.status)}</Badge>
                        {r.grade && <Badge className={`text-xs border ${gradeColor(r.grade)}`}>{r.grade}{r.performance_score != null ? ` · ${r.performance_score}` : ''}</Badge>}
                        <Button size="sm" variant="outline" onClick={() => openReview(r)}>{r.status === 'submitted' ? 'Review' : 'View'}</Button>
                      </div>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {OPERATIONS_FIELDS.map(f => (
                        ops[f.key] ? (
                          <div key={f.key} className="rounded-lg border p-2">
                            <p className="text-xs font-medium text-muted-foreground">{f.label}</p>
                            <p className="text-sm whitespace-pre-wrap mt-0.5">{ops[f.key]}</p>
                          </div>
                        ) : null
                      ))}
                    </div>
                  </CardContent>
                </Card>
              );
            })
          )}
        </TabsContent>

        {/* Daily checklists — templates, assignments and grading */}
        <TabsContent value="checklists" className="mt-4">
          <ChecklistAdmin profiles={profiles} nameOf={nameOf} />
        </TabsContent>

        {/* Performance summary — per staff member */}
        <TabsContent value="performance" className="mt-4">
          <Card>
            <CardContent className="p-0">
              {staffSummaries.length === 0 ? (
                <Empty icon={TrendingUp} msg="No reports to summarise yet." />
              ) : (
                <Table stack>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Staff</TableHead><TableHead>Reports</TableHead><TableHead>On-time</TableHead>
                      <TableHead>Avg score</TableHead><TableHead>Grade</TableHead><TableHead>Pending</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {staffSummaries.map(s => (
                      <TableRow key={s.user_id}>
                        <TableCell className="font-medium">{s.name}</TableCell>
                        <TableCell>{s.summary.total}</TableCell>
                        <TableCell>{s.summary.onTimeRate != null ? `${s.summary.onTimeRate}%` : '—'}<span className="text-xs text-muted-foreground"> ({s.summary.onTime}/{s.summary.total})</span></TableCell>
                        <TableCell>{s.summary.avgScore ?? '—'}</TableCell>
                        <TableCell><Badge className={`text-xs border ${gradeColor(s.summary.grade)}`}>{s.summary.grade}</Badge></TableCell>
                        <TableCell>{s.summary.pending > 0 ? <Badge variant="outline">{s.summary.pending}</Badge> : '—'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Assignments */}
        <TabsContent value="assignments" className="mt-4 space-y-3">
          <div className="flex justify-end">
            <Button onClick={() => setAssignOpen(true)}><Plus className="h-4 w-4 mr-2" />Assign report</Button>
          </div>
          <Card>
            <CardContent className="p-0">
              {assignments.length === 0 ? (
                <Empty icon={ClipboardCheck} msg="No report assignments yet." />
              ) : (
                <Table stack>
                  <TableHeader><TableRow><TableHead>Staff</TableHead><TableHead>Report</TableHead><TableHead>Cadence</TableHead><TableHead>Due</TableHead><TableHead>Active</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {assignments.map(a => (
                      <TableRow key={a.id}>
                        <TableCell className="font-medium">{nameOf(a.user_id)}</TableCell>
                        <TableCell>{REPORT_TYPES[a.report_type]?.label}</TableCell>
                        <TableCell className="capitalize">{a.cadence}</TableCell>
                        <TableCell>{a.due_time ?? '—'}</TableCell>
                        <TableCell><Switch checked={a.active} onCheckedChange={() => toggleAssignment.mutate(a)} /></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Payables */}
        <TabsContent value="payables" className="mt-4">
          <Card>
            <CardContent className="p-0">
              {payables.length === 0 ? (
                <Empty icon={Wallet} msg="No credit purchases recorded." />
              ) : (
                <Table stack>
                  <TableHeader><TableRow><TableHead>Supplier</TableHead><TableHead>Description</TableHead><TableHead>Amount</TableHead><TableHead>Incurred</TableHead><TableHead>Due</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Action</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {payables.map(p => (
                      <TableRow key={p.id}>
                        <TableCell className="font-medium">{p.supplier}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{p.description ?? '—'}</TableCell>
                        <TableCell>{formatNairaCompact(p.amount)}</TableCell>
                        <TableCell className="text-sm">{format(parseISO(p.incurred_date), 'd MMM yyyy')}</TableCell>
                        <TableCell className="text-sm">{p.due_date ? format(parseISO(p.due_date), 'd MMM yyyy') : '—'}</TableCell>
                        <TableCell><Badge className={`text-xs border ${p.status === 'paid' ? 'bg-green-100 text-green-700 border-green-200' : 'bg-amber-100 text-amber-700 border-amber-200'}`}>{p.status}</Badge></TableCell>
                        <TableCell className="text-right">
                          {p.status === 'unpaid' && (
                            <Button size="sm" variant="outline" onClick={() => { setPayTarget(p); setPayMethod('cash'); setPayOpen(true); }}>Mark paid</Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Review dialog — the shared report details view, with grading + decision
          controls attached while the report is still awaiting review. */}
      <ReportDetailsDialog
        report={review}
        open={!!review}
        onOpenChange={o => { if (!o) closeReview(); }}
        staffName={review ? nameOf(review.user_id) : undefined}
        footer={review?.status === 'submitted' ? (
          <>
            <Button size="sm" variant="outline" className="text-red-700 border-red-300 hover:bg-red-50" onClick={() => reject.mutate(review)} disabled={reject.isPending}>
              <XCircle className="h-4 w-4 mr-1" />Reject
            </Button>
            <Button size="sm" onClick={() => approve.mutate(review)} disabled={approve.isPending}>
              {approve.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <CheckCircle2 className="h-4 w-4 mr-1" />}Approve
            </Button>
          </>
        ) : undefined}
      >
        {/* An expense report's lines are editable at approval: the approver
            corrects a figure from the receipt rather than being refused. */}
        {review?.report_type === 'expense' && review?.status === 'submitted' && (
          <div className="border-t pt-3 mt-3">
            <ApprovalLineEditor
              lines={editLines}
              onChange={setEditLines}
              statedTotalMinor={(review.details as any)?.stated_total_minor ?? null}
              disabled={approve.isPending}
            />
          </div>
        )}

        {review?.status === 'submitted' && (
          <div className="space-y-3 pt-3 border-t">
            <div className="space-y-2">
              <Label>Quality score (0–100, optional)</Label>
              <Input type="number" min="0" max="100" value={quality} onChange={e => setQuality(e.target.value)} placeholder="e.g. 85" />
            </div>
            <div className="space-y-2">
              <Label>Review note (optional)</Label>
              <Textarea rows={2} value={reviewNote} onChange={e => setReviewNote(e.target.value)} />
            </div>
            {REPORT_TYPES[review.report_type].convertsTo && (
              <p className="text-xs text-muted-foreground">Approving will create: {REPORT_TYPES[review.report_type].convertsTo}.</p>
            )}
          </div>
        )}
      </ReportDetailsDialog>

      {/* Assignment dialog */}
      <Dialog open={assignOpen} onOpenChange={setAssignOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Assign a required report</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Staff member</Label>
              <Select value={assignForm.user_id} onValueChange={v => setAssignForm(f => ({ ...f, user_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Select staff" /></SelectTrigger>
                <SelectContent>{profiles.map(p => <SelectItem key={p.user_id} value={p.user_id}>{p.full_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>Report type</Label>
                <Select value={assignForm.report_type} onValueChange={v => setAssignForm(f => ({ ...f, report_type: v as ReportType }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{(Object.keys(REPORT_TYPES) as ReportType[]).map(t => <SelectItem key={t} value={t}>{REPORT_TYPES[t].label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Cadence</Label>
                <Select value={assignForm.cadence} onValueChange={v => setAssignForm(f => ({ ...f, cadence: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{CADENCES.map(c => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Due time (optional)</Label>
              <Input type="time" value={assignForm.due_time} onChange={e => setAssignForm(f => ({ ...f, due_time: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAssignOpen(false)}>Cancel</Button>
            <Button onClick={() => saveAssignment.mutate()} disabled={saveAssignment.isPending}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mark-paid dialog */}
      <Dialog open={payOpen} onOpenChange={o => { setPayOpen(o); if (!o) setPayTarget(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Settle credit purchase</DialogTitle>
            <DialogDescription>This records an expense for {payTarget ? formatNairaCompact(payTarget.amount) : ''} and marks the payable as paid.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label>Payment method</Label>
            <Select value={payMethod} onValueChange={setPayMethod}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="cash">Cash</SelectItem><SelectItem value="transfer">Transfer</SelectItem></SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayOpen(false)}>Cancel</Button>
            <Button onClick={() => payTarget && markPaid.mutate(payTarget)} disabled={markPaid.isPending}>
              {markPaid.isPending && <Loader2 className="h-4 w-4 animate-spin mr-2" />}Record payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Empty({ icon: Icon, msg }: { icon: React.ElementType; msg: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-14 text-muted-foreground gap-2">
      <Icon className="h-8 w-8 opacity-30" /><p className="text-sm">{msg}</p>
    </div>
  );
}

function ReportTable({ rows, nameOf, emptyMsg, onRow, actionLabel }: {
  rows: Report[]; nameOf: (id: string) => string; emptyMsg: string; onRow: (r: Report) => void; actionLabel: string;
}) {
  return (
    <Card>
      <CardContent className="p-0">
        {rows.length === 0 ? (
          <Empty icon={ClipboardList} msg={emptyMsg} />
        ) : (
          <Table stack>
            <TableHeader>
              <TableRow><TableHead>Staff</TableHead><TableHead>Type</TableHead><TableHead>For date</TableHead><TableHead>Submitted</TableHead><TableHead>Amount</TableHead><TableHead>Status</TableHead><TableHead>Grade</TableHead><TableHead className="text-right">Action</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(r => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{nameOf(r.user_id)}</TableCell>
                  <TableCell>{REPORT_TYPES[r.report_type]?.label ?? r.report_type}</TableCell>
                  <TableCell className="text-sm">{format(parseISO(r.report_date), 'd MMM yyyy')}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{format(parseISO(r.submitted_at), 'd MMM, HH:mm')}</TableCell>
                  <TableCell>{r.amount != null ? formatNairaCompact(r.amount) : '—'}</TableCell>
                  <TableCell><Badge className={`text-xs border ${REPORT_STATUS_COLOR[r.status as keyof typeof REPORT_STATUS_COLOR] ?? ''}`}>{statusLabel(r.status)}</Badge></TableCell>
                  <TableCell><Badge className={`text-xs border ${gradeColor(r.grade ?? '—')}`}>{r.grade ?? '—'}{r.performance_score != null ? ` · ${r.performance_score}` : ''}</Badge></TableCell>
                  <TableCell className="text-right"><Button size="sm" variant="outline" onClick={() => onRow(r)}>{actionLabel}</Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
