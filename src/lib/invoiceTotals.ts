// Invoice arithmetic, in one place.
//
// The form, the print view, the PDF and the structured export all take their
// figures from here, so a document cannot show one total on screen and another
// on paper. Everything is worked out in whole kobo.
//
// The rules (unchanged from the old form, plus line discounts and charges):
//   line gross      quantity x unit price
//   line net        gross less the line's own discount (a percentage or an amount)
//   goods           the net of every ordinary item line
//   charges         the net of delivery and packaging lines
//   discount        document percentage, on goods only
//   service charge  percentage of goods after the document discount
//   VAT             percentage of goods after discount + service charge + charges
//   waiters         passed on at cost: no discount, no service charge, no VAT
//   total           goods after discount + service charge + charges + VAT + waiters
//
// The total is the exact figure rounded once to the nearest kobo, which is what
// the old form stored, so a document with only a document-level discount still
// comes to the same total. The discount and service charge are each rounded to
// the kobo and VAT takes up any rounding difference, so the lines shown always
// add up to the total.

export type LineType = 'item' | 'delivery' | 'packaging';
export type DiscountType = 'percent' | 'amount';

export const LINE_TYPE_LABELS: Record<LineType, string> = {
  item: 'Item',
  delivery: 'Delivery',
  packaging: 'Packaging',
};

type Num = number | string | null | undefined;

export interface TotalsLineInput {
  quantity: Num;
  unit_price: Num;
  line_type?: string | null;
  discount_type?: string | null;
  discount_value?: Num;
}

export interface TotalsInput {
  lines: TotalsLineInput[];
  discountPercent?: Num;
  serviceChargePercent?: Num;
  taxPercent?: Num;
  /** Waiter cost in naira (number of waiters x cost each). */
  waiterTotal?: Num;
}

export interface LineTotals {
  lineType: LineType;
  grossMinor: number;
  discountMinor: number;
  netMinor: number;
}

export interface InvoiceTotals {
  lines: LineTotals[];
  /** Item lines before any discount. */
  itemsGrossMinor: number;
  /** Line discounts on item and charge lines together. */
  lineDiscountMinor: number;
  /** Item lines after their own discounts. */
  itemsNetMinor: number;
  deliveryMinor: number;
  packagingMinor: number;
  /** Delivery + packaging. */
  chargesMinor: number;
  /** Document-level discount. */
  docDiscountMinor: number;
  serviceChargeMinor: number;
  /** What VAT is charged on. */
  taxableMinor: number;
  taxMinor: number;
  waiterMinor: number;
  /** Stored as invoices.subtotal: items + charges + waiters, before document discount. */
  subtotalMinor: number;
  totalMinor: number;
}

