import { describe, expect, it } from 'vitest';
import { creditNoteLimits, parseAmount } from './creditNote';

describe('parseAmount', () => {
  it('reads typed money', () => {
    expect(parseAmount('1,315,000.00')).toBe(1315000);
    expect(parseAmount('₦78,045')).toBe(78045);
  });
  it('rejects zero, negatives, words and a third decimal', () => {
    for (const bad of ['', '0', '-5', 'abc', '10.005', '1.2.3']) expect(parseAmount(bad)).toBeNull();
  });
});

describe('creditNoteLimits', () => {
  it('reduces what is owed on an unpaid invoice', () => {
    expect(creditNoteLimits({ total: 100000, paid: 0, credited: 0, credit: 25000 }))
      .toEqual({ maxCredit: 100000, balanceAfter: 75000, refund: 0 });
  });
  it('turns the excess into a refund on a paid invoice', () => {
    expect(creditNoteLimits({ total: 100000, paid: 100000, credited: 0, credit: 30000 }))
      .toEqual({ maxCredit: 100000, balanceAfter: 0, refund: 30000 });
  });
  it('refunds only the part beyond what was still owed', () => {
    expect(creditNoteLimits({ total: 100000, paid: 80000, credited: 0, credit: 30000 }))
      .toEqual({ maxCredit: 100000, balanceAfter: 0, refund: 10000 });
  });
  it('caps the credit at what earlier credit notes left', () => {
    expect(creditNoteLimits({ total: 100000, paid: 0, credited: 40000, credit: 0 }).maxCredit).toBe(60000);
  });
  it('stays exact in kobo', () => {
    expect(creditNoteLimits({ total: 0.3, paid: 0.1, credited: 0, credit: 0.2 }))
      .toEqual({ maxCredit: 0.3, balanceAfter: 0, refund: 0 });
  });
});
