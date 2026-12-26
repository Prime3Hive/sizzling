// The sales menu, as read from the three-page "New Menu Alert" highlight
// (@sizzling_spices) for the fix document of 25 Dec 2026.
//
// Prices include VAT at 7.5%. The number before each name on the menu is the
// pack quantity: the product is sold by the pack and that many pieces leave
// stock. Packaging and delivery are extra and go on as charge lines.
//
// Prices were read from images. Confirm them against the current price list
// before loading: see OPEN_QUESTIONS.

export const MENU_VAT_RATE = 7.5;

export interface MenuProduct {
  name: string;
  category: string;
  /** Pieces in one pack as sold. */
  packQuantity: number;
  /** Selling price of one pack in naira, VAT included. */
  price: number;
  /** Something the owner still has to confirm about this line. */
  note?: string;
}

export interface MenuBundle {
  name: string;
  price: number;
  /** Component name (as in MENU_PRODUCTS or MENU_COMPONENT_ONLY) and pieces. */
  contents: { product: string; quantity: number }[];
}

const pack = (category: string, rows: [string, number, number][]): MenuProduct[] =>
  rows.map(([name, packQuantity, price]) => ({ name, category, packQuantity, price }));

const UNSIZED = 'The menu gives no size. Entered as 1 unit until the owner confirms the container size.';
const single = (category: string, rows: [string, number][]): MenuProduct[] =>
  rows.map(([name, price]) => ({ name, category, packQuantity: 1, price, note: UNSIZED }));

export const MENU_PRODUCTS: MenuProduct[] = [
  ...pack('Fresh and frozen snacks', [
    ['Beef Samosa', 10, 4300], ['Chicken Samosa', 10, 5950], ['Vegetable Rolls', 10, 4300],
    ['Chicken Rolls', 10, 7550], ['Money Bag', 10, 5950], ['Prawn & Mayo Rolls', 10, 15050],
    ['Blazing Puffs', 20, 3000],
  ]),
  ...pack('Chargrills and seafoods', [
    ['Chicken Kebab', 10, 18000], ['Chicken Suya', 10, 18000], ['Beef Suya', 10, 18000],
    ['Beef Teriyaki Skewer', 10, 22000], ['Beef Kofta Skewer', 10, 13000],
    ['Kidney & Liver Suya', 10, 10750], ['Kidney & Liver Teriyaki', 10, 10750],
    ['Lamb Teriyaki Skewer', 10, 22600], ['Prawn Skewer', 6, 20000],
    ['Jumbo Prawn Skewer', 7, 22500], ['Fish in Batter', 10, 13980],
  ]),
  ...pack('Wings and drumsticks', [
    ['Wings, Hot & Spicy', 10, 8550], ['Wings, Adobo', 10, 8550], ['Wings, French Onion', 10, 9500],
    ['Wings, Barbeque (BBQ)', 10, 9000], ['BBQ Drumsticks (Regular)', 10, 22000],
    ['BBQ Drumsticks (Jumbo)', 10, 26000],
  ]),
  ...single('Sauces', [
    ['Adobo Sauce', 7000], ['Sweet Chilli Sauce', 6500], ['Cream of Garlic Sauce', 6500], ['Sandwich Spread', 8000],
  ]),
  ...single('Yaji', [
    ['Garlic Yaji', 8000], ['Beef Yaji', 8000], ['Daddawa Yaji', 8000], ['Danwake Yaji', 8000],
  ]),
  ...single('Salads', [
    ['Chicken Salad', 10000], ['Asian Salad', 10000], ['Tuna Salad', 12000],
  ]),
  ...single('Extras', [
    ['Croutons', 500], ['Dressing', 1200], ['Pepper Sauce', 1000], ['Kpomo', 1000],
    ['Puff Puff Mix', 4300], ['Garin Danwake', 3800],
  ]),
  ...single('Thursday special', [['Boli & Fish', 10000]]),
];

/**
 * Pieces that appear inside combos but have no price of their own on the menu.
 * They are stocked so a combo can deduct them; whether they are sold alone is
 * an open question.
 */
export const MENU_COMPONENT_ONLY: { name: string; category: string; note: string }[] = [
  { name: 'Gizzard', category: 'Chargrills and seafoods', note: 'In combos only. No price on the menu. Confirm whether it is sold alone.' },
  { name: 'Wings (combo)', category: 'Wings and drumsticks', note: 'The menu does not say which wings flavour goes into combos and platters.' },
];

// How the menu names a combo's contents, and the product each one means.
const P = {
  moneyBag: 'Money Bag', beefSamosa: 'Beef Samosa', chickenSamosa: 'Chicken Samosa',
  vegRoll: 'Vegetable Rolls', chickenRoll: 'Chicken Rolls', puffs: 'Blazing Puffs',
  kebab: 'Chicken Kebab', kofta: 'Beef Kofta Skewer', teriyaki: 'Beef Teriyaki Skewer',
  gizzard: 'Gizzard', wings: 'Wings (combo)',
} as const;
const c = (product: string, quantity: number) => ({ product, quantity });

