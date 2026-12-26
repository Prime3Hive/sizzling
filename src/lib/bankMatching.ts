// Matching bank statement lines to what is already in the books.
//
// Pure functions, no database. Money is integer kobo, signed from the bank
// account's point of view: money in is positive, money out is negative. A
// ledger line on the bank account is signed the same way (debit minus credit),
// so a statement line and the ledger line that records it carry equal amounts.
//
// Everything returned is a suggestion. A finance user confirms it.

export interface StatementLine {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** Signed kobo: credit is positive, debit is negative. */
  amountMinor: number;
  narration: string;
  reference?: string | null;
  payee?: string | null;
}

export type LedgerKind = 'invoice_payment' | 'sale_payment' | 'takings' | 'expense' | 'payroll' | 'other';

export interface LedgerCandidate {
  /** journal_lines.id */
  id: string;
  date: string;
  /** Signed kobo on the bank account: debit minus credit. */
  amountMinor: number;
  kind: LedgerKind;
  /** What to show: "Payment, INV-0042 (Ada Obi)". */
  label: string;
  /** Customer, payee or staff name, when the source has one. */
  party?: string | null;
}

export interface OpenInvoice {
  id: string;
  number: string;
  customer: string;
  /** What is still owed, in kobo. */
  balanceMinor: number;
  issueDate: string;
}

export interface PayerAlias {
  alias: string;
  customerName: string;
}

export interface LedgerSuggestion {
  type: 'ledger';
  /** one-to-one, many statement lines to one ledger line, or one statement line to many ledger lines */
  shape: 'one' | 'many-lines' | 'many-ledger';
  lineIds: string[];
  ledgerIds: string[];
  amountMinor: number;
  /** 0 to 1. */
  confidence: number;
  /** One statement line, one ledger line, and neither had another candidate. Safe to confirm in bulk. */
  exactUnique: boolean;
  reason: string;
}

export interface InvoiceSuggestion {
  type: 'invoice';
  lineId: string;
  customer: string;
  allocations: Array<{ invoiceId: string; number: string; amountMinor: number }>;
  amountMinor: number;
  confidence: number;
  exactUnique: false;
  reason: string;
}

export type Suggestion = LedgerSuggestion | InvoiceSuggestion;

export interface MatchInput {
  lines: StatementLine[];
  ledger: LedgerCandidate[];
  invoices?: OpenInvoice[];
  aliases?: PayerAlias[];
  /** How far apart the two dates may be. Default 3 days. */
  windowDays?: number;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const DAY = 86400000;
const toTime = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)));

/** Whole days from a to b (b minus a). */
export const dayDiff = (a: string, b: string): number => Math.round((toTime(b) - toTime(a)) / DAY);

