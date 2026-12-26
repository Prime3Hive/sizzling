// Arithmetic for a credit note against an issued invoice, in whole kobo.

const toKobo = (n: number) => Math.round(n * 100);
const toNaira = (k: number) => k / 100;

/** A typed amount as naira, or null when it is not a positive number. */
export function parseAmount(text: string): number | null {
  const cleaned = text.replace(/[₦,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return n > 0 ? n : null;
}

export interface CreditNoteLimits {
  /** The most that can still be credited: the invoice total less earlier credit notes. */
  maxCredit: number;
  /** What the customer owes once this credit is applied. Never below zero. */
  balanceAfter: number;
  /** What must be handed back because the customer already paid more than the invoice is now worth. */
  refund: number;
}

/**
 * `credited` is the credit still standing against the invoice (earlier credit
 * notes less any refunds already made on them), as the invoice stores it.
 */
export function creditNoteLimits(i: { total: number; paid: number; credited: number; credit: number }): CreditNoteLimits {
  const total = toKobo(i.total), paid = toKobo(i.paid), credited = toKobo(i.credited), credit = toKobo(i.credit);
  const owed = total - paid - credited;            // may be zero on a fully paid invoice
  const maxCredit = Math.max(total - credited, 0);
  const after = owed - credit;
  return {
    maxCredit: toNaira(maxCredit),
    balanceAfter: toNaira(Math.max(after, 0)),
    refund: toNaira(Math.max(-after, 0)),
  };
}
