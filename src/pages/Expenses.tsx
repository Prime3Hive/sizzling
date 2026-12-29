import React, { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Skeleton } from '@/components/ui/skeleton';
import { Card, CardHeader, CardContent } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useRoles } from '@/hooks/useRoles';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import ExpenseFormDialog, { type EditingExpense } from '@/components/expenses/ExpenseFormDialog';
import BulkExpenseDialog from '@/components/expenses/BulkExpenseDialog';
import ExpenseRulesDialog from '@/components/expenses/ExpenseRulesDialog';
import ExpenseFilters from '@/components/expenses/ExpenseFilters';
import ExpenseTable, { type ExpenseRow } from '@/components/expenses/ExpenseTable';
import ExpenseSummary from '@/components/expenses/ExpenseSummary';
import { useExpenseCategories } from '@/hooks/useExpenseReference';
import { formatMinor, sumMinor } from '@/lib/money';
import { FilterChips, PageHeader, StatTile } from '@/components/shell/ui';
import { PhoneSummary } from '@/components/shell/phone';
import ReceiveExpenseStock, { isStockCategory } from '@/components/expenses/ReceiveExpenseStock';
import { todayLagos } from "@/lib/dates";
import { ApproveExpenseDialog } from '@/components/expenses/ApproveExpenseDialog';
import { exactDuplicates, needsReceiptReason } from '@/lib/expenseApproval';

type StatusFilter = 'all' | 'pending' | 'approved' | 'rejected';
type ReceiptFilter = 'all' | 'missing' | 'unexplained';
const minorOf = (e: ExpenseRow): bigint =>
  BigInt(e.amount_minor ?? Math.round((Number(e.amount) || 0) * 100));

const db = supabase as any;

