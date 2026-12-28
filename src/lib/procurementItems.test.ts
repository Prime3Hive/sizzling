import { describe, expect, it } from 'vitest';
import { isForSale, lineIsForSale, saleSkuIds } from './procurementItems';

const items = [
  { id: 'p1', sku_id: 's1', name: 'Beef Yaji', item_type: 'sellable' },
  { id: 'p2', sku_id: 's2', name: 'Groundnut', item_type: 'non_sellable' },
  { id: 'p3', sku_id: null, name: 'Old item', item_type: null },
];

describe('what may be ordered', () => {
  it('treats a missing type as sellable, as invoicing does', () => {
    expect(isForSale(null)).toBe(true);
    expect(isForSale('sellable')).toBe(true);
    expect(isForSale('non_sellable')).toBe(false);
  });
  it('finds a selling item by id, sku or name', () => {
    expect(lineIsForSale({ product_id: 'p1' }, items)).toBe(true);
    expect(lineIsForSale({ sku_id: 's1', item_name: 'x' }, items)).toBe(true);
    expect(lineIsForSale({ item_name: ' beef yaji ' }, items)).toBe(true);
  });
  it('allows raw materials, free text and blank lines', () => {
    expect(lineIsForSale({ product_id: 'p2' }, items)).toBe(false);
    expect(lineIsForSale({ item_name: 'Gas delivery' }, items)).toBe(false);
    expect(lineIsForSale({ item_name: '' }, items)).toBe(false);
  });
  it('trusts the chosen item over a name that matches another', () => {
    expect(lineIsForSale({ product_id: 'p2', item_name: 'Beef Yaji' }, items)).toBe(false);
  });
  it('lists the skus on the selling list', () => {
    expect([...saleSkuIds(items)]).toEqual(['s1']);
  });
});
