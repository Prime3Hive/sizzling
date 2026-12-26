// Checks on a goods received note before it reaches stock.
//
// Two mistakes kept getting through: a delivery booked in the wrong unit
// (20 bags entered for a 20 kg delivery) and a quantity far outside what the
// item normally arrives in. Both are caught at the same place: the person
// receiving sees exactly what will be added to stock, in the stock unit, and
// has to confirm it; a line far above the usual delivery has to be
// acknowledged on its own.

import { round4 } from './units';

/** A line this many times the usual delivery (or more) must be acknowledged. */
export const UNUSUAL_RECEIPT_FACTOR = 3;
/** Fewer past deliveries than this say nothing about what is usual. */
export const MIN_RECEIPTS_FOR_USUAL = 3;
/** How many of the most recent deliveries the "usual" figure looks at. */
export const USUAL_RECEIPT_SAMPLE = 20;

export function median(values: number[]): number | null {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * The item's usual delivery: the median of its recent stock-ins, in stock
 * units. null when there are too few to judge. `quantities` newest first.
 */
export function usualReceipt(quantities: number[]): number | null {
  const recent = quantities.filter((q) => q > 0).slice(0, USUAL_RECEIPT_SAMPLE);
  if (recent.length < MIN_RECEIPTS_FOR_USUAL) return null;
  const m = median(recent);
  return m == null ? null : round4(m);
}

/** More than 3 times the usual delivery. Never true when there is no usual figure. */
export const isUnusualReceipt = (stockQty: number, usual: number | null | undefined): boolean =>
  usual != null && usual > 0 && stockQty > usual * UNUSUAL_RECEIPT_FACTOR;

export interface ReceiptLineInput {
  /** Quantity being received, in the unit on the order. */
  qty: number;
  /** The unit on the order, normalised. */
  unit: string;
  /** false when the line is not linked to a stock item. */
  stocked: boolean;
  /** The item's stock unit. */
  stockUnit: string;
  /** Stock units in one ordered unit, as it will be saved. */
  factor: number;
  /** false when the order's unit is not the stock unit and no pack size or typed factor says how to convert. */
  factorKnown: boolean;
  /** Median of past deliveries, in stock units. */
  usual: number | null;
}

export interface ReceiptLineCheck {
  /** What will be added to stock, in stock units. 0 for a line that is not stocked. */
  stockQty: number;
  /** The order's unit differs from the stock unit. */
  converts: boolean;
  /** The line cannot be saved until a conversion is given. */
  needsFactor: boolean;
  /** Far above the usual delivery: needs its own acknowledgement. */
  unusual: boolean;
  /** How many times the usual delivery this is, when unusual. */
  timesUsual: number | null;
}

export function checkReceiptLine(l: ReceiptLineInput): ReceiptLineCheck {
  if (!l.stocked) return { stockQty: 0, converts: false, needsFactor: false, unusual: false, timesUsual: null };
  const converts = l.unit !== l.stockUnit;
  const needsFactor = converts && !l.factorKnown;
  const stockQty = round4(l.qty * (converts ? l.factor : 1));
  const unusual = !needsFactor && isUnusualReceipt(stockQty, l.usual);
  return {
    stockQty, converts, needsFactor, unusual,
    timesUsual: unusual && l.usual ? Math.round((stockQty / l.usual) * 10) / 10 : null,
  };
}
