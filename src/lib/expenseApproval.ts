// What an approver is told before an expense is approved (fix B8).

export const NO_RECEIPT_REASON_MIN_LENGTH = 10;

export interface ApprovalExpense {
  id: string;
  date: string;
  description: string | null;
  amount: number;
  amount_minor?: number | string | null;
  receipt_path: string | null;
  no_receipt_reason?: string | null;
  status?: string | null;
  cancelled_at?: string | null;
}

const kobo = (e: ApprovalExpense): number =>
  e.amount_minor != null ? Number(e.amount_minor) : Math.round(Number(e.amount) * 100);

const norm = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** True when the expense has neither a receipt nor a typed reason of real length. */
export function needsReceiptReason(e: Pick<ApprovalExpense, 'receipt_path' | 'no_receipt_reason'>): boolean {
  if ((e.receipt_path ?? '').trim()) return false;
  return (e.no_receipt_reason ?? '').trim().length < NO_RECEIPT_REASON_MIN_LENGTH;
}

/** Other live expenses on the same day, for the same amount, with the same description. */
export function exactDuplicates<T extends ApprovalExpense>(target: T, all: T[]): T[] {
  const d = norm(target.description);
  const k = kobo(target);
  return all.filter((o) =>
    o.id !== target.id
    && !o.cancelled_at
    && (o.status ?? 'approved') !== 'rejected'
    && o.date === target.date
    && kobo(o) === k
    && norm(o.description) === d);
}
