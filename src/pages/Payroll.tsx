import { DateInput } from '@/components/ui/date-input';
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ResponsiveTable, type ResponsiveColumn } from '@/components/ui/responsive-table';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Plus, FileSpreadsheet, FileText, CheckCircle, Clock, Users, DollarSign, Calendar, Pencil, Ban, MoreHorizontal } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { TablePagination } from '@/components/ui/table-pagination';
import { usePagination } from '@/hooks/usePagination';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { useRoles } from '@/hooks/useRoles';
import { formatNairaCompact } from '@/lib/currency';
import { format } from 'date-fns';
// Heavy export libs (xlsx, file-saver, html2canvas, jspdf) are dynamically
// imported inside the export handlers so they don't bloat the page chunk.
import { SALARY_PERIODS } from '@/lib/expenseConstants';
import { exportPayrollRegisterPdf } from '@/lib/payrollPdf';
import PayslipTemplate from '@/components/PayslipTemplate';
import { Switch } from '@/components/ui/switch';
import { computeStatutory, manualDeductions, type StatutoryResult } from '@/lib/payrollNigeria';
import { Money } from "@/components/shell/ui";
import { ListToolbar, PhoneSummary } from "@/components/shell/phone";
import { statusLabel } from '@/components/shell/ui';

interface StaffProfile {
  id: string;
  full_name: string;
  salary: number | null;
  position: string;
  department_id: string | null;
  bank_name: string | null;
  account_number: string | null;
  account_name: string | null;
  linked_user_id: string | null;
  departments?: { name: string } | null;
  employment_status: string;
  exit_date: string | null;
}

/** Payable for a period: still employed, or left on/after the period began (final pay). */
const payableFor = (s: StaffProfile, periodStart: string) =>
  !!s.salary && s.salary > 0 &&
  (s.employment_status === 'active' || (!!s.exit_date && s.exit_date >= periodStart));

// The single-staff picker has no period yet when it renders; anyone who left
// from the start of last month on can still be picked for a final payslip.
const FINAL_PAY_CUTOFF = (() => {
  const d = new Date();
  const first = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  return `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, '0')}-01`;
})();

interface PendingPayout { id: string; staff_profile_id: string; amount: number; period_end: string }

interface PayrollRecord {
  id: string;
  staff_profile_id: string;
  staff_name: string;
  staff_id_number: string | null;
  department: string | null;
  position: string | null;
  salary_period: string;
  period_start: string;
  period_end: string;
  basic_salary: number;
  allowances: number;
  /** Sales commission paid with this run (accrued earlier; see Commission page). */
  commission?: number;
  deductions: number;
  paye?: number;
  pension_employee?: number;
  pension_employer?: number;
  nhf?: number;
  other_deductions?: number;
  net_pay: number;
  payment_method: string | null;
  bank_name: string | null;
  account_number: string | null;
  account_name: string | null;
  status: string;
  notes: string | null;
  paid_at: string | null;
  created_at: string;
}