/** Upper case, punctuation to spaces, single spaces. */
export const normaliseText = (s: string | null | undefined): string =>
  (s ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Does the narration name this party? Whole words, and at least 4 letters so "ADA" in "CANADA" is not a hit. */
export function narrationNames(narration: string, name: string | null | undefined): boolean {
  const n = normaliseText(name);
  if (n.replace(/ /g, '').length < 4) return false;
  return ` ${normaliseText(narration)} `.includes(` ${n} `);
}

const byDateThenId = <T extends { date: string; id: string }>(a: T, b: T) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * Indexes of items whose amounts add up to the target exactly, or null.
 * Amounts must be positive. The search is bounded: at most `maxItems` items
 * are considered and at most `maxNodes` steps are taken, so a day with
 * hundreds of lines cannot hang the page. `unique` is false when a second
 * combination also adds up, which makes the match a guess.
 */
export function findSubset(
  target: number, amounts: number[], opts: { maxItems?: number; maxNodes?: number; minCount?: number } = {},
): { indexes: number[]; unique: boolean } | null {
  const { maxItems = 24, maxNodes = 50000, minCount = 1 } = opts;
  if (target <= 0) return null;
  const items = amounts
    .map((amount, index) => ({ amount, index }))
    .filter((x) => x.amount > 0 && x.amount <= target)
    .sort((a, b) => b.amount - a.amount || a.index - b.index)
    .slice(0, maxItems);
  const suffix = new Array<number>(items.length + 1).fill(0);
  for (let i = items.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + items[i].amount;
  if (suffix[0] < target) return null;

  let nodes = 0;
  let first: number[] | null = null;
  let second = false;
  const pick: number[] = [];

  const walk = (i: number, remaining: number): boolean => {
    if (remaining === 0) {
      if (pick.length < minCount) return false;
      if (!first) { first = pick.slice(); return false; }
      second = true;
      return true; // two answers are enough to know it is ambiguous
    }
    if (i >= items.length || suffix[i] < remaining) return false;
    if (++nodes > maxNodes) return true;
    if (items[i].amount <= remaining) {
      pick.push(items[i].index);
      if (walk(i + 1, remaining - items[i].amount)) return true;
      pick.pop();
    }
    return walk(i + 1, remaining);
  };
  walk(0, target);

  if (!first) return null;
  return { indexes: (first as number[]).slice().sort((a, b) => a - b), unique: !second && nodes <= maxNodes };
}

const KIND_WORD: Record<LedgerKind, string> = {
  invoice_payment: 'invoice payment',
  sale_payment: 'sale payment',
  takings: 'takings',
  expense: 'expense',
  payroll: 'payroll payment',
  other: 'ledger entry',
};

// ── The matcher ──────────────────────────────────────────────────────────────

/**
 * Suggest matches, best first.
 *
 *  1. One statement line to one ledger line: same amount, dates within the
 *     window. Covers recorded invoice payments, sale payments, takings,
 *     approved expenses and paid payroll, which all sit in the ledger.
 *  2. Many statement lines to one ledger line: a day's takings arriving as
 *     many small credits.
 *  3. One statement line to many ledger lines: a POS settlement or a bulk
 *     payroll debit covering several recorded items.
 *  4. A credit against open invoices: the balance of one invoice, or several
 *     invoices of one customer that add up to it (a bulk payment). The
 *     customer comes from a payer alias or from their name in the narration.
 *
 * A statement line, a ledger line and an invoice are each used at most once.
 */
export function suggestMatches(input: MatchInput): Suggestion[] {
  const windowDays = input.windowDays ?? 3;
  const lines = input.lines.filter((l) => l.amountMinor !== 0).slice().sort(byDateThenId);
  const ledger = input.ledger.filter((l) => l.amountMinor !== 0).slice().sort(byDateThenId);
  const out: Suggestion[] = [];
  const usedLine = new Set<string>();
  const usedLedger = new Set<string>();

  const near = (a: string, b: string) => Math.abs(dayDiff(a, b)) <= windowDays;

  // ── 1. One to one ──────────────────────────────────────────────────────────
  const ledgerByAmount = new Map<number, LedgerCandidate[]>();
  for (const g of ledger) {
    const list = ledgerByAmount.get(g.amountMinor);
    if (list) list.push(g); else ledgerByAmount.set(g.amountMinor, [g]);
  }
  const linesByAmount = new Map<number, StatementLine[]>();
  for (const l of lines) {
    const list = linesByAmount.get(l.amountMinor);
    if (list) list.push(l); else linesByAmount.set(l.amountMinor, [l]);
  }

  const candidatesFor = (l: StatementLine) =>
    (ledgerByAmount.get(l.amountMinor) ?? []).filter((g) => !usedLedger.has(g.id) && near(l.date, g.date));
  const rivalsFor = (g: LedgerCandidate) =>
    (linesByAmount.get(g.amountMinor) ?? []).filter((l) => !usedLine.has(l.id) && near(l.date, g.date));

  const pair = (l: StatementLine, g: LedgerCandidate, unique: boolean) => {
    const gap = Math.abs(dayDiff(l.date, g.date));
    const named = narrationNames(l.narration, g.party);
    let confidence = unique ? 0.92 : 0.6;
    if (gap === 0) confidence += unique ? 0.05 : 0.08;
    if (named) confidence += unique ? 0.02 : 0.12;
    usedLine.add(l.id);
    usedLedger.add(g.id);
    out.push({
      type: 'ledger', shape: 'one', lineIds: [l.id], ledgerIds: [g.id], amountMinor: l.amountMinor,
      confidence: Math.min(0.99, Number(confidence.toFixed(2))),
      exactUnique: unique,
      reason: `Same amount as the ${KIND_WORD[g.kind]} ${g.label}`
        + (gap === 0 ? ', same day' : `, ${gap} day${gap === 1 ? '' : 's'} apart`)
        + (named ? ', and the narration names them' : '')
        + (unique ? '' : '. Other entries have this amount too, so check it'),
    });
  };

  // Unique both ways first, decided before anything is taken so the order of
  // the lines cannot turn an ambiguous pair into a "unique" one.
  const mutual: Array<[StatementLine, LedgerCandidate]> = [];
  for (const l of lines) {
    const c = candidatesFor(l);
    if (c.length === 1 && rivalsFor(c[0]).length === 1) mutual.push([l, c[0]]);
  }
  for (const [l, g] of mutual) pair(l, g, true);

  // The rest: nearest date, a named party first.
  for (const l of lines) {
    if (usedLine.has(l.id)) continue;
    const c = candidatesFor(l);
    if (!c.length) continue;
    c.sort((a, b) =>
      Number(narrationNames(l.narration, b.party)) - Number(narrationNames(l.narration, a.party))
      || Math.abs(dayDiff(l.date, a.date)) - Math.abs(dayDiff(l.date, b.date))
      || byDateThenId(a, b));
    pair(l, c[0], false);
  }

  // ── 2. Many statement lines to one ledger line ─────────────────────────────
  for (const g of ledger) {
    if (usedLedger.has(g.id)) continue;
    const sign = Math.sign(g.amountMinor);
    const target = Math.abs(g.amountMinor);
    const pool = lines.filter((l) =>
      !usedLine.has(l.id) && Math.sign(l.amountMinor) === sign
      && Math.abs(l.amountMinor) < target && near(l.date, g.date));
    if (pool.length < 2) continue;

    const sameDay = pool.filter((l) => l.date === g.date);
    let chosen: StatementLine[] | null = null;
    let confidence = 0;
    let how = '';
    if (sameDay.length >= 2 && sameDay.reduce((t, l) => t + Math.abs(l.amountMinor), 0) === target) {
      chosen = sameDay; confidence = 0.88; how = `All ${sameDay.length} lines of that day add up to it`;
    } else {
      // Nearest days first, so the search prefers the ledger line's own day.
      const ordered = pool.slice().sort((a, b) =>
        Math.abs(dayDiff(a.date, g.date)) - Math.abs(dayDiff(b.date, g.date)) || byDateThenId(a, b));
      const hit = findSubset(target, ordered.map((l) => Math.abs(l.amountMinor)), { minCount: 2 });
      if (hit) {
        chosen = hit.indexes.map((i) => ordered[i]);
        confidence = hit.unique ? 0.72 : 0.5;
        how = `${chosen.length} lines add up to it` + (hit.unique ? '' : '. Another combination also does, so check it');
      }
    }
    if (!chosen) continue;
    chosen.forEach((l) => usedLine.add(l.id));
    usedLedger.add(g.id);
    out.push({
      type: 'ledger', shape: 'many-lines', lineIds: chosen.map((l) => l.id), ledgerIds: [g.id],
      amountMinor: g.amountMinor, confidence, exactUnique: false,
      reason: `${how}: ${KIND_WORD[g.kind]} ${g.label}`,
    });
  }

  // ── 3. One statement line to many ledger lines ─────────────────────────────
  for (const l of lines) {
    if (usedLine.has(l.id)) continue;
    const sign = Math.sign(l.amountMinor);
    const target = Math.abs(l.amountMinor);
    const pool = ledger.filter((g) =>
      !usedLedger.has(g.id) && Math.sign(g.amountMinor) === sign
      && Math.abs(g.amountMinor) < target && near(l.date, g.date));
    if (pool.length < 2) continue;

    const ordered = pool.slice().sort((a, b) =>
      Math.abs(dayDiff(a.date, l.date)) - Math.abs(dayDiff(b.date, l.date)) || byDateThenId(a, b));
    const hit = findSubset(target, ordered.map((g) => Math.abs(g.amountMinor)), { minCount: 2 });
    if (!hit) continue;
    const chosen = hit.indexes.map((i) => ordered[i]);
    chosen.forEach((g) => usedLedger.add(g.id));
    usedLine.add(l.id);
    out.push({
      type: 'ledger', shape: 'many-ledger', lineIds: [l.id], ledgerIds: chosen.map((g) => g.id),
      amountMinor: l.amountMinor, confidence: hit.unique ? 0.72 : 0.5, exactUnique: false,
      reason: `${chosen.length} ledger entries add up to this line`
        + (hit.unique ? '' : '. Another combination also does, so check it'),
    });
  }

  // ── 4. Credits against open invoices ───────────────────────────────────────
  const invoices = (input.invoices ?? []).filter((i) => i.balanceMinor > 0);
  if (invoices.length) {
    const usedInvoice = new Set<string>();
    const aliases = (input.aliases ?? [])
      .filter((a) => normaliseText(a.alias).length >= 3)
      .slice().sort((a, b) => b.alias.length - a.alias.length);
    const customers = Array.from(new Set(invoices.map((i) => i.customer).filter(Boolean)));
    const sameCustomer = (a: string, b: string) => normaliseText(a) === normaliseText(b);

    const customerOf = (l: StatementLine): { name: string; via: 'alias' | 'name' } | null => {
      const hay = ` ${normaliseText(`${l.narration} ${l.payee ?? ''}`)} `;
      for (const a of aliases) {
        if (hay.includes(` ${normaliseText(a.alias)} `)) return { name: a.customerName, via: 'alias' };
      }
      const named = customers
        .filter((c) => narrationNames(`${l.narration} ${l.payee ?? ''}`, c))
        .sort((a, b) => b.length - a.length)[0];
      return named ? { name: named, via: 'name' } : null;
    };

    for (const l of lines) {
      if (usedLine.has(l.id) || l.amountMinor <= 0) continue;
      const amount = l.amountMinor;
      const who = customerOf(l);
      const open = invoices.filter((i) => !usedInvoice.has(i.id));
      const take = (list: OpenInvoice[], confidence: number, reason: string, amounts?: number[]) => {
        list.forEach((i) => usedInvoice.add(i.id));
        usedLine.add(l.id);
        out.push({
          type: 'invoice', lineId: l.id, customer: list[0].customer,
          allocations: list.map((i, n) => ({ invoiceId: i.id, number: i.number, amountMinor: amounts ? amounts[n] : i.balanceMinor })),
          amountMinor: amount, confidence, exactUnique: false, reason,
        });
      };

      if (who) {
        const theirs = open
          .filter((i) => sameCustomer(i.customer, who.name))
          .sort((a, b) => (a.issueDate < b.issueDate ? -1 : a.issueDate > b.issueDate ? 1 : a.id < b.id ? -1 : 1));
        const how = who.via === 'alias' ? `This payer pays for ${who.name}` : `The narration names ${who.name}`;
        const exact = theirs.filter((i) => i.balanceMinor === amount);
        if (exact.length) {
          take([exact[0]], exact.length === 1 ? 0.9 : 0.75,
            `${how}, and the amount is the balance on ${exact[0].number}`
            + (exact.length > 1 ? '. More than one of their invoices has this balance; the oldest is chosen' : ''));
          continue;
        }
        const hit = findSubset(amount, theirs.map((i) => i.balanceMinor), { maxItems: 16, minCount: 2 });
        if (hit) {
          const list = hit.indexes.map((i) => theirs[i]);
          take(list, hit.unique ? 0.82 : 0.6,
            `${how}, and ${list.length} of their invoices add up to the amount`
            + (hit.unique ? '' : '. Another combination also does, so check it'));
          continue;
        }
        if (theirs.length === 1 && theirs[0].balanceMinor > amount) {
          take([theirs[0]], 0.5, `${how}. Part payment of ${theirs[0].number}, their only open invoice`, [amount]);
          continue;
        }
        // The customer is known but nothing adds up: leave it for a person.
        continue;
      }

      // Nobody named: only an invoice issued by then whose balance is exactly this.
      const exact = open.filter((i) => i.balanceMinor === amount && dayDiff(i.issueDate, l.date) >= -windowDays);
      if (exact.length === 1) {
        take([exact[0]], 0.65, `The amount is the balance on ${exact[0].number} (${exact[0].customer}). The narration does not name them`);
      }
    }
  }

  return out.sort((a, b) => b.confidence - a.confidence);
}

// ── Narration rules ──────────────────────────────────────────────────────────

export type RuleMatchType = 'contains' | 'starts_with' | 'regex';
export type RuleDirection = 'debit' | 'credit' | 'any';
export type RuleAction = 'charge' | 'post_account' | 'transfer' | 'payee';

export interface NarrationRule {
  id: string;
  pattern: string;
  matchType: RuleMatchType;
  direction: RuleDirection;
  action: RuleAction;
  /** Ledger account for post_account and transfer. */
  accountCode?: string | null;
  /** Name to assign for the payee action. */
  payee?: string | null;
  /** The rule does not fire above this amount. Null means no limit. */
  maxAmountMinor?: number | null;
  /** Lower runs first. */
  priority?: number;
  isActive?: boolean;
}

export interface RuleHit {
  lineId: string;
  ruleId: string;
  action: RuleAction;
  accountCode: string | null;
  payee: string | null;
  amountMinor: number;
}

const squash = (s: string) => s.toUpperCase().replace(/\s+/g, ' ').trim();

/** Does one rule fire on one line? An invalid regex never fires. */
export function ruleMatches(rule: NarrationRule, line: Pick<StatementLine, 'narration' | 'amountMinor'>): boolean {
  if (rule.isActive === false) return false;
  const pattern = rule.pattern.trim();
  if (!pattern) return false;
  if (rule.direction === 'debit' && line.amountMinor >= 0) return false;
  if (rule.direction === 'credit' && line.amountMinor <= 0) return false;
  if (rule.maxAmountMinor != null && Math.abs(line.amountMinor) > rule.maxAmountMinor) return false;

  const narration = squash(line.narration);
  if (rule.matchType === 'contains') return narration.includes(squash(pattern));
  if (rule.matchType === 'starts_with') return narration.startsWith(squash(pattern));
  try {
    return new RegExp(pattern, 'i').test(line.narration);
  } catch {
    return false;
  }
}

/** The first rule that fires, by priority and then in the order given. */
export function firstRule(rules: NarrationRule[], line: Pick<StatementLine, 'narration' | 'amountMinor'>): NarrationRule | null {
  const ordered = rules
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r.priority ?? 100) - (b.r.priority ?? 100) || a.i - b.i);
  for (const { r } of ordered) if (ruleMatches(r, line)) return r;
  return null;
}

