// Stock valuation "as at" a past date.
//
// The system keeps today's balance and a history of movements, not a balance
// for every day. So the stock on an earlier date is worked BACKWARDS: start
// from today's quantity and undo every movement dated after that day.
//
//   quantity as at D = quantity now - sum(movements dated after D)
//   value as at D    = value now    - sum(movement quantity x its cost)
//
// Limits, stated plainly because the figure goes to an accountant:
//   - Cost. A movement is undone at its own unit_cost when it has one, and at
//     the item's CURRENT cost when it does not. Since purchases stopped
//     stamping a cost on movements, most of the valuation is at today's cost,
//     not the cost on the day. It is not FIFO or a dated average.
//   - Anything that changed stock without a movement (a quantity typed on the
//     item itself) cannot be undone and is carried back as if always there.
//   - An item whose stock unit changed after the date is in a different unit
//     before the change. It is listed, flagged, and left out of the total.
//   - A balance below zero is valued at nothing, as on the live stock list.

export interface ValuationItem {
  id: string;
  name: string;
  category?: string | null;
  unit?: string | null;
  stock_quantity: number | string | null;
  cost_per_unit?: number | string | null;
  /** Latest unit change or opening count (timestamp), if any. */
  resetAt?: string | null;
}

export interface ValuationMovement {
  sku_id: string | null | undefined;
  quantity_change: number | string;
  /** The business date of the movement, YYYY-MM-DD. */
  occurred_on: string;
  unit_cost?: number | string | null;
}

export interface ValuationRow {
  id: string;
  name: string;
  category: string;
  unit: string;
  /** Quantity on hand at the end of the as-at date. */
  quantity: number;
  unitCost: number;
  value: number;
  /** Net movement after the as-at date that was undone. */
  movedSince: number;
  /** How many of the undone movements carried their own cost. */
  costedMovements: number;
  /** false when the unit changed after the date: the row is not in the total. */
  reliable: boolean;
}

export interface Valuation {
  asAt: string;
  rows: ValuationRow[];
  totalValue: number;
  /** Items left out of the total because their unit changed after the date. */
  excluded: number;
  /** Movements undone, and how many of them carried their own cost. */
  movementsUndone: number;
  movementsWithOwnCost: number;
}

const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const round2 = (x: number) => Math.round(x * 100) / 100;
const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

export function stockAsAt(items: ValuationItem[], movements: ValuationMovement[], asAt: string): Valuation {
  let undone = 0, withCost = 0;
  // Each movement after the date is undone at its own cost, else the item's current cost.
  const perItem = new Map<string, { qty: number; value: number; costed: number }>();
  const costNow = new Map(items.map((it) => [it.id, n(it.cost_per_unit)]));
  for (const m of movements) {
    if (!m.sku_id || !(m.occurred_on > asAt)) continue;
    const acc = perItem.get(m.sku_id) ?? { qty: 0, value: 0, costed: 0 };
    const q = n(m.quantity_change);
    const own = n(m.unit_cost);
    acc.qty += q;
    acc.value += q * (own > 0 ? own : costNow.get(m.sku_id) ?? 0);
    if (own > 0) { acc.costed += 1; withCost += 1; }
    undone += 1;
    perItem.set(m.sku_id, acc);
  }

  let total = 0, excluded = 0;
  const rows: ValuationRow[] = items.map((it) => {
    const cost = n(it.cost_per_unit);
    const now = n(it.stock_quantity);
    const moved = perItem.get(it.id) ?? { qty: 0, value: 0, costed: 0 };
    const quantity = round4(now - moved.qty);
    const valueNow = Math.max(now, 0) * cost;
    const value = quantity > 0 ? Math.max(0, round2(valueNow - moved.value)) : 0;
    const unitCost = quantity > 0 && value > 0 ? round2(value / quantity) : cost;
    // A unit change after the date means earlier quantities are in the old unit.
    const reliable = !(it.resetAt && it.resetAt.slice(0, 10) > asAt);
    if (reliable) total += value; else excluded += 1;
    return {
      id: it.id, name: it.name, category: it.category ?? '', unit: it.unit ?? '',
      quantity, unitCost, value, movedSince: round4(moved.qty), costedMovements: moved.costed, reliable,
    };
  });

  return { asAt, rows, totalValue: round2(total), excluded, movementsUndone: undone, movementsWithOwnCost: withCost };
}