const Payroll = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const { isAdmin, can, access } = useRoles();
  // New step: the Owner approves a run before it is paid. Offered to whoever may approve.
  const canApprovePayroll = can('payroll', 'approve', isAdmin);
  const approvalRequired = access.mode === 'roles';
  const queryClient = useQueryClient();
  const [showDialog, setShowDialog] = useState(false);
  const [editRecord, setEditRecord] = useState<PayrollRecord | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [periodFilter, setPeriodFilter] = useState('');
  // Which pay period is loaded: a period_end date, 'all', or '' until the latest is known.
  const [payPeriod, setPayPeriod] = useState('');
  // The record being cancelled, and the reason typed for it.
  const [cancelRecord, setCancelRecord] = useState<PayrollRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [selectedStaffId, setSelectedStaffId] = useState('');
  const [allowances, setAllowances] = useState(0);
  const [deductions, setDeductions] = useState(0);
  // Statutory (PAYE / pension / NHF) auto-computation — NTA 2025 / PRA 2014
  const [autoStatutory, setAutoStatutory] = useState(true);

  const statFor = (basic: number, allow: number, other: number, commission = 0): StatutoryResult =>
    autoStatutory
      ? computeStatutory({ basic, allowances: allow, otherDeductions: other, commission })
      : manualDeductions(basic, allow, other, commission);
  // Individual payslip → PDF (rendered off-screen via PayslipTemplate)
  const [payslipRecord, setPayslipRecord] = useState<PayrollRecord | null>(null);
  const payslipRef = useRef<HTMLDivElement>(null);

  const { data: staffProfiles = [] } = useQuery({
    queryKey: ['payroll-staff'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('staff_profiles')
        .select('id, full_name, salary, position, department_id, bank_name, account_number, account_name, linked_user_id, employment_status, exit_date, departments(name)')
        .order('full_name');
      if (error) throw error;
      return (data || []) as StaffProfile[];
    },
  });

  // Approved commission not yet on a payroll run. Each run picks up everything
  // accrued for a person up to the run's period end.
  const { data: pendingCommission = [] } = useQuery({
    queryKey: ['payroll-pending-commission'],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from('commission_payouts')
        .select('id, staff_profile_id, amount, commission_periods!inner(status, period_end)')
        .is('payroll_record_id', null)
        .eq('commission_periods.status', 'approved');
      // Before the commission migration is applied there is nothing to add.
      if (error) return [] as PendingPayout[];
      return (data ?? []).map((r: any) => ({
        id: r.id, staff_profile_id: r.staff_profile_id, amount: Number(r.amount), period_end: r.commission_periods.period_end,
      })) as PendingPayout[];
    },
  });

  /** Commission owed to a person for months ending on or before `periodEnd` ('' = all). */
  const commissionFor = (staffId: string, periodEnd: string) => {
    const rows = pendingCommission.filter(p => p.staff_profile_id === staffId && (!periodEnd || p.period_end <= periodEnd));
    return { ids: rows.map(r => r.id), amount: Math.round(rows.reduce((t, r) => t + r.amount, 0) * 100) / 100 };
  };

  /** Link a new payroll record to the commission it pays. */
  const attachCommission = async (payrollId: string, payoutIds: string[]) => {
    if (payoutIds.length === 0) return;
    const { error } = await (supabase as any).rpc('fn_attach_commission', { p_payroll_id: payrollId, p_payout_ids: payoutIds });
    if (error) throw error;
  };

  // The pay periods that have records, newest first. Two small columns, so the
  // page can open on the latest period instead of downloading every record.
  const { data: payPeriods = [], isLoading: periodsLoading } = useQuery({
    queryKey: ['payroll-records', 'periods'],
    queryFn: async () => {
      const { data, error } = await supabase.from('payroll_records')
        .select('period_start, period_end').is('cancelled_at', null)
        .order('period_end', { ascending: false });
      if (error) throw error;
      const seen = new Map<string, { start: string; end: string }>();
      for (const r of data ?? []) if (!seen.has(r.period_end)) seen.set(r.period_end, { start: r.period_start, end: r.period_end });
      return [...seen.values()];
    },
  });
  // Open on the latest period; fall back to it if the chosen one no longer has records.
  useEffect(() => {
    if (periodsLoading) return;
    if (payPeriod === 'all') return;
    if (!payPeriods.some((p) => p.end === payPeriod)) setPayPeriod(payPeriods[0]?.end ?? 'all');
  }, [payPeriods, periodsLoading, payPeriod]);

  const { data: payrollRecords = [], isLoading: recordsLoading } = useQuery({
    queryKey: ['payroll-records', 'list', payPeriod, periodFilter],
    enabled: payPeriod !== '',
    queryFn: async () => {
      let query = supabase.from('payroll_records').select('*').is('cancelled_at', null).order('created_at', { ascending: false });
      if (payPeriod !== 'all') query = query.eq('period_end', payPeriod);
      if (periodFilter && periodFilter !== 'all') query = query.eq('salary_period', periodFilter);
      const { data, error } = await query;
      if (error) throw error;
      return (data || []) as PayrollRecord[];
    },
    placeholderData: (previous) => previous,
  });
  const isLoading = periodsLoading || (payPeriod !== '' && recordsLoading);

  /** After a run: reload, then show the period that was just generated. */
  const showPeriod = async (periodEnd: string) => {
    await queryClient.invalidateQueries({ queryKey: ['payroll-records'] });
    setPayPeriod(periodEnd);
  };

  // Check for duplicate payroll
  const checkDuplicate = async (staffId: string, periodStart: string, periodEnd: string): Promise<boolean> => {
    const { data, error } = await supabase
      .from('payroll_records')
      .select('id')
      .eq('staff_profile_id', staffId)
      .eq('period_start', periodStart)
      .eq('period_end', periodEnd)
      .limit(1);
    if (error) return false;
    return (data?.length || 0) > 0;
  };

  const generatePayrollMutation = useMutation({
    mutationFn: async (formData: { salary_period: string; period_start: string; period_end: string; allowances: number; deductions: number }) => {
      if (!user) throw new Error('Not authenticated');
      // Salaried staff, plus anyone owed commission even without a salary.
      const staffWithSalary = staffProfiles.filter(s =>
        payableFor(s, formData.period_start) || commissionFor(s.id, formData.period_end).amount > 0);
      if (staffWithSalary.length === 0) throw new Error('No staff with salary found');

      // Check for duplicates
      const duplicateChecks = await Promise.all(
        staffWithSalary.map(s => checkDuplicate(s.id, formData.period_start, formData.period_end))
      );
      const newStaff = staffWithSalary.filter((_, i) => !duplicateChecks[i]);

      if (newStaff.length === 0) {
        throw new Error('Payroll already exists for all staff in this period. Change the dates or generate for individual staff.');
      }

      const skippedCount = staffWithSalary.length - newStaff.length;

      // Statutory deductions (PAYE / pension / NHF) are computed per staff
      // member from their own salary — the manual "deductions" input is only
      // the non-statutory portion (loans, cooperative, etc.).
      const commissions = newStaff.map(staff => commissionFor(staff.id, formData.period_end));
      const records = newStaff.map((staff, i) => {
        const basic = staff.salary || 0;
        const commission = commissions[i].amount;
        const stat = statFor(basic, formData.allowances, formData.deductions, commission);
        return {
          user_id: user.id,
          staff_profile_id: staff.id,
          staff_name: staff.full_name,
          staff_id_number: `EMP-${staff.id.substring(0, 4).toUpperCase()}`,
          department: staff.departments?.name || null,
          position: staff.position,
          salary_period: formData.salary_period,
          period_start: formData.period_start,
          period_end: formData.period_end,
          basic_salary: basic,
          allowances: formData.allowances,
          commission,
          deductions: stat.totalDeductions,
          paye: stat.paye,
          pension_employee: stat.pensionEmployee,
          pension_employer: stat.pensionEmployer,
          nhf: stat.nhf,
          other_deductions: stat.otherDeductions,
          net_pay: stat.netPay,
          bank_name: staff.bank_name,
          account_number: staff.account_number,
          account_name: staff.account_name,
          status: 'pending',
        };
      });

      const { data: inserted, error } = await (supabase as any).from('payroll_records').insert(records).select('id, staff_profile_id');
      if (error) throw error;

      // Link each record to the commission it pays (clears 2350 when paid).
      for (const row of (inserted ?? []) as { id: string; staff_profile_id: string }[]) {
        const i = newStaff.findIndex(s => s.id === row.staff_profile_id);
        if (i >= 0) await attachCommission(row.id, commissions[i].ids);
      }

      // Notify each staff member
      for (let i = 0; i < newStaff.length; i++) {
        const staff = newStaff[i];
        if (!staff.linked_user_id) continue;
        const rec = records[i];
        await supabase.from('notifications').insert({
          user_id: staff.linked_user_id,
          title: '💰 Payslip ready',
          message: `Your payslip for ${formData.period_start} – ${formData.period_end} has been generated. Basic: ₦${Number(rec.basic_salary).toLocaleString()}, Allowances: ₦${Number(rec.allowances).toLocaleString()}${rec.commission > 0 ? `, Commission: ₦${Number(rec.commission).toLocaleString()}` : ''}, Deductions: ₦${Number(rec.deductions).toLocaleString()}, Net Pay: ₦${Number(rec.net_pay).toLocaleString()}. View details in My Payslip.`,
          type: 'payroll',
        });
      }
      return { created: newStaff.length, skipped: skippedCount };
    },
    onSuccess: (result, vars) => {
      void showPeriod(vars.period_end);
      queryClient.invalidateQueries({ queryKey: ['payroll-pending-commission'] });
      setShowDialog(false);
      setAllowances(0);
      setDeductions(0);
      const msg = result.skipped > 0
        ? `Created ${result.created} records. ${result.skipped} skipped (already exist).`
        : `Payroll generated for ${result.created} staff`;
      toast({ title: 'Success', description: msg });
    },
    onError: (error: any) => {
      queryClient.invalidateQueries({ queryKey: ['payroll-records'] });
      queryClient.invalidateQueries({ queryKey: ['payroll-pending-commission'] });
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    },
  });

  const generateSingleMutation = useMutation({
    mutationFn: async (formData: { staff_profile_id: string; salary_period: string; period_start: string; period_end: string; basic_salary: number; allowances: number; deductions: number }) => {
      if (!user) throw new Error('Not authenticated');
      const staff = staffProfiles.find(s => s.id === formData.staff_profile_id);
      if (!staff) throw new Error('Staff not found');

      const isDuplicate = await checkDuplicate(staff.id, formData.period_start, formData.period_end);
      if (isDuplicate) {
        throw new Error(`Payroll for ${staff.full_name} already exists for this period (${formData.period_start} to ${formData.period_end}).`);
      }

      const comm = commissionFor(staff.id, formData.period_end);
      const stat = statFor(formData.basic_salary, formData.allowances, formData.deductions, comm.amount);
      const netPay = stat.netPay;
      const { data: inserted, error } = await (supabase as any).from('payroll_records').insert({
        user_id: user.id,
        staff_profile_id: staff.id,
        staff_name: staff.full_name,
        staff_id_number: `EMP-${staff.id.substring(0, 4).toUpperCase()}`,
        department: staff.departments?.name || null,
        position: staff.position,
        salary_period: formData.salary_period,
        period_start: formData.period_start,
        period_end: formData.period_end,
        basic_salary: formData.basic_salary,
        allowances: formData.allowances,
        commission: comm.amount,
        deductions: stat.totalDeductions,
        paye: stat.paye,
        pension_employee: stat.pensionEmployee,
        pension_employer: stat.pensionEmployer,
        nhf: stat.nhf,
        other_deductions: stat.otherDeductions,
        net_pay: netPay,
        bank_name: staff.bank_name,
        account_number: staff.account_number,
        account_name: staff.account_name,
        status: 'pending',
      }).select('id').single();
      if (error) throw error;
      await attachCommission(inserted.id, comm.ids);

      // Notify the staff member
      if (staff.linked_user_id) {
        await supabase.from('notifications').insert({
          user_id: staff.linked_user_id,
          title: '💰 Payslip ready',
          message: `Your payslip for ${formData.period_start} – ${formData.period_end} has been generated. Basic: ₦${Number(formData.basic_salary).toLocaleString()}, Allowances: ₦${Number(formData.allowances).toLocaleString()}${comm.amount > 0 ? `, Commission: ₦${comm.amount.toLocaleString()}` : ''}, Deductions: ₦${Number(stat.totalDeductions).toLocaleString()}, Net Pay: ₦${Number(netPay).toLocaleString()}. View details in My Payslip.`,
          type: 'payroll',
        });
      }
    },
    onSuccess: (_result, vars) => {
      void showPeriod(vars.period_end);
      queryClient.invalidateQueries({ queryKey: ['payroll-pending-commission'] });
      setShowDialog(false);
      setSelectedStaffId('');
      setAllowances(0);
      setDeductions(0);
      toast({ title: 'Success', description: 'Payroll entry created' });
    },
    onError: (error: any) => toast({ title: 'Error', description: error.message, variant: 'destructive' }),
  });

  // Edit mutation — "deductions" from the form is the NON-statutory portion;
  // statutory amounts are recomputed from the edited salary so the record
  // stays internally consistent (records created without statutory keep none).
  const editMutation = useMutation({
    mutationFn: async (data: { id: string; allowances: number; other_deductions: number; basic_salary: number; commission: number; notes: string | null; statutory: boolean }) => {
      // Commission is fixed by the payouts linked to the record; it is carried
      // through unchanged so PAYE and net pay stay consistent with it.
      const stat = data.statutory
        ? computeStatutory({ basic: data.basic_salary, allowances: data.allowances, otherDeductions: data.other_deductions, commission: data.commission })
        : manualDeductions(data.basic_salary, data.allowances, data.other_deductions, data.commission);
      const { error } = await supabase.from('payroll_records')
        .update({
          basic_salary: data.basic_salary,
          allowances: data.allowances,
          deductions: stat.totalDeductions,
          paye: stat.paye,
          pension_employee: stat.pensionEmployee,
          pension_employer: stat.pensionEmployer,
          nhf: stat.nhf,
          other_deductions: stat.otherDeductions,
          net_pay: stat.netPay,
          notes: data.notes,
        })
        .eq('id', data.id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payroll-records'] });
      setEditRecord(null);
      toast({ title: 'Updated', description: 'Payroll record updated' });
    },
    onError: (error: any) => toast({ title: 'Error', description: error.message, variant: 'destructive' }),
  });

  // Cancellation, not deletion — a paid salary is a fact about someone's pay.
  const deleteMutation = useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => {
      if (!reason.trim()) throw new Error('A cancellation needs a reason. Nothing was changed.');
      const { error } = await (supabase as any)
        .from('payroll_records')
        .update({ cancelled_at: new Date().toISOString(), cancellation_reason: reason.trim() })
        .eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payroll-records'] });
      queryClient.invalidateQueries({ queryKey: ['payroll-pending-commission'] });
      setCancelRecord(null);
      setCancelReason('');
      toast({ title: 'Cancelled', description: 'Payroll record cancelled and its posting reversed. Any commission on it returns to the next run.' });
    },
    onError: (error: any) => toast({ title: 'Error', description: error.message, variant: 'destructive' }),
  });

  const approvePayroll = async (ids: string[]) => {
    const { data, error } = await (supabase as any).rpc('approve_payroll', { p_ids: ids });
    if (error) { toast({ title: 'Could not approve', description: error.message, variant: 'destructive' }); return; }
    toast({ title: data === 1 ? 'Payslip approved' : `${data ?? 0} payslips approved`, description: 'It can now be paid by someone other than you.' });
    queryClient.invalidateQueries({ queryKey: ['payroll-records'] });
  };

  const markPaidMutation = useMutation({
    mutationFn: async (id: string) => {
      const record = payrollRecords.find(r => r.id === id);
      if (!record) throw new Error('Record not found');

      // NOTE (audit fix A1): payroll is journalized by the DB trigger the
      // moment status becomes 'paid' — no mirror expense row is written here.
      // The old auto-expense caused every salary to be counted twice.
      const paidAt = new Date().toISOString();
      const { error } = await supabase.from('payroll_records').update({ status: 'paid', paid_at: paidAt }).eq('id', id);
      if (error) throw error;

      // Send notification to the staff member if they have a linked account
      try {
        const { data: staffProfile } = await supabase
          .from('staff_profiles')
          .select('linked_user_id')
          .eq('id', record.staff_profile_id)
          .single();

        if (staffProfile?.linked_user_id) {
          await supabase.from('notifications').insert({
            user_id: staffProfile.linked_user_id,
            title: 'Salary paid',
            message: `Your salary of ${formatNairaCompact(Number(record.net_pay))} for ${format(new Date(record.period_start), 'd MMM')} – ${format(new Date(record.period_end), 'd MMM yyyy')} has been processed.`,
            type: 'payroll',
            related_id: id,
          });
        }
      } catch (notifErr) {
        console.error('Notification error (non-blocking):', notifErr);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payroll-records'] });
      toast({ title: 'Success', description: 'Marked as paid — journalized to the ledger automatically' });
    },
  });

  const filteredRecords = useMemo(() => {
    return payrollRecords.filter(r => {
      const matchesSearch = r.staff_name.toLowerCase().includes(searchTerm.toLowerCase()) || (r.staff_id_number || '').toLowerCase().includes(searchTerm.toLowerCase());
      const matchesStatus = statusFilter === 'all' || r.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [payrollRecords, searchTerm, statusFilter]);

  const paging = usePagination(filteredRecords, 25);
  const periodText = (r: { period_start: string; period_end: string }) =>
    `${format(new Date(r.period_start), 'd MMM')} – ${format(new Date(r.period_end), 'd MMM yyyy')}`;

  const totalNetPay = filteredRecords.reduce((sum, r) => sum + Number(r.net_pay), 0);
  const totalBasic = filteredRecords.reduce((sum, r) => sum + Number(r.basic_salary), 0);
  const paidCount = filteredRecords.filter(r => r.status === 'paid').length;
  const pendingCount = filteredRecords.filter(r => r.status === 'pending').length;

  const exportToExcel = async () => {
    const [XLSX, { saveFile }] = await Promise.all([import('@/lib/exportLibs').then((m) => m.loadXlsx()), import('@/lib/saveFile')]);
    const headers = ['S/N', 'Staff ID', 'Staff Name', 'Department', 'Position', 'Salary Period', 'Period Start', 'Period End', 'Basic Salary', 'Allowances', 'Commission', 'PAYE', 'Pension (8%)', 'NHF', 'Other Deductions', 'Total Deductions', 'Net Pay', 'Employer Pension (10%)', 'Bank Name', 'Account Number', 'Account Name', 'Status', 'Paid Date'];
    const rows = filteredRecords.map((r, i) => [
      i + 1, r.staff_id_number, r.staff_name, r.department, r.position, r.salary_period,
      r.period_start, r.period_end, r.basic_salary, r.allowances, Number(r.commission ?? 0),
      r.paye ?? 0, r.pension_employee ?? 0, r.nhf ?? 0, r.other_deductions ?? r.deductions,
      r.deductions, r.net_pay, r.pension_employer ?? 0,
      r.bank_name, r.account_number, r.account_name, r.status,
      r.paid_at ? format(new Date(r.paid_at), 'd MMM yyyy') : '',
    ]);
    rows.push(['', '', '', '', '', '', '', 'TOTAL', totalBasic,
      filteredRecords.reduce((s, r) => s + Number(r.allowances), 0),
      filteredRecords.reduce((s, r) => s + Number(r.commission ?? 0), 0),
      filteredRecords.reduce((s, r) => s + Number(r.paye ?? 0), 0),
      filteredRecords.reduce((s, r) => s + Number(r.pension_employee ?? 0), 0),
      filteredRecords.reduce((s, r) => s + Number(r.nhf ?? 0), 0),
      filteredRecords.reduce((s, r) => s + Number(r.other_deductions ?? r.deductions), 0),
      filteredRecords.reduce((s, r) => s + Number(r.deductions), 0),
      totalNetPay,
      filteredRecords.reduce((s, r) => s + Number(r.pension_employer ?? 0), 0),
      '', '', '', '', '']);
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    ws['!cols'] = headers.map(() => ({ wch: 16 }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Payroll');
    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    saveFile(new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `Payroll_${format(new Date(), 'yyyy-MM-dd')}.xlsx`);
  };

  // Statutory filing schedules — one workbook, one sheet per agency, in the
  // layout the State IRS / PFAs / FMBN expect for monthly remittance filings.
  const exportStatutorySchedules = async () => {
    const [XLSX, { saveFile }] = await Promise.all([import('@/lib/exportLibs').then((m) => m.loadXlsx()), import('@/lib/saveFile')]);
    const rows = filteredRecords;
    // Pensionable pay excludes commission; taxable pay includes it.
    const gross = (r: PayrollRecord) => Number(r.basic_salary) + Number(r.allowances);
    const taxable = (r: PayrollRecord) => gross(r) + Number(r.commission ?? 0);

    const payeSheet = XLSX.utils.aoa_to_sheet([
      ['PAYE REMITTANCE SCHEDULE (State IRS — due 10th of following month)'],
      ['S/N', 'Employee Name', 'Employee ID', 'Period Start', 'Period End', 'Gross Pay', 'Pension (8%)', 'NHF (2.5%)', 'Taxable Base', 'PAYE Deducted'],
      ...rows.map((r, i) => [
        i + 1, r.staff_name, r.staff_id_number, r.period_start, r.period_end,
        taxable(r), Number(r.pension_employee ?? 0), Number(r.nhf ?? 0),
        taxable(r) - Number(r.pension_employee ?? 0) - Number(r.nhf ?? 0),
        Number(r.paye ?? 0),
      ]),
      ['', '', '', '', 'TOTAL',
        rows.reduce((s, r) => s + taxable(r), 0),
        rows.reduce((s, r) => s + Number(r.pension_employee ?? 0), 0),
        rows.reduce((s, r) => s + Number(r.nhf ?? 0), 0), '',
        rows.reduce((s, r) => s + Number(r.paye ?? 0), 0)],
    ]);

    const pensionSheet = XLSX.utils.aoa_to_sheet([
      ['PENSION CONTRIBUTION SCHEDULE (PFAs — due within 7 working days of payday)'],
      ['S/N', 'Employee Name', 'Employee ID', 'Period Start', 'Period End', 'Pensionable Pay', 'Employee 8%', 'Employer 10%', 'Total Contribution'],
      ...rows.map((r, i) => [
        i + 1, r.staff_name, r.staff_id_number, r.period_start, r.period_end,
        gross(r), Number(r.pension_employee ?? 0), Number(r.pension_employer ?? 0),
        Number(r.pension_employee ?? 0) + Number(r.pension_employer ?? 0),
      ]),
      ['', '', '', '', 'TOTAL',
        rows.reduce((s, r) => s + gross(r), 0),
        rows.reduce((s, r) => s + Number(r.pension_employee ?? 0), 0),
        rows.reduce((s, r) => s + Number(r.pension_employer ?? 0), 0),
        rows.reduce((s, r) => s + Number(r.pension_employee ?? 0) + Number(r.pension_employer ?? 0), 0)],
    ]);

    const nhfSheet = XLSX.utils.aoa_to_sheet([
      ['NHF CONTRIBUTION SCHEDULE (Federal Mortgage Bank of Nigeria — monthly)'],
      ['S/N', 'Employee Name', 'Employee ID', 'Period Start', 'Period End', 'Basic Salary', 'NHF 2.5%'],
      ...rows.map((r, i) => [
        i + 1, r.staff_name, r.staff_id_number, r.period_start, r.period_end,
        Number(r.basic_salary), Number(r.nhf ?? 0),
      ]),
      ['', '', '', '', 'TOTAL',
        rows.reduce((s, r) => s + Number(r.basic_salary), 0),
        rows.reduce((s, r) => s + Number(r.nhf ?? 0), 0)],
    ]);

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, payeSheet, 'PAYE');
    XLSX.utils.book_append_sheet(wb, pensionSheet, 'Pension');
    XLSX.utils.book_append_sheet(wb, nhfSheet, 'NHF');
    [payeSheet, pensionSheet, nhfSheet].forEach(ws => { ws['!cols'] = Array(10).fill({ wch: 16 }); });
    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    saveFile(new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `Statutory_Schedules_${format(new Date(), 'yyyy-MM-dd')}.xlsx`);
  };

  // Export the current (filtered) payroll list as a register PDF
  const exportToPdf = () => {
    const statusLabel = statusFilter === 'all' ? 'All statuses' : statusFilter === 'paid' ? 'Paid' : 'Pending';
    const chosen = payPeriods.find((p) => p.end === payPeriod);
    const periodLabel = chosen ? periodText({ period_start: chosen.start, period_end: chosen.end }) : 'All periods';
    exportPayrollRegisterPdf(filteredRecords, {
      scopeLabel: 'All Staff',
      filterLabel: `Status: ${statusLabel} · Period: ${periodLabel}`,
    });
  };

  // Render the selected record off-screen, then snapshot it into a payslip PDF
  useEffect(() => {
    if (!payslipRecord) return;
    let cancelled = false;
    const run = async () => {
      // Wait for the off-screen PayslipTemplate to paint
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const el = payslipRef.current;
      if (!el || cancelled) return;
      try {
        const [{ captureElement, canvasToPdfImage, savePdf }, { jsPDF }] = await Promise.all([
          import('@/lib/htmlToPdf'),
          import('@/lib/exportLibs').then((m) => m.loadJsPdf()),
        ]);
        const canvas = await captureElement(el, { scale: 2 });
        const { data: imgData, format: imgFormat } = canvasToPdfImage(canvas);
        // PayslipTemplate is A5-landscape (210mm × ~148mm)
        const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a5' });
        const pageW = pdf.internal.pageSize.getWidth();
        const imgH = (canvas.height / canvas.width) * pageW;
        // A payslip with long notes or bank details is taller than the page:
        // shrink it to fit instead of cutting off the bottom.
        const fit = Math.min(1, pdf.internal.pageSize.getHeight() / imgH);
        pdf.addImage(imgData, imgFormat, (pageW - pageW * fit) / 2, 0, pageW * fit, imgH * fit, undefined, 'FAST');
        const safeName = payslipRecord.staff_name.replace(/[^\w]+/g, '_');
        savePdf(pdf, `Payslip_${safeName}_${format(new Date(payslipRecord.period_end), 'yyyy-MM-dd')}.pdf`);
      } catch (err: any) {
        toast({ title: 'PDF failed', description: err?.message ?? 'Could not generate payslip', variant: 'destructive' });
      } finally {
        if (!cancelled) setPayslipRecord(null);
      }
    };
    run();
    return () => { cancelled = true; };
  }, [payslipRecord, toast]);

  const selectedStaff = selectedStaffId && selectedStaffId !== 'all' ? staffProfiles.find(s => s.id === selectedStaffId) : undefined;

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid gap-4 md:grid-cols-4">{[...Array(4)].map((_, i) => <Skeleton key={i} className="h-28" />)}</div>
        <Skeleton className="h-96" />
      </div>
    );
  }

  const payrollColumns: ResponsiveColumn<PayrollRecord>[] = [
    { key: "sn", header: "S/N", hideOnMobile: true, cell: (r) => filteredRecords.indexOf(r) + 1 },
    { key: "staffId", header: "Staff ID", hideOnMobile: true, cell: (r) => <span className="font-mono text-xs">{r.staff_id_number}</span> },
    { key: "name", header: "Staff name", primary: true, cell: (r) => <span className="font-medium">{r.staff_name}</span> },
    { key: "dept", header: "Department", cell: (r) => <span className="text-muted-foreground">{r.department || '-'}</span> },
    {
      key: "period", header: "Period",
      cell: (r) => (
        <div className="text-sm">
          <Badge variant="outline" className="text-xs uppercase">{r.salary_period}</Badge>
          <p className="text-xs text-muted-foreground mt-1">{format(new Date(r.period_start), 'd MMM')} – {format(new Date(r.period_end), 'd MMM yyyy')}</p>
        </div>
      ),
    },
    { key: "basic", header: "Basic salary", align: "right", cell: (r) => formatNairaCompact(Number(r.basic_salary)) },
    { key: "allow", header: "Allowances", align: "right", cell: (r) => <span className="text-green-600">{formatNairaCompact(Number(r.allowances))}</span> },
    ...(filteredRecords.some(r => Number(r.commission ?? 0) > 0) ? [{
      key: "comm", header: "Commission", align: "right" as const,
      cell: (r: PayrollRecord) => <span className="text-green-600">{formatNairaCompact(Number(r.commission ?? 0))}</span>,
    }] : []),
    { key: "deduct", header: "Deductions", align: "right", cell: (r) => <span className="text-destructive">{formatNairaCompact(Number(r.deductions))}</span> },
    { key: "net", header: "Net pay", align: "right", cell: (r) => <span className="font-bold">{formatNairaCompact(Number(r.net_pay))}</span> },
    { key: "bank", header: "Bank details", hideOnMobile: true, cell: (r) => <span className="text-xs text-muted-foreground">{r.bank_name ? `${r.bank_name} - ${r.account_number}` : '-'}</span> },
    { key: "status", header: "Status", cell: (r) => <Badge variant={r.status === 'paid' ? 'default' : 'secondary'} className="text-xs">{r.status === 'paid' ? 'Paid' : 'Pending'}</Badge> },
    {
      key: "actions", header: "Actions", align: "right", mobileFooter: true,
      cell: (r) => (
        <div className="flex items-center gap-1 md:justify-end">
          <Button size="sm" variant="ghost" className="max-md:h-10 max-md:w-10" title="Download payslip PDF"
            aria-label={`Download payslip for ${r.staff_name}, ${periodText(r)}`}
            onClick={() => setPayslipRecord(r)} disabled={!!payslipRecord}>
            <FileText className="h-3 w-3 max-md:h-4 max-md:w-4" aria-hidden="true" />
          </Button>
          {r.status === 'pending' && (
            <>
              {!(r as any).approved_by && canApprovePayroll && (
                <Button size="sm" variant="outline" className="max-md:h-10" onClick={() => approvePayroll([r.id])}>Approve</Button>
              )}
              {(!approvalRequired || (r as any).approved_by) ? (
                <Button size="sm" variant="outline" className="max-md:h-10" onClick={() => markPaidMutation.mutate(r.id)}><CheckCircle className="h-3 w-3 mr-1" aria-hidden="true" />Pay</Button>
              ) : (
                <span className="text-xs text-muted-foreground">Waiting for approval</span>
              )}
            </>
          )}
          {/* Editing and cancelling sit behind a menu, away from the everyday buttons. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" className="max-md:h-10 max-md:w-10"
                aria-label={`More actions for ${r.staff_name}, ${periodText(r)}`}>
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {r.status === 'pending' && (
                <DropdownMenuItem onSelect={() => setEditRecord(r)}>
                  <Pencil className="mr-2 h-4 w-4" aria-hidden="true" />Edit
                </DropdownMenuItem>
              )}
              <DropdownMenuItem className="text-destructive focus:text-destructive"
                onSelect={() => { setCancelReason(''); setCancelRecord(r); }}>
                <Ban className="mr-2 h-4 w-4" aria-hidden="true" />{r.status === 'paid' ? 'Reverse this payment…' : 'Cancel record…'}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6 max-md:space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {/* The phone's top bar already names the page. */}
        <div className="max-lg:hidden">
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground">Payroll management</h1>
          <p className="text-muted-foreground mt-1">Generate and manage staff payroll</p>
        </div>
        {/* On a phone the buttons stay on one line and scroll sideways. */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:scrollbar-none max-sm:[&>*]:shrink-0">
          <Button variant="outline" onClick={exportToExcel} disabled={filteredRecords.length === 0}>
            <FileSpreadsheet className="h-4 w-4 mr-2" />Export Excel
          </Button>
          <Button variant="outline" onClick={exportToPdf} disabled={filteredRecords.length === 0}>
            <FileText className="h-4 w-4 mr-2" />Export PDF
          </Button>
          <Button variant="outline" onClick={exportStatutorySchedules} disabled={filteredRecords.length === 0}
            title="PAYE / Pension / NHF remittance schedules for filing">
            <FileSpreadsheet className="h-4 w-4 mr-2" />Statutory schedules
          </Button>
          <Button variant="outline" disabled={filteredRecords.filter(r => r.status === 'pending').length === 0} onClick={async () => {
            const { saveFile } = await import('@/lib/saveFile');
            const rows = filteredRecords.filter(r => r.status === 'pending');
            const header = 'Staff Name,Staff ID,Department,Bank Name,Account Number,Account Name,Net Pay (NGN),Period\n';
            const csv = rows.map(r => [
              `"${r.staff_name}"`,
              r.staff_id_number || '',
              `"${r.department || ''}"`,
              `"${r.bank_name || ''}"`,
              r.account_number || '',
              `"${r.account_name || ''}"`,
              Number(r.net_pay).toFixed(2),
              `"${format(new Date(r.period_start), 'd MMM')} - ${format(new Date(r.period_end), 'd MMM yyyy')}"`,
            ].join(',')).join('\n');
            const blob = new Blob([header + csv], { type: 'text/csv;charset=utf-8' });
            saveFile(blob, `bank-transfers-${format(new Date(), 'yyyy-MM-dd')}.csv`);
          }}>
            <FileSpreadsheet className="h-4 w-4 mr-2" />Bank transfers
          </Button>
          <Dialog open={showDialog} onOpenChange={setShowDialog}>
            <DialogTrigger asChild>
              <Button><Plus className="h-4 w-4 mr-2" />Generate payroll</Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg">
              <form onSubmit={(e) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                const salaryPeriod = fd.get('salary_period') as string;
                const periodStart = fd.get('period_start') as string;
                const periodEnd = fd.get('period_end') as string;
                if (selectedStaffId && selectedStaffId !== 'all') {
                  generateSingleMutation.mutate({ staff_profile_id: selectedStaffId, salary_period: salaryPeriod, period_start: periodStart, period_end: periodEnd, basic_salary: selectedStaff?.salary || 0, allowances, deductions });
                } else {
                  generatePayrollMutation.mutate({ salary_period: salaryPeriod, period_start: periodStart, period_end: periodEnd, allowances, deductions });
                }
              }}>
                <DialogHeader>
                  <DialogTitle>Generate payroll</DialogTitle>
                  <DialogDescription>Create payroll entries for staff. Duplicate periods are automatically skipped.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                  <div className="grid gap-2">
                    <Label>Staff</Label>
                    <Select value={selectedStaffId} onValueChange={setSelectedStaffId}>
                      <SelectTrigger><SelectValue placeholder="All staff" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All staff</SelectItem>
                        {staffProfiles.filter(s => payableFor(s, FINAL_PAY_CUTOFF) || commissionFor(s.id, '').amount > 0).map(s => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.full_name} — {formatNairaCompact(s.salary || 0)}{s.employment_status !== 'active' ? ' (left)' : ''}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Label>Salary period</Label>
                    <Select name="salary_period" defaultValue="monthly">
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{SALARY_PERIODS.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="grid gap-2"><Label>Period start</Label><DateInput name="period_start" required /></div>
                    <div className="grid gap-2"><Label>Period end</Label><DateInput name="period_end" required /></div>
                  </div>
                  {pendingCommission.length > 0 && (
                    <div className="rounded-md border border-green-200 bg-green-50 p-3 text-xs text-green-900 dark:border-green-500/30 dark:bg-green-500/10 dark:text-green-200">
                      {selectedStaff
                        ? (commissionFor(selectedStaff.id, '').amount > 0
                            ? <>Approved sales commission of <strong>{formatNairaCompact(commissionFor(selectedStaff.id, '').amount)}</strong> is owed and will be added for months ending on or before the period end, taxed through PAYE.</>
                            : <>No sales commission is owed to this person.</>)
                        : <>Approved sales commission of <strong>{formatNairaCompact(pendingCommission.reduce((t, p) => t + p.amount, 0))}</strong> is owed to {new Set(pendingCommission.map(p => p.staff_profile_id)).size} staff and will be added to their payslips for months ending on or before the period end, taxed through PAYE.</>}
                    </div>
                  )}
                  {selectedStaff && (
                    <div className="p-3 rounded-md bg-muted/50 text-sm">
                      <p><strong>Basic salary:</strong> {formatNairaCompact(selectedStaff.salary || 0)}</p>
                      <p><strong>Bank:</strong> {selectedStaff.bank_name || '—'} · {selectedStaff.account_number || '—'}</p>
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="grid gap-2"><Label>Allowances (₦)</Label><Input type="number" min="0" step="0.01" value={allowances} onChange={e => setAllowances(parseFloat(e.target.value) || 0)} /></div>
                    <div className="grid gap-2"><Label>Other deductions (₦)</Label><Input type="number" min="0" step="0.01" value={deductions} onChange={e => setDeductions(parseFloat(e.target.value) || 0)} /></div>
                  </div>
                  <div className="flex items-center justify-between rounded-md border p-3">
                    <div>
                      <Label htmlFor="auto_statutory" className="cursor-pointer">Statutory deductions (PAYE · Pension · NHF)</Label>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Auto-computed per staff — NTA 2025 PAYE bands, 8% pension, 2.5% NHF
                      </p>
                    </div>
                    <Switch id="auto_statutory" checked={autoStatutory} onCheckedChange={setAutoStatutory} />
                  </div>
                  {selectedStaff && autoStatutory && (() => {
                    const preview = computeStatutory({ basic: selectedStaff.salary || 0, allowances, otherDeductions: deductions, commission: commissionFor(selectedStaff.id, '').amount });
                    return (
                      <div className="rounded-md bg-muted/50 p-3 text-xs space-y-1">
                        <div className="flex justify-between"><span>Gross</span><span className="font-medium">{formatNairaCompact(preview.gross)}</span></div>
                        <div className="flex justify-between text-destructive"><span>PAYE</span><span>−{formatNairaCompact(preview.paye)}</span></div>
                        <div className="flex justify-between text-destructive"><span>Pension (8%)</span><span>−{formatNairaCompact(preview.pensionEmployee)}</span></div>
                        <div className="flex justify-between text-destructive"><span>NHF (2.5%)</span><span>−{formatNairaCompact(preview.nhf)}</span></div>
                        {preview.otherDeductions > 0 && (
                          <div className="flex justify-between text-destructive"><span>Other</span><span>−{formatNairaCompact(preview.otherDeductions)}</span></div>
                        )}
                        <div className="flex justify-between border-t pt-1 font-semibold"><span>Net pay</span><span>{formatNairaCompact(preview.netPay)}</span></div>
                        <div className="flex justify-between text-muted-foreground"><span>Employer pension (10%)</span><span>{formatNairaCompact(preview.pensionEmployer)}</span></div>
                      </div>
                    );
                  })()}
                </div>
                <DialogFooter>
                  <Button type="submit" disabled={generatePayrollMutation.isPending || generateSingleMutation.isPending}>
                    {(generatePayrollMutation.isPending || generateSingleMutation.isPending) ? 'Generating...' : 'Generate'}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* KPI Cards. One line on a phone, which opens to the cards. */}
      <PhoneSummary figures={[
        { label: 'Net pay', value: formatNairaCompact(totalNetPay) },
        { label: 'Pending', value: String(pendingCount) },
        { label: 'Paid', value: String(paidCount) },
      ]}>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2"><CardTitle className="text-sm font-medium">Total staff</CardTitle><Users className="h-4 w-4 text-muted-foreground" /></CardHeader>
          <CardContent><div className="text-2xl font-bold">{staffProfiles.filter(s => s.employment_status === 'active' && s.salary && s.salary > 0).length}</div><p className="text-xs text-muted-foreground">With salary on profile</p></CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2"><CardTitle className="text-sm font-medium">Total net pay</CardTitle><DollarSign className="h-4 w-4 text-muted-foreground" /></CardHeader>
          <CardContent><div className="text-2xl font-bold"><Money amount={totalNetPay} /></div><p className="text-xs text-muted-foreground">{filteredRecords.length} records</p></CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2"><CardTitle className="text-sm font-medium">Paid</CardTitle><CheckCircle className="h-4 w-4 text-green-600" /></CardHeader>
          <CardContent><div className="text-2xl font-bold text-green-600">{paidCount}</div><p className="text-xs text-muted-foreground">Completed payments</p></CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2"><CardTitle className="text-sm font-medium">Pending</CardTitle><Clock className="h-4 w-4 text-amber-600" /></CardHeader>
          <CardContent><div className="text-2xl font-bold text-amber-600">{pendingCount}</div><p className="text-xs text-muted-foreground">Awaiting payment</p></CardContent>
        </Card>
      </div>
      </PhoneSummary>

      {/* Filters: in the row on a desktop, behind one Filters button on a phone. */}
      <ListToolbar
        search={searchTerm}
        searchClassName="max-w-sm"
        onSearch={setSearchTerm}
        searchPlaceholder="Search staff name or ID..."
        activeCount={(statusFilter !== 'all' ? 1 : 0) + (periodFilter && periodFilter !== 'all' ? 1 : 0)}
        onClear={() => { setSearchTerm(''); setStatusFilter('all'); setPeriodFilter(''); setPayPeriod(payPeriods[0]?.end ?? 'all'); }}
        filters={[
          {
            label: 'Pay period',
            node: (
              <Select value={payPeriod || undefined} onValueChange={setPayPeriod}>
                <SelectTrigger className="w-52" aria-label="Pay period"><SelectValue placeholder="Pay period" /></SelectTrigger>
                <SelectContent>
                  {payPeriods.map((p) => (
                    <SelectItem key={p.end} value={p.end}>{periodText({ period_start: p.start, period_end: p.end })}</SelectItem>
                  ))}
                  <SelectItem value="all">All pay periods</SelectItem>
                </SelectContent>
              </Select>
            ),
          },
          {
            label: 'Status',
            node: (
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-32" aria-label="Status"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="all">All status</SelectItem><SelectItem value="pending">Pending</SelectItem><SelectItem value="paid">Paid</SelectItem></SelectContent>
              </Select>
            ),
          },
          {
            label: 'Frequency',
            node: (
              <Select value={periodFilter} onValueChange={setPeriodFilter}>
                <SelectTrigger className="w-36" aria-label="Pay frequency"><SelectValue placeholder="Any frequency" /></SelectTrigger>
                <SelectContent><SelectItem value="all">Any frequency</SelectItem>{SALARY_PERIODS.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
              </Select>
            ),
          },
        ]}
      />

      {/* Payroll Table */}
      <Card>
        <CardHeader><CardTitle>Payroll records</CardTitle><CardDescription>{filteredRecords.length} record(s) found</CardDescription></CardHeader>
        <CardContent className="overflow-x-auto">
          {filteredRecords.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <Calendar className="h-12 w-12 mx-auto mb-4 opacity-50" />
              <p className="text-lg font-medium">No payroll records yet</p>
              <p className="text-sm">Click "Generate payroll" to create entries from staff profiles</p>
            </div>
          ) : (
            <>
              <ResponsiveTable columns={payrollColumns} data={paging.pageData} rowKey={(r) => r.id} mobileSubtitle={(r) => r.staff_id_number} />
              <TablePagination page={paging.page} pageCount={paging.pageCount} total={paging.total} pageSize={paging.pageSize} onPageChange={paging.setPage} />
              <div className="mt-3 flex flex-wrap items-center justify-end gap-x-6 gap-y-1 border-t-2 pt-3 font-bold text-sm">
                <span className="mr-auto">TOTAL</span>
                <span>Basic: {formatNairaCompact(totalBasic)}</span>
                <span className="text-green-600">Allow: {formatNairaCompact(filteredRecords.reduce((s, r) => s + Number(r.allowances), 0))}</span>
                {filteredRecords.some(r => Number(r.commission ?? 0) > 0) && (
                  <span className="text-green-600">Comm: {formatNairaCompact(filteredRecords.reduce((s, r) => s + Number(r.commission ?? 0), 0))}</span>
                )}
                <span className="text-destructive">Deduct: {formatNairaCompact(filteredRecords.reduce((s, r) => s + Number(r.deductions), 0))}</span>
                <span>Net: {formatNairaCompact(totalNetPay)}</span>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Cancel, with the reason on record. Nothing is deleted: the entry is reversed. */}
      <Dialog open={!!cancelRecord} onOpenChange={(open) => { if (!open) setCancelRecord(null); }}>
        <DialogContent>
          {cancelRecord && (
            <form onSubmit={(e) => { e.preventDefault(); deleteMutation.mutate({ id: cancelRecord.id, reason: cancelReason }); }}>
              <DialogHeader>
                <DialogTitle>{cancelRecord.status === 'paid' ? 'Reverse this payment?' : 'Cancel this payroll record?'}</DialogTitle>
                <DialogDescription>
                  {cancelRecord.staff_name}, {periodText(cancelRecord)}, net pay {formatNairaCompact(Number(cancelRecord.net_pay))}.{' '}
                  {cancelRecord.status === 'paid'
                    ? 'This salary is marked paid. Reversing keeps the record and posts a reversal in the ledger.'
                    : 'The record is kept, marked cancelled.'}
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-2 py-4">
                <Label htmlFor="payroll-cancel-reason">Reason</Label>
                <Textarea id="payroll-cancel-reason" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Why is this record being cancelled?" required />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setCancelRecord(null)}>Keep record</Button>
                <Button type="submit" variant="destructive" disabled={!cancelReason.trim() || deleteMutation.isPending}>
                  {deleteMutation.isPending ? 'Cancelling…' : cancelRecord.status === 'paid' ? 'Reverse payment' : 'Cancel record'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Edit Dialog */}
      <Dialog open={!!editRecord} onOpenChange={(open) => { if (!open) setEditRecord(null); }}>
        <DialogContent>
          {editRecord && (
            <form onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              const hadStatutory =
                Number(editRecord.paye ?? 0) > 0 ||
                Number(editRecord.pension_employee ?? 0) > 0 ||
                Number(editRecord.nhf ?? 0) > 0;
              editMutation.mutate({
                id: editRecord.id,
                basic_salary: parseFloat(fd.get('edit_basic') as string),
                allowances: parseFloat(fd.get('edit_allowances') as string),
                other_deductions: parseFloat(fd.get('edit_deductions') as string) || 0,
                commission: Number(editRecord.commission ?? 0),
                notes: (fd.get('edit_notes') as string) || null,
                statutory: hadStatutory,
              });
            }}>
              <DialogHeader>
                <DialogTitle>Edit payroll — {editRecord.staff_name}</DialogTitle>
                <DialogDescription>{format(new Date(editRecord.period_start), 'd MMM')} – {format(new Date(editRecord.period_end), 'd MMM yyyy')}</DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-4">
                <div className="grid gap-2"><Label>Basic salary (₦)</Label><Input name="edit_basic" type="number" step="0.01" defaultValue={editRecord.basic_salary} required /></div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="grid gap-2"><Label>Allowances (₦)</Label><Input name="edit_allowances" type="number" step="0.01" defaultValue={editRecord.allowances} /></div>
                  <div className="grid gap-2">
                    <Label>Other deductions (₦)</Label>
                    <Input name="edit_deductions" type="number" step="0.01" defaultValue={editRecord.other_deductions ?? editRecord.deductions} />
                    {(Number(editRecord.paye ?? 0) > 0 || Number(editRecord.pension_employee ?? 0) > 0) && (
                      <p className="text-xs text-muted-foreground">PAYE, pension &amp; NHF are recomputed automatically from the edited salary.</p>
                    )}
                  </div>
                </div>
                <div className="grid gap-2"><Label>Notes</Label><Textarea name="edit_notes" defaultValue={editRecord.notes || ''} placeholder="Optional notes..." /></div>
              </div>
              <DialogFooter><Button type="submit" disabled={editMutation.isPending}>{editMutation.isPending ? 'Saving...' : 'Save changes'}</Button></DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Off-screen payslip template — captured by html2canvas for the per-row PDF */}
      {payslipRecord && (
        <div style={{ position: 'fixed', left: '-10000px', top: 0, pointerEvents: 'none' }} aria-hidden>
          <div ref={payslipRef}>
            <PayslipTemplate record={payslipRecord} />
          </div>
        </div>
      )}
    </div>
  );
};

export default Payroll;
