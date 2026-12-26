import { describe, expect, it } from 'vitest';
import { summariseUsage, type UsageMovement } from './stockUsage';

const beef = { name: 'Beef', category: 'Proteins' };
const move = (over: Partial<UsageMovement>): UsageMovement => ({
  movement_type: 'usage', quantity_change: -1, unit_cost: 100, occurred_on: '2026-12-20', products: beef, ...over,
});

describe('summariseUsage', () => {
  it('reports usage under the real item and category', () => {
    const s = summariseUsage([move({ quantity_change: -5, unit_cost: 6000 })], '2026-12-25');
    expect(s.byItem).toEqual([{ name: 'Beef', category: 'Proteins', quantity: 5, cost: 30000 }]);
    expect(s.byCategory[0]).toMatchObject({ category: 'Proteins', quantity: 5, cost: 30000 });
    expect(s.totalQuantity).toBe(5);
    expect(s.totalCost).toBe(30000);
    expect(s.lastUsedOn).toBe('2026-12-20');
  });

  it('counts kitchen usage, production issues and sales, and nothing else', () => {
    const s = summariseUsage([
      move({ movement_type: 'usage', quantity_change: -1 }),
      move({ movement_type: 'production_issue', quantity_change: -2 }),
      move({ movement_type: 'sale', quantity_change: -3 }),
      move({ movement_type: 'purchase', quantity_change: 50 }),
      move({ movement_type: 'stock_take', quantity_change: -9 }),
      move({ movement_type: 'adjustment', quantity_change: -380 }),
    ], '2026-12-25');
    expect(s.totalQuantity).toBe(6);
  });

  it('nets a reversal against the usage it cancels', () => {
    const s = summariseUsage([
      move({ movement_type: 'sale', quantity_change: -10 }),
      move({ movement_type: 'reversal', quantity_change: 10 }),
    ], '2026-12-25');
    expect(s.totalQuantity).toBe(0);
    expect(s.byItem).toEqual([]);
  });

  it('covers exactly the window, ending today', () => {
    const s = summariseUsage([
      move({ occurred_on: '2026-11-25' }), // day 31: outside
      move({ occurred_on: '2026-11-26' }), // day 30: inside
      move({ occurred_on: '2026-12-25' }),
    ], '2026-12-25');
    expect(s.days).toHaveLength(30);
    expect(s.days[0].date).toBe('2026-11-26');
    expect(s.days[29].date).toBe('2026-12-25');
    expect(s.totalQuantity).toBe(2);
  });

  it('says so when there is no usage', () => {
    const s = summariseUsage([], '2026-12-25');
    expect(s.lastUsedOn).toBeNull();
    expect(s.totalCost).toBe(0);
  });
});
