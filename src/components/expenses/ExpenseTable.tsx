import { Paged } from '@/components/ui/paged';
import React, { useMemo, useState } from 'react';
import { format, isToday, isYesterday, parseISO } from 'date-fns';
import {
  ArrowDown, ArrowUp, ArrowUpDown, Check, Download, Eye, Paperclip,
  PackagePlus, PackageCheck, Pencil, Plus, Trash2, TriangleAlert, X,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { formatMinor, sumMinor } from '@/lib/money';
import { cn } from '@/lib/utils';
import { useMediaQuery } from '@/hooks/use-media-query';
import { Money, statusLabel } from '@/components/shell/ui';
import { openUrl, saveFile } from '@/lib/saveFile';

// ─────────────────────────────────────────────────────────────────────────────
// The expense list (§7).
//
// Desktop: a sortable table with a total for the filtered set, because a
// reviewer cannot check what they are approving without one.
// Mobile: cards, never a horizontally scrolling table.
// ─────────────────────────────────────────────────────────────────────────────

export interface ExpenseRow {
  id: string;
  amount_minor?: number | null;
  amount: number;
  description: string;
  category: string | null;
  date: string;
  budget_id: string | null;
  receipt_path: string | null;
  /** Typed reason for having no receipt (needed at the receipt threshold). */
  no_receipt_reason?: string | null;
  created_at: string;
  cost_center: string | null;
  payment_method: string | null;
  expense_account_code?: string | null;
  payee_name?: string | null;
  payee_id?: string | null;
  reference?: string | null;
  status?: string;
  amount_suspect?: boolean;
  approved_by?: string | null;
  submitted_by?: string | null;
  budgets?: { title: string } | null;
  payees?: { name: string } | null;
  /** 'grn' expenses were created by a goods received note, which stocked the goods. */
  source?: string | null;
}

type SortKey =
  | 'date' | 'payee' | 'description' | 'category' | 'account'
  | 'budget' | 'amount' | 'receipt' | 'status' | 'approver';

interface Props {
  expenses: ExpenseRow[];
  totalCount: number;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  onAddExpense: () => void;
  onEdit?: (expense: ExpenseRow) => void;
  onDelete?: (id: string) => void;
  onSetStatus?: (id: string, status: 'approved' | 'rejected') => void;
  /** Offered on purchases of stock items that have not reached inventory yet. */
  onReceiveStock?: (expense: ExpenseRow) => void;
  /** Whether this expense is a purchase of something kept in stock. */
  isStockPurchase?: (expense: ExpenseRow) => boolean;
  /** Ids of expenses already received into stock. */
  stockReceived?: Set<string>;
  /** user_id → display name, for the approver column. */
  nameOf?: (id: string | null | undefined) => string;
  /** The filters in force; a change goes back to the first page. */
  resetKey?: string;
}

const STATUS_BADGE: Record<string, string> = {
  pending: 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30',
  approved: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
  rejected: 'bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/30',
};

const minorOf = (e: ExpenseRow): bigint =>
  BigInt(e.amount_minor ?? Math.round((Number(e.amount) || 0) * 100));

const payeeOf = (e: ExpenseRow): string => e.payees?.name ?? e.payee_name ?? '—';

/**
 * Truncate at a word boundary, never mid-word. The full text is revealed on
 * hover, and on tap on mobile.
 */
function truncateWords(text: string, max: number): { shown: string; truncated: boolean } {
  const clean = (text ?? '').trim();
  if (clean.length <= max) return { shown: clean, truncated: false };
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return { shown: (lastSpace > max * 0.5 ? cut.slice(0, lastSpace) : cut) + '…', truncated: true };
}

function TruncatedText({ text, max, className }: { text: string; max: number; className?: string }) {
  const [expanded, setExpanded] = useState(false);
  const { shown, truncated } = truncateWords(text, max);
  if (!truncated) return <span className={cn('[overflow-wrap:anywhere]', className)}>{text}</span>;
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setExpanded((v) => !v); }}
            className={cn('text-left [overflow-wrap:anywhere]', className)}
            aria-expanded={expanded}
          >
            {expanded ? text : shown}
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-sm">{text}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export default function ExpenseTable({
  expenses, totalCount, hasActiveFilters, onClearFilters, onAddExpense,
  onEdit, onDelete, onSetStatus, onReceiveStock, isStockPurchase, stockReceived, nameOf, resetKey,
}: Props) {
  const { toast } = useToast();
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'date', dir: 'desc' });

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));

  const sorted = useMemo(() => {
    const value = (e: ExpenseRow): string | number => {
      switch (sort.key) {
        case 'date': return e.date;
        case 'payee': return payeeOf(e).toLowerCase();
        case 'description': return (e.description ?? '').toLowerCase();
        case 'category': return (e.category ?? '').toLowerCase();
        case 'account': return e.expense_account_code ?? '';
        case 'budget': return (e.budgets?.title ?? '').toLowerCase();
        case 'amount': return Number(minorOf(e));
        case 'receipt': return e.receipt_path ? 1 : 0;
        case 'status': return e.status ?? 'approved';
        case 'approver': return (nameOf?.(e.approved_by) ?? '').toLowerCase();
      }
    };
    return [...expenses].sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
      return sort.dir === 'asc' ? cmp : -cmp;
    });
  }, [expenses, sort, nameOf]);

  const total = sumMinor(sorted.map(minorOf));

  // Phone list: a day heading with that day's total when sorted by date.
  const mobileGroups = useMemo(() => {
    if (sort.key !== 'date') return [{ key: 'all', label: null as string | null, total: total, rows: sorted }];
    const groups: { key: string; label: string | null; total: bigint; rows: typeof sorted }[] = [];
    for (const e of sorted) {
      const day = String(e.date).slice(0, 10);
      let g = groups[groups.length - 1];
      if (!g || g.key !== day) {
        const d = parseISO(day);
        const label = isToday(d) ? `Today · ${format(d, 'EEE d MMM')}`
          : isYesterday(d) ? `Yesterday · ${format(d, 'EEE d MMM')}`
          : format(d, 'EEE d MMM yyyy');
        g = { key: day, label, total: BigInt(0), rows: [] };
        groups.push(g);
      }
      g.rows.push(e);
    }
    for (const g of groups) g.total = sumMinor(g.rows.map(minorOf));
    return groups;
  }, [sorted, sort.key, total]);

  const viewReceipt = async (path: string) => {
    try {
      const { data, error } = await supabase.storage.from('receipts').createSignedUrl(path, 60);
      if (error) throw error;
      openUrl(data.signedUrl);
    } catch (e: any) {
      toast({ title: 'Could not open the receipt', description: e.message, variant: 'destructive' });
    }
  };

  const downloadReceipt = async (path: string, id: string) => {
    try {
      const { data, error } = await supabase.storage.from('receipts').download(path);
      if (error) throw error;
      saveFile(data, `receipt-${id}.${path.split('.').pop()}`);
    } catch (e: any) {
      toast({ title: 'Could not download the receipt', description: e.message, variant: 'destructive' });
    }
  };

  const SortButton = ({ label, k, align }: { label: string; k: SortKey; align?: 'right' | 'center' }) => {
    const active = sort.key === k;
    const Icon = !active ? ArrowUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
    return (
      <button
        type="button"
        onClick={() => toggleSort(k)}
        aria-label={`Sort by ${label}${active ? `, currently ${sort.dir === 'asc' ? 'ascending' : 'descending'}` : ''}`}
        className={cn(
          'inline-flex items-center gap-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded',
          active && 'text-foreground font-semibold',
          align === 'right' && 'flex-row-reverse',
        )}
      >
        {label}
        <Icon className="h-3 w-3 shrink-0" aria-hidden />
      </button>
    );
  };

  const ReceiptCell = ({ e }: { e: ExpenseRow }) => {
    const needed = true; // every expense needs a receipt or a typed reason
    if (e.receipt_path) {
      return (
        <div className="flex gap-1 justify-center">
          <Button variant="ghost" className="h-11 w-11 md:h-9 md:w-9 p-0" onClick={() => viewReceipt(e.receipt_path!)} aria-label="View receipt">
            <Eye className="h-4 w-4" aria-hidden />
          </Button>
          <Button variant="ghost" className="h-11 w-11 md:h-9 md:w-9 p-0" onClick={() => downloadReceipt(e.receipt_path!, e.id)} aria-label="Download receipt">
            <Download className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      );
    }
    if (needed) {
      return (
        <TooltipProvider delayDuration={200}>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="flex justify-center text-amber-600" aria-label="Receipt missing">
                <TriangleAlert className="h-4 w-4" aria-hidden />
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">
              {e.no_receipt_reason
                ? <>No receipt. Reason given: {e.no_receipt_reason}</>
                : <>No receipt attached and no reason given</>}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      );
    }
    return <span className="text-xs text-muted-foreground block text-center">—</span>;
  };

  // One layout in the DOM, not both with one hidden. Tailwind's `sm` breakpoint.
  const wide = useMediaQuery('(min-width: 640px)');
  // Phone: the one row whose details and actions are showing.
  const [openId, setOpenId] = useState<string | null>(null);

  if (expenses.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>All expenses</CardTitle>
        </CardHeader>
        <CardContent className="text-center py-12">
          <p className="text-muted-foreground mb-4">
            {totalCount === 0 ? 'No expenses recorded yet.' : 'No expenses match your filters.'}
          </p>
          {totalCount === 0 ? (
            <Button className="h-11" onClick={onAddExpense}>
              <Plus className="mr-2 h-4 w-4" aria-hidden />
              Add your first expense
            </Button>
          ) : (
            <Button variant="outline" className="h-11" onClick={onClearFilters}>
              Clear filters
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="min-w-0">
      <CardHeader className="flex-row items-start justify-between gap-4 flex-wrap space-y-0">
        <div>
          <CardTitle>All expenses</CardTitle>
          <CardDescription>
            {hasActiveFilters ? `Showing ${expenses.length} of ${totalCount}` : `${totalCount} recorded`}
          </CardDescription>
        </div>
        {/* The total for the filtered set — previously absent. */}
        <div className="text-right">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">
            Total {hasActiveFilters ? 'shown' : ''}
          </p>
          <p className="text-xl font-bold tabular-nums" role="status"><Money amount={Number(total) / 100} /></p>
        </div>
      </CardHeader>

      <CardContent className="min-w-0">
        <Paged items={sorted} resetKey={`${sort.key}|${sort.dir}|${resetKey ?? ''}`}>{(rows) => {
        const onPage = new Set(rows);
        // A day split across two pages keeps its whole-day total.
        const groups = mobileGroups
          .map((g) => ({ ...g, rows: g.rows.filter((e) => onPage.has(e)) }))
          .filter((g) => g.rows.length > 0);
        return (<>
        {/* ── Desktop: sortable table ──
            Eleven columns did not fit a 1280 or 1440 px screen: Status was cut
            and Approver and Actions could not be reached. Below 1536 px
            Account, Budget and Approver move under the description, and
            Actions stays pinned to the right edge if the table still has to
            scroll sideways. */}
        {wide && <div className="min-w-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[110px]"><SortButton label="Date" k="date" /></TableHead>
                <TableHead className="min-w-[130px]"><SortButton label="Payee" k="payee" /></TableHead>
                <TableHead className="min-w-[180px]"><SortButton label="Description" k="description" /></TableHead>
                <TableHead className="w-[130px]"><SortButton label="Category" k="category" /></TableHead>
                <TableHead className="hidden w-[100px] 2xl:table-cell"><SortButton label="Account" k="account" /></TableHead>
                <TableHead className="hidden w-[120px] 2xl:table-cell"><SortButton label="Budget" k="budget" /></TableHead>
                <TableHead className="w-[130px] text-right"><SortButton label="Amount" k="amount" align="right" /></TableHead>
                <TableHead className="w-[100px] text-center"><SortButton label="Receipt" k="receipt" /></TableHead>
                <TableHead className="w-[120px] text-center"><SortButton label="Status" k="status" /></TableHead>
                <TableHead className="hidden w-[120px] 2xl:table-cell"><SortButton label="Approver" k="approver" /></TableHead>
                <TableHead className="sticky right-0 w-[100px] bg-card text-center">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="whitespace-nowrap font-medium">
                    {format(new Date(e.date), 'd MMM yyyy')}
                  </TableCell>
                  <TableCell><TruncatedText text={payeeOf(e)} max={22} className="text-sm" /></TableCell>
                  <TableCell>
                    <TruncatedText text={e.description ?? ''} max={48} className="text-sm" />
                    <p className="mt-0.5 text-xs text-muted-foreground 2xl:hidden">
                      {[
                        e.expense_account_code && `Account ${e.expense_account_code}`,
                        e.budgets?.title && `Budget: ${e.budgets.title}`,
                        e.approved_by && `Approved by ${nameOf?.(e.approved_by) ?? 'an approver'}`,
                      ].filter(Boolean).join(' · ')}
                    </p>
                  </TableCell>
                  <TableCell>
                    {e.category ? <Badge variant="outline" className="font-normal">{e.category}</Badge> : '—'}
                  </TableCell>
                  <TableCell className="hidden text-sm tabular-nums text-muted-foreground 2xl:table-cell">
                    {e.expense_account_code ?? '—'}
                  </TableCell>
                  <TableCell className="hidden 2xl:table-cell"><TruncatedText text={e.budgets?.title ?? '—'} max={18} className="text-sm" /></TableCell>
                  <TableCell className="text-right font-semibold tabular-nums whitespace-nowrap">
                    {formatMinor(minorOf(e))}
                    {e.amount_suspect && (
                      <TooltipProvider delayDuration={200}>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="ml-1 text-amber-600" aria-label="Amount looks wrong">⚠</span>
                          </TooltipTrigger>
                          <TooltipContent>
                            The description mentions a much larger figure. Flagged for re-capture (M-03).
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    )}
                  </TableCell>
                  <TableCell><ReceiptCell e={e} /></TableCell>
                  <TableCell>
                    <div className="flex items-center justify-center gap-1">
                      <Badge variant="outline" className={cn(STATUS_BADGE[e.status ?? 'approved'])}>
                        {statusLabel(e.status ?? 'approved')}
                      </Badge>
                      {onSetStatus && (e.status ?? 'approved') === 'pending' && (
                        <>
                          <Button variant="ghost" className="h-10 w-10 md:h-9 md:w-9 p-0 text-emerald-600" aria-label="Approve" onClick={() => onSetStatus(e.id, 'approved')}>
                            <Check className="h-4 w-4" aria-hidden />
                          </Button>
                          <Button variant="ghost" className="h-10 w-10 md:h-9 md:w-9 p-0 text-destructive" aria-label="Reject" onClick={() => onSetStatus(e.id, 'rejected')}>
                            <X className="h-4 w-4" aria-hidden />
                          </Button>
                        </>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground 2xl:table-cell">
                    {e.approved_by ? (nameOf?.(e.approved_by) ?? '—') : '—'}
                  </TableCell>
                  <TableCell className="sticky right-0 bg-card">
                    <div className="flex gap-1 justify-center">
                      {onReceiveStock && isStockPurchase?.(e) && (stockReceived?.has(e.id) ? (
                        <span className="inline-flex h-9 w-9 items-center justify-center text-emerald-600" title="Received into stock">
                          <PackageCheck className="h-4 w-4" aria-label="Received into stock" />
                        </span>
                      ) : (
                        <Button variant="ghost" className="h-10 w-10 md:h-9 md:w-9 p-0" aria-label="Receive into stock" title="Receive into stock" onClick={() => onReceiveStock(e)}>
                          <PackagePlus className="h-4 w-4" aria-hidden />
                        </Button>
                      ))}
                      {onEdit && (
                        <Button variant="ghost" className="h-10 w-10 md:h-9 md:w-9 p-0" aria-label="Edit expense" onClick={() => onEdit(e)}>
                          <Pencil className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      )}
                      {onDelete && (
                        <Button variant="ghost" className="h-10 w-10 md:h-9 md:w-9 p-0 hover:text-destructive" aria-label="Cancel expense" onClick={() => onDelete(e.id)}>
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>}

        {/* ── Mobile: rows grouped by day, not a scrolling table ──
            Grouping only applies to the date sort, where it reads as a
            diary; any other sort is one plain list in that order.
            Each row is two lines. Tapping one opens its details and its
            actions (approve, reject, receipt, edit, cancel); before, every
            row carried all of them, and eight rows filled four screens. */}
        {!wide && <div className="-mx-2">
          {groups.map((g) => (
            <section key={g.key} aria-label={g.label ?? undefined}>
              {g.label && (
                <h2 className="flex justify-between px-2 pb-1.5 pt-4 text-xs font-extrabold uppercase tracking-[0.08em] text-muted-foreground first:pt-1">
                  <span>{g.label}</span>
                  <span className="tabular-nums">{formatMinor(g.total)}</span>
                </h2>
              )}
              <div className="divide-y divide-border">
                {g.rows.map((e) => {
                  const st = e.status ?? 'approved';
                  const open = openId === e.id;
                  return (
                    <article key={e.id} className="px-2">
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => setOpenId(open ? null : e.id)}
                        className="flex w-full items-start gap-3 py-3 text-left"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-semibold leading-snug">{e.description || payeeOf(e)}</span>
                          <span className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
                            {!e.receipt_path && <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-label="No receipt" />}
                            <span className="truncate">
                              {[g.label ? null : format(new Date(e.date), 'd MMM'), payeeOf(e), e.category].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <span className="font-bold tabular-nums">{formatMinor(minorOf(e))}</span>
                          <Badge variant="outline" className={cn('text-xs', STATUS_BADGE[st])}>{statusLabel(st)}</Badge>
                        </span>
                      </button>

                      {open && <div className="space-y-2 pb-3">
                      {/* The title above is cut to one line; here it is in full. */}
                      {e.description && <p className="text-sm [overflow-wrap:anywhere]">{e.description}</p>}
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="truncate">
                          {[e.budgets?.title, e.expense_account_code, e.approved_by && nameOf ? `by ${nameOf(e.approved_by)}` : null].filter(Boolean).join(' · ')}
                        </span>
                        {e.receipt_path ? (
                          <button
                            type="button"
                            onClick={() => viewReceipt(e.receipt_path!)}
                            className="inline-flex min-h-[44px] shrink-0 items-center gap-1 font-semibold text-primary"
                          >
                            <Paperclip className="h-3.5 w-3.5" aria-hidden />
                            Receipt
                          </button>
                        ) : (
                          <span className="inline-flex min-h-[44px] shrink-0 items-center gap-1 text-amber-700 dark:text-amber-400">
                            <TriangleAlert className="h-3.5 w-3.5" aria-hidden />
                            No receipt
                          </span>
                        )}
                      </div>

                      {(onEdit || onDelete || (onSetStatus && st === 'pending') || (onReceiveStock && isStockPurchase?.(e) && !stockReceived?.has(e.id))) && (
                        <div className="flex flex-wrap gap-2">
                          {onSetStatus && st === 'pending' && (
                            <>
                              <Button variant="outline" className="h-11 flex-1" onClick={() => onSetStatus(e.id, 'rejected')}>
                                <X className="h-4 w-4" aria-hidden />Reject
                              </Button>
                              <Button className="h-11 flex-1" onClick={() => onSetStatus(e.id, 'approved')}>
                                <Check className="h-4 w-4" aria-hidden />Approve
                              </Button>
                            </>
                          )}
                          {onReceiveStock && isStockPurchase?.(e) && !stockReceived?.has(e.id) && (
                            <Button variant="outline" className="h-11 flex-1" onClick={() => onReceiveStock(e)}>
                              <PackagePlus className="h-4 w-4" aria-hidden />Receive into stock
                            </Button>
                          )}
                          {onEdit && (
                            <Button variant="ghost" className="h-11 w-11 p-0" aria-label="Edit expense" onClick={() => onEdit(e)}>
                              <Pencil className="h-4 w-4" aria-hidden />
                            </Button>
                          )}
                          {onDelete && (
                            <Button variant="ghost" className="h-11 w-11 p-0 text-destructive" aria-label="Cancel expense" onClick={() => onDelete(e.id)}>
                              <Trash2 className="h-4 w-4" aria-hidden />
                            </Button>
                          )}
                        </div>
                      )}
                      </div>}
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>}
        </>);
        }}</Paged>
      </CardContent>
    </Card>
  );
}
