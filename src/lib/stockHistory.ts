// One item's stock history, a page at a time.
//
// The database works out each page (fn_stock_item_history, migration
// 20261226300000): the filters run in the query and every row comes back with
// the balance it left behind. Until that function exists the page falls back
// to the earlier way, loading the item's latest movements and doing the same
// sums here. Both paths return the same shape, and the sums below are the
// reference for what the database function must return.

import { beforeUnitChange } from './units';

export interface HistoryMovement {
  id: string;
  movement_type: string;
  quantity_change: number;
  reference_type: string | null;
  occurred_on: string;
  note: string | null;
  created_by: string | null;
  created_at: string;
  unit_cost: number | null;
  entered_qty?: number | null;
  entered_unit?: string | null;
  stock_unit?: string | null;
}

/** A ledger line with the stock level it left behind. */
export interface HistoryRow extends HistoryMovement {
  /** null for movements before the unit changed: they are in the old unit. */
  balance: number | null;
  old: boolean;
}

export interface HistoryFilters { type: string; from: string; to: string }

export interface HistoryPage {
  rows: HistoryRow[];
  /** Movements matching the filters. */
  total: number;
  /** Movements for the item, whatever the filters. */
  allTotal: number;
  totalIn: number;
  totalOut: number;
  /** Closing balance per day with a movement, oldest first (date filter only). */
  chart: { date: string; balance: number }[];
  /** false when the fallback had to cut the history short. */
  complete: boolean;
}

/**
 * Running balance, worked backwards from today's stock: the newest line left
 * the stock at its current level, and each older line left it at that level
 * minus everything after it. Movements before the latest unit change are in
 * the old unit, so they carry no balance and are not subtracted.
 * `movements` must be newest first.
 */
export function withBalances(movements: HistoryMovement[], onHand: number, resetAt: string | null | undefined): HistoryRow[] {
  let balance = onHand;
  return movements.map((m) => {
    const old = beforeUnitChange(m.created_at, resetAt);
    const row: HistoryRow = { ...m, balance: old ? null : balance, old };
    if (!old) balance -= Number(m.quantity_change);
    return row;
  });
}

const matches = (h: HistoryRow, f: HistoryFilters, withType = true) =>
  (!withType || f.type === 'all' || !f.type || h.movement_type === f.type)
  && (!f.from || h.occurred_on >= f.from)
  && (!f.to || h.occurred_on <= f.to);

/** One page of an already-loaded history, with the same totals the database returns. */
export function pageOfHistory(
  history: HistoryRow[], filters: HistoryFilters, page: number, pageSize: number, allTotal = history.length,
): HistoryPage {
  const filtered = history.filter((h) => matches(h, filters));
  let totalIn = 0, totalOut = 0;
  for (const h of filtered) {
    if (h.old) continue;   // old-unit movements can't be added to today's unit
    const q = Number(h.quantity_change);
    if (q > 0) totalIn += q; else totalOut += -q;
  }
  // history is newest first, so the first line seen for a day is its close.
  const byDay = new Map<string, number>();
  for (const h of history) {
    if (h.balance == null || !matches(h, filters, false)) continue;
    if (!byDay.has(h.occurred_on)) byDay.set(h.occurred_on, h.balance);
  }
  const start = Math.max(0, (page - 1) * pageSize);
  return {
    rows: filtered.slice(start, start + pageSize),
    total: filtered.length,
    allTotal,
    totalIn,
    totalOut,
    chart: [...byDay].map(([date, balance]) => ({ date, balance })).reverse(),
    complete: allTotal <= history.length,
  };
}

/** The database function's answer in the shape the page uses. */
export function pageFromRpc(payload: any): HistoryPage {
  const rows: HistoryRow[] = (payload?.rows ?? []).map((r: any) => ({
    ...r,
    quantity_change: Number(r.quantity_change),
    balance: r.balance == null ? null : Number(r.balance),
    old: !!r.is_old,
  }));
  return {
    rows,
    total: Number(payload?.total ?? rows.length),
    allTotal: Number(payload?.all_total ?? payload?.total ?? rows.length),
    totalIn: Number(payload?.total_in ?? 0),
    totalOut: Number(payload?.total_out ?? 0),
    chart: (payload?.chart ?? []).map((c: any) => ({ date: String(c.date), balance: Number(c.balance) })),
    complete: true,
  };
}
