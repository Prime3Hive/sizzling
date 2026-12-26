// Data access for bank reconciliation. The tables and functions come from
// migration 20261226200000_bank_reconciliation and are not in the generated
// Supabase types yet, hence `(supabase as any)`.

import { supabase } from '@/integrations/supabase/client';
import { fetchAll } from '@/lib/fetchAll';
import { addDays } from '@/lib/dates';
import type {
  StatementLine, LedgerCandidate, OpenInvoice, PayerAlias, NarrationRule,
  RuleAction, RuleDirection, RuleMatchType,
} from '@/lib/bankMatching';
import type { KeyedLine } from '@/lib/bankStatementImport';

const db = supabase as any;

export const MIGRATION_HINT =
  'If this mentions a missing table or function, apply database migration 20261226200000_bank_reconciliation.';

export type LineStatus = 'unmatched' | 'matched' | 'posted' | 'ignored' | 'paired' | 'split';

export interface BankLine {
  id: string;
  bank_account_id: string;
  txn_date: string;
  value_date: string | null;
  narration: string;
  debit_minor: number;
  credit_minor: number;
  balance_minor: number | null;
  reference: string | null;
  payment_id: string | null;
  status: LineStatus;
  treatment: string | null;
  counter_account_code: string | null;
  parent_line_id: string | null;
  paired_line_id: string | null;
  payee: string | null;
  note: string | null;
  ignore_reason: string | null;
  handled_at: string | null;
}

export interface BankAccountInfo {
  id: string;
  bank_name: string;
  account_number: string;
  account_name: string;
  is_active: boolean;
  ledger_account_code: string;
  opening_minor: number | null;
  opening_date: string | null;
  line_count: number;
  unmatched_count: number;
  first_date: string | null;
  last_date: string | null;
}

export interface LedgerAccount { code: string; name: string; type: string }

export interface Overview {
  bank_accounts: BankAccountInfo[];
  ledger_accounts: LedgerAccount[];
  can_write: boolean;
  is_admin: boolean;
}

export interface LineCounts {
  unmatched: number; done: number; ignored: number; paired: number; total: number;
  unmatched_in_minor: number; unmatched_out_minor: number;
}

export interface OutstandingLedger {
  id: string; date: string; entry_no: number; source_type: string; label: string; amount_minor: number;
}
export interface OutstandingStatement {
  id: string; date: string; narration: string; status: LineStatus; reference: string | null; amount_minor: number;
}

export interface RecStatement {
  bank_account_id: string;
  bank_name: string;
  account_number: string;
  account_name: string;
  ledger_account_code: string;
  month_start: string;
  month_end: string;
  has_opening: boolean;
  opening_date: string | null;
  before_opening: boolean;
  opening_minor: number;
  cleared_in_minor: number;
  cleared_out_minor: number;
  closing_minor: number;
  line_count: number;
  unmatched_count: number;
  ledger_balance_minor: number;
  ledger_outstanding_minor: number;
  ledger_outstanding_count: number;
  ledger_outstanding: OutstandingLedger[];
  statement_outstanding_minor: number;
  statement_outstanding_count: number;
  statement_outstanding: OutstandingStatement[];
  adjusted_statement_minor: number;
  adjusted_ledger_minor: number;
  difference_minor: number;
  opening_difference_minor: number | null;
  books_locked: boolean;
  completed: { id: string; completed_at: string; note: string | null; period_locked: boolean; difference_minor: number } | null;
}

export interface RuleRow {
  id: string;
  pattern: string;
  match_type: RuleMatchType;
  direction: RuleDirection;
  action: RuleAction;
  account_code: string | null;
  payee: string | null;
  max_amount_minor: number | null;
  priority: number;
  is_active: boolean;
}

export interface AliasRow { id: string; alias: string; customer_name: string }

const n = (v: unknown): number => Number(v ?? 0);

