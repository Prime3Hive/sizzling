// What counts as stock usage, in one place.
//
// Usage is read from inventory_movements, the same record that moves stock.
// The older `transactions` table is not used: its rows lost their item link,
// which is why usage once showed under "Unknown" and "General".

import { addDays } from './dates';

/** Stock leaving for the kitchen, production or a sale. */
export const USAGE_MOVEMENT_TYPES = ['usage', 'production_issue', 'sale'] as const;

/** Usage plus the reversals that hand it back, so a cancelled sale nets to zero. */
export const USAGE_NET_MOVEMENT_TYPES = [...USAGE_MOVEMENT_TYPES, 'reversal'] as const;

export interface UsageMovement {
  movement_type: string;
  quantity_change: number;
  unit_cost: number | null;
  occurred_on: string;
  products?: { name: string | null; category: string | null } | null;
}

export interface UsageBucket { name: string; quantity: number; cost: number }

export interface UsageSummary {
  days: { date: string; quantity: number; cost: number }[];
  byItem: (UsageBucket & { category: string })[];
  byCategory: (UsageBucket & { category: string })[];
  totalQuantity: number;
  totalCost: number;
  /** Most recent day with usage, or null when there is none in the window. */
  lastUsedOn: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Usage for the `windowDays` days ending on `today` (inclusive), by day, item
 * and category. Quantities are in each item's stock unit; cost is quantity at
 * the movement's own unit cost.
 */
export function summariseUsage(movements: UsageMovement[], today: string, windowDays = 30): UsageSummary {
  const from = addDays(today, -(windowDays - 1));
  const days = new Map<string, { quantity: number; cost: number }>();
  for (let i = 0; i < windowDays; i++) days.set(addDays(from, i), { quantity: 0, cost: 0 });

  const items = new Map<string, UsageBucket & { category: string }>();
  const categories = new Map<string, UsageBucket & { category: string }>();
  let lastUsedOn: string | null = null;

  for (const m of movements) {
    if (!(USAGE_NET_MOVEMENT_TYPES as readonly string[]).includes(m.movement_type)) continue;
    if (m.occurred_on < from || m.occurred_on > today) continue;
    // A stock-out is a negative change; a reversal is positive and nets it off.
    const quantity = -Number(m.quantity_change || 0);
    const cost = quantity * Number(m.unit_cost || 0);

    const day = days.get(m.occurred_on);
    if (day) { day.quantity += quantity; day.cost += cost; }

    const name = m.products?.name?.trim() || 'Item removed';
    const category = m.products?.category?.trim() || 'Uncategorised';
    const item = items.get(name) ?? { name, category, quantity: 0, cost: 0 };
    item.quantity += quantity; item.cost += cost;
    items.set(name, item);
    const cat = categories.get(category) ?? { name: category, category, quantity: 0, cost: 0 };
    cat.quantity += quantity; cat.cost += cost;
    categories.set(category, cat);

    if (quantity > 0 && (!lastUsedOn || m.occurred_on > lastUsedOn)) lastUsedOn = m.occurred_on;
  }

  const tidy = <T extends UsageBucket>(rows: T[]) =>
    rows.map(r => ({ ...r, quantity: round2(r.quantity), cost: round2(r.cost) }))
      .filter(r => r.quantity !== 0 || r.cost !== 0);

  const dayRows = [...days.entries()].map(([date, v]) => ({ date, quantity: round2(v.quantity), cost: round2(v.cost) }));
  return {
    days: dayRows,
    byItem: tidy([...items.values()]).sort((a, b) => b.cost - a.cost),
    byCategory: tidy([...categories.values()]).sort((a, b) => b.cost - a.cost),
    totalQuantity: round2(dayRows.reduce((s, d) => s + d.quantity, 0)),
    totalCost: round2(dayRows.reduce((s, d) => s + d.cost, 0)),
    lastUsedOn,
  };
}