const num = (v: Num): number => {
  const n = typeof v === 'string' ? parseFloat(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** Naira to whole kobo. */
export const toMinor = (naira: Num): number => Math.round(num(naira) * 100);
/** Whole kobo to naira, for the numeric(12,2) columns. */
export const toNaira = (minor: number): number => Math.round(minor) / 100;

/** A percentage as hundredths of a percent, kept between 0 and 100%. */
const pctHundredths = (v: Num): bigint => {
  const h = Math.round(num(v) * 100);
  return BigInt(Math.min(Math.max(h, 0), 10_000));
};

/** n / d rounded half away from zero. */
function divRound(n: bigint, d: bigint): bigint {
  const neg = n < 0n;
  const a = neg ? -n : n;
  const q = (a * 2n + d) / (d * 2n);
  return neg ? -q : q;
}

export const asLineType = (t: string | null | undefined): LineType =>
  t === 'delivery' || t === 'packaging' ? t : 'item';

/** One line: gross, its own discount, and what is left. */
export function lineTotals(line: TotalsLineInput): LineTotals {
  // Quantity is kept to 2 places and price to the kobo, as the database does.
  const qtyHundredths = BigInt(Math.round(num(line.quantity) * 100));
  const priceMinor = BigInt(toMinor(line.unit_price));
  const gross = divRound(qtyHundredths * priceMinor, 100n);

  let discount = 0n;
  const value = num(line.discount_value);
  if (value > 0 && gross > 0n) {
    discount = line.discount_type === 'amount'
      ? BigInt(toMinor(value))
      : divRound(gross * pctHundredths(value), 10_000n);
    if (discount > gross) discount = gross;
  }
  return {
    lineType: asLineType(line.line_type),
    grossMinor: Number(gross),
    discountMinor: Number(discount),
    netMinor: Number(gross - discount),
  };
}

const E4 = 10_000n;
const E8 = 100_000_000n;
const E12 = 1_000_000_000_000n;
const E16 = 10_000_000_000_000_000n;

export function computeInvoiceTotals(input: TotalsInput): InvoiceTotals {
  const lines = input.lines.map(lineTotals);

  let itemsGross = 0, itemsNet = 0, delivery = 0, packaging = 0, lineDiscount = 0;
  for (const l of lines) {
    lineDiscount += l.discountMinor;
    if (l.lineType === 'delivery') delivery += l.netMinor;
    else if (l.lineType === 'packaging') packaging += l.netMinor;
    else { itemsGross += l.grossMinor; itemsNet += l.netMinor; }
  }
  const charges = delivery + packaging;
  const waiter = Math.max(0, toMinor(input.waiterTotal));

  const G = BigInt(itemsNet);
  const C = BigInt(charges);
  const W = BigInt(waiter);
  const pd = pctHundredths(input.discountPercent);
  const ps = pctHundredths(input.serviceChargePercent);
  const pt = pctHundredths(input.taxPercent);

  const docDiscount = divRound(G * pd, E4);
  // Exact figures, scaled by 10^12 so no fraction is lost along the way.
  const afterDiscount12 = G * (E4 - pd) * E8;
  const service12 = G * (E4 - pd) * ps * E4;
  const service = divRound(service12, E12);
  const taxable12 = afterDiscount12 + service12 + C * E12;

  const beforeTax = G - docDiscount + service + C;
  let tax: bigint;
  let total: bigint;
  if (pt === 0n) {
    tax = 0n;
    total = beforeTax + W;
  } else {
    total = divRound(taxable12 * E4 + taxable12 * pt + W * E16, E16);
    tax = total - beforeTax - W;
    if (tax < 0n) { tax = 0n; total = beforeTax + W; }
  }

  return {
    lines,
    itemsGrossMinor: itemsGross,
    lineDiscountMinor: lineDiscount,
    itemsNetMinor: itemsNet,
    deliveryMinor: delivery,
    packagingMinor: packaging,
    chargesMinor: charges,
    docDiscountMinor: Number(docDiscount),
    serviceChargeMinor: Number(service),
    taxableMinor: Number(beforeTax),
    taxMinor: Number(tax),
    waiterMinor: waiter,
    subtotalMinor: itemsNet + charges + waiter,
    totalMinor: Number(total),
  };
}

// ── Saved documents ──────────────────────────────────────────────────────────

export interface StoredInvoiceLike {
  subtotal: Num;
  discount_percent?: Num;
  discount_amount: Num;
  tax_percent?: Num;
  tax_amount: Num;
  service_charge_percent?: Num;
  service_charge_amount: Num;
  waiter_total?: Num;
  total_amount: Num;
  amount_paid?: Num;
  /** Credit notes raised against the invoice. */
  amount_credited?: Num;
}

export interface StoredItemLike extends TotalsLineInput {
  total_price: Num;
  discount_amount?: Num;
}

export interface StoredInvoiceTotals extends InvoiceTotals {
  amountPaidMinor: number;
  amountCreditedMinor: number;
  balanceMinor: number;
}

/**
 * The figures of a saved document, for the print view, the PDF and the export.
 *
 * What was saved is what is shown: the document-level amounts come from the
 * invoice row, never from a recalculation, so an invoice issued before line
 * discounts existed prints the total it was issued with. Lines use their saved
 * net (total_price); the gross and discount are shown beside it.
 */
export function storedInvoiceTotals(invoice: StoredInvoiceLike, items: StoredItemLike[]): StoredInvoiceTotals {
  const lines: LineTotals[] = items.map((it) => {
    const net = toMinor(it.total_price);
    const worked = lineTotals(it);
    const saved = it.discount_amount == null ? null : toMinor(it.discount_amount);
    // A saved discount wins; without one, a net below the gross is a discount.
    const discount = saved != null ? saved : Math.max(0, worked.grossMinor - net);
    return { lineType: worked.lineType, grossMinor: net + discount, discountMinor: discount, netMinor: net };
  });

  let itemsGross = 0, delivery = 0, packaging = 0, lineDiscount = 0;
  for (const l of lines) {
    lineDiscount += l.discountMinor;
    if (l.lineType === 'delivery') delivery += l.netMinor;
    else if (l.lineType === 'packaging') packaging += l.netMinor;
    else itemsGross += l.grossMinor;
  }
  const charges = delivery + packaging;
  const waiter = toMinor(invoice.waiter_total);
  const subtotal = toMinor(invoice.subtotal);
  const docDiscount = toMinor(invoice.discount_amount);
  const service = toMinor(invoice.service_charge_amount);
  const tax = toMinor(invoice.tax_amount);
  const total = toMinor(invoice.total_amount);
  const paid = toMinor(invoice.amount_paid);
  const credited = toMinor(invoice.amount_credited);
  const itemsNet = subtotal - waiter - charges;

  return {
    lines,
    itemsGrossMinor: itemsGross,
    lineDiscountMinor: lineDiscount,
    itemsNetMinor: itemsNet,
    deliveryMinor: delivery,
    packagingMinor: packaging,
    chargesMinor: charges,
    docDiscountMinor: docDiscount,
    serviceChargeMinor: service,
    taxableMinor: itemsNet - docDiscount + service + charges,
    taxMinor: tax,
    waiterMinor: waiter,
    subtotalMinor: subtotal,
    totalMinor: total,
    amountPaidMinor: paid,
    amountCreditedMinor: credited,
    balanceMinor: total - paid - credited,
  };
}

export interface SummaryRow {
  label: string;
  /** Signed kobo: a discount or a payment is negative. */
  minor: number;
  kind: 'normal' | 'discount' | 'total' | 'paid' | 'balance';
  /** Smaller text under the label. */
  note?: string;
}

const pctLabel = (v: Num) => `${Number(num(v).toFixed(2))}%`;
const plainMoney = (minor: number) =>
  (minor / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * The totals block of a document, top to bottom. The print view and the PDF
 * both draw exactly these rows, and the rows above "Total" add up to it.
 */
export function invoiceSummaryRows(
  invoice: { discount_percent?: Num; service_charge_percent?: Num; tax_percent?: Num },
  t: InvoiceTotals & { amountPaidMinor?: number; amountCreditedMinor?: number; balanceMinor?: number },
): SummaryRow[] {
  const rows: SummaryRow[] = [{
    label: 'Items subtotal',
    minor: t.itemsNetMinor,
    kind: 'normal',
    note: t.lineDiscountMinor > 0 ? `After line discounts of ${plainMoney(t.lineDiscountMinor)}` : undefined,
  }];
  if (t.docDiscountMinor > 0) rows.push({ label: `Discount (${pctLabel(invoice.discount_percent)})`, minor: -t.docDiscountMinor, kind: 'discount' });
  if (t.serviceChargeMinor > 0) rows.push({ label: `Service charge (${pctLabel(invoice.service_charge_percent)})`, minor: t.serviceChargeMinor, kind: 'normal' });
  if (t.deliveryMinor > 0) rows.push({ label: 'Delivery', minor: t.deliveryMinor, kind: 'normal' });
  if (t.packagingMinor > 0) rows.push({ label: 'Packaging', minor: t.packagingMinor, kind: 'normal' });
  if (t.taxMinor > 0) rows.push({ label: `VAT (${pctLabel(invoice.tax_percent)})`, minor: t.taxMinor, kind: 'normal' });
  if (t.waiterMinor > 0) rows.push({ label: 'Waiter service', minor: t.waiterMinor, kind: 'normal', note: 'No VAT' });
  rows.push({ label: 'Total', minor: t.totalMinor, kind: 'total' });
  const paid = t.amountPaidMinor ?? 0;
  const credited = t.amountCreditedMinor ?? 0;
  if (paid > 0 || credited > 0) {
    if (paid > 0) rows.push({ label: 'Amount paid', minor: -paid, kind: 'paid' });
    if (credited > 0) rows.push({ label: 'Credit notes', minor: -credited, kind: 'paid' });
    rows.push({ label: 'Balance due', minor: t.balanceMinor ?? t.totalMinor - paid - credited, kind: 'balance' });
  }
  return rows;
}

/** "10%" or "500.00" for a line's own discount; '' when it has none. */
export function lineDiscountLabel(line: { discount_type?: string | null; discount_value?: Num }): string {
  const v = num(line.discount_value);
  if (!(v > 0)) return '';
  if (line.discount_type === 'amount') {
    return v.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return `${Number(v.toFixed(2))}%`;
}

/**
 * Share `total` between parts in proportion to `weights`, in whole kobo, so the
 * shares add up to the total exactly (largest remainders get the odd kobo).
 */
export function allocateMinor(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (weights.length === 0) return [];
  if (sum <= 0 || total === 0) return weights.map(() => 0);
  const T = BigInt(Math.round(total));
  const S = BigInt(Math.round(sum));
  const base: bigint[] = [];
  const rem: { i: number; r: bigint }[] = [];
  let given = 0n;
  weights.forEach((w, i) => {
    const W = BigInt(Math.round(Math.max(0, w)));
    const share = (T * W) / S;
    base.push(share);
    given += share;
    rem.push({ i, r: (T * W) % S });
  });
  let left = T - given;
  rem.sort((a, b) => (b.r > a.r ? 1 : b.r < a.r ? -1 : a.i - b.i));
  for (let k = 0; left > 0n && k < rem.length; k++, left--) base[rem[k].i] += 1n;
  return base.map(Number);
}