/** Which rule fires on which line. One hit per line at most. */
export function applyRules(lines: StatementLine[], rules: NarrationRule[]): RuleHit[] {
  const out: RuleHit[] = [];
  for (const l of lines) {
    const r = firstRule(rules, l);
    if (!r) continue;
    out.push({
      lineId: l.id, ruleId: r.id, action: r.action,
      accountCode: r.accountCode ?? null, payee: r.payee ?? null, amountMinor: l.amountMinor,
    });
  }
  return out;
}

// ── Reversals ────────────────────────────────────────────────────────────────

const REVERSAL = /\b(RVSL|RSVL|REVERSAL|REVERSED|REVERSE|REV\.?\s+OF|RVS)\b/i;

export const isReversalNarration = (narration: string): boolean => REVERSAL.test(narration);

/**
 * Pair a line with the line that reverses it: a debit and an equal credit,
 * a few days apart, where at least one says RVSL or REVERSAL. The nearest
 * date wins, and a pair that shares a reference wins over one that does not.
 * Each line is paired once.
 */
export function pairReversals(lines: StatementLine[], windowDays = 5): Array<{ a: string; b: string; amountMinor: number }> {
  const sorted = lines.filter((l) => l.amountMinor !== 0).slice().sort(byDateThenId);
  const used = new Set<string>();
  const out: Array<{ a: string; b: string; amountMinor: number }> = [];
  const refOf = (l: StatementLine) => normaliseText(l.reference);

  for (const rev of sorted) {
    if (used.has(rev.id) || !isReversalNarration(rev.narration)) continue;
    let best: StatementLine | null = null;
    let bestScore = Infinity;
    for (const o of sorted) {
      if (o.id === rev.id || used.has(o.id) || o.amountMinor !== -rev.amountMinor) continue;
      const gap = dayDiff(o.date, rev.date);
      // The original usually comes first. One day's slack for value dating.
      if (gap < -1 || gap > windowDays) continue;
      const sharedRef = refOf(rev) !== '' && refOf(rev) === refOf(o);
      const score = Math.abs(gap) + (sharedRef ? -100 : 0) + (isReversalNarration(o.narration) ? 0.5 : 0);
      if (score < bestScore) { best = o; bestScore = score; }
    }
    if (!best) continue;
    used.add(rev.id);
    used.add(best.id);
    out.push({ a: best.id, b: rev.id, amountMinor: Math.abs(rev.amountMinor) });
  }
  return out;
}

