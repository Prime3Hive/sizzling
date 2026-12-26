import { describe, expect, it } from 'vitest';
import {
  MENU_BUNDLES, MENU_PRODUCTS, addVat, explodeBundle, splitVatInclusive, validateCatalogue,
} from './menuCatalogue';

describe('menu catalogue', () => {
  it('holds the 42 priced products and 9 combos from the menu', () => {
    expect(MENU_PRODUCTS).toHaveLength(42);
    expect(MENU_BUNDLES).toHaveLength(9);
  });
  it('is internally consistent', () => {
    expect(validateCatalogue()).toEqual([]);
  });
  it('carries the pack quantities the menu prints', () => {
    const by = Object.fromEntries(MENU_PRODUCTS.map((p) => [p.name, p]));
    expect(by['Blazing Puffs']).toMatchObject({ packQuantity: 20, price: 3000 });
    expect(by['Prawn Skewer']).toMatchObject({ packQuantity: 6, price: 20000 });
    expect(by['Jumbo Prawn Skewer']).toMatchObject({ packQuantity: 7, price: 22500 });
    expect(by['Beef Samosa']).toMatchObject({ packQuantity: 10, price: 4300 });
  });
  it('flags a bundle that names something that is not a product', () => {
    const bad = [{ name: 'Bad combo', price: 100, contents: [{ product: 'Unicorn', quantity: 1 }] }];
    expect(validateCatalogue(MENU_PRODUCTS, bad)).toEqual([
      { where: 'Bad combo', problem: 'Contains "Unicorn", which is not a product.' },
    ]);
  });
});

describe('VAT on menu prices', () => {
  it('takes the net price as price ÷ 1.075', () => {
    expect(splitVatInclusive(4300)).toEqual({ net: 4000, vat: 300 });
    expect(splitVatInclusive(10750)).toEqual({ net: 10000, vat: 750 });
  });
  it('always adds back to the price, to the kobo', () => {
    for (const p of [...MENU_PRODUCTS, ...MENU_BUNDLES]) {
      const { net, vat } = splitVatInclusive(p.price);
      expect(Math.round((net + vat) * 100)).toBe(Math.round(p.price * 100));
    }
  });
  it('handles zero-rated and exclusive prices', () => {
    expect(splitVatInclusive(5000, 0)).toEqual({ net: 5000, vat: 0 });
    expect(addVat(4000)).toEqual({ vat: 300, gross: 4300 });
  });
});

describe('explodeBundle', () => {
  it('deducts each component for every bundle sold', () => {
    const large = MENU_BUNDLES.find((b) => b.name === 'Large Platter')!;
    const out = Object.fromEntries(explodeBundle(large, 2).map((x) => [x.product, x.pieces]));
    expect(out['Beef Samosa']).toBe(20);
    expect(out['Blazing Puffs']).toBe(40);
    expect(out['Wings (combo)']).toBe(24);
  });
});
