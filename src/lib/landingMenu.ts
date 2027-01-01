// The public home page's view of the sales menu. Everything here is derived
// from menuCatalogue.ts, so a price changed there changes on the home page too.

import { MENU_BUNDLES, MENU_PRODUCTS, type MenuBundle } from './menuCatalogue';

export const naira = (n: number): string => `₦${n.toLocaleString('en-NG')}`;

export interface LandingItem { name: string; detail: string; price: string }
export interface LandingSection { label: string; items: LandingItem[] }
export interface LandingPlatter { name: string; pieces: number; contents: string; price: string }

const isPlatter = (b: MenuBundle) => /platter/i.test(b.name);
const pieces = (b: MenuBundle) => b.contents.reduce((sum, c) => sum + c.quantity, 0);
// "Wings (combo)" is a stock name; a customer just reads "Wings".
const plain = (product: string) => product.replace(/\s*\(combo\)$/i, '');

const TABS: { label: string; categories: string[] }[] = [
  { label: 'Snacks', categories: ['Fresh and frozen snacks'] },
  { label: 'Chargrills and seafood', categories: ['Chargrills and seafoods'] },
  { label: 'Wings', categories: ['Wings and drumsticks'] },
  { label: 'Salads', categories: ['Salads'] },
  { label: 'Yaji and sauces', categories: ['Yaji', 'Sauces'] },
  { label: 'Extras', categories: ['Extras'] },
];

export function landingSections(): LandingSection[] {
  const sections = TABS.map(({ label, categories }) => ({
    label,
    items: categories.flatMap((cat) =>
      MENU_PRODUCTS.filter((p) => p.category === cat).map((p) => ({
        name: p.name,
        // A pack of one is an item whose size the menu does not give.
        detail: p.packQuantity > 1 ? `Pack of ${p.packQuantity}` : '',
        price: naira(p.price),
      }))),
  }));
  const combos = MENU_BUNDLES.filter((b) => !isPlatter(b)).map((b) => ({
    name: `Combo, ${pieces(b)} pieces`,
    detail: b.contents.map((c) => `${c.quantity} × ${plain(c.product)}`).join(', '),
    price: naira(b.price),
  }));
  return [...sections, { label: 'Combos', items: combos }].filter((s) => s.items.length > 0);
}

export function landingPlatters(): LandingPlatter[] {
  return MENU_BUNDLES.filter(isPlatter).map((b) => ({
    name: b.name,
    pieces: pieces(b),
    contents: b.contents.map((c) => `${c.quantity} × ${plain(c.product)}`).join(', '),
    price: naira(b.price),
  }));
}

/** The day's special named on the menu, if there is one. */
export function thursdaySpecial(): { name: string; price: string } | null {
  const p = MENU_PRODUCTS.find((x) => x.category === 'Thursday special');
  return p ? { name: p.name, price: naira(p.price) } : null;
}

/** Lowest prices, for the "from" lines. */
export function landingFromPrices() {
  const packs = MENU_PRODUCTS.filter((p) => p.packQuantity > 1).map((p) => p.price);
  const platters = MENU_BUNDLES.filter(isPlatter).map((b) => b.price);
  const combos = MENU_BUNDLES.filter((b) => !isPlatter(b)).map((b) => b.price);
  return {
    pack: naira(Math.min(...packs)),
    platter: naira(Math.min(...platters)),
    comboLow: naira(Math.min(...combos)),
    comboHigh: naira(Math.max(...combos)),
  };
}

export const yajiBlends = (): string[] => MENU_PRODUCTS.filter((p) => p.category === 'Yaji').map((p) => p.name);
export const sauces = (): { name: string; price: string }[] =>
  MENU_PRODUCTS.filter((p) => p.category === 'Sauces').map((p) => ({ name: p.name, price: naira(p.price) }));
export const yajiPrice = (): string | null => {
  const p = MENU_PRODUCTS.find((x) => x.category === 'Yaji');
  return p ? naira(p.price) : null;
};
