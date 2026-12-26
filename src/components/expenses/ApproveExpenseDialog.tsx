import { useEffect, useState } from 'react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { formatNairaCompact } from '@/lib/currency';
import { formatDate } from '@/lib/dates';
import { NO_RECEIPT_REASON_MIN_LENGTH, type ApprovalExpense } from '@/lib/expenseApproval';

interface Props {
  expense: ApprovalExpense | null;
  /** True when the expense has no receipt and no reason yet. */
  needsReason: boolean;
  duplicates: ApprovalExpense[];
  onCancel: () => void;
  /** `reason` is set only when one had to be typed here. */
  onApprove: (reason: string | null) => void;
}

/** Shown before approval when a reason is missing or the expense looks like a duplicate. */
export function ApproveExpenseDialog({ expense, needsReason, duplicates, onCancel, onApprove }: Props) {
  const [reason, setReason] = useState('');
  useEffect(() => { setReason(''); }, [expense?.id]);

  const reasonOk = !needsReason || reason.trim().length >= NO_RECEIPT_REASON_MIN_LENGTH;

  return (
    <AlertDialog open={!!expense} onOpenChange={(open) => { if (!open) onCancel(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Check before approving</AlertDialogTitle>
          <AlertDialogDescription>
            {expense ? `${expense.description || 'Expense'}, ${formatNairaCompact(Number(expense.amount))}, ${formatDate(expense.date)}` : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {duplicates.length > 0 && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            <p className="font-medium">
              {duplicates.length === 1 ? 'Another expense has' : `${duplicates.length} other expenses have`} the same date, amount and description.
            </p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              {duplicates.slice(0, 5).map((d) => (
                <li key={d.id}>{formatDate(d.date)}, {formatNairaCompact(Number(d.amount))}, {d.status ?? 'approved'}</li>
              ))}
            </ul>
            <p className="mt-1 text-muted-foreground">Approve only if this is a separate payment.</p>
          </div>
        )}

        {needsReason && (
          <div className="space-y-1.5">
            <Label htmlFor="approve-no-receipt-reason">No receipt is attached. Why is there none?</Label>
            <Textarea
              id="approve-no-receipt-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="For example: roadside seller, no receipt book"
              rows={3}
            />
            <p className="text-xs text-muted-foreground">
              At least {NO_RECEIPT_REASON_MIN_LENGTH} characters. To attach the receipt instead, cancel and edit the expense.
            </p>
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={!reasonOk} onClick={() => onApprove(needsReason ? reason.trim() : null)}>
            Approve
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
