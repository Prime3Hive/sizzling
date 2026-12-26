import { describe, expect, it } from 'vitest';
import { stockAsAt } from './stockValuation';

const rice = { id: 'rice', name: 'Rice', category: 'Grains', unit: 'kg', stock_quantity: 30, cost_per_unit: 2000 };
const oil = { id: 'oil', name: 'Oil', category: 'Oils', unit: 'litre', stock_quantity: 10, cost_per_unit: 3000 };
const mv = (sku_id: string, occurred_on: string, quantity_change: number, unit_cost: number | null = null) =>
  ({ sku_id, occurred_on, quantity_change, unit_cost });

describe('stockAsAt', () => {
  const moves = [
    mv('rice', '2026-12-01', 50),     // on or before the date: not undone
    mv('rice', '2026-12-10', -5),
    mv('rice', '2026-12-11', -15),
    mv('rice', '2026-12-20', 20),
    mv('oil', '2026-12-15', -2),
  ];

  it('undoes every movement dated after the day', () => {
    const v = stockAsAt([rice, oil], moves, '2026-12-05');
    const r = v.rows.find((x) => x.id === 'rice')!;
    // 30 now, less the +20 received, plus the 20 used = 30 on 5 Dec.
    expect(r.quantity).toBe(30);
    expect(r.movedSince).toBe(0);
    const o = v.rows.find((x) => x.id === 'oil')!;
    expect(o.quantity).toBe(12);
    expect(v.movementsUndone).toBe(4);
  });

  it('treats the as-at day itself as included', () => {
    // Movements dated 10 Dec happened on or before the end of 10 Dec.
    const v = stockAsAt([rice], moves, '2026-12-10');
    expect(v.rows[0].quantity).toBe(30 - 20 + 15);
  });

  it('gives today\'s figures when nothing has happened since', () => {
    const v = stockAsAt([rice, oil], moves, '2026-12-25');
    expect(v.rows.map((r) => r.quantity)).toEqual([30, 10]);
    expect(v.totalValue).toBe(30 * 2000 + 10 * 3000);
    expect(v.movementsUndone).toBe(0);
  });

  it('values at the current cost when movements carry no cost of their own', () => {
    const v = stockAsAt([rice], moves, '2026-12-15');
    // 30 now less the 20 received on 20 Dec = 10 kg at the current 2,000.
    expect(v.rows[0]).toMatchObject({ quantity: 10, unitCost: 2000, value: 20000, costedMovements: 0 });
    expect(v.movementsWithOwnCost).toBe(0);
  });

  it('uses a movement\'s own cost when it has one', () => {
    // 20 kg came in after the date at 2,500, not today's 2,000.
    const v = stockAsAt([rice], [mv('rice', '2026-12-20', 20, 2500)], '2026-12-15');
    // Value now 60,000 less 20 x 2,500 = 10,000 for the 10 kg that were there.
    expect(v.rows[0]).toMatchObject({ quantity: 10, value: 10000, unitCost: 1000, costedMovements: 1 });
    expect(v.movementsWithOwnCost).toBe(1);
  });

  it('values a balance at or below zero at nothing', () => {
    const v = stockAsAt([{ ...rice, stock_quantity: 5 }], [mv('rice', '2026-12-20', 20)], '2026-12-15');
    expect(v.rows[0]).toMatchObject({ quantity: -15, value: 0 });
    expect(v.totalValue).toBe(0);
    const neg = stockAsAt([{ ...rice, stock_quantity: -4 }], [], '2026-12-15');
    expect(neg.rows[0].value).toBe(0);
  });

  it('flags an item whose unit changed after the date and leaves it out of the total', () => {
    const v = stockAsAt([{ ...rice, resetAt: '2026-12-18T09:00:00Z' }, oil], moves, '2026-12-15');
    expect(v.rows.find((r) => r.id === 'rice')!.reliable).toBe(false);
    expect(v.excluded).toBe(1);
    expect(v.totalValue).toBe(10 * 3000);   // oil only: its 15 Dec movement is on the day, so not undone
    // A unit change on or before the date does not matter.
    expect(stockAsAt([{ ...rice, resetAt: '2026-12-15T09:00:00Z' }], moves, '2026-12-15').excluded).toBe(0);
  });

  it('ignores movements of items that are not in the list', () => {
    const v = stockAsAt([oil], moves, '2026-12-01');
    expect(v.rows).toHaveLength(1);
    expect(v.rows[0].quantity).toBe(12);
  });
});
