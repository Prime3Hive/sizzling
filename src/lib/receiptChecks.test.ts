import { describe, expect, it } from 'vitest';
import { checkReceiptLine, isUnusualReceipt, median, usualReceipt } from './receiptChecks';

describe('median', () => {
  it('takes the middle value', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('usualReceipt', () => {
  it('is the median of recent deliveries', () => {
    expect(usualReceipt([20, 25, 20, 30, 20])).toBe(20);
  });

  it('is not thrown by one wrong entry, unlike an average', () => {
    // One delivery was booked as 2,000 by mistake.
    expect(usualReceipt([20, 2000, 25, 20])).toBe(22.5);
  });

  it('says nothing with fewer than three deliveries', () => {
    expect(usualReceipt([20, 25])).toBeNull();
    expect(usualReceipt([])).toBeNull();
  });

  it('looks at the latest 20 only', () => {
    const recent = Array.from({ length: 20 }, () => 10);
    expect(usualReceipt([...recent, 500, 500, 500])).toBe(10);
  });
});

describe('isUnusualReceipt', () => {
  it('flags more than 3 times the usual, not exactly 3 times', () => {
    expect(isUnusualReceipt(60, 20)).toBe(false);
    expect(isUnusualReceipt(60.1, 20)).toBe(true);
    expect(isUnusualReceipt(1000, null)).toBe(false);
  });
});

describe('checkReceiptLine', () => {
  const base = { qty: 20, unit: 'bag', stocked: true, stockUnit: 'kg', factor: 10, factorKnown: true, usual: null };

  it('converts the ordered unit to stock units', () => {
    expect(checkReceiptLine(base)).toMatchObject({ stockQty: 200, converts: true, needsFactor: false, unusual: false });
  });

  it('catches 20 bags booked for a 20 kg delivery', () => {
    // The item usually arrives 20 kg at a time. 20 bags of 10 kg is 200 kg: ten times that.
    const c = checkReceiptLine({ ...base, usual: 20 });
    expect(c).toMatchObject({ stockQty: 200, unusual: true, timesUsual: 10 });
  });

  it('adds the quantity as it is when ordered in the stock unit', () => {
    expect(checkReceiptLine({ ...base, unit: 'kg', factor: 1 })).toMatchObject({ stockQty: 20, converts: false });
    // A stray factor is ignored when no conversion applies.
    expect(checkReceiptLine({ ...base, unit: 'kg', factor: 10 }).stockQty).toBe(20);
  });

  it('refuses a unit it cannot convert', () => {
    // Fuel stocked in litres, received as "120 piece" with no pack size for piece.
    const c = checkReceiptLine({ qty: 120, unit: 'piece', stocked: true, stockUnit: 'litre', factor: 1, factorKnown: false, usual: 100 });
    expect(c).toMatchObject({ needsFactor: true, converts: true, unusual: false });
  });

  it('has nothing to check on a line that is not a stock item', () => {
    expect(checkReceiptLine({ ...base, stocked: false })).toMatchObject({ stockQty: 0, converts: false, needsFactor: false, unusual: false });
  });

  it('does not flag a normal delivery', () => {
    expect(checkReceiptLine({ ...base, qty: 3, usual: 20 })).toMatchObject({ stockQty: 30, unusual: false, timesUsual: null });
  });
});
