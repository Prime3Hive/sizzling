// One low-stock rule for every screen (dashboard, inventory page, alerts).
//
// What the stock is doing:
//   negative  stock below zero
//   out       stock exactly zero
//   low       above zero but at or below its reorder level (reorder level > 0)
//   ok        everything else
//
// Whether to flag it for reorder is a separate question. An item with a
// reorder level of 0 (or none) is NOT TRACKED: nobody has said how much of it
// should be kept, so it never appears in a low-stock list or a reorder count,
// even at zero. It still shows as out of stock or below zero on the stock
// list, because that is a fact about the stock and not a reorder flag.
//
// "Needs reorder" = a tracked item that is low, out or negative. The dashboard
// count, the Home and Operations lists and the inventory page all use this.

export type StockStatus = 'negative' | 'out' | 'low' | 'ok';

interface StockLike {
  stock_quantity: number | string | null;
  reorder_level?: number | string | null;
}

export function stockStatus(s: StockLike): StockStatus {
  const q = Number(s.stock_quantity ?? 0);
  const r = Number(s.reorder_level ?? 0);
  if (q < 0) return 'negative';
  if (q === 0) return 'out';
  if (r > 0 && q <= r) return 'low';
  return 'ok';
}

/** Has a reorder level been set? 0, null and nonsense all mean no. */
export const isReorderTracked = (s: Pick<StockLike, 'reorder_level'>): boolean => Number(s.reorder_level ?? 0) > 0;

export const needsReorder = (s: StockLike) => isReorderTracked(s) && stockStatus(s) !== 'ok';

export function countStock(items: StockLike[]) {
  let low = 0, out = 0, negative = 0, needs = 0, untracked = 0;
  for (const s of items) {
    const st = stockStatus(s);
    if (st === 'low') low++;
    else if (st === 'out') out++;
    else if (st === 'negative') negative++;
    if (needsReorder(s)) needs++;
    if (!isReorderTracked(s)) untracked++;
  }
  return { low, out, negative, needsReorder: needs, untracked };
}

/** Stock value as the ledger's inventory account should show it. */
export const stockValue = (items: { stock_quantity: number | string | null; cost_per_unit?: number | string | null }[]) =>
  items.reduce((t, s) => t + Math.round(Math.max(Number(s.stock_quantity ?? 0), 0) * Number(s.cost_per_unit ?? 0) * 100) / 100, 0);
