// A suggested reorder level from how fast an item is actually used.
//
//   average daily usage over the last 30 days
//     x lead time in days (how long a new order takes to arrive, default 7)
//     x (1 + safety margin, default 25%)
//
// Usage is what stockUsage.ts counts as usage (kitchen usage, production
// issues and sales, less reversals), in the item's stock unit. It is only a
// suggestion: the person setting levels accepts it per item or types their own.

import { addDays } from './dates';
import { USAGE_NET_MOVEMENT_TYPES } from './stockUsage';

export const USAGE_WINDOW_DAYS = 30;
export const DEFAULT_LEAD_DAYS = 7;
export const DEFAULT_SAFETY_MARGIN = 0.25;

export interface SuggestionMovement {
  sku_id: string | null | undefined;
  movement_type: string;
  quantity_change: number | string;
  occurred_on: string;
  created_at?: string | null;
}

/** First day of the usage window ending on `today`. */
export const usageWindowStart = (today: string, windowDays = USAGE_WINDOW_DAYS) => addDays(today, -(windowDays - 1));

/**
 * Net usage per item over the window, in stock units. Movements recorded
 * before an item's unit change (`resetAt`) are in another unit and are left out.
 */
export function usageBySku(
  movements: SuggestionMovement[],
  today: string,
  opts: { windowDays?: number; resetAt?: (skuId: string) => string | null | undefined } = {},
): Map<string, number> {
  const from = usageWindowStart(today, opts.windowDays);
  const out = new Map<string, number>();
  for (const m of movements) {
    if (!m.sku_id) continue;
    if (!(USAGE_NET_MOVEMENT_TYPES as readonly string[]).includes(m.movement_type)) continue;
    if (m.occurred_on < from || m.occurred_on > today) continue;
    const reset = opts.resetAt?.(m.sku_id);
    if (reset && m.created_at && m.created_at < reset) continue;
    out.set(m.sku_id, (out.get(m.sku_id) ?? 0) - (Number(m.quantity_change) || 0));
  }
  return out;
}

/** Round up to a figure someone would actually set: 13.2 to 14, 2.3 to 2.5, 0.42 to 0.5. */
export function roundUpLevel(n: number): number {
  if (!(n > 0)) return 0;
  const step = n >= 10 ? 1 : n >= 1 ? 0.5 : 0.1;
  return Math.round(Math.ceil(n / step - 1e-9) * step * 10) / 10;
}

export interface ReorderSuggestion {
  /** Suggested level, in stock units. */
  level: number;
  /** Average used per day over the window. */
  dailyUsage: number;
}

/** null when the item was not used in the window (nothing to base a level on). */
export function suggestReorderLevel(
  usageInWindow: number | null | undefined,
  opts: { leadDays?: number; safetyMargin?: number; windowDays?: number } = {},
): ReorderSuggestion | null {
  const used = Number(usageInWindow) || 0;
  if (!(used > 0)) return null;
  const windowDays = opts.windowDays ?? USAGE_WINDOW_DAYS;
  const lead = Math.max(0, opts.leadDays ?? DEFAULT_LEAD_DAYS);
  const margin = Math.max(0, opts.safetyMargin ?? DEFAULT_SAFETY_MARGIN);
  const dailyUsage = used / windowDays;
  const level = roundUpLevel(dailyUsage * lead * (1 + margin));
  if (!(level > 0)) return null;
  return { level, dailyUsage: Math.round(dailyUsage * 100) / 100 };
}