export const MENU_BUNDLES: MenuBundle[] = [
  { name: 'Combo ₦1,700', price: 1700, contents: [c(P.moneyBag, 1), c(P.beefSamosa, 1), c(P.puffs, 4)] },
  { name: 'Combo ₦3,150', price: 3150, contents: [c(P.moneyBag, 1), c(P.beefSamosa, 1), c(P.puffs, 4), c(P.kebab, 1)] },
  { name: 'Combo ₦3,400', price: 3400, contents: [c(P.vegRoll, 1), c(P.beefSamosa, 1), c(P.puffs, 3), c(P.kebab, 1), c(P.gizzard, 1)] },
  { name: 'Combo ₦4,000', price: 4000, contents: [c(P.chickenSamosa, 1), c(P.chickenRoll, 1), c(P.puffs, 3), c(P.kofta, 1), c(P.wings, 1)] },
  { name: 'Combo ₦7,550', price: 7550, contents: [c(P.vegRoll, 1), c(P.beefSamosa, 1), c(P.chickenSamosa, 1), c(P.puffs, 4), c(P.kebab, 1), c(P.gizzard, 1), c(P.kofta, 1), c(P.teriyaki, 1)] },
  { name: 'Combo ₦7,800', price: 7800, contents: [c(P.kebab, 1), c(P.gizzard, 2), c(P.kofta, 1), c(P.wings, 2)] },
  { name: 'One Man Platter', price: 13500, contents: [c(P.beefSamosa, 3), c(P.vegRoll, 3), c(P.puffs, 3), c(P.wings, 2), c(P.gizzard, 3), c(P.kebab, 2), c(P.kofta, 1), c(P.teriyaki, 1)] },
  { name: 'Medium Platter', price: 26000, contents: [c(P.beefSamosa, 5), c(P.vegRoll, 5), c(P.puffs, 10), c(P.wings, 6), c(P.gizzard, 5), c(P.kebab, 5), c(P.kofta, 3), c(P.teriyaki, 2)] },
  { name: 'Large Platter', price: 50000, contents: [c(P.beefSamosa, 10), c(P.vegRoll, 10), c(P.puffs, 20), c(P.wings, 12), c(P.gizzard, 10), c(P.kebab, 10), c(P.kofta, 5), c(P.teriyaki, 5)] },
];

export const BUNDLE_CATEGORY = 'Combo packs and platters';

export const OPEN_QUESTIONS: string[] = [
  'Container size for each sauce, yaji, salad and extra.',
  'Which wings flavour goes into combos and platters.',
  'Gizzard appears in combos but has no price of its own. Is it sold alone?',
  'Do the daily specials carry a discount?',
  'Prices were read from menu images. Confirm them against the current price list.',
];

const kobo = (naira: number) => Math.round(naira * 100);

/** Net price and VAT inside a VAT-inclusive price, exact to the kobo (net + vat = gross). */
export function splitVatInclusive(gross: number, ratePercent: number = MENU_VAT_RATE): { net: number; vat: number } {
  const g = kobo(gross);
  const net = Math.round(g / (1 + ratePercent / 100));
  return { net: net / 100, vat: (g - net) / 100 };
}

/** VAT on a price that does not include it. */
export function addVat(net: number, ratePercent: number = MENU_VAT_RATE): { vat: number; gross: number } {
  const n = kobo(net);
  const vat = Math.round(n * ratePercent / 100);
  return { vat: vat / 100, gross: (n + vat) / 100 };
}

export interface CatalogueProblem { where: string; problem: string }

/** Checks the menu data hangs together before any of it is loaded. */
export function validateCatalogue(
  products: MenuProduct[] = MENU_PRODUCTS,
  bundles: MenuBundle[] = MENU_BUNDLES,
  componentOnly: { name: string }[] = MENU_COMPONENT_ONLY,
): CatalogueProblem[] {
  const problems: CatalogueProblem[] = [];
  const seen = new Set<string>();
  const known = new Set<string>();
  for (const p of [...products, ...componentOnly, ...bundles]) {
    const k = p.name.trim().toLowerCase();
    if (seen.has(k)) problems.push({ where: p.name, problem: 'Listed twice.' });
    seen.add(k);
  }
  for (const p of products) {
    known.add(p.name);
    if (!(p.price > 0)) problems.push({ where: p.name, problem: 'No selling price.' });
    if (!(p.packQuantity > 0) || !Number.isInteger(p.packQuantity)) problems.push({ where: p.name, problem: 'Pack quantity must be a whole number above zero.' });
  }
  for (const p of componentOnly) known.add(p.name);
  for (const b of bundles) {
    if (!(b.price > 0)) problems.push({ where: b.name, problem: 'No selling price.' });
    if (b.contents.length === 0) problems.push({ where: b.name, problem: 'No contents.' });
    const inBundle = new Set<string>();
    for (const item of b.contents) {
      if (!known.has(item.product)) problems.push({ where: b.name, problem: `Contains "${item.product}", which is not a product.` });
      if (inBundle.has(item.product)) problems.push({ where: b.name, problem: `"${item.product}" is listed twice.` });
      inBundle.add(item.product);
      if (!(item.quantity > 0)) problems.push({ where: b.name, problem: `"${item.product}" has no quantity.` });
    }
  }
  return problems;
}

/** Pieces of each product that leave stock when `quantity` of a bundle is sold. */
export function explodeBundle(bundle: MenuBundle, quantity: number): { product: string; pieces: number }[] {
  return bundle.contents.map((i) => ({ product: i.product, pieces: i.quantity * quantity }));
}