/** PostgREST returns bigint as a number or a string depending on size; make it a number. */
function numbers<T extends object>(row: T, keys: string[]): T {
  const out: any = { ...row };
  for (const k of keys) if (out[k] !== null && out[k] !== undefined) out[k] = n(out[k]);
  return out;
}

const LINE_NUMS = ['debit_minor', 'credit_minor', 'balance_minor'];

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

// ── Reading ──────────────────────────────────────────────────────────────────

export async function fetchOverview(): Promise<Overview> {
  const o = await rpc<Overview>('fn_bank_overview');
  return {
    ...o,
    bank_accounts: (o.bank_accounts ?? []).map((b) => numbers(b, ['opening_minor', 'line_count', 'unmatched_count'])),
    ledger_accounts: o.ledger_accounts ?? [],
  };
}

export type StatusFilter = 'todo' | 'done' | 'ignored' | 'reversals' | 'all';
export type DirectionFilter = 'any' | 'in' | 'out';

export interface LineQuery {
  bankAccountId: string;
  from: string;
  to: string;
  status: StatusFilter;
  direction: DirectionFilter;
  search: string;
  page: number;
  pageSize: number;
}

/** One page of statement lines, filtered and counted on the server. */
export async function fetchLinesPage(q: LineQuery): Promise<{ rows: BankLine[]; total: number }> {
  let query = db
    .from('bank_statement_lines')
    .select('id, bank_account_id, txn_date, value_date, narration, debit_minor, credit_minor, balance_minor, reference, payment_id, status, treatment, counter_account_code, parent_line_id, paired_line_id, payee, note, ignore_reason, handled_at', { count: 'exact' })
    .eq('bank_account_id', q.bankAccountId)
    .gte('txn_date', q.from)
    .lte('txn_date', q.to);

  if (q.status === 'todo') query = query.eq('status', 'unmatched');
  else if (q.status === 'done') query = query.in('status', ['matched', 'posted']);
  else if (q.status === 'ignored') query = query.eq('status', 'ignored');
  else if (q.status === 'reversals') query = query.eq('status', 'paired');
  // "All" leaves out reversal pairs (they cancel) and the shell of a split line.
  else query = query.in('status', ['unmatched', 'matched', 'posted', 'ignored']);

  if (q.direction === 'in') query = query.gt('credit_minor', 0);
  if (q.direction === 'out') query = query.gt('debit_minor', 0);

  // Characters that mean something in a PostgREST filter are dropped from the search.
  const term = q.search.replace(/[%,()*\\"]/g, ' ').trim();
  if (term) {
    const like = `%${term}%`;
    query = query.or(`narration.ilike.${like},reference.ilike.${like},payment_id.ilike.${like},payee.ilike.${like}`);
  }

  const start = (q.page - 1) * q.pageSize;
  const { data, error, count } = await query
    .order('txn_date', { ascending: true })
    .order('line_no', { ascending: true, nullsFirst: false })
    .order('id', { ascending: true })
    .range(start, start + q.pageSize - 1);
  if (error) throw new Error(error.message);
  return { rows: (data ?? []).map((r: BankLine) => numbers(r, LINE_NUMS)), total: count ?? 0 };
}

export async function fetchLineCounts(bankAccountId: string, from: string, to: string): Promise<LineCounts> {
  const c = await rpc<LineCounts>('fn_bank_line_counts', { p_bank_account_id: bankAccountId, p_from: from, p_to: to });
  return numbers(c ?? ({} as LineCounts), ['unmatched', 'done', 'ignored', 'paired', 'total', 'unmatched_in_minor', 'unmatched_out_minor']);
}

/** Every line still in the queue for a period, for the matcher. One month is a few hundred rows. */
export async function fetchQueue(bankAccountId: string, from: string, to: string): Promise<BankLine[]> {
  const rows = await fetchAll<BankLine>((a, b) =>
    db.from('bank_statement_lines')
      .select('id, bank_account_id, txn_date, value_date, narration, debit_minor, credit_minor, balance_minor, reference, payment_id, status, treatment, counter_account_code, parent_line_id, paired_line_id, payee, note, ignore_reason, handled_at')
      .eq('bank_account_id', bankAccountId).eq('status', 'unmatched')
      .gte('txn_date', from).lte('txn_date', to)
      .order('txn_date', { ascending: true }).order('id', { ascending: true })
      .range(a, b));
  return rows.map((r) => numbers(r, LINE_NUMS));
}

export const toStatementLine = (l: BankLine): StatementLine => ({
  id: l.id, date: l.txn_date, amountMinor: l.credit_minor - l.debit_minor,
  narration: l.narration, reference: l.reference ?? l.payment_id, payee: l.payee,
});

export interface Candidates { ledger: LedgerCandidate[]; invoices: OpenInvoice[] }

/** Unreconciled ledger lines on the bank's account for the period (padded by `pad` days), and open invoices. */
export async function fetchCandidates(bankAccountId: string, from: string, to: string, pad = 3): Promise<Candidates> {
  const c = await rpc<{ ledger: any[]; invoices: any[] }>('fn_bank_match_candidates', {
    p_bank_account_id: bankAccountId, p_from: addDays(from, -pad), p_to: addDays(to, pad),
  });
  return {
    ledger: (c?.ledger ?? []).map((g) => ({
      id: g.id, date: g.date, amountMinor: n(g.amount_minor), kind: g.kind, label: g.label ?? '', party: g.party ?? null,
    })),
    invoices: (c?.invoices ?? []).map((i) => ({
      id: i.id, number: i.number ?? '', customer: i.customer ?? '', balanceMinor: n(i.balance_minor), issueDate: i.issue_date,
    })),
  };
}

export async function fetchRules(): Promise<RuleRow[]> {
  const { data, error } = await db.from('bank_narration_rules')
    .select('id, pattern, match_type, direction, action, account_code, payee, max_amount_minor, priority, is_active')
    .order('priority', { ascending: true }).order('pattern', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: RuleRow) => numbers(r, ['max_amount_minor', 'priority']));
}

export const toRule = (r: RuleRow): NarrationRule => ({
  id: r.id, pattern: r.pattern, matchType: r.match_type, direction: r.direction, action: r.action,
  accountCode: r.account_code, payee: r.payee, maxAmountMinor: r.max_amount_minor, priority: r.priority, isActive: r.is_active,
});

export async function fetchAliases(): Promise<AliasRow[]> {
  const { data, error } = await db.from('bank_payer_aliases')
    .select('id, alias, customer_name').order('alias', { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

export const toAlias = (a: AliasRow): PayerAlias => ({ alias: a.alias, customerName: a.customer_name });

export async function fetchExpenseCategories(): Promise<string[]> {
  const { data, error } = await db.from('expense_categories').select('name, sort_order').eq('is_active', true).order('sort_order');
  if (error) throw new Error(error.message);
  return (data ?? []).map((c: { name: string }) => c.name);
}

const STATEMENT_NUMS = [
  'opening_minor', 'cleared_in_minor', 'cleared_out_minor', 'closing_minor', 'line_count', 'unmatched_count',
  'ledger_balance_minor', 'ledger_outstanding_minor', 'ledger_outstanding_count', 'statement_outstanding_minor',
  'statement_outstanding_count', 'adjusted_statement_minor', 'adjusted_ledger_minor', 'difference_minor',
  'opening_difference_minor',
];

export async function fetchRecStatement(bankAccountId: string, monthStart: string): Promise<RecStatement> {
  const s = await rpc<RecStatement>('fn_bank_rec_statement', { p_bank_account_id: bankAccountId, p_month: monthStart });
  const out = numbers(s, STATEMENT_NUMS);
  out.ledger_outstanding = (s.ledger_outstanding ?? []).map((r) => numbers(r, ['amount_minor']));
  out.statement_outstanding = (s.statement_outstanding ?? []).map((r) => numbers(r, ['amount_minor']));
  return out;
}

// ── Writing ──────────────────────────────────────────────────────────────────

export interface ImportResult { imported: number; duplicates: number; closedPeriod: number }

/** Send a file's lines in batches. The database skips what it already holds. */
export async function importLines(
  bankAccountId: string, fileName: string, lines: KeyedLine[], onProgress?: (done: number) => void,
): Promise<ImportResult> {
  const BATCH = 500;
  const out: ImportResult = { imported: 0, duplicates: 0, closedPeriod: 0 };
  let importId: string | null = null;
  for (let i = 0; i < lines.length; i += BATCH) {
    const chunk = lines.slice(i, i + BATCH).map((l) => ({
      line_no: l.lineNo, date: l.date, value_date: l.valueDate, narration: l.narration,
      debit_minor: l.debitMinor, credit_minor: l.creditMinor, balance_minor: l.balanceMinor,
      reference: l.reference, payment_id: l.paymentId, dedupe_key: l.dedupeKey,
    }));
    const r = await rpc<{ import_id: string; imported: number; duplicates: number; closed_period: number }>(
      'fn_bank_import_lines',
      { p_bank_account_id: bankAccountId, p_file_name: fileName, p_lines: chunk, p_import_id: importId });
    importId = r.import_id;
    out.imported += n(r.imported);
    out.duplicates += n(r.duplicates);
    out.closedPeriod += n(r.closed_period);
    onProgress?.(Math.min(lines.length, i + BATCH));
  }
  return out;
}

export interface BulkResult { ok: number; failed: number; errors: string[] }

export async function confirmMatches(matches: Array<{ lineIds: string[]; ledgerIds: string[] }>): Promise<BulkResult> {
  const out: BulkResult = { ok: 0, failed: 0, errors: [] };
  for (let i = 0; i < matches.length; i += 200) {
    const r = await rpc<{ confirmed: number; failed_count: number; failed: Array<{ error: string }> }>(
      'fn_bank_confirm_matches',
      { p_matches: matches.slice(i, i + 200).map((m) => ({ line_ids: m.lineIds, journal_line_ids: m.ledgerIds })) });
    out.ok += n(r.confirmed);
    out.failed += n(r.failed_count);
    out.errors.push(...(r.failed ?? []).map((f) => f.error));
  }
  return out;
}

export async function applyRuleHits(items: Array<{ lineId: string; ruleId: string }>, onProgress?: (done: number) => void): Promise<BulkResult> {
  const out: BulkResult = { ok: 0, failed: 0, errors: [] };
  for (let i = 0; i < items.length; i += 200) {
    const r = await rpc<{ applied: number; failed_count: number; failed: Array<{ error: string }> }>(
      'fn_bank_apply_rules',
      { p_items: items.slice(i, i + 200).map((x) => ({ line_id: x.lineId, rule_id: x.ruleId })) });
    out.ok += n(r.applied);
    out.failed += n(r.failed_count);
    out.errors.push(...(r.failed ?? []).map((f) => f.error));
    onProgress?.(Math.min(items.length, i + 200));
  }
  return out;
}

export const pairReversalLines = (pairs: Array<{ a: string; b: string }>) =>
  rpc<number>('fn_bank_pair_reversals', { p_pairs: pairs });

export const confirmMatch = (lineIds: string[], ledgerIds: string[]) =>
  rpc<void>('fn_bank_confirm_match', { p_line_ids: lineIds, p_journal_line_ids: ledgerIds });

export const receiveInvoice = (
  lineId: string, allocations: Array<{ invoiceId: string; amountMinor: number }>, note: string | null, alias: string | null,
) => rpc<unknown>('fn_bank_receive_invoice', {
  p_line_id: lineId,
  p_allocations: allocations.map((a) => ({ invoice_id: a.invoiceId, amount_minor: a.amountMinor })),
  p_note: note, p_alias: alias,
});

export const createExpense = (lineId: string, category: string, description: string, payee: string, note: string | null) =>
  rpc<string>('fn_bank_create_expense', { p_line_id: lineId, p_category: category, p_description: description, p_payee: payee, p_note: note });

export const recordTransfer = (lineId: string, accountCode: string, note: string | null) =>
  rpc<void>('fn_bank_record_transfer', { p_line_id: lineId, p_account_code: accountCode, p_note: note });

export const markCharge = (lineId: string, note: string | null) =>
  rpc<void>('fn_bank_mark_charge', { p_line_id: lineId, p_note: note });

export const splitLine = (lineId: string, parts: Array<{ amountMinor: number; note: string }>) =>
  rpc<number>('fn_bank_split_line', { p_line_id: lineId, p_parts: parts.map((p) => ({ amount_minor: p.amountMinor, note: p.note })) });

export const ignoreLine = (lineId: string, reason: string) =>
  rpc<void>('fn_bank_ignore_line', { p_line_id: lineId, p_reason: reason });

export const undoLine = (lineId: string) => rpc<void>('fn_bank_undo_line', { p_line_id: lineId });

export const setOpening = (bankAccountId: string, date: string, balanceMinor: number) =>
  rpc<void>('fn_bank_set_opening', { p_bank_account_id: bankAccountId, p_date: date, p_balance_minor: balanceMinor });

export const setLedgerAccount = (bankAccountId: string, code: string) =>
  rpc<void>('fn_bank_set_ledger_account', { p_bank_account_id: bankAccountId, p_code: code });

export const completeRec = (bankAccountId: string, monthStart: string, note: string | null) =>
  rpc<{ id: string; period_locked: boolean; waiting_for: string | null }>(
    'fn_bank_complete_rec', { p_bank_account_id: bankAccountId, p_month: monthStart, p_note: note });

export const reopenRec = (recId: string, reason: string) =>
  rpc<void>('fn_bank_reopen_rec', { p_rec_id: recId, p_reason: reason });

export async function saveRule(rule: Omit<RuleRow, 'id'> & { id?: string }): Promise<void> {
  const row = {
    pattern: rule.pattern.trim(), match_type: rule.match_type, direction: rule.direction, action: rule.action,
    account_code: rule.account_code || null, payee: rule.payee?.trim() || null,
    max_amount_minor: rule.max_amount_minor, priority: rule.priority, is_active: rule.is_active,
    updated_at: new Date().toISOString(),
  };
  const { error } = rule.id
    ? await db.from('bank_narration_rules').update(row).eq('id', rule.id)
    : await db.from('bank_narration_rules').insert(row);
  if (error) throw new Error(error.message);
}

export async function deleteRule(id: string): Promise<void> {
  const { error } = await db.from('bank_narration_rules').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

export async function saveAlias(alias: string, customerName: string): Promise<void> {
  const { error } = await db.from('bank_payer_aliases').insert({ alias: alias.trim(), customer_name: customerName.trim() });
  if (error) throw new Error(/duplicate|unique/i.test(error.message) ? 'That payer name is already saved.' : error.message);
}

export async function deleteAlias(id: string): Promise<void> {
  const { error } = await db.from('bank_payer_aliases').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

// ── Labels ───────────────────────────────────────────────────────────────────

export const TREATMENT_LABEL: Record<string, string> = {
  ledger_match: 'Matched to the books',
  invoice_payment: 'Received against invoice',
  expense: 'Expense',
  transfer: 'Transfer',
  charge: 'Bank charge',
  account: 'Posted by rule',
  ignore: 'Ignored',
  reversal: 'Reversal',
  split: 'Split',
};

export const lineAmount = (l: Pick<BankLine, 'credit_minor' | 'debit_minor'>): number => l.credit_minor - l.debit_minor;

/** Query keys, so one invalidation refreshes every view of the same data. */
export const KEY = 'bank-rec';
