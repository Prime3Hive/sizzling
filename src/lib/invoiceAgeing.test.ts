import { describe, expect, it } from 'vitest';
import {
  ageingBucket, balanceDue, dateOrderProblems, daysBetween, daysOverdue, dueDateFor, invoiceDueDate, isOverdue, summariseAgeing,
} from './invoiceAgeing';

const inv = (over: Record<string, unknown> = {}) => ({
  status: 'invoice', payment_status: 'unpaid', issue_date: '2026-06-09', due_date: '2026-06-23',
  payment_terms_days: 14, total_amount: 100000, amount_paid: 0, ...over,
});

describe('due dates', () => {
  it('counts terms in days from the issue date', () => {
    expect(dueDateFor('2026-06-09', 0)).toBe('2026-06-09');
    expect(dueDateFor('2026-06-09', 30)).toBe('2026-07-09');
    expect(dueDateFor('2026-12-20', 14)).toBe('2027-01-03');
    expect(dueDateFor('2026-06-09', -5)).toBe('2026-06-09');
  });

  it('uses the stored due date, and falls back to issue date plus terms', () => {
    expect(invoiceDueDate(inv())).toBe('2026-06-23');
    expect(invoiceDueDate(inv({ due_date: null, payment_terms_days: 7 }))).toBe('2026-06-16');
    expect(invoiceDueDate(inv({ due_date: undefined, payment_terms_days: undefined }))).toBe('2026-06-09');
  });

  it('never ages an invoice from its valid-until date', () => {
    // The invoice from the audit: dated 9 Jun with a quotation validity of 16 May.
    const odd = inv({ due_date: null, payment_terms_days: 0, valid_until: '2026-05-16' });
    expect(invoiceDueDate(odd)).toBe('2026-06-09');
    expect(daysOverdue(odd, '2026-06-09')).toBe(0);
    expect(daysOverdue(odd, '2026-06-12')).toBe(3);
  });

  it('counts whole days between dates', () => {
    expect(daysBetween('2026-06-09', '2026-06-09')).toBe(0);
    expect(daysBetween('2026-02-27', '2026-03-02')).toBe(3);
    expect(daysBetween('2026-06-09', '2026-06-01')).toBe(-8);
  });
});

describe('overdue', () => {
  it('is overdue only after the due date, and only while money is owed', () => {
    expect(isOverdue(inv(), '2026-06-23')).toBe(false);
    expect(daysOverdue(inv(), '2026-06-24')).toBe(1);
    expect(isOverdue(inv({ payment_status: 'paid', amount_paid: 100000 }), '2026-09-01')).toBe(false);
    expect(isOverdue(inv({ status: 'quotation' }), '2026-09-01')).toBe(false);
    expect(isOverdue(inv({ status: 'cancelled' }), '2026-09-01')).toBe(false);
  });

  it('works out the balance', () => {
    expect(balanceDue(inv({ amount_paid: 40000.5 }))).toBe(59999.5);
    expect(balanceDue(inv({ status: 'quotation' }))).toBe(0);
  });

  it('puts days overdue in buckets', () => {
    expect([0, 1, 30, 31, 60, 61, 90, 91].map(ageingBucket))
      .toEqual(['current', 'd1_30', 'd1_30', 'd31_60', 'd31_60', 'd61_90', 'd61_90', 'd90_plus']);
  });

  it('summarises what is owed by age', () => {
    const s = summariseAgeing([
      inv(),                                                         // 8 days late
      inv({ due_date: '2026-07-15', total_amount: 50000 }),          // not due
      inv({ due_date: '2026-03-01', amount_paid: 25000, payment_status: 'partial' }), // 122 days late
      inv({ payment_status: 'paid', amount_paid: 100000 }),
      inv({ status: 'quotation' }),
    ], '2026-07-01');
    expect(s.outstanding).toBe(225000);
    expect(s.overdueCount).toBe(2);
    expect(s.overdueAmount).toBe(175000);
    expect(s.buckets.current).toEqual({ count: 1, amount: 50000 });
    expect(s.buckets.d1_30).toEqual({ count: 1, amount: 100000 });
    expect(s.buckets.d90_plus).toEqual({ count: 1, amount: 75000 });
  });
});

describe('dateOrderProblems', () => {
  it('accepts dates in order', () => {
    expect(dateOrderProblems({ kind: 'invoice', issue_date: '2026-06-09', due_date: '2026-06-09' })).toEqual([]);
    expect(dateOrderProblems({ kind: 'quotation', issue_date: '2026-06-09', due_date: '2026-07-09', valid_until: '2026-06-23' })).toEqual([]);
  });

  it('rejects a due date before the issue date', () => {
    expect(dateOrderProblems({ kind: 'invoice', issue_date: '2026-06-09', due_date: '2026-06-08' }))
      .toEqual(['The due date cannot be before the issue date.']);
    expect(dateOrderProblems({ kind: 'invoice', issue_date: '2026-06-09', due_date: '' })).toEqual(['Choose the due date.']);
  });

  it('rejects a quotation valid until a date before it was issued', () => {
    expect(dateOrderProblems({ kind: 'quotation', issue_date: '2026-06-09', due_date: '2026-06-09', valid_until: '2026-05-16' }))
      .toEqual(['Valid until cannot be before the issue date.']);
    // An invoice no longer carries a validity date that matters.
    expect(dateOrderProblems({ kind: 'invoice', issue_date: '2026-06-09', due_date: '2026-06-09', valid_until: '2026-05-16' })).toEqual([]);
  });
});
