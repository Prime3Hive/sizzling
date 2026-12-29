// Would issuing these invoice lines take any item below zero?
//
// Selling more than is on hand is allowed (when Inventory > Settings says so),
// but never silently: the person issuing the invoice is shown what will go
// negative and by how much, and chooses to go on.
//
// Stock is read at the moment of asking, not from a cached list, so the answer
// is as current as the database.

export interface ShortLine {
  product_id: string;
  name: string;
  /** What is in stock now (may already be below zero). */
  onHand: number;
  /** What these lines sell. */
  selling: number;
  /** What would be left: onHand - selling. Below zero. */
  after: number;
}

export interface LineToCheck {
  product_id?: string | null;
  quantity: number | string;
  description?: string | null;
}

/** The quantity each product is being sold, over all the lines that name it. */
export function quantityByProduct(lines: LineToCheck[]): Map<string, { quantity: number; name: string }> {
  const out = new Map<string, { quantity: number; name: string }>();
  for (const l of lines) {
    const q = Number(l.quantity) || 0;
    if (!l.product_id || q <= 0) continue;
    const seen = out.get(l.product_id);
    out.set(l.product_id, { quantity: (seen?.quantity ?? 0) + q, name: seen?.name || (l.description ?? '').trim() });
  }
  return out;
}

/**
 * Work out the shortfall from stock figures already in hand. `onHand` has no
 * entry for an item that has never been stocked: such an item is not tracked,
 * so it cannot run short. `returning` is stock these same lines will hand back
 * first (the old lines of an invoice being edited).
 */
export function shortLines(
  lines: LineToCheck[],
  onHand: Map<string, number>,
  returning: Map<string, number> = new Map(),
): ShortLine[] {
  const out: ShortLine[] = [];
  for (const [product_id, { quantity, name }] of quantityByProduct(lines)) {
    if (!onHand.has(product_id)) continue;
    const have = (onHand.get(product_id) ?? 0) + (returning.get(product_id) ?? 0);
    if (quantity > have) out.push({ product_id, name: name || 'Item', onHand: have, selling: quantity, after: have - quantity });
  }
  return out.sort((a, b) => a.after - b.after);
}

/** Stock on hand for these products, summed over every store. Untracked items are left out. */
export async function fetchOnHand(productIds: string[]): Promise<Map<string, number>> {
  const onHand = new Map<string, number>();
  if (productIds.length === 0) return onHand;
  // Loaded here so the sums above can be tested without a database client.
  const { supabase } = await import('@/integrations/supabase/client');
  const add = (rows: { product_id: string; quantity: number }[]) => {
    for (const r of rows) onHand.set(r.product_id, (onHand.get(r.product_id) ?? 0) + Number(r.quantity || 0));
  };

  // A handful of items (the lines of one invoice): ask for just those.
  if (productIds.length <= 100) {
    const { data, error } = await (supabase as any)
      .from('inventory').select('product_id, quantity').in('product_id', productIds);
    if (error) throw error;
    add(data ?? []);
    return onHand;
  }

  // The whole selling list: naming every id would make the request's address
  // too long to send, so read the stock table in pages and keep what was asked for.
  const wanted = new Set(productIds);
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await (supabase as any)
      .from('inventory').select('product_id, quantity').order('product_id').range(from, from + PAGE - 1);
    if (error) throw error;
    add(((data ?? []) as { product_id: string; quantity: number }[]).filter((r) => wanted.has(r.product_id)));
    if (!data || data.length < PAGE) break;
  }
  return onHand;
}

/** The lines that would go below zero if issued now. */
export async function findStockShortfall(lines: LineToCheck[], previous: LineToCheck[] = []): Promise<ShortLine[]> {
  const wanted = quantityByProduct(lines);
  if (wanted.size === 0) return [];
  const onHand = await fetchOnHand([...wanted.keys()]);
  const returning = new Map([...quantityByProduct(previous)].map(([id, v]) => [id, v.quantity] as [string, number]));
  return shortLines(lines, onHand, returning);
}

/** "12", "12.5", "-3". */
export const stockQty = (n: number): string => n.toLocaleString('en-NG', { maximumFractionDigits: 3 });
