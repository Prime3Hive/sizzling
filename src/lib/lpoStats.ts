// What counts towards "Total order value" on Procurement.
//
// Only orders the business is committed to: sent to the supplier, partly
// received or fully received. A draft has not been ordered and a cancelled
// order will never be paid for, so neither is counted.

export const COMMITTED_LPO_STATUSES = ['sent', 'partially_received', 'received'] as const;

export const isCommittedLpo = (status: string | null | undefined): boolean =>
  (COMMITTED_LPO_STATUSES as readonly string[]).includes(status ?? '');

interface LpoLike { status: string; total_amount: number | string | null }

/** Value of committed orders in naira, added up in whole kobo. */
export function lpoOrderValue(lpos: LpoLike[]): number {
  let minor = 0;
  for (const l of lpos) {
    if (isCommittedLpo(l.status)) minor += Math.round((Number(l.total_amount) || 0) * 100);
  }
  return minor / 100;
}

export function lpoStats(lpos: LpoLike[]) {
  return {
    total: lpos.length,
    pending: lpos.filter((l) => l.status === 'sent' || l.status === 'partially_received').length,
    received: lpos.filter((l) => l.status === 'received').length,
    committed: lpos.filter((l) => isCommittedLpo(l.status)).length,
    totalValue: lpoOrderValue(lpos),
  };
}
