// What may go on a purchase order.
//
// Items on the selling list (products.item_type = 'sellable') are made here and
// sold on invoices. They are never bought, so procurement does not offer them.
// The database refuses them too: see migration 20261228100000.

export interface ItemRef { id: string; sku_id: string | null; name: string; item_type?: string | null }
export interface LineRef { product_id?: string | null; sku_id?: string | null; item_name?: string | null }

/** The rule invoicing uses: an item with no type counts as sellable. */
export const isForSale = (itemType: string | null | undefined) => (itemType ?? 'sellable') === 'sellable';

const key = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/** The item a line means, found the way the database finds it: by id, then sku, then name. */
export function itemOfLine<T extends ItemRef>(line: LineRef, items: T[]): T | undefined {
  if (line.product_id) return items.find((i) => i.id === line.product_id);
  const bySku = line.sku_id ? items.find((i) => i.sku_id === line.sku_id) : undefined;
  if (bySku) return bySku;
  const name = key(line.item_name);
  return name ? items.find((i) => key(i.name) === name) : undefined;
}

/** True when the line is an item on the selling list, so it can't be ordered. */
export function lineIsForSale(line: LineRef, items: ItemRef[]): boolean {
  const item = itemOfLine(line, items);
  return !!item && isForSale(item.item_type);
}

/** Skus on the selling list. */
export const saleSkuIds = (items: Pick<ItemRef, 'sku_id' | 'item_type'>[]): Set<string> =>
  new Set(items.filter((i) => i.sku_id && isForSale(i.item_type)).map((i) => i.sku_id as string));
