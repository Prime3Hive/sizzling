import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

import { materialFlows, rollUp, totalOf, type YajiFinanceRow } from './yaji';

const mv = (movement_type: string, quantity_change: number, reference_type: string | null = null) =>
  ({ product_id: 'p', movement_type, quantity_change, reference_type });

describe('materialFlows', () => {
  it('separates what came in, what batches used and everything else', () => {
    const f = materialFlows([
      mv('adjustment', 10, 'opening'), mv('purchase', 5, 'lpo'), mv('transfer', 2.5, 'yaji_move'),
      mv('production_issue', -4, 'production'), mv('adjustment', -0.5, 'manual'),
    ]).get('p');
    expect(f).toEqual({ received: 17.5, used: 4, other: -0.5 });
  });

  it('takes a reversed batch off what was used', () => {
    expect(materialFlows([mv('production_issue', -4, 'production'), mv('reversal', 4, 'production')]).get('p'))
      .toEqual({ received: 0, used: 0, other: 0 });
  });
});

const row = (p: Partial<YajiFinanceRow>): YajiFinanceRow => ({
  month: '2026-12-01', product_id: 'beef', produced: 0, material_cost: 0, other_cost: 0,
  sold: 0, revenue: 0, cost_of_sales: 0, losses: 0, ...p,
});

describe('finance', () => {
  const rows = [
    row({ produced: 40, material_cost: 60_000, other_cost: 4_000, sold: 10, revenue: 74_418.6, cost_of_sales: 16_000 }),
    row({ product_id: 'garlic', sold: 2, revenue: 14_883.72, cost_of_sales: 3_000, losses: 1_500 }),
    row({ month: '2027-01-01', sold: 5, revenue: 37_209.3, cost_of_sales: 8_000 }),
  ];

  it('takes the cost of bottles sold and lost off revenue, not the cost of every batch', () => {
    expect(totalOf(rows.slice(0, 1))).toMatchObject({ productionCost: 64_000, profit: 58_418.6, margin: 78.5 });
    expect(totalOf(rows.slice(1, 2)).profit).toBe(10_383.72);
  });

  it('groups by product and by month', () => {
    expect(rollUp(rows, 'product_id').map((t) => [t.key, t.sold])).toEqual([['beef', 15], ['garlic', 2]]);
    expect(rollUp(rows, 'month').map((t) => [t.key, t.sold])).toEqual([['2026-12-01', 12], ['2027-01-01', 5]]);
  });

  it('has no margin without sales, and accepts numbers sent as text', () => {
    expect(totalOf([row({ losses: 500 })])).toMatchObject({ profit: -500, margin: null });
    expect(totalOf([row({ revenue: '100.50' as unknown as number })]).revenue).toBe(100.5);
  });
});
