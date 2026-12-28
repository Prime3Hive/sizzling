import { supabase } from '@/integrations/supabase/client';
import { round2, round4, rpc } from '@/lib/production';

// Yaji: four products sold in 250 g bottles, made from raw materials kept for
// Yaji alone. Recording and approving batches is the production module
// (src/lib/production.ts); what is here is only what Yaji adds to it.

const db = supabase as any;

export const YAJI_PRODUCTS = ['Beef Yaji', 'Garlic Yaji', 'Daddawa Yaji', 'Danwake Yaji'];

// ── Raw materials: what came in and what went out ────────────────────────────

export interface MaterialMovement {
  product_id: string;
  quantity_change: number;
  movement_type: string;
  reference_type: string | null;
}

export interface MaterialFlow { received: number; used: number; other: number }

/**
 * Received, used in batches, and everything else (write-offs, counts), per
 * item. A reversed batch comes off what was used, not onto what was received.
 */
export function materialFlows(movements: MaterialMovement[]): Map<string, MaterialFlow> {
  const out = new Map<string, MaterialFlow>();
  for (const m of movements) {
    const f = out.get(m.product_id) ?? { received: 0, used: 0, other: 0 };
    const q = Number(m.quantity_change) || 0;
    if (m.reference_type === 'production') f.used = round4(f.used - q);
    else if (m.reference_type !== 'opening' && ['usage', 'adjustment', 'stock_take'].includes(m.movement_type)) f.other = round4(f.other + q);
    else f.received = round4(f.received + q);
    out.set(m.product_id, f);
  }
  return out;
}

const PAGE = 1000;

/** Every movement of these items since a date (the API returns 1,000 rows at most per call). */
export async function loadMaterialMovements(productIds: string[], since: string): Promise<MaterialMovement[]> {
  const all: MaterialMovement[] = [];
  if (productIds.length === 0) return all;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from('inventory_movements')
      .select('product_id, quantity_change, movement_type, reference_type')
      .in('product_id', productIds).gte('occurred_on', since)
      .order('created_at').order('id').range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    all.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return all;
  }
}

// ── Finance ──────────────────────────────────────────────────────────────────

export interface YajiFinanceRow {
  month: string;
  product_id: string;
  produced: number;
  material_cost: number;
  other_cost: number;
  sold: number;
  revenue: number;
  cost_of_sales: number;
  losses: number;
}

export interface YajiTotals {
  key: string;
  produced: number;
  /** Materials and expenses of the batches approved in the period. */
  productionCost: number;
  sold: number;
  revenue: number;
  costOfSales: number;
  losses: number;
  /** Revenue less the cost of the bottles sold and of those lost. */
  profit: number;
  /** Profit as a share of revenue, in percent; null with no sales. */
  margin: number | null;
}

/** Add rows up by product or by month, in the order the keys first appear. */
export function rollUp(rows: YajiFinanceRow[], by: 'product_id' | 'month'): YajiTotals[] {
  const groups = new Map<string, YajiFinanceRow[]>();
  for (const r of rows) groups.set(r[by], [...(groups.get(r[by]) ?? []), r]);
  return [...groups].map(([key, list]) => totalOf(list, key));
}

export function totalOf(rows: YajiFinanceRow[], key = 'total'): YajiTotals {
  const sum = (f: keyof YajiFinanceRow) => rows.reduce((s, r) => s + (Number(r[f]) || 0), 0);
  const revenue = round2(sum('revenue'));
  const costOfSales = round2(sum('cost_of_sales'));
  const losses = round2(sum('losses'));
  const profit = round2(revenue - costOfSales - losses);
  return {
    key, produced: round4(sum('produced')), productionCost: round2(sum('material_cost') + sum('other_cost')),
    sold: round4(sum('sold')), revenue, costOfSales, losses, profit,
    margin: revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 : null,
  };
}

// ── Database calls ───────────────────────────────────────────────────────────

export const setupYaji = () => rpc<{ item: string; result: string }[]>('setup_yaji', {});
export const addYajiMaterial = (name: string, uom: string) => rpc<string>('add_yaji_material', { p_name: name, p_uom: uom });
export const setYajiMaterial = (productId: string, on: boolean) => rpc<void>('set_yaji_material', { p_product_id: productId, p_on: on });
export const moveStockToYaji = (from: string, to: string, qty: number, note: string) =>
  rpc<void>('move_stock_to_yaji', { p_from: from, p_to: to, p_qty: qty, p_note: note.trim() || null });
export const loadYajiFinance = (from: string, to: string) =>
  rpc<YajiFinanceRow[]>('fn_yaji_finance', { p_from: from, p_to: to });
