import { describe, expect, it } from 'vitest';
import { pageFromRpc, pageOfHistory, withBalances, type HistoryMovement } from './stockHistory';

// The same data as the database test for fn_stock_item_history, newest first.
const mv = (id: string, occurred_on: string, created_at: string, movement_type: string, quantity_change: number): HistoryMovement => ({
  id, occurred_on, created_at, movement_type, quantity_change, reference_type: null, note: null, created_by: null, unit_cost: null,
});
const moves = [
  mv('5', '2026-06-03', '2026-06-03T08:00:00Z', 'sale', -5),
  mv('4', '2026-06-02', '2026-06-02T18:00:00Z', 'usage', -10),
  mv('3', '2026-06-02', '2026-06-02T08:00:00Z', 'usage', -5),
  mv('2', '2026-06-01', '2026-06-01T08:00:00Z', 'purchase', 50),
  mv('1', '2026-05-01', '2026-05-01T08:00:00Z', 'purchase', 999),
];
const reset = '2026-05-15T00:00:00Z';
const all = { type: 'all', from: '', to: '' };

describe('withBalances', () => {
  it('works back from the stock on hand', () => {
    const h = withBalances(moves, 30, null);
    expect(h.map((r) => r.balance)).toEqual([30, 35, 45, 50, 0]);
  });

  it('stops at the latest unit change', () => {
    const h = withBalances(moves, 30, reset);
    expect(h.map((r) => r.balance)).toEqual([30, 35, 45, 50, null]);
    expect(h[4].old).toBe(true);
  });
});

describe('pageOfHistory', () => {
  const history = withBalances(moves, 30, reset);

  it('pages without losing the balances', () => {
    const p2 = pageOfHistory(history, all, 2, 2);
    expect(p2.rows.map((r) => r.balance)).toEqual([45, 50]);
    expect(p2.total).toBe(5);
    expect(pageOfHistory(history, all, 3, 2).rows.map((r) => r.id)).toEqual(['1']);
  });

  it('filters by type and date, keeping the true balance of each row', () => {
    const p = pageOfHistory(history, { type: 'usage', from: '2026-06-02', to: '2026-06-02' }, 1, 25);
    expect(p.rows.map((r) => r.balance)).toEqual([35, 45]);
    expect(p).toMatchObject({ total: 2, allTotal: 5, totalIn: 0, totalOut: 15 });
  });

  it('leaves old-unit movements out of the totals', () => {
    expect(pageOfHistory(history, all, 1, 25)).toMatchObject({ totalIn: 50, totalOut: 20 });
  });

  it('charts one closing balance per day, oldest first', () => {
    expect(pageOfHistory(history, all, 1, 25).chart).toEqual([
      { date: '2026-06-01', balance: 50 }, { date: '2026-06-02', balance: 35 }, { date: '2026-06-03', balance: 30 },
    ]);
    // The type filter does not thin the chart; the date filter does.
    expect(pageOfHistory(history, { type: 'sale', from: '2026-06-02', to: '' }, 1, 25).chart.map((c) => c.date)).toEqual(['2026-06-02', '2026-06-03']);
  });

  it('says when the loaded history is only part of it', () => {
    expect(pageOfHistory(history, all, 1, 25, 9000).complete).toBe(false);
    expect(pageOfHistory(history, all, 1, 25).complete).toBe(true);
  });
});

describe('pageFromRpc', () => {
  it('reads the database function\'s answer', () => {
    const p = pageFromRpc({
      total: 2, all_total: 5, total_in: '0', total_out: '15',
      rows: [{ ...moves[1], quantity_change: '-10', balance: '35', is_old: false }, { ...moves[4], balance: null, is_old: true }],
      chart: [{ date: '2026-06-02', balance: '35' }],
    });
    expect(p.rows[0]).toMatchObject({ balance: 35, old: false, quantity_change: -10 });
    expect(p.rows[1]).toMatchObject({ balance: null, old: true });
    expect(p).toMatchObject({ total: 2, allTotal: 5, totalOut: 15, complete: true, chart: [{ date: '2026-06-02', balance: 35 }] });
  });

  it('copes with nothing', () => {
    expect(pageFromRpc(null)).toMatchObject({ rows: [], total: 0, chart: [] });
  });
});
