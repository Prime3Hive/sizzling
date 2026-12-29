import { describe, expect, it } from 'vitest';
import { quantityByProduct, shortLines } from './stockShortfall';

const line = (product_id: string | null, quantity: number, description = '') => ({ product_id, quantity, description });

describe('stock shortfall', () => {
  it('adds up lines that sell the same item', () => {
    const q = quantityByProduct([line('a', 2, 'Yaji'), line('a', 3), line('b', 1, 'Chin chin'), line(null, 9, 'Delivery')]);
    expect(q.get('a')).toEqual({ quantity: 5, name: 'Yaji' });
    expect(q.get('b')?.quantity).toBe(1);
    expect(q.size).toBe(2);
  });

  it('flags an item only when the lines sell more than is on hand', () => {
    const onHand = new Map([['a', 5], ['b', 0]]);
    expect(shortLines([line('a', 5, 'Yaji')], onHand)).toEqual([]);
    expect(shortLines([line('a', 6, 'Yaji'), line('b', 2, 'Chin chin')], onHand)).toEqual([
      { product_id: 'b', name: 'Chin chin', onHand: 0, selling: 2, after: -2 },
      { product_id: 'a', name: 'Yaji', onHand: 5, selling: 6, after: -1 },
    ]);
  });

  it('flags a sale from stock that is already below zero', () => {
    expect(shortLines([line('a', 1, 'Yaji')], new Map([['a', -4]]))[0].after).toBe(-5);
  });

  it('leaves out an item that has never been stocked', () => {
    expect(shortLines([line('untracked', 50, 'Hall hire')], new Map())).toEqual([]);
  });

  it('counts the stock an edited invoice hands back first', () => {
    const onHand = new Map([['a', 2]]);
    // The invoice already holds 10; raising it to 12 needs 2 more, which are there.
    expect(shortLines([line('a', 12, 'Yaji')], onHand, new Map([['a', 10]]))).toEqual([]);
    expect(shortLines([line('a', 13, 'Yaji')], onHand, new Map([['a', 10]]))[0].after).toBe(-1);
  });

  it('ignores lines with no quantity', () => {
    expect(shortLines([line('a', 0, 'Yaji')], new Map([['a', -1]]))).toEqual([]);
  });
});
