import { describe, expect, it } from 'vitest';
import { lpoOrderValue, lpoStats } from './lpoStats';

const lpos = [
  { status: 'draft', total_amount: 10000 },
  { status: 'sent', total_amount: 25000.1 },
  { status: 'partially_received', total_amount: 40000.2 },
  { status: 'received', total_amount: '15000' },
  { status: 'cancelled', total_amount: 99999 },
];

describe('lpoOrderValue', () => {
  it('counts sent, partly received and received orders only', () => {
    expect(lpoOrderValue(lpos)).toBe(80000.3);
  });

  it('drops when an order is cancelled', () => {
    const before = lpoOrderValue(lpos);
    const after = lpoOrderValue(lpos.map((l) => (l.status === 'sent' ? { ...l, status: 'cancelled' } : l)));
    expect(before - after).toBeCloseTo(25000.1, 2);
  });

  it('rises when a draft is sent', () => {
    expect(lpoOrderValue(lpos.map((l) => (l.status === 'draft' ? { ...l, status: 'sent' } : l)))).toBe(90000.3);
  });

  it('is zero with only drafts and cancelled orders', () => {
    expect(lpoOrderValue([{ status: 'draft', total_amount: 5 }, { status: 'cancelled', total_amount: 7 }])).toBe(0);
  });
});

describe('lpoStats', () => {
  it('still counts every LPO in the total', () => {
    expect(lpoStats(lpos)).toEqual({ total: 5, pending: 2, received: 1, committed: 3, totalValue: 80000.3 });
  });
});
