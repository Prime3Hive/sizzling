// When an invoice is due and how late it is.
//
// Ageing runs from the DUE date, not the issue date and never from a
// quotation's "valid until". An invoice saved before due dates existed has
// none, so it falls back to the issue date plus its payment terms (0 days =
// due on receipt).

import { addDays } from './dates';

export interface DueLike {
  status: string;
  payment_status?: string | null;
  issue_date: string;
  due_date?: string | null;
  payment_terms_days?: number | string | null;
  total_amount?: number | string | null;
  amount_paid?: number | string | null;
  /** Credit notes raised against the invoice; they reduce what is owed. */
  amount_credited?: number | string | null;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Due date from an issue date and payment terms in days. */
export function dueDateFor(issueDate: string, termsDays: number | string | null | undefined): string {
  const days = Math.max(0, Math.round(Number(termsDays) || 0));
  return addDays(issueDate, days);
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

/** The date payment is due. */
export function invoiceDueDate(inv: DueLike): string {
  if (inv.due_date && YMD.test(inv.due_date)) return inv.due_date;
  return dueDateFor(inv.issue_date, inv.payment_terms_days);
}

/** What is still owed, in naira. Nothing is owed on a quotation or a cancelled document. */
export function balanceDue(inv: DueLike): number {
  if (inv.status !== 'invoice') return 0;
  const owed = Math.round((Number(inv.total_amount) || 0) * 100)
    - Math.round((Number(inv.amount_paid) || 0) * 100)
    - Math.round((Number(inv.amount_credited) || 0) * 100);
  return Math.max(0, owed) / 100;
}

/** Days past the due date for an unpaid invoice; 0 when it is not overdue. */
export function daysOverdue(inv: DueLike, today: string): number {
  if (inv.status !== 'invoice' || inv.payment_status === 'paid' || balanceDue(inv) <= 0) return 0;
  return Math.max(0, daysBetween(invoiceDueDate(inv), today));
}

export const isOverdue = (inv: DueLike, today: string): boolean => daysOverdue(inv, today) > 0;

export type AgeingBucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';

export const AGEING_LABELS: Record<AgeingBucket, string> = {
  current: 'Not yet due',
  d1_30: '1 to 30 days',
  d31_60: '31 to 60 days',
  d61_90: '61 to 90 days',
  d90_plus: 'Over 90 days',
};

export function ageingBucket(days: number): AgeingBucket {
  if (days <= 0) return 'current';
  if (days <= 30) return 'd1_30';
  if (days <= 60) return 'd31_60';
  if (days <= 90) return 'd61_90';
  return 'd90_plus';
}

export interface AgeingSummary {
  buckets: Record<AgeingBucket, { count: number; amount: number }>;
  overdueCount: number;
  overdueAmount: number;
  outstanding: number;
}

/** Unpaid invoices by how far past their due date they are. Amounts in naira. */
export function summariseAgeing(invoices: DueLike[], today: string): AgeingSummary {
  const minor: Record<AgeingBucket, { count: number; amount: number }> = {
    current: { count: 0, amount: 0 }, d1_30: { count: 0, amount: 0 }, d31_60: { count: 0, amount: 0 },
    d61_90: { count: 0, amount: 0 }, d90_plus: { count: 0, amount: 0 },
  };
  let overdueCount = 0, overdueMinor = 0, outstandingMinor = 0;
  for (const inv of invoices) {
    const owed = Math.round(balanceDue(inv) * 100);
    if (owed <= 0) continue;
    const days = daysOverdue(inv, today);
    const b = minor[ageingBucket(days)];
    b.count += 1; b.amount += owed;
    outstandingMinor += owed;
    if (days > 0) { overdueCount += 1; overdueMinor += owed; }
  }
  (Object.keys(minor) as AgeingBucket[]).forEach((k) => { minor[k].amount = minor[k].amount / 100; });
  return { buckets: minor, overdueCount, overdueAmount: overdueMinor / 100, outstanding: outstandingMinor / 100 };
}

/** Problems with a document's dates; empty when they are in order. */
export function dateOrderProblems(d: {
  kind: 'quotation' | 'invoice';
  issue_date: string;
  due_date?: string | null;
  valid_until?: string | null;
}): string[] {
  const out: string[] = [];
  if (!YMD.test(d.issue_date)) return ['Choose the issue date.'];
  if (!d.due_date || !YMD.test(d.due_date)) out.push('Choose the due date.');
  else if (d.due_date < d.issue_date) out.push('The due date cannot be before the issue date.');
  if (d.kind === 'quotation' && d.valid_until && d.valid_until < d.issue_date) {
    out.push('Valid until cannot be before the issue date.');
  }
  return out;
}
