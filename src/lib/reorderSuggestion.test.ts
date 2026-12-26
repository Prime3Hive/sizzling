import { describe, expect, it } from 'vitest';
import { roundUpLevel, suggestReorderLevel, usageBySku, usageWindowStart } from './reorderSuggestion';

const m = (over: Record<string, unknown>) => ({
  sku_id: 'rice', movement_type: 'usage', quantity_change: -1, occurred_on: '2026-12-20', created_at: '2026-12-20T09:00:00Z', ...over,
});

describe('usageBySku', () => {
  it('adds kitchen usage, production issues and sales over the last 30 days', () => {
    const u = usageBySku([
      m({ quantity_change: -10 }),
      m({ movement_type: 'production_issue', quantity_change: -5 }),
      m({ movement_type: 'sale', quantity_change: -3 }),
      m({ movement_type: 'purchase', quantity_change: 100 }),
      m({ movement_type: 'stock_take', quantity_change: -40 }),
      m({ sku_id: 'oil', quantity_change: -2 }),
    ], '2026-12-25');
    expect(u.get('rice')).toBe(18);
    expect(u.get('oil')).toBe(2);
  });

  it('nets off reversals', () => {
    const u = usageBySku([m({ quantity_change: -10 }), m({ movement_type: 'reversal', quantity_change: 4 })], '2026-12-25');
    expect(u.get('rice')).toBe(6);
  });

  it('ignores movements outside the window', () => {
    expect(usageWindowStart('2026-12-25')).toBe('2026-11-26');
    const u = usageBySku([
      m({ occurred_on: '2026-11-25', quantity_change: -50 }),
      m({ occurred_on: '2026-11-26', quantity_change: -7 }),
      m({ occurred_on: '2026-12-26', quantity_change: -9 }),
    ], '2026-12-25');
    expect(u.get('rice')).toBe(7);
  });

  it('leaves out movements from before the item changed unit', () => {
    const u = usageBySku([
      m({ quantity_change: -20, created_at: '2026-12-01T09:00:00Z' }),
      m({ quantity_change: -3, created_at: '2026-12-15T09:00:00Z' }),
    ], '2026-12-25', { resetAt: () => '2026-12-10T00:00:00Z' });
    expect(u.get('rice')).toBe(3);
  });
});

describe('suggestReorderLevel', () => {
  it('is daily usage times lead time plus a safety margin', () => {
    // 60 used in 30 days = 2 a day; 7 days = 14; plus 25% = 17.5, rounded up to 18.
    expect(suggestReorderLevel(60)).toEqual({ level: 18, dailyUsage: 2 });
    // A longer lead time asks for more.
    expect(suggestReorderLevel(60, { leadDays: 14 })!.level).toBe(35);
    expect(suggestReorderLevel(60, { leadDays: 7, safetyMargin: 0 })!.level).toBe(14);
  });

  it('suggests nothing for an item that was not used', () => {
    expect(suggestReorderLevel(0)).toBeNull();
    expect(suggestReorderLevel(-5)).toBeNull();
    expect(suggestReorderLevel(null)).toBeNull();
  });

  it('keeps small quantities sensible', () => {
    expect(suggestReorderLevel(3)!.level).toBe(0.9);   // 0.1 a day x 7 x 1.25 = 0.875
    expect(suggestReorderLevel(9)!.level).toBe(3);     // 2.625 rounds up to 3
  });
});

describe('roundUpLevel', () => {
  it('rounds up, never down', () => {
    expect(roundUpLevel(13.2)).toBe(14);
    expect(roundUpLevel(14)).toBe(14);
    expect(roundUpLevel(2.3)).toBe(2.5);
    expect(roundUpLevel(2.5)).toBe(2.5);
    expect(roundUpLevel(0.42)).toBe(0.5);
    expect(roundUpLevel(0)).toBe(0);
  });
});