// ── Payer names ──────────────────────────────────────────────────────────────

/**
 * The payer's name as a bank writes it in a transfer narration, or null.
 * "NIP/GTB/ADA OBI/INV 42" and "TRF FRM ADA OBI TO SIZZLING" both give
 * "ADA OBI". A guess to pre-fill the alias box; the user can change it.
 */
export function extractPayerName(narration: string): string | null {
  const clean = narration.replace(/\s+/g, ' ').trim();
  const tidy = (s: string) => {
    const t = s.replace(/[^A-Za-z&.' -]+/g, ' ').replace(/\s+/g, ' ').trim();
    return t.replace(/ /g, '').length >= 4 ? t.toUpperCase() : null;
  };
  const m = /\b(?:FROM|FRM|FR|B\/O|BY ORDER OF)[:\s]+(.+?)(?=\s+(?:TO|FOR|REF|VIA|ON)\b|[/|\-:;,]\s*|\d{4,}|$)/i.exec(clean);
  if (m) {
    const t = tidy(m[1]);
    if (t) return t;
  }
  // Slash-separated: take the longest all-letters part that is not a bank word.
  const parts = clean.split(/[/|]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) {
    const names = parts
      .filter((p) => /^[A-Za-z&.' -]+$/.test(p) && p.split(' ').length >= 2
        && !/\b(NIP|TRANSFER|TRF|BANK|PAYMENT|MOBILE|USSD|WEB|APP|CR|DR)\b/i.test(p))
      .sort((a, b) => b.length - a.length);
    if (names[0]) return tidy(names[0]);
  }
  return null;
}