const Expenses = () => {
  const { user } = useAuth();
  const { isAdmin, isManager, hasPermission } = useRoles();
  // Same rule the database applies to recording stock.
  const canReceiveStock = hasPermission('inventory', 'create') || isManager;
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [editingExpense, setEditingExpense] = useState<EditingExpense | null>(null);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [receiving, setReceiving] = useState<ExpenseRow | null>(null);

  const [filterStartDate, setFilterStartDate] = useState<Date | undefined>();
  const [filterEndDate, setFilterEndDate] = useState<Date | undefined>();
  const [filterCategory, setFilterCategory] = useState('all');
  const [filterBudget, setFilterBudget] = useState('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [receipts, setReceipts] = useState<ReceiptFilter>('all');

  // "New expense" from Home or the search palette lands here with ?new=1.
  const [searchParams, setSearchParams] = useSearchParams();
  const [openNew] = useState(() => searchParams.get('new') === '1');
  React.useEffect(() => {
    if (searchParams.get('new')) {
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { data: categories = [] } = useExpenseCategories();

  const { data: budgets = [] } = useQuery({
    queryKey: ['expense-budgets', user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('budgets')
        .select('id, title')
        .eq('user_id', user!.id)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!user,
  });

  const { data: expenses = [], isLoading } = useQuery<ExpenseRow[]>({
    queryKey: ['expenses', user?.id],
    queryFn: async () => {
      const { data, error } = await db
        .from('expenses')
        .select('*, budgets(title), payees(name)')
        .is('cancelled_at', null)
        .order('date', { ascending: false })
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!user,
  });

  // Names for the approver column.
  const { data: profiles = [] } = useQuery<{ user_id: string; full_name: string }[]>({
    queryKey: ['profiles-min'],
    queryFn: async () => {
      const { data, error } = await supabase.from('profiles').select('user_id, full_name');
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!user,
  });

  const nameOf = useMemo(() => {
    const map = Object.fromEntries(profiles.map((p) => [p.user_id, p.full_name]));
    return (id: string | null | undefined) => (id ? (map[id] ?? '—') : '—');
  }, [profiles]);

  // The "no receipt" report: nothing attached, whatever the amount.
  const noReceipt = (e: ExpenseRow) => !e.receipt_path;
  const noReceiptN = useMemo(() => expenses.filter(noReceipt).length, [expenses]);
  const unexplainedN = useMemo(() => expenses.filter((e) => noReceipt(e) && !e.no_receipt_reason).length, [expenses]);

  // Which expenses already have a stock-in linked to them.
  const { data: stockReceived = new Set<string>() } = useQuery<Set<string>>({
    queryKey: ['expense-stock-received'],
    enabled: canReceiveStock,
    queryFn: async () => {
      const { data, error } = await db.from('inventory_movements')
        .select('reference_id').eq('reference_type', 'expense').limit(10000);
      if (error) return new Set<string>();
      return new Set<string>((data ?? []).map((r: any) => r.reference_id).filter(Boolean));
    },
  });

  const filteredExpenses = useMemo(
    () =>
      expenses.filter((e) => {
        if (filterStartDate && new Date(e.date) < filterStartDate) return false;
        if (filterEndDate && new Date(e.date) > filterEndDate) return false;
        if (filterCategory !== 'all' && e.category !== filterCategory) return false;
        if (filterBudget !== 'all' && e.budget_id !== filterBudget) return false;
        if (status !== 'all' && (e.status ?? 'approved') !== status) return false;
        if (receipts === 'missing' && !noReceipt(e)) return false;
        if (receipts === 'unexplained' && !(noReceipt(e) && !e.no_receipt_reason)) return false;
        return true;
      }),
    [expenses, filterStartDate, filterEndDate, filterCategory, filterBudget, status, receipts],
  );

  const statusOf = (e: ExpenseRow) => e.status ?? 'approved';
  const monthKey = todayLagos().slice(0, 7);
  const tiles = useMemo(() => {
    const pending = expenses.filter((e) => statusOf(e) === 'pending');
    const thisMonth = expenses.filter((e) => (e.date ?? '').startsWith(monthKey));
    const approved = thisMonth.filter((e) => statusOf(e) === 'approved');
    const rejected = thisMonth.filter((e) => statusOf(e) === 'rejected');
    return {
      pending: formatMinor(sumMinor(pending.map(minorOf))), pendingN: pending.length,
      approved: formatMinor(sumMinor(approved.map(minorOf))), approvedN: approved.length,
      rejected: formatMinor(sumMinor(rejected.map(minorOf))), rejectedN: rejected.length,
    };
  }, [expenses, monthKey]);
  const countOf = (s: StatusFilter) => (s === 'all' ? expenses.length : expenses.filter((e) => statusOf(e) === s).length);
  const monthName = new Date().toLocaleDateString('en-GB', { month: 'long' });

  const activeCount =
    (filterStartDate ? 1 : 0) + (filterEndDate ? 1 : 0) +
    (filterCategory !== 'all' ? 1 : 0) + (filterBudget !== 'all' ? 1 : 0) +
    (status !== 'all' ? 1 : 0) + (receipts !== 'all' ? 1 : 0);
  const hasActiveFilters = activeCount > 0;

  const clearFilters = () => {
    setFilterStartDate(undefined);
    setFilterEndDate(undefined);
    setFilterCategory('all');
    setFilterBudget('all');
    setStatus('all');
    setReceipts('all');
  };

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['expenses'] });
    queryClient.invalidateQueries({ queryKey: ['pl-expenses'] });
    queryClient.invalidateQueries({ queryKey: ['budgets-with-spend'] });
  };

  // Maker-checker: an admin approves or rejects. A DB trigger posts the
  // journal on approval and refuses a non-admin status change.
  const [approving, setApproving] = useState<ExpenseRow | null>(null);
  const setStatusMutation = useMutation({
    mutationFn: async ({ id, status, reason }: { id: string; status: 'approved' | 'rejected'; reason?: string | null }) => {
      const patch = reason ? { status, no_receipt_reason: reason } : { status };
      const { error } = await supabase.from('expenses').update(patch as any).eq('id', id);
      if (error) throw error;
      return status;
    },
    onSuccess: (status) => {
      refresh();
      toast({ title: status === 'approved' ? 'Expense approved' : 'Expense rejected' });
    },
    onError: (error: any) => toast({ title: 'Error', description: error.message, variant: 'destructive' }),
  });

  // Expenses are cancelled, never deleted. The record and the reason stay on
  // file, and the journal behind it is reversed rather than disappearing.
  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const reason = window.prompt('Why is this expense being cancelled?')?.trim();
      if (!reason) throw new Error('A cancellation needs a reason. Nothing was changed.');
      const { error } = await db
        .from('expenses')
        .update({ cancelled_at: new Date().toISOString(), cancellation_reason: reason })
        .eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      refresh();
      toast({ title: 'Expense cancelled' });
    },
    onError: (error: any) => toast({ title: 'Error', description: error.message, variant: 'destructive' }),
  });

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="flex justify-between items-center">
          <div><Skeleton className="h-8 w-48 mb-2" /><Skeleton className="h-4 w-96" /></div>
          <Skeleton className="h-10 w-32" />
        </div>
        <Card>
          <CardHeader><Skeleton className="h-6 w-32" /></CardHeader>
          <CardContent>
            <div className="space-y-4">{[...Array(5)].map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const receiptChips = (className?: string) => (
    <FilterChips<ReceiptFilter>
      label="Receipts"
      className={className}
      value={receipts}
      onChange={setReceipts}
      options={[
        { value: 'all', label: 'All' },
        { value: 'missing', label: 'No receipt', count: noReceiptN },
        { value: 'unexplained', label: 'No receipt, no reason', count: unexplainedN },
      ]}
    />
  );

  return (
    <div className="space-y-6 max-md:space-y-3">
      <PageHeader
        title="Expenses"
        description="Money out, and what still needs sign-off."
        actions={<>
          {isAdmin && <ExpenseRulesDialog />}
          <BulkExpenseDialog onDone={refresh} />
          <ExpenseFormDialog onExpenseAdded={refresh} openOnMount={openNew} />
        </>}
      />

      {/* On a phone: one line with the two figures that matter, which opens to
          the three cards. */}
      <PhoneSummary figures={[
        { label: 'Waiting', value: tiles.pending },
        { label: `Approved in ${monthName}`, value: tiles.approved },
      ]}>
      <div className="grid gap-3 sm:grid-cols-3 sm:gap-4">
        <StatTile label="Waiting for approval" value={tiles.pending}
          sub={`${tiles.pendingN} expense${tiles.pendingN === 1 ? '' : 's'}${isAdmin && tiles.pendingN ? ' · approve below or in Inbox' : ''}`} />
        <StatTile label={`Approved in ${monthName}`} value={tiles.approved}
          sub={`${tiles.approvedN} expense${tiles.approvedN === 1 ? '' : 's'}`} />
        <StatTile label={`Rejected in ${monthName}`} value={tiles.rejected}
          sub={`${tiles.rejectedN} expense${tiles.rejectedN === 1 ? '' : 's'}`} />
      </div>
      </PhoneSummary>

      <FilterChips<StatusFilter>
        label="Status"
        value={status}
        onChange={setStatus}
        options={(['all', 'pending', 'approved', 'rejected'] as StatusFilter[]).map((v) => ({
          value: v, label: v === 'all' ? 'All' : v[0].toUpperCase() + v.slice(1), count: countOf(v),
        }))}
      />

      {/* A second row of chips on a desktop. On a phone they sit at the top of
          the Filters sheet, so one row of chips stands above the list, not two. */}
      {noReceiptN > 0 && receiptChips('max-sm:hidden')}

      <ExpenseFilters
        filterStartDate={filterStartDate}
        filterEndDate={filterEndDate}
        filterCategory={filterCategory}
        filterBudget={filterBudget}
        categories={categories}
        budgets={budgets}
        onStartDateChange={setFilterStartDate}
        onEndDateChange={setFilterEndDate}
        onCategoryChange={setFilterCategory}
        onBudgetChange={setFilterBudget}
        onClear={clearFilters}
        hasActiveFilters={hasActiveFilters}
        activeCount={activeCount}
        phoneExtra={noReceiptN > 0 ? (
          <div className="space-y-1.5">
            <p className="text-xs text-muted-foreground">Receipts</p>
            {receiptChips()}
          </div>
        ) : undefined}
        phoneExtraActive={receipts !== 'all' ? 1 : 0}
      />

      <ExpenseTable
        expenses={filteredExpenses}
        totalCount={expenses.length}
        hasActiveFilters={hasActiveFilters}
        resetKey={[filterStartDate?.getTime(), filterEndDate?.getTime(), filterCategory, filterBudget, status, receipts].join('|')}
        onClearFilters={clearFilters}
        onAddExpense={() => {}}
        onEdit={(e) => { setEditingExpense(e as EditingExpense); setIsEditOpen(true); }}
        onDelete={(id) => setDeleteId(id)}
        onSetStatus={isAdmin ? (id, status) => {
          // An approval stops for a typed reason when there is no receipt, and
          // for a warning when the expense looks like one already on file.
          const target = status === 'approved' ? expenses.find((e) => e.id === id) : undefined;
          if (target && (needsReceiptReason(target) || exactDuplicates(target as any, expenses as any).length > 0)) {
            setApproving(target);
          } else {
            setStatusMutation.mutate({ id, status });
          }
        } : undefined}
        onReceiveStock={canReceiveStock ? (e) => setReceiving(e) : undefined}
        isStockPurchase={(e) => isStockCategory(e.category) && e.source !== 'grn' && (e.status ?? 'approved') !== 'rejected'}
        stockReceived={stockReceived}
        nameOf={nameOf}
      />

      <ApproveExpenseDialog
        expense={approving as any}
        needsReason={!!approving && needsReceiptReason(approving)}
        duplicates={approving ? (exactDuplicates(approving as any, expenses as any) as any) : []}
        onCancel={() => setApproving(null)}
        onApprove={(reason) => {
          if (approving) setStatusMutation.mutate({ id: approving.id, status: 'approved', reason });
          setApproving(null);
        }}
      />

      <ReceiveExpenseStock expense={receiving} onClose={() => setReceiving(null)} />

      {editingExpense && (
        <ExpenseFormDialog
          onExpenseAdded={refresh}
          editingExpense={editingExpense}
          isEditOpen={isEditOpen}
          onEditOpenChange={(open) => { setIsEditOpen(open); if (!open) setEditingExpense(null); }}
          onExpenseUpdated={() => { refresh(); setEditingExpense(null); }}
        />
      )}

      <ExpenseSummary expenses={filteredExpenses} />

      <ConfirmDialog
        open={!!deleteId}
        onOpenChange={(open) => { if (!open) setDeleteId(null); }}
        title="Cancel this expense?"
        description="The expense stays on file, marked cancelled with your reason, and any journal posted against it is reversed. You will be asked why."
        confirmLabel="Cancel expense"
        onConfirm={() => { if (deleteId) { deleteMutation.mutate(deleteId); setDeleteId(null); } }}
      />
    </div>
  );
};

export default Expenses;
