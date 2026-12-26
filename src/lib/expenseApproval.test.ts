import { describe, expect, it } from 'vitest';
import { exactDuplicates, needsReceiptReason, type ApprovalExpense } from './expenseApproval';

const exp = (over: Partial<ApprovalExpense>): ApprovalExpense => ({
  id: 'a', date: '2026-07-07', description: 'Event expenses', amount: 5_000_000,
  receipt_path: null, no_receipt_reason: null, status: 'pending', ...over,
});

describe('needsReceiptReason', () => {
  it('is satisfied by a receipt', () => {
    expect(needsReceiptReason({ receipt_path: 'r/x.pdf', no_receipt_reason: null })).toBe(false);
  });
  it('is satisfied by a real reason, not a token one', () => {
    expect(needsReceiptReason({ receipt_path: null, no_receipt_reason: 'Roadside seller, no receipt book' })).toBe(false);
    expect(needsReceiptReason({ receipt_path: null, no_receipt_reason: 'n/a' })).toBe(true);
    expect(needsReceiptReason({ receipt_path: '  ', no_receipt_reason: '' })).toBe(true);
  });
});

describe('exactDuplicates', () => {
  it('finds the same day, amount and description, ignoring case and spacing', () => {
    const a = exp({ id: 'a' });
    const b = exp({ id: 'b', description: '  event   EXPENSES ', status: 'approved' });
    expect(exactDuplicates(a, [a, b]).map((e) => e.id)).toEqual(['b']);
  });
  it('ignores a different day, amount or description', () => {
    const a = exp({ id: 'a' });
    expect(exactDuplicates(a, [
      a,
      exp({ id: 'b', date: '2026-07-08' }),
      exp({ id: 'c', amount: 5_000_000.01 }),
      exp({ id: 'd', description: 'Event logistics' }),
    ])).toEqual([]);
  });
  it('ignores cancelled and rejected expenses', () => {
    const a = exp({ id: 'a' });
    expect(exactDuplicates(a, [
      a,
      exp({ id: 'b', cancelled_at: '2026-07-08T10:00:00Z' }),
      exp({ id: 'c', status: 'rejected' }),
    ])).toEqual([]);
  });
  it('compares in kobo when the minor amount is stored', () => {
    const a = exp({ id: 'a', amount: 0, amount_minor: 166130000 });
    const b = exp({ id: 'b', amount: 1661300, amount_minor: '166130000' });
    expect(exactDuplicates(a, [a, b])).toHaveLength(1);
  });
});
