-- ═════════════════════════════════════════════════════════════════════════════
-- Bank reconciliation (2026-12-26)
--
-- Needs 20261117100000 (fn_is_finance, fn_can_read_finance, fn_post_entry),
-- 20260723102000 (period_locks, fn_books_locked) and 20260723120000
-- (journal_lines.reconciled_at). Best applied after 20261225110000, which
-- takes fn_post_entry away from the browser; nothing here needs the browser
-- to call it. Works with or without 20261226100000 (books reconcile): nothing
-- here posts to 1100 Accounts Receivable except through invoice_payments.
--
-- Why: ledger account 1010 Bank has 652 lines, the 2026 statement has 5,758,
-- and none are reconciled. The old Bank Rec tab ticks ledger lines by hand and
-- has nowhere to put the statement.
--
--   1. Accounts. 1020 Bank - Jaiz, 1030 POS settlement clearing,
--      2400 Director's current account, 5450 Bank charges. Added only if the
--      code is free; the migration stops if a code is taken by something else.
--      bank_accounts gets ledger_account_code (default 1010) and the opening
--      statement balance as at a date.
--   2. Statement lines. bank_statement_imports and bank_statement_lines hold
--      what the bank says: date, value date, narration, debit, credit,
--      balance, reference, payment ID. A line is stored once per account
--      (unique on bank_account_id + dedupe_key; the app builds the key from
--      the payment ID, or from a hash when there is none).
--   3. Links. bank_line_links ties a statement line to the ledger line(s) it
--      clears. Linking also stamps journal_lines.reconciled_at, so the old
--      tick list and this agree.
--   4. Rules and payers. bank_narration_rules (fee lines to 5450 and so on),
--      bank_payer_aliases (who pays on behalf of which customer).
--   5. Actions, one SECURITY DEFINER function each. All check
--      fn_is_finance(auth.uid()), refuse a closed period, and post through
--      fn_post_entry with source_type 'bank_line' and the statement line id,
--      so running one twice posts once:
--        fn_bank_confirm_match     statement line(s) = ledger line(s) already there
--        fn_bank_receive_invoice   creates invoice_payments rows (their own
--                                  triggers post Dr Bank / Cr Receivables)
--        fn_bank_create_expense    creates an approved expense (source 'import')
--        fn_bank_record_transfer   Dr/Cr another balance sheet account
--        fn_bank_mark_charge       Dr 5450 Bank charges / Cr Bank
--        fn_bank_split_line        one line into parts, each treated on its own
--        fn_bank_ignore_line       with a reason
--        fn_bank_pair_reversals    a debit and the equal credit that reverses it
--        fn_bank_apply_rules       runs the rule the app matched
--        fn_bank_undo_line         puts a line back in the queue
--   6. The statement. fn_bank_rec_statement works out opening, cleared in and
--      out, closing, ledger balance, outstanding items and the difference for
--      one account and month. fn_bank_complete_rec stores it in
--      bank_reconciliations and closes the books through the month end
--      (period_locks) once every bank account with lines in that month is done.
--
-- Nothing here changes or deletes an existing journal entry, invoice, payment
-- or expense. Safe to run more than once.
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 0. Check what this builds on ─────────────────────────────────────────────
DO $$
DECLARE missing text := '';
  t text; f text; r record;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_accounts', 'chart_of_accounts', 'journal_entries', 'journal_lines',
                           'period_locks', 'invoices', 'invoice_payments', 'expenses', 'audit_log'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN missing := missing || ' table ' || t || ';'; END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.fn_is_finance(uuid)', 'public.fn_can_read_finance(uuid)',
                           'public.fn_books_locked(date)', 'public.fn_acct(text)', 'public.is_admin(uuid)',
                           'public.fn_post_entry(date,text,text,uuid,jsonb)', 'public.fn_unpost(text,uuid)',
                           'public.fn_audit_row()'] LOOP
    IF to_regprocedure(f) IS NULL THEN missing := missing || ' function ' || f || ';'; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'journal_entries' AND column_name = 'is_reversed') THEN
    missing := missing || ' column journal_entries.is_reversed (20260816120000);';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'journal_lines' AND column_name = 'reconciled_at') THEN
    missing := missing || ' column journal_lines.reconciled_at (20260723120000);';
  END IF;
  IF missing <> '' THEN
    RAISE EXCEPTION 'Bank reconciliation cannot be installed. Missing:%', missing;
  END IF;

  -- The four account codes must be free, or already be these accounts.
  FOR r IN
    SELECT a.code, a.name, w.pat
      FROM public.chart_of_accounts a
      JOIN (VALUES ('1020', '%jaiz%'), ('1030', '%pos%'), ('2400', '%director%'), ('5450', '%bank%charge%')) w(code, pat)
        ON w.code = a.code
     WHERE a.name NOT ILIKE w.pat
  LOOP
    RAISE EXCEPTION 'Account code % is already used for "%". Pick another code in section 1 of this migration (and in fn_bank_mark_charge if it is 5450) before running it.',
      r.code, r.name;
  END LOOP;
END $$;

-- ── 1. Accounts ──────────────────────────────────────────────────────────────
-- Codes checked against every migration that inserts accounts: 1000, 1010,
-- 1100, 1150, 1200, 1210, 2000, 2100, 2200, 2300, 2310, 2320, 2340, 2350,
-- 3000, 3100, 4000, 4010, 4900, 5000, 5010, 5050, 5100, 5110, 5120, 5200,
-- 5300, 5400, 5900.
--   Also clear of 1310 and 5460, which 20261226100000 adds.
--   1020  next to 1010 Bank. In the 1000 to 1099 range that 20261226100000
--         treats as cash and bank accounts, so cash transfers can use it.
--   1030  money the POS provider holds until it settles. Same range.
--   2400  a liability: what the company owes the director. Transfers to the
--         director debit it; a debit balance means the director owes the
--         company. In the 2xxx block, clear of payroll (23xx).
--   5450  an operating expense beside 5400. fn_profit_and_loss counts it as
--         opex (anything outside 5000 to 5129).
INSERT INTO public.chart_of_accounts (code, name, type, normal_balance, sort_order) VALUES
  ('1020', 'Bank - Jaiz',                 'asset',     'debit',   21),
  ('1030', 'POS Settlement Clearing',     'asset',     'debit',   22),
  ('2400', 'Director''s Current Account', 'liability', 'credit',  76),
  ('5450', 'Bank Charges',                'expense',   'debit',  171)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE public.bank_accounts
  -- The ledger account this bank account is. NULL reads as 1010.
  ADD COLUMN IF NOT EXISTS ledger_account_code     text DEFAULT '1010',
  -- The statement balance at the start of statement_opening_date, in kobo.
  -- Entered once; every later month is carried from it.
  ADD COLUMN IF NOT EXISTS statement_opening_minor bigint,
  ADD COLUMN IF NOT EXISTS statement_opening_date  date;

COMMENT ON COLUMN public.bank_accounts.ledger_account_code IS
  'chart_of_accounts.code this bank account posts to. NULL means 1010.';
COMMENT ON COLUMN public.bank_accounts.statement_opening_minor IS
  'Bank statement balance (kobo) at the start of statement_opening_date. Set through fn_bank_set_opening.';

-- ── 2. Tables ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bank_statement_imports (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_account_id uuid        NOT NULL REFERENCES public.bank_accounts(id),
  file_name       text,
  line_count      integer     NOT NULL DEFAULT 0,
  duplicate_count integer     NOT NULL DEFAULT 0,
  closed_count    integer     NOT NULL DEFAULT 0,
  first_date      date,
  last_date       date,
  imported_by     uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  imported_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.bank_statement_lines (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_account_id      uuid        NOT NULL REFERENCES public.bank_accounts(id),
  import_id            uuid        REFERENCES public.bank_statement_imports(id) ON DELETE SET NULL,
  line_no              integer,
  txn_date             date        NOT NULL,
  value_date           date,
  narration            text        NOT NULL DEFAULT '',
  debit_minor          bigint      NOT NULL DEFAULT 0 CHECK (debit_minor  >= 0),
  credit_minor         bigint      NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  balance_minor        bigint,
  reference            text,
  payment_id           text,
  -- 'p:<payment id>:<signed kobo>:<n>' or 'h:<hash>'; 'split:<parent>:<n>' for a part.
  dedupe_key           text        NOT NULL,
  -- unmatched  in the queue
  -- matched    tied to ledger lines that were already there
  -- posted     an action here put it in the ledger
  -- ignored    left out on purpose, with a reason
  -- paired     a line and its reversal, which cancel
  -- split      replaced by its parts (rows with parent_line_id = this id)
  status               text        NOT NULL DEFAULT 'unmatched'
                       CHECK (status IN ('unmatched', 'matched', 'posted', 'ignored', 'paired', 'split')),
  treatment            text,
  counter_account_code text,
  parent_line_id       uuid        REFERENCES public.bank_statement_lines(id) ON DELETE CASCADE,
  paired_line_id       uuid        REFERENCES public.bank_statement_lines(id) ON DELETE SET NULL,
  rule_id              uuid,
  payee                text,
  note                 text,
  ignore_reason        text,
  handled_by           uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  handled_at           timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_statement_lines_one_side CHECK ((debit_minor > 0) <> (credit_minor > 0))
);

-- One line, once per account. This is what makes a second upload of the same
-- file add nothing, and what refuses a payment ID that is already stored.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_lines_dedupe
  ON public.bank_statement_lines (bank_account_id, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_bank_lines_account_date
  ON public.bank_statement_lines (bank_account_id, txn_date);
CREATE INDEX IF NOT EXISTS idx_bank_lines_account_status_date
  ON public.bank_statement_lines (bank_account_id, status, txn_date);
CREATE INDEX IF NOT EXISTS idx_bank_lines_parent
  ON public.bank_statement_lines (parent_line_id) WHERE parent_line_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bank_lines_payment_id
  ON public.bank_statement_lines (bank_account_id, payment_id) WHERE payment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.bank_line_links (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  line_id         uuid        NOT NULL REFERENCES public.bank_statement_lines(id) ON DELETE CASCADE,
  -- journal_line | invoice_payment | expense
  kind            text        NOT NULL,
  -- The invoice payment or expense, when the action created one.
  ref_id          uuid,
  -- The ledger line on the bank account that this statement line clears.
  journal_line_id uuid        REFERENCES public.journal_lines(id),
  -- Signed kobo on the bank account: money in is positive.
  amount_minor    bigint      NOT NULL,
  created_by      uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bank_links_line    ON public.bank_line_links (line_id);
CREATE INDEX IF NOT EXISTS idx_bank_links_journal ON public.bank_line_links (journal_line_id);

CREATE TABLE IF NOT EXISTS public.bank_narration_rules (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  pattern          text        NOT NULL CHECK (btrim(pattern) <> ''),
  match_type       text        NOT NULL DEFAULT 'contains' CHECK (match_type IN ('contains', 'starts_with', 'regex')),
  direction        text        NOT NULL DEFAULT 'debit'    CHECK (direction IN ('debit', 'credit', 'any')),
  -- charge        post to 5450 Bank charges
  -- post_account  post to account_code
  -- transfer      a transfer to or from account_code (a bank account's ledger
  --               account, or the director's current account)
  -- payee         only name who it is; the line stays in the queue
  action           text        NOT NULL DEFAULT 'charge'   CHECK (action IN ('charge', 'post_account', 'transfer', 'payee')),
  account_code     text,
  payee            text,
  -- The rule does not fire above this amount (kobo). NULL = no limit.
  max_amount_minor bigint,
  priority         integer     NOT NULL DEFAULT 100,
  is_active        boolean     NOT NULL DEFAULT true,
  created_by       uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_rules_action_target CHECK (
    (action IN ('post_account', 'transfer') AND COALESCE(btrim(account_code), '') <> '')
    OR (action = 'payee' AND COALESCE(btrim(payee), '') <> '')
    OR action = 'charge')
);

CREATE TABLE IF NOT EXISTS public.bank_payer_aliases (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The payer's name as the bank writes it in the narration.
  alias         text        NOT NULL CHECK (length(btrim(alias)) >= 3),
  -- The customer as written on their invoices (invoices.customer_name).
  customer_name text        NOT NULL CHECK (btrim(customer_name) <> ''),
  -- For the customers table that is still to come. No foreign key yet.
  customer_id   uuid,
  created_by    uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_payer_alias ON public.bank_payer_aliases (lower(btrim(alias)));

CREATE TABLE IF NOT EXISTS public.bank_reconciliations (
  id                          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_account_id             uuid        NOT NULL REFERENCES public.bank_accounts(id),
  period_month                date        NOT NULL,   -- first day of the month
  opening_minor               bigint      NOT NULL,
  cleared_in_minor            bigint      NOT NULL,
  cleared_out_minor           bigint      NOT NULL,
  closing_minor               bigint      NOT NULL,
  ledger_balance_minor        bigint      NOT NULL,
  ledger_outstanding_minor    bigint      NOT NULL,
  statement_outstanding_minor bigint      NOT NULL,
  difference_minor            bigint      NOT NULL,
  -- Everything fn_bank_rec_statement returned on the day it was completed.
  snapshot                    jsonb       NOT NULL,
  note                        text,
  period_locked               boolean     NOT NULL DEFAULT false,
  completed_by                uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  completed_at                timestamptz NOT NULL DEFAULT now(),
  reopened_by                 uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  reopened_at                 timestamptz,
  reopen_reason               text
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_rec_live
  ON public.bank_reconciliations (bank_account_id, period_month) WHERE reopened_at IS NULL;

-- ── 3. Row level security ────────────────────────────────────────────────────
-- Read: anyone who can read finance. Write: statement lines, links, imports
-- and reconciliations only through the functions below. Rules are edited by an
-- admin; payer names by Finance.
ALTER TABLE public.bank_statement_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_statement_lines   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_line_links        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_narration_rules   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_payer_aliases     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_reconciliations   ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_statement_imports', 'bank_statement_lines', 'bank_line_links',
                           'bank_narration_rules', 'bank_payer_aliases', 'bank_reconciliations'] LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated
         USING ((SELECT public.fn_can_read_finance((SELECT auth.uid()))))', t || '_read', t);
  END LOOP;
END $$;

GRANT INSERT, UPDATE, DELETE ON public.bank_narration_rules TO authenticated;
DROP POLICY IF EXISTS bank_narration_rules_admin_write ON public.bank_narration_rules;
CREATE POLICY bank_narration_rules_admin_write ON public.bank_narration_rules
  FOR ALL TO authenticated
  USING      ((SELECT public.is_admin((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));

GRANT INSERT, UPDATE, DELETE ON public.bank_payer_aliases TO authenticated;
DROP POLICY IF EXISTS bank_payer_aliases_finance_write ON public.bank_payer_aliases;
CREATE POLICY bank_payer_aliases_finance_write ON public.bank_payer_aliases
  FOR ALL TO authenticated
  USING      ((SELECT auth.uid()) IS NOT NULL AND (SELECT public.fn_is_finance((SELECT auth.uid()))))
  WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT public.fn_is_finance((SELECT auth.uid()))));

-- Who changed what. Imports are not logged row by row (the import row says who
-- and when); every later change to a line is.
DROP TRIGGER IF EXISTS trg_audit_bank_statement_lines ON public.bank_statement_lines;
CREATE TRIGGER trg_audit_bank_statement_lines
  AFTER UPDATE OR DELETE ON public.bank_statement_lines
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_row();
DROP TRIGGER IF EXISTS trg_audit_bank_narration_rules ON public.bank_narration_rules;
CREATE TRIGGER trg_audit_bank_narration_rules
  AFTER INSERT OR UPDATE OR DELETE ON public.bank_narration_rules
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_row();
DROP TRIGGER IF EXISTS trg_audit_bank_payer_aliases ON public.bank_payer_aliases;
CREATE TRIGGER trg_audit_bank_payer_aliases
  AFTER INSERT OR UPDATE OR DELETE ON public.bank_payer_aliases
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_row();
DROP TRIGGER IF EXISTS trg_audit_bank_reconciliations ON public.bank_reconciliations;
CREATE TRIGGER trg_audit_bank_reconciliations
  AFTER INSERT OR UPDATE OR DELETE ON public.bank_reconciliations
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_row();

-- ── 4. Seed rules: fee lines go to 5450 Bank charges ─────────────────────────
-- Each has an amount limit so a large payment whose narration happens to hold
-- the word is left for a person. Regex patterns are JavaScript syntax: the
-- app does the matching, the database checks the rule and posts.
INSERT INTO public.bank_narration_rules (pattern, match_type, direction, action, max_amount_minor, priority)
SELECT v.pattern, v.match_type, 'debit', 'charge', v.max_minor, v.priority
  FROM (VALUES
    ('NIP CHARGE',       'contains',   500000::bigint, 10),   -- up to ₦5,000
    ('TRANSFER CHARGE',  'contains',   500000,         10),
    ('STAMP DUTY',       'contains',   500000,         10),
    ('SMS ALERT',        'contains',  1000000,         10),
    ('\bVAT\b',          'regex',     1000000,         20),
    ('MAINTENANCE FEE',  'contains', 10000000,         20),   -- up to ₦100,000
    ('\bCOMMISSION\b',   'regex',     5000000,         30)    -- up to ₦50,000
  ) AS v(pattern, match_type, max_minor, priority)
 WHERE NOT EXISTS (
   SELECT 1 FROM public.bank_narration_rules r
    WHERE lower(r.pattern) = lower(v.pattern) AND r.match_type = v.match_type);

-- ── 5. Internal helpers (not callable from the browser) ──────────────────────
CREATE OR REPLACE FUNCTION public.fn_bank__ledger_code(p_bank_account_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v text;
BEGIN
  SELECT COALESCE(NULLIF(btrim(ledger_account_code), ''), '1010') INTO v
    FROM public.bank_accounts WHERE id = p_bank_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That bank account does not exist.';
  END IF;
  IF public.fn_acct(v) IS NULL THEN
    RAISE EXCEPTION 'Ledger account % (set on this bank account) is not in the chart of accounts.', v;
  END IF;
  RETURN v;
END;
$$;

/** Has this account's reconciliation for the month of p_date been completed? */
CREATE OR REPLACE FUNCTION public.fn_bank__rec_closed(p_bank_account_id uuid, p_date date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.bank_reconciliations r
     WHERE r.bank_account_id = p_bank_account_id
       AND r.reopened_at IS NULL
       AND r.period_month = date_trunc('month', p_date)::date);
$$;

CREATE OR REPLACE FUNCTION public.fn_bank__need_finance()
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_is_finance(auth.uid()) THEN
    RAISE EXCEPTION 'Only Finance can do this.' USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_bank__need_open_books(p_date date)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.fn_books_locked(p_date) THEN
    RAISE EXCEPTION 'The books are closed through %. A line dated % cannot be posted. Ask an admin to reopen the period.',
      to_char((SELECT max(locked_through) FROM public.period_locks), 'DD Mon YYYY'), to_char(p_date, 'DD Mon YYYY')
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

/** Lock a line for an action: Finance only, still in the queue, month not completed. */
CREATE OR REPLACE FUNCTION public.fn_bank__take_line(p_line_id uuid)
RETURNS public.bank_statement_lines
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.bank_statement_lines;
BEGIN
  PERFORM public.fn_bank__need_finance();
  SELECT * INTO l FROM public.bank_statement_lines WHERE id = p_line_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That statement line no longer exists.';
  END IF;
  IF l.status <> 'unmatched' THEN
    RAISE EXCEPTION 'This line has already been dealt with (%). Undo it first to change it.', l.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF public.fn_bank__rec_closed(l.bank_account_id, l.txn_date) THEN
    RAISE EXCEPTION 'The reconciliation for % is complete. Reopen it to change its lines.', to_char(l.txn_date, 'Mon YYYY')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN l;
END;
$$;

/**
 * Tie a statement line to the lines a source document's live entry has on one
 * account, and stamp them reconciled. Returns how many ledger lines it found.
 * p_link = false only stamps (used for the 1010 legs of a receipt that is then
 * moved to another bank's ledger account).
 */
CREATE OR REPLACE FUNCTION public.fn_bank__link_source(
  p_line_id uuid, p_source_type text, p_source_id uuid, p_code text,
  p_kind text, p_ref uuid, p_link boolean)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN
    SELECT jl.id, round((jl.debit - jl.credit) * 100)::bigint AS amt
      FROM public.journal_entries je
      JOIN public.journal_lines jl ON jl.entry_id = je.id
     WHERE je.source_type = p_source_type AND je.source_id = p_source_id
       AND je.reversal_of_id IS NULL AND je.is_reversed = false
       AND jl.account_id = public.fn_acct(p_code)
  LOOP
    UPDATE public.journal_lines SET reconciled_at = now(), reconciled_by = auth.uid() WHERE id = r.id;
    IF p_link THEN
      INSERT INTO public.bank_line_links (line_id, kind, ref_id, journal_line_id, amount_minor, created_by)
      VALUES (p_line_id, p_kind, p_ref, r.id, r.amt, auth.uid());
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;

/**
 * Post a statement line against one other account and mark it done.
 *   money in   Dr bank    / Cr counter
 *   money out  Dr counter / Cr bank
 * Posted as ('bank_line', line id): fn_post_entry leaves an identical live
 * entry alone, so a second call writes nothing.
 */
CREATE OR REPLACE FUNCTION public.fn_bank__post(
  p_line_id uuid, p_counter_code text, p_treatment text, p_memo text,
  p_note text DEFAULT NULL, p_rule_id uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l      public.bank_statement_lines;
  v_bank text;
  v_amt  numeric;
  v_name text;
  lines  jsonb;
BEGIN
  SELECT * INTO l FROM public.bank_statement_lines WHERE id = p_line_id;
  v_bank := public.fn_bank__ledger_code(l.bank_account_id);

  SELECT name INTO v_name FROM public.chart_of_accounts WHERE code = p_counter_code AND is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account % is not an active account in the chart of accounts.', COALESCE(p_counter_code, '(none)')
      USING ERRCODE = 'check_violation';
  END IF;
  IF p_counter_code = v_bank THEN
    RAISE EXCEPTION 'Both sides would be account %. If this is a transfer between two bank accounts, give each bank account its own ledger account first.', v_bank
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.fn_bank__need_open_books(l.txn_date);

  v_amt := (l.debit_minor + l.credit_minor) / 100.0;
  IF l.credit_minor > 0 THEN
    lines := jsonb_build_array(
      jsonb_build_object('code', v_bank,         'debit', v_amt, 'credit', 0, 'desc', left(l.narration, 200)),
      jsonb_build_object('code', p_counter_code, 'debit', 0, 'credit', v_amt, 'desc', v_name));
  ELSE
    lines := jsonb_build_array(
      jsonb_build_object('code', p_counter_code, 'debit', v_amt, 'credit', 0, 'desc', v_name),
      jsonb_build_object('code', v_bank,         'debit', 0, 'credit', v_amt, 'desc', left(l.narration, 200)));
  END IF;

  PERFORM public.fn_post_entry(l.txn_date, left(p_memo, 240), 'bank_line', l.id, lines);

  DELETE FROM public.bank_line_links WHERE line_id = l.id;
  IF public.fn_bank__link_source(l.id, 'bank_line', l.id, v_bank, 'journal_line', NULL, true) = 0 THEN
    RAISE EXCEPTION 'The posting did not reach the ledger. Nothing was changed.';
  END IF;

  UPDATE public.bank_statement_lines
     SET status = 'posted', treatment = p_treatment, counter_account_code = p_counter_code,
         note = NULLIF(btrim(COALESCE(p_note, '')), ''), rule_id = COALESCE(p_rule_id, rule_id),
         handled_by = auth.uid(), handled_at = now()
   WHERE id = l.id;
END;
$$;

-- ── 6. Reading ───────────────────────────────────────────────────────────────
/** Bank accounts with their ledger account and queue size, and the ledger accounts to choose from. */
CREATE OR REPLACE FUNCTION public.fn_bank_overview()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_can_read_finance(auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to bank reconciliation.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN jsonb_build_object(
    'bank_accounts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', b.id, 'bank_name', b.bank_name, 'account_number', b.account_number,
               'account_name', b.account_name, 'is_active', b.is_active,
               'ledger_account_code', COALESCE(NULLIF(btrim(b.ledger_account_code), ''), '1010'),
               'opening_minor', b.statement_opening_minor, 'opening_date', b.statement_opening_date,
               'line_count', s.n, 'unmatched_count', s.unmatched, 'first_date', s.first_date, 'last_date', s.last_date)
             ORDER BY b.sort_order, b.created_at)
        FROM public.bank_accounts b
        LEFT JOIN LATERAL (
          SELECT count(*) FILTER (WHERE l.parent_line_id IS NULL) AS n,
                 count(*) FILTER (WHERE l.status = 'unmatched')   AS unmatched,
                 min(l.txn_date) AS first_date, max(l.txn_date) AS last_date
            FROM public.bank_statement_lines l WHERE l.bank_account_id = b.id) s ON true), '[]'::jsonb),
    'ledger_accounts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('code', a.code, 'name', a.name, 'type', a.type) ORDER BY a.code)
        FROM public.chart_of_accounts a WHERE a.is_active), '[]'::jsonb),
    'can_write', public.fn_is_finance(auth.uid()),
    'is_admin', COALESCE(public.is_admin(auth.uid()), false));
END;
$$;

/** How many lines sit in each state, for the filter chips. */
CREATE OR REPLACE FUNCTION public.fn_bank_line_counts(p_bank_account_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public.fn_can_read_finance(auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to bank reconciliation.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT jsonb_build_object(
           'unmatched', count(*) FILTER (WHERE status = 'unmatched'),
           'done',      count(*) FILTER (WHERE status IN ('matched', 'posted')),
           'ignored',   count(*) FILTER (WHERE status = 'ignored'),
           'paired',    count(*) FILTER (WHERE status = 'paired'),
           'total',     count(*) FILTER (WHERE status <> 'split'),
           'unmatched_in_minor',  COALESCE(sum(credit_minor) FILTER (WHERE status = 'unmatched'), 0),
           'unmatched_out_minor', COALESCE(sum(debit_minor)  FILTER (WHERE status = 'unmatched'), 0))
    INTO v
    FROM public.bank_statement_lines
   WHERE bank_account_id = p_bank_account_id AND txn_date BETWEEN p_from AND p_to;
  RETURN v;
END;
$$;

/**
 * What a statement line could be matched to:
 *   ledger    live, unreconciled lines on this bank's ledger account. Recorded
 *             invoice payments, sale payments, takings, approved expenses and
 *             paid payroll all appear here, each with who it was from or to.
 *   invoices  issued invoices with a balance still owed.
 * Columns of the source tables are read through to_jsonb so a column that
 * production names differently gives a blank, not an error.
 */
CREATE OR REPLACE FUNCTION public.fn_bank_match_candidates(p_bank_account_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_acct uuid; v_ledger jsonb; v_invoices jsonb;
BEGIN
  IF NOT public.fn_can_read_finance(auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to bank reconciliation.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_acct := public.fn_acct(public.fn_bank__ledger_code(p_bank_account_id));

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.date, x.id), '[]'::jsonb) INTO v_ledger
    FROM (
      SELECT jl.id, je.entry_date AS date,
             round((jl.debit - jl.credit) * 100)::bigint AS amount_minor,
             CASE je.source_type
               WHEN 'invoice_payment' THEN 'invoice_payment'
               WHEN 'payment'         THEN 'sale_payment'
               WHEN 'sale'            THEN 'takings'
               WHEN 'expense'         THEN 'expense'
               WHEN 'payroll'         THEN 'payroll'
               ELSE 'other' END AS kind,
             je.source_type, je.entry_no,
             COALESCE(NULLIF(btrim(je.memo), ''), jl.description, 'Entry #' || je.entry_no) AS label,
             COALESCE(to_jsonb(i)  ->> 'customer_name', to_jsonb(s) ->> 'customer_name',
                      to_jsonb(s2) ->> 'customer_name', to_jsonb(e) ->> 'payee_name',
                      to_jsonb(pr) ->> 'staff_name') AS party
        FROM public.journal_lines jl
        JOIN public.journal_entries je ON je.id = jl.entry_id
        LEFT JOIN public.invoice_payments ip ON je.source_type = 'invoice_payment' AND ip.id = je.source_id
        LEFT JOIN public.invoices i          ON i.id = ip.invoice_id
        LEFT JOIN public.payments pm         ON je.source_type = 'payment' AND pm.id = je.source_id
        LEFT JOIN public.sales s             ON s.id = pm.sale_id
        LEFT JOIN public.sales s2            ON je.source_type = 'sale' AND s2.id = je.source_id
        LEFT JOIN public.expenses e          ON je.source_type = 'expense' AND e.id = je.source_id
        LEFT JOIN public.payroll_records pr  ON je.source_type = 'payroll' AND pr.id = je.source_id
       WHERE jl.account_id = v_acct
         AND je.entry_date BETWEEN p_from AND p_to
         AND je.reversal_of_id IS NULL AND je.is_reversed = false
         AND jl.reconciled_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.bank_line_links k WHERE k.journal_line_id = jl.id)
       ORDER BY je.entry_date, jl.id
       LIMIT 5000
    ) x;

  SELECT COALESCE(jsonb_agg(to_jsonb(y) ORDER BY y.issue_date, y.id), '[]'::jsonb) INTO v_invoices
    FROM (
      SELECT i.id,
             COALESCE(i.invoice_number, i.quotation_number)::text AS number,
             COALESCE(i.customer_name, '')::text AS customer,
             i.issue_date,
             round((COALESCE(i.total_amount, 0) - COALESCE(i.amount_paid, 0)
                    - COALESCE((to_jsonb(i) ->> 'amount_credited')::numeric, 0)) * 100)::bigint AS balance_minor
        FROM public.invoices i
       WHERE i.status = 'invoice'
         -- amount_credited (credit notes) arrives with 20261226100000; absent, it reads as nil
         AND COALESCE(i.total_amount, 0) - COALESCE(i.amount_paid, 0)
             - COALESCE((to_jsonb(i) ->> 'amount_credited')::numeric, 0) > 0.004
       ORDER BY i.issue_date, i.id
       LIMIT 5000
    ) y;

  RETURN jsonb_build_object('ledger', v_ledger, 'invoices', v_invoices);
END;
$$;

/**
 * The reconciliation statement for one account and month.
 *
 *   opening   the balance entered for the account, plus every statement line
 *             from that date up to the month
 *   closing   opening + cleared in − cleared out
 *   ledger outstanding     ledger lines dated in or before the month with no
 *                          statement line in or before it
 *   statement outstanding  statement lines dated in or before the month with
 *                          no ledger line in or before it (unmatched, ignored,
 *                          or cleared by something dated later)
 *   difference = (closing + ledger outstanding) − (ledger balance + statement outstanding)
 *
 * Ledger lines dated before the opening date are not listed one by one. The
 * gap between the two opening balances is returned as opening_difference.
 */
CREATE OR REPLACE FUNCTION public.fn_bank_rec_statement(p_bank_account_id uuid, p_month date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  b            public.bank_accounts;
  v_from       date := date_trunc('month', p_month)::date;
  v_to         date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_code       text;
  v_acct       uuid;
  v_has        boolean;
  v_floor      date;
  v_before     bigint;
  v_in         bigint;
  v_out        bigint;
  v_n          bigint;
  v_unmatched  bigint;
  v_opening    bigint;
  v_closing    bigint;
  v_ledger     bigint;
  v_ledger0    bigint;
  v_lo_total   bigint;
  v_lo_count   bigint;
  v_lo         jsonb;
  v_so_total   bigint;
  v_so_count   bigint;
  v_so         jsonb;
  v_done       jsonb;
BEGIN
  IF NOT public.fn_can_read_finance(auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to bank reconciliation.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO b FROM public.bank_accounts WHERE id = p_bank_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'That bank account does not exist.'; END IF;

  v_code  := public.fn_bank__ledger_code(p_bank_account_id);
  v_acct  := public.fn_acct(v_code);
  v_has   := b.statement_opening_date IS NOT NULL AND b.statement_opening_minor IS NOT NULL;
  v_floor := COALESCE(b.statement_opening_date, DATE '1900-01-01');

  -- What the bank says. Parts of a split line are left out: the line itself counts.
  SELECT COALESCE(sum(credit_minor - debit_minor) FILTER (WHERE txn_date < v_from), 0),
         COALESCE(sum(credit_minor) FILTER (WHERE txn_date >= v_from), 0),
         COALESCE(sum(debit_minor)  FILTER (WHERE txn_date >= v_from), 0),
         count(*) FILTER (WHERE txn_date >= v_from)
    INTO v_before, v_in, v_out, v_n
    FROM public.bank_statement_lines
   WHERE bank_account_id = p_bank_account_id AND parent_line_id IS NULL
     AND txn_date >= v_floor AND txn_date <= v_to;
  v_opening := COALESCE(b.statement_opening_minor, 0) + v_before;
  v_closing := v_opening + v_in - v_out;

  SELECT count(*) INTO v_unmatched
    FROM public.bank_statement_lines
   WHERE bank_account_id = p_bank_account_id AND status = 'unmatched'
     AND txn_date >= v_floor AND txn_date <= v_to;

  -- What the books say.
  SELECT COALESCE(round(sum(jl.debit - jl.credit) * 100), 0)::bigint,
         COALESCE(round(sum(jl.debit - jl.credit) FILTER (WHERE je.entry_date < v_floor) * 100), 0)::bigint
    INTO v_ledger, v_ledger0
    FROM public.journal_lines jl
    JOIN public.journal_entries je ON je.id = jl.entry_id
   WHERE jl.account_id = v_acct AND je.entry_date <= v_to;

  -- In the books, not on the statement.
  WITH o AS (
    SELECT jl.id, je.entry_date, je.entry_no, je.source_type,
           COALESCE(NULLIF(btrim(je.memo), ''), jl.description, '') AS label,
           round((jl.debit - jl.credit) * 100)::bigint AS amt
      FROM public.journal_lines jl
      JOIN public.journal_entries je ON je.id = jl.entry_id
     WHERE jl.account_id = v_acct
       AND je.entry_date BETWEEN v_floor AND v_to
       AND je.reversal_of_id IS NULL AND je.is_reversed = false
       AND NOT EXISTS (
             SELECT 1 FROM public.bank_line_links k
               JOIN public.bank_statement_lines s ON s.id = k.line_id
              WHERE k.journal_line_id = jl.id AND s.txn_date <= v_to)
       -- ticked by hand in Accounting, or the bank-side leg of a receipt that
       -- was moved to another bank's account: cleared, with no link
       AND NOT (jl.reconciled_at IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM public.bank_line_links k2 WHERE k2.journal_line_id = jl.id))
  )
  SELECT COALESCE(sum(amt), 0), count(*),
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'id', id, 'date', entry_date, 'entry_no', entry_no, 'source_type', source_type,
                     'label', label, 'amount_minor', amt) ORDER BY entry_date, id)
                     FROM (SELECT * FROM o ORDER BY entry_date, id LIMIT 500) t), '[]'::jsonb)
    INTO v_lo_total, v_lo_count, v_lo
    FROM o;

  -- On the statement, not in the books.
  WITH o AS (
    SELECT s.id, s.txn_date, s.narration, s.status, s.reference,
           (s.credit_minor - s.debit_minor) AS amt
      FROM public.bank_statement_lines s
     WHERE s.bank_account_id = p_bank_account_id
       AND s.status <> 'split'
       AND s.txn_date BETWEEN v_floor AND v_to
       AND NOT EXISTS (
             SELECT 1 FROM public.bank_line_links k
               JOIN public.journal_lines jl   ON jl.id = k.journal_line_id
               JOIN public.journal_entries je ON je.id = jl.entry_id
              WHERE k.line_id = s.id AND je.entry_date <= v_to AND je.is_reversed = false)
  )
  SELECT COALESCE(sum(amt), 0), count(*),
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'id', id, 'date', txn_date, 'narration', narration, 'status', status,
                     'reference', reference, 'amount_minor', amt) ORDER BY txn_date, id)
                     FROM (SELECT * FROM o ORDER BY txn_date, id LIMIT 500) t), '[]'::jsonb)
    INTO v_so_total, v_so_count, v_so
    FROM o;

  SELECT jsonb_build_object('id', r.id, 'completed_at', r.completed_at, 'note', r.note,
                            'period_locked', r.period_locked, 'difference_minor', r.difference_minor)
    INTO v_done
    FROM public.bank_reconciliations r
   WHERE r.bank_account_id = p_bank_account_id AND r.period_month = v_from AND r.reopened_at IS NULL;

  RETURN jsonb_build_object(
    'bank_account_id', p_bank_account_id,
    'bank_name', b.bank_name, 'account_number', b.account_number, 'account_name', b.account_name,
    'ledger_account_code', v_code,
    'month_start', v_from, 'month_end', v_to,
    'has_opening', v_has,
    'opening_date', b.statement_opening_date,
    'before_opening', v_has AND v_to < b.statement_opening_date,
    'opening_minor', v_opening,
    'cleared_in_minor', v_in,
    'cleared_out_minor', v_out,
    'closing_minor', v_closing,
    'line_count', v_n,
    'unmatched_count', v_unmatched,
    'ledger_balance_minor', v_ledger,
    'ledger_outstanding_minor', v_lo_total,
    'ledger_outstanding_count', v_lo_count,
    'ledger_outstanding', v_lo,
    'statement_outstanding_minor', v_so_total,
    'statement_outstanding_count', v_so_count,
    'statement_outstanding', v_so,
    'adjusted_statement_minor', v_closing + v_lo_total,
    'adjusted_ledger_minor', v_ledger + v_so_total,
    'difference_minor', (v_closing + v_lo_total) - (v_ledger + v_so_total),
    'opening_difference_minor', CASE WHEN v_has THEN b.statement_opening_minor - v_ledger0 END,
    'books_locked', public.fn_books_locked(v_to),
    'completed', v_done);
END;
$$;

-- ── 7. Setting up an account ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_bank_set_opening(p_bank_account_id uuid, p_date date, p_balance_minor bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.fn_bank__need_finance();
  IF p_date IS NULL OR p_balance_minor IS NULL THEN
    RAISE EXCEPTION 'Give the date and the balance on the statement at the start of that day.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.bank_reconciliations
              WHERE bank_account_id = p_bank_account_id AND reopened_at IS NULL) THEN
    RAISE EXCEPTION 'This account has completed reconciliations. Reopen them before changing the opening balance.'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.bank_accounts
     SET statement_opening_date = p_date, statement_opening_minor = p_balance_minor, updated_at = now()
   WHERE id = p_bank_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'That bank account does not exist.'; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_bank_set_ledger_account(p_bank_account_id uuid, p_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only an admin can change which ledger account a bank account uses.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.chart_of_accounts WHERE code = p_code AND type = 'asset' AND is_active) THEN
    RAISE EXCEPTION 'Account % is not an active asset account.', COALESCE(p_code, '(none)') USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.bank_statement_lines
              WHERE bank_account_id = p_bank_account_id AND status IN ('matched', 'posted')) THEN
    RAISE EXCEPTION 'Lines on this account are already matched or posted to its current ledger account. Undo them before changing it.'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.bank_accounts SET ledger_account_code = p_code, updated_at = now() WHERE id = p_bank_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'That bank account does not exist.'; END IF;
END;
$$;

-- ── 8. Import ────────────────────────────────────────────────────────────────
-- p_lines: [{line_no, date, value_date, narration, debit_minor, credit_minor,
--            balance_minor, reference, payment_id, dedupe_key}], at most 2,000
-- a call. Send the returned import_id with the next batch of the same file.
-- A line already stored (same dedupe_key) is skipped and counted, as is a line
-- dated in a month whose reconciliation is complete.
CREATE OR REPLACE FUNCTION public.fn_bank_import_lines(
  p_bank_account_id uuid, p_file_name text, p_lines jsonb, p_import_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_import uuid := p_import_id;
  v_total  integer;
  v_bad    integer;
  v_closed integer;
  v_new    integer;
  v_first  date;
  v_last   date;
BEGIN
  PERFORM public.fn_bank__need_finance();
  IF NOT EXISTS (SELECT 1 FROM public.bank_accounts WHERE id = p_bank_account_id) THEN
    RAISE EXCEPTION 'Choose the bank account this statement is for.';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION 'No lines were sent.';
  END IF;
  v_total := jsonb_array_length(p_lines);
  IF v_total > 2000 THEN
    RAISE EXCEPTION 'Send at most 2,000 lines at a time.';
  END IF;

  IF v_import IS NULL THEN
    INSERT INTO public.bank_statement_imports (bank_account_id, file_name, imported_by)
    VALUES (p_bank_account_id, left(p_file_name, 200), auth.uid())
    RETURNING id INTO v_import;
  ELSIF NOT EXISTS (SELECT 1 FROM public.bank_statement_imports
                     WHERE id = v_import AND bank_account_id = p_bank_account_id) THEN
    RAISE EXCEPTION 'That import belongs to another bank account.';
  END IF;

  SELECT count(*) FILTER (WHERE r.txn_date IS NULL OR COALESCE(r.dedupe_key, '') = ''
                                 OR (r.debit_minor > 0) = (r.credit_minor > 0)
                                 OR r.debit_minor < 0 OR r.credit_minor < 0),
         count(*) FILTER (WHERE r.txn_date IS NOT NULL AND public.fn_bank__rec_closed(p_bank_account_id, r.txn_date)),
         min(r.txn_date), max(r.txn_date)
    INTO v_bad, v_closed, v_first, v_last
    FROM (SELECT NULLIF(x ->> 'date', '')::date AS txn_date, x ->> 'dedupe_key' AS dedupe_key,
                 COALESCE((x ->> 'debit_minor')::bigint, 0)  AS debit_minor,
                 COALESCE((x ->> 'credit_minor')::bigint, 0) AS credit_minor
            FROM jsonb_array_elements(p_lines) x) r;

  IF v_bad > 0 THEN
    RAISE EXCEPTION '% line(s) have no date, no key, or not exactly one of debit and credit. Nothing was imported.', v_bad
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.bank_statement_lines
    (bank_account_id, import_id, line_no, txn_date, value_date, narration,
     debit_minor, credit_minor, balance_minor, reference, payment_id, dedupe_key)
  SELECT p_bank_account_id, v_import, (x ->> 'line_no')::integer, (x ->> 'date')::date,
         NULLIF(x ->> 'value_date', '')::date, COALESCE(x ->> 'narration', ''),
         COALESCE((x ->> 'debit_minor')::bigint, 0), COALESCE((x ->> 'credit_minor')::bigint, 0),
         (x ->> 'balance_minor')::bigint,
         NULLIF(btrim(x ->> 'reference'), ''), NULLIF(btrim(x ->> 'payment_id'), ''),
         x ->> 'dedupe_key'
    FROM jsonb_array_elements(p_lines) x
   WHERE NOT public.fn_bank__rec_closed(p_bank_account_id, (x ->> 'date')::date)
  ON CONFLICT (bank_account_id, dedupe_key) DO NOTHING;
  GET DIAGNOSTICS v_new = ROW_COUNT;

  UPDATE public.bank_statement_imports i
     SET line_count      = i.line_count + v_new,
         duplicate_count = i.duplicate_count + (v_total - v_closed - v_new),
         closed_count    = i.closed_count + v_closed,
         first_date = LEAST(i.first_date, v_first),
         last_date  = GREATEST(i.last_date, v_last)
   WHERE i.id = v_import;

  RETURN jsonb_build_object('import_id', v_import, 'imported', v_new,
                            'duplicates', v_total - v_closed - v_new, 'closed_period', v_closed);
END;
$$;

-- ── 9. Matching to what is already in the ledger ─────────────────────────────
-- One statement line to one or many ledger lines, or many statement lines to
-- one ledger line (a day's takings). The amounts must agree to the kobo.
-- Nothing is posted, so this works in a closed period too.
CREATE OR REPLACE FUNCTION public.fn_bank_confirm_match(p_line_ids uuid[], p_journal_line_ids uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_account uuid;
  v_acct    uuid;
  v_n_lines integer := COALESCE(cardinality(p_line_ids), 0);
  v_n_jl    integer := COALESCE(cardinality(p_journal_line_ids), 0);
  v_found   integer;
  v_stmt    bigint;
  v_led     bigint;
  l         public.bank_statement_lines;
  r         record;
  v_id      uuid;
BEGIN
  PERFORM public.fn_bank__need_finance();
  IF v_n_lines = 0 OR v_n_jl = 0 THEN
    RAISE EXCEPTION 'Choose at least one statement line and one ledger entry.';
  END IF;
  IF v_n_lines > 1 AND v_n_jl > 1 THEN
    RAISE EXCEPTION 'Match one statement line to several ledger entries, or several statement lines to one ledger entry, not several to several.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT count(DISTINCT x) FROM unnest(p_line_ids) x) <> v_n_lines
     OR (SELECT count(DISTINCT x) FROM unnest(p_journal_line_ids) x) <> v_n_jl THEN
    RAISE EXCEPTION 'The same line was sent twice.';
  END IF;

  v_stmt := 0;
  FOREACH v_id IN ARRAY p_line_ids LOOP
    l := public.fn_bank__take_line(v_id);
    IF v_account IS NULL THEN v_account := l.bank_account_id;
    ELSIF v_account <> l.bank_account_id THEN
      RAISE EXCEPTION 'The statement lines are from different bank accounts.';
    END IF;
    v_stmt := v_stmt + l.credit_minor - l.debit_minor;
  END LOOP;

  v_acct := public.fn_acct(public.fn_bank__ledger_code(v_account));

  SELECT count(*), COALESCE(sum(round((jl.debit - jl.credit) * 100)), 0)::bigint
    INTO v_found, v_led
    FROM public.journal_lines jl
    JOIN public.journal_entries je ON je.id = jl.entry_id
   WHERE jl.id = ANY (p_journal_line_ids)
     AND jl.account_id = v_acct
     AND je.reversal_of_id IS NULL AND je.is_reversed = false
     AND jl.reconciled_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.bank_line_links k WHERE k.journal_line_id = jl.id);
  IF v_found <> v_n_jl THEN
    RAISE EXCEPTION 'A ledger entry is no longer free to match: it was reversed, is already reconciled, or is not on this bank account.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_stmt <> v_led THEN
    RAISE EXCEPTION 'The amounts do not agree: statement %, ledger %.',
      to_char(v_stmt / 100.0, 'FM999,999,999,990.00'), to_char(v_led / 100.0, 'FM999,999,999,990.00')
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_n_lines = 1 THEN
    INSERT INTO public.bank_line_links (line_id, kind, journal_line_id, amount_minor, created_by)
    SELECT p_line_ids[1], 'journal_line', jl.id, round((jl.debit - jl.credit) * 100)::bigint, auth.uid()
      FROM public.journal_lines jl WHERE jl.id = ANY (p_journal_line_ids);
  ELSE
    INSERT INTO public.bank_line_links (line_id, kind, journal_line_id, amount_minor, created_by)
    SELECT s.id, 'journal_line', p_journal_line_ids[1], s.credit_minor - s.debit_minor, auth.uid()
      FROM public.bank_statement_lines s WHERE s.id = ANY (p_line_ids);
  END IF;

  UPDATE public.journal_lines SET reconciled_at = now(), reconciled_by = auth.uid()
   WHERE id = ANY (p_journal_line_ids);
  UPDATE public.bank_statement_lines
     SET status = 'matched', treatment = 'ledger_match', handled_by = auth.uid(), handled_at = now()
   WHERE id = ANY (p_line_ids);
END;
$$;

-- p_matches: [{"line_ids": [...], "journal_line_ids": [...]}]. Each is its own
-- unit: one that fails is reported and the rest go through.
CREATE OR REPLACE FUNCTION public.fn_bank_confirm_matches(p_matches jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE x jsonb; ok integer := 0; failed jsonb := '[]'::jsonb;
BEGIN
  PERFORM public.fn_bank__need_finance();
  FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(p_matches, '[]'::jsonb)) LOOP
    BEGIN
      PERFORM public.fn_bank_confirm_match(
        ARRAY(SELECT jsonb_array_elements_text(x -> 'line_ids'))::uuid[],
        ARRAY(SELECT jsonb_array_elements_text(x -> 'journal_line_ids'))::uuid[]);
      ok := ok + 1;
    EXCEPTION WHEN OTHERS THEN
      IF jsonb_array_length(failed) < 25 THEN
        failed := failed || jsonb_build_array(jsonb_build_object('line_ids', x -> 'line_ids', 'error', SQLERRM));
      END IF;
    END;
  END LOOP;
  RETURN jsonb_build_object('confirmed', ok, 'failed', failed,
                            'failed_count', jsonb_array_length(COALESCE(p_matches, '[]'::jsonb)) - ok);
END;
$$;

-- ── 10. Receive against invoices ─────────────────────────────────────────────
-- p_allocations: [{"invoice_id": "...", "amount_minor": 123400}], adding up to
-- the line. Each becomes an invoice_payments row, so the invoice's balance,
-- the payment guards and the normal posting (Dr 1010 / Cr 1100) all run as if
-- it had been keyed on the invoice. When the bank account uses another ledger
-- account, one more entry moves the money there (Dr that account / Cr 1010).
CREATE OR REPLACE FUNCTION public.fn_bank_receive_invoice(
  p_line_id uuid, p_allocations jsonb, p_note text DEFAULT NULL, p_alias text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l          public.bank_statement_lines;
  x          jsonb;
  v_bank     text;
  v_total    bigint := 0;
  v_amt      bigint;
  v_pay      uuid;
  v_ref      text;
  v_customer text;
  v_n        integer := 0;
BEGIN
  l := public.fn_bank__take_line(p_line_id);
  IF l.credit_minor <= 0 THEN
    RAISE EXCEPTION 'Only money in can be received against an invoice.' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.fn_bank__need_open_books(l.txn_date);
  IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0 THEN
    RAISE EXCEPTION 'Choose the invoice this money is for.';
  END IF;

  FOR x IN SELECT * FROM jsonb_array_elements(p_allocations) LOOP
    v_amt := (x ->> 'amount_minor')::bigint;
    IF v_amt IS NULL OR v_amt <= 0 THEN
      RAISE EXCEPTION 'Each invoice needs an amount above zero.' USING ERRCODE = 'check_violation';
    END IF;
    v_total := v_total + v_amt;
  END LOOP;
  IF v_total <> l.credit_minor THEN
    RAISE EXCEPTION 'The invoices add up to % but the line is %. Split the line first if only part of it is for invoices.',
      to_char(v_total / 100.0, 'FM999,999,999,990.00'), to_char(l.credit_minor / 100.0, 'FM999,999,999,990.00')
      USING ERRCODE = 'check_violation';
  END IF;

  v_bank := public.fn_bank__ledger_code(l.bank_account_id);
  v_ref  := COALESCE(NULLIF(btrim(l.payment_id), ''), NULLIF(btrim(l.reference), ''),
                     'BANK-' || to_char(l.txn_date, 'YYYYMMDD'));

  FOR x IN SELECT * FROM jsonb_array_elements(p_allocations) LOOP
    v_amt := (x ->> 'amount_minor')::bigint;
    INSERT INTO public.invoice_payments (invoice_id, amount, payment_date, payment_method, reference, notes, recorded_by)
    VALUES ((x ->> 'invoice_id')::uuid, v_amt / 100.0, l.txn_date, 'transfer', left(v_ref, 120),
            left('From the bank statement: ' || l.narration, 500), auth.uid())
    RETURNING id INTO v_pay;

    IF public.fn_bank__link_source(l.id, 'invoice_payment', v_pay, '1010', 'invoice_payment', v_pay, v_bank = '1010') = 0 THEN
      RAISE EXCEPTION 'The payment was saved but did not post to the bank account. Nothing was changed.';
    END IF;
    IF v_bank <> '1010' THEN
      INSERT INTO public.bank_line_links (line_id, kind, ref_id, journal_line_id, amount_minor, created_by)
      VALUES (l.id, 'invoice_payment', v_pay, NULL, v_amt, auth.uid());
    END IF;
    SELECT customer_name INTO v_customer FROM public.invoices WHERE id = (x ->> 'invoice_id')::uuid;
    v_n := v_n + 1;
  END LOOP;

  IF v_bank <> '1010' THEN
    PERFORM public.fn_post_entry(l.txn_date, left('Receipt banked in account ' || v_bank || ': ' || l.narration, 240),
      'bank_line', l.id, jsonb_build_array(
        jsonb_build_object('code', v_bank,  'debit', v_total / 100.0, 'credit', 0, 'desc', left(l.narration, 200)),
        jsonb_build_object('code', '1010',  'debit', 0, 'credit', v_total / 100.0, 'desc', 'Moved to account ' || v_bank)));
    IF public.fn_bank__link_source(l.id, 'bank_line', l.id, v_bank, 'journal_line', NULL, true) = 0 THEN
      RAISE EXCEPTION 'The posting did not reach the ledger. Nothing was changed.';
    END IF;
    PERFORM public.fn_bank__link_source(l.id, 'bank_line', l.id, '1010', 'journal_line', NULL, false);
  END IF;

  UPDATE public.bank_statement_lines
     SET status = 'posted', treatment = 'invoice_payment', counter_account_code = '1100',
         payee = COALESCE(payee, v_customer), note = NULLIF(btrim(COALESCE(p_note, '')), ''),
         handled_by = auth.uid(), handled_at = now()
   WHERE id = l.id;

  -- Remember who paid for whom, when asked to.
  IF length(btrim(COALESCE(p_alias, ''))) >= 3 AND COALESCE(btrim(v_customer), '') <> '' THEN
    INSERT INTO public.bank_payer_aliases (alias, customer_name, created_by)
    VALUES (btrim(p_alias), btrim(v_customer), auth.uid())
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN jsonb_build_object('payments', v_n, 'amount_minor', v_total);
END;
$$;

-- ── 11. Create an expense ────────────────────────────────────────────────────
-- An approved expense paid by transfer from this bank account, dated on the
-- statement line. source = 'import', so the capture-time rules (receipt
-- threshold, pasted list) do not apply; the category, payee and amount rules
-- do. The expense's own trigger posts Dr expense / Cr 1010.
CREATE OR REPLACE FUNCTION public.fn_bank_create_expense(
  p_line_id uuid, p_category text, p_description text, p_payee text, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l      public.bank_statement_lines;
  v_bank text;
  v_desc text;
  v_exp  uuid;
BEGIN
  l := public.fn_bank__take_line(p_line_id);
  IF l.debit_minor <= 0 THEN
    RAISE EXCEPTION 'Only money out can be recorded as an expense.' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.fn_bank__need_open_books(l.txn_date);
  IF COALESCE(btrim(p_category), '') = '' THEN
    RAISE EXCEPTION 'Choose an expense category.' USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(btrim(p_payee), '') = '' THEN
    RAISE EXCEPTION 'Say who was paid.' USING ERRCODE = 'check_violation';
  END IF;

  v_bank := public.fn_bank__ledger_code(l.bank_account_id);
  -- Digits are dropped from a description taken from the narration: the
  -- expense checks refuse a description that holds a number far above the
  -- amount, and narrations are full of reference numbers.
  v_desc := COALESCE(NULLIF(btrim(p_description), ''),
                     NULLIF(btrim(regexp_replace(regexp_replace(l.narration, '\d', '', 'g'), '\s+', ' ', 'g')), ''),
                     'Bank payment');

  INSERT INTO public.expenses (
    amount_minor, description, category, date, payment_method, bank_account_id,
    payee_name, reference, no_receipt_reason,
    source, status, created_by, submitted_by, approved_by, approved_at
  ) VALUES (
    l.debit_minor, v_desc, btrim(p_category), l.txn_date, 'Transfer', l.bank_account_id,
    btrim(p_payee), NULLIF(left(COALESCE(NULLIF(btrim(l.payment_id), ''), btrim(l.reference)), 120), ''),
    'Supported by the bank statement line of ' || to_char(l.txn_date, 'DD Mon YYYY'),
    'import', 'approved', auth.uid(), auth.uid(), auth.uid(), now()
  ) RETURNING id INTO v_exp;

  IF public.fn_bank__link_source(l.id, 'expense', v_exp, '1010', 'expense', v_exp, v_bank = '1010') = 0 THEN
    RAISE EXCEPTION 'The expense did not post to the bank account (it may be waiting for approval). Nothing was changed.';
  END IF;

  IF v_bank <> '1010' THEN
    INSERT INTO public.bank_line_links (line_id, kind, ref_id, journal_line_id, amount_minor, created_by)
    VALUES (l.id, 'expense', v_exp, NULL, -l.debit_minor, auth.uid());
    PERFORM public.fn_post_entry(l.txn_date, left('Expense paid from account ' || v_bank || ': ' || v_desc, 240),
      'bank_line', l.id, jsonb_build_array(
        jsonb_build_object('code', '1010', 'debit', l.debit_minor / 100.0, 'credit', 0, 'desc', 'Paid from account ' || v_bank),
        jsonb_build_object('code', v_bank, 'debit', 0, 'credit', l.debit_minor / 100.0, 'desc', left(l.narration, 200))));
    IF public.fn_bank__link_source(l.id, 'bank_line', l.id, v_bank, 'journal_line', NULL, true) = 0 THEN
      RAISE EXCEPTION 'The posting did not reach the ledger. Nothing was changed.';
    END IF;
    PERFORM public.fn_bank__link_source(l.id, 'bank_line', l.id, '1010', 'journal_line', NULL, false);
  END IF;

  UPDATE public.bank_statement_lines
     SET status = 'posted', treatment = 'expense', payee = btrim(p_payee),
         note = NULLIF(btrim(COALESCE(p_note, '')), ''), handled_by = auth.uid(), handled_at = now()
   WHERE id = l.id;
  RETURN v_exp;
END;
$$;

-- ── 12. Transfer, charge, split, ignore, reversals ───────────────────────────
-- A transfer is to or from another balance sheet account: another bank
-- account's ledger account, cash, POS clearing or the director's current
-- account. It is never income or an expense.
CREATE OR REPLACE FUNCTION public.fn_bank_record_transfer(p_line_id uuid, p_account_code text, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.bank_statement_lines; v_name text;
BEGIN
  l := public.fn_bank__take_line(p_line_id);
  SELECT name INTO v_name FROM public.chart_of_accounts
   WHERE code = p_account_code AND is_active AND type IN ('asset', 'liability', 'equity')
     -- Receivables and payables move only through invoices, payments and bills.
     AND code NOT IN ('1100', '2000');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A transfer goes to a bank, cash or current account. % is not one.', COALESCE(p_account_code, '(none)')
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.fn_bank__post(l.id, p_account_code, 'transfer',
    CASE WHEN l.credit_minor > 0 THEN 'Transfer from ' ELSE 'Transfer to ' END || v_name || ': ' || l.narration, p_note);
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_bank_mark_charge(p_line_id uuid, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.bank_statement_lines;
BEGIN
  l := public.fn_bank__take_line(p_line_id);
  PERFORM public.fn_bank__post(l.id, '5450', 'charge',
    CASE WHEN l.credit_minor > 0 THEN 'Bank charge refunded: ' ELSE 'Bank charge: ' END || l.narration, p_note);
END;
$$;

-- p_parts: [{"amount_minor": 500000, "note": "invoice"}, ...] adding up to the
-- line. Each part becomes its own line in the queue. The original stays for
-- the statement totals and is marked split.
CREATE OR REPLACE FUNCTION public.fn_bank_split_line(p_line_id uuid, p_parts jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l       public.bank_statement_lines;
  x       jsonb;
  v_total bigint := 0;
  v_amt   bigint;
  v_full  bigint;
  n       integer := 0;
BEGIN
  l := public.fn_bank__take_line(p_line_id);
  IF l.parent_line_id IS NOT NULL THEN
    RAISE EXCEPTION 'This is already part of a split line. Undo the split and split again.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_parts IS NULL OR jsonb_typeof(p_parts) <> 'array' OR jsonb_array_length(p_parts) < 2 THEN
    RAISE EXCEPTION 'A split needs at least two parts.' USING ERRCODE = 'check_violation';
  END IF;
  v_full := l.debit_minor + l.credit_minor;
  FOR x IN SELECT * FROM jsonb_array_elements(p_parts) LOOP
    v_amt := (x ->> 'amount_minor')::bigint;
    IF v_amt IS NULL OR v_amt <= 0 THEN
      RAISE EXCEPTION 'Each part needs an amount above zero.' USING ERRCODE = 'check_violation';
    END IF;
    v_total := v_total + v_amt;
  END LOOP;
  IF v_total <> v_full THEN
    RAISE EXCEPTION 'The parts add up to % but the line is %.',
      to_char(v_total / 100.0, 'FM999,999,999,990.00'), to_char(v_full / 100.0, 'FM999,999,999,990.00')
      USING ERRCODE = 'check_violation';
  END IF;

  FOR x IN SELECT * FROM jsonb_array_elements(p_parts) LOOP
    n := n + 1;
    v_amt := (x ->> 'amount_minor')::bigint;
    INSERT INTO public.bank_statement_lines
      (bank_account_id, import_id, line_no, txn_date, value_date, narration, debit_minor, credit_minor,
       reference, payment_id, dedupe_key, parent_line_id, payee, note)
    VALUES
      (l.bank_account_id, l.import_id, l.line_no, l.txn_date, l.value_date, l.narration,
       CASE WHEN l.debit_minor  > 0 THEN v_amt ELSE 0 END,
       CASE WHEN l.credit_minor > 0 THEN v_amt ELSE 0 END,
       l.reference, l.payment_id, 'split:' || l.id || ':' || n, l.id, l.payee,
       NULLIF(btrim(COALESCE(x ->> 'note', '')), ''));
  END LOOP;

  UPDATE public.bank_statement_lines
     SET status = 'split', treatment = 'split', handled_by = auth.uid(), handled_at = now()
   WHERE id = l.id;
  RETURN n;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_bank_ignore_line(p_line_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.bank_statement_lines;
BEGIN
  l := public.fn_bank__take_line(p_line_id);
  IF length(btrim(COALESCE(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Say why this line is being left out (at least 5 characters).' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.bank_statement_lines
     SET status = 'ignored', treatment = 'ignore', ignore_reason = btrim(p_reason),
         handled_by = auth.uid(), handled_at = now()
   WHERE id = l.id;
END;
$$;

-- p_pairs: [{"a": "<line>", "b": "<line>"}]. A pair is a debit and an equal
-- credit on the same account, at most 7 days apart. Returns how many paired.
CREATE OR REPLACE FUNCTION public.fn_bank_pair_reversals(p_pairs jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE x jsonb; a public.bank_statement_lines; b public.bank_statement_lines; n integer := 0;
BEGIN
  PERFORM public.fn_bank__need_finance();
  FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(p_pairs, '[]'::jsonb)) LOOP
    BEGIN
      a := public.fn_bank__take_line((x ->> 'a')::uuid);
      b := public.fn_bank__take_line((x ->> 'b')::uuid);
      IF a.id = b.id OR a.bank_account_id <> b.bank_account_id
         OR a.debit_minor <> b.credit_minor OR a.credit_minor <> b.debit_minor
         OR abs(a.txn_date - b.txn_date) > 7 THEN
        CONTINUE;
      END IF;
      UPDATE public.bank_statement_lines
         SET status = 'paired', treatment = 'reversal',
             paired_line_id = CASE WHEN id = a.id THEN b.id ELSE a.id END,
             handled_by = auth.uid(), handled_at = now()
       WHERE id IN (a.id, b.id);
      n := n + 1;
    EXCEPTION WHEN OTHERS THEN
      NULL;   -- one of the two was dealt with in the meantime
    END;
  END LOOP;
  RETURN n;
END;
$$;

-- ── 13. Narration rules ──────────────────────────────────────────────────────
-- The app decides which rule fires on which line (src/lib/bankMatching.ts,
-- unit tested) and sends [{"line_id": "...", "rule_id": "..."}]. The database
-- takes the action from the rule, never from the request, and rechecks the
-- direction and the amount limit. Each line is its own unit.
CREATE OR REPLACE FUNCTION public.fn_bank_apply_rules(p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  x       jsonb;
  l       public.bank_statement_lines;
  r       public.bank_narration_rules;
  ok      integer := 0;
  errors  jsonb := '[]'::jsonb;
  v_total integer := 0;
BEGIN
  PERFORM public.fn_bank__need_finance();
  FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) LOOP
    v_total := v_total + 1;
    BEGIN
      SELECT * INTO r FROM public.bank_narration_rules WHERE id = (x ->> 'rule_id')::uuid AND is_active;
      IF NOT FOUND THEN RAISE EXCEPTION 'The rule is gone or switched off.'; END IF;
      l := public.fn_bank__take_line((x ->> 'line_id')::uuid);
      IF (r.direction = 'debit' AND l.debit_minor = 0) OR (r.direction = 'credit' AND l.credit_minor = 0) THEN
        RAISE EXCEPTION 'The rule is for the other direction.';
      END IF;
      IF r.max_amount_minor IS NOT NULL AND l.debit_minor + l.credit_minor > r.max_amount_minor THEN
        RAISE EXCEPTION 'The line is above the rule''s amount limit.';
      END IF;

      IF r.action = 'payee' THEN
        UPDATE public.bank_statement_lines SET payee = r.payee, rule_id = r.id WHERE id = l.id;
      ELSIF r.action = 'charge' THEN
        PERFORM public.fn_bank__post(l.id, '5450', 'charge', 'Bank charge: ' || l.narration, NULL, r.id);
      ELSIF r.action = 'transfer' THEN
        PERFORM public.fn_bank__post(l.id, r.account_code, 'transfer', 'Transfer: ' || l.narration, NULL, r.id);
      ELSE
        PERFORM public.fn_bank__post(l.id, r.account_code, 'account', l.narration, NULL, r.id);
      END IF;
      ok := ok + 1;
    EXCEPTION WHEN OTHERS THEN
      IF jsonb_array_length(errors) < 25 THEN
        errors := errors || jsonb_build_array(jsonb_build_object('line_id', x ->> 'line_id', 'error', SQLERRM));
      END IF;
    END;
  END LOOP;
  RETURN jsonb_build_object('applied', ok, 'failed_count', v_total - ok, 'failed', errors);
END;
$$;

-- ── 14. Undo ─────────────────────────────────────────────────────────────────
-- Puts a line back in the queue.
--   matched   the links go and the ledger lines are unticked
--   posted    the 'bank_line' entry is reversed (append-only). An invoice
--             payment or expense that was created stays: cancel it on its own
--             page. Until then it shows as a ledger entry to match.
--   ignored, paired, split   simply reset (a split only while no part is done)
CREATE OR REPLACE FUNCTION public.fn_bank_undo_line(p_line_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l      public.bank_statement_lines;
  v_jl   uuid[];
  v_live uuid;
BEGIN
  PERFORM public.fn_bank__need_finance();
  SELECT * INTO l FROM public.bank_statement_lines WHERE id = p_line_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That statement line no longer exists.'; END IF;
  IF l.status = 'unmatched' THEN RETURN; END IF;
  IF public.fn_bank__rec_closed(l.bank_account_id, l.txn_date) THEN
    RAISE EXCEPTION 'The reconciliation for % is complete. Reopen it to change its lines.', to_char(l.txn_date, 'Mon YYYY')
      USING ERRCODE = 'check_violation';
  END IF;

  IF l.status = 'split' THEN
    IF EXISTS (SELECT 1 FROM public.bank_statement_lines WHERE parent_line_id = l.id AND status <> 'unmatched') THEN
      RAISE EXCEPTION 'Undo the parts of this split first.' USING ERRCODE = 'check_violation';
    END IF;
    DELETE FROM public.bank_statement_lines WHERE parent_line_id = l.id;

  ELSIF l.status = 'paired' THEN
    UPDATE public.bank_statement_lines
       SET status = 'unmatched', treatment = NULL, paired_line_id = NULL, handled_by = NULL, handled_at = NULL
     WHERE id = l.paired_line_id AND status = 'paired';

  ELSIF l.status IN ('matched', 'posted') THEN
    -- The ledger lines on 1010 that a receipt or expense moved elsewhere were
    -- ticked without a link: untick them through the document they belong to.
    UPDATE public.journal_lines jl
       SET reconciled_at = NULL, reconciled_by = NULL
      FROM public.bank_line_links k, public.journal_entries je
     WHERE k.line_id = l.id AND k.journal_line_id IS NULL AND k.ref_id IS NOT NULL
       AND je.source_type = k.kind AND je.source_id = k.ref_id
       AND jl.entry_id = je.id AND jl.account_id = public.fn_acct('1010');

    SELECT array_agg(journal_line_id) INTO v_jl
      FROM public.bank_line_links WHERE line_id = l.id AND journal_line_id IS NOT NULL;
    DELETE FROM public.bank_line_links WHERE line_id = l.id;
    UPDATE public.journal_lines jl
       SET reconciled_at = NULL, reconciled_by = NULL
     WHERE jl.id = ANY (COALESCE(v_jl, ARRAY[]::uuid[]))
       AND NOT EXISTS (SELECT 1 FROM public.bank_line_links k WHERE k.journal_line_id = jl.id);

    SELECT id INTO v_live FROM public.journal_entries
     WHERE source_type = 'bank_line' AND source_id = l.id AND reversal_of_id IS NULL AND is_reversed = false
     LIMIT 1;
    IF v_live IS NOT NULL THEN
      PERFORM public.fn_bank__need_open_books(l.txn_date);
      PERFORM public.fn_unpost('bank_line', l.id);
    END IF;
  END IF;

  UPDATE public.bank_statement_lines
     SET status = 'unmatched', treatment = NULL, counter_account_code = NULL, paired_line_id = NULL,
         ignore_reason = NULL, handled_by = NULL, handled_at = NULL
   WHERE id = l.id;
END;
$$;

-- ── 15. Complete and reopen a reconciliation ─────────────────────────────────
-- Completing needs: the month has ended, an opening balance, nothing left in
-- the queue up to the month end, and no difference. An admin may complete
-- with a difference by writing why. The figures and both outstanding lists are
-- stored as they stood. The books are then closed through the month end, once
-- every bank account that has statement lines in that month is complete, so
-- one account cannot lock another out of its own month.
CREATE OR REPLACE FUNCTION public.fn_bank_complete_rec(p_bank_account_id uuid, p_month date, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s        jsonb;
  v_from   date := date_trunc('month', p_month)::date;
  v_to     date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_diff   bigint;
  v_id     uuid;
  v_lock   boolean := false;
  v_wait   text;
BEGIN
  PERFORM public.fn_bank__need_finance();
  IF v_to >= (now() AT TIME ZONE 'Africa/Lagos')::date THEN
    RAISE EXCEPTION '% has not ended yet.', to_char(v_from, 'FMMonth YYYY') USING ERRCODE = 'check_violation';
  END IF;
  IF public.fn_bank__rec_closed(p_bank_account_id, v_from) THEN
    RAISE EXCEPTION 'The reconciliation for % is already complete.', to_char(v_from, 'FMMonth YYYY')
      USING ERRCODE = 'check_violation';
  END IF;

  s := public.fn_bank_rec_statement(p_bank_account_id, v_from);
  IF NOT (s ->> 'has_opening')::boolean OR (s ->> 'before_opening')::boolean THEN
    RAISE EXCEPTION 'Enter the opening statement balance for this account first.' USING ERRCODE = 'check_violation';
  END IF;
  IF (s ->> 'unmatched_count')::bigint > 0 THEN
    RAISE EXCEPTION '% statement line(s) up to % are still in the queue. Match, post or ignore each one first.',
      s ->> 'unmatched_count', to_char(v_to, 'DD Mon YYYY') USING ERRCODE = 'check_violation';
  END IF;
  v_diff := (s ->> 'difference_minor')::bigint;
  IF v_diff <> 0 THEN
    IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
      RAISE EXCEPTION 'There is a difference of %. Only an admin can complete a reconciliation that does not agree.',
        to_char(v_diff / 100.0, 'FM999,999,999,990.00') USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF length(btrim(COALESCE(p_note, ''))) < 10 THEN
      RAISE EXCEPTION 'There is a difference of %. Write why it is being accepted (at least 10 characters).',
        to_char(v_diff / 100.0, 'FM999,999,999,990.00') USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  INSERT INTO public.bank_reconciliations (
    bank_account_id, period_month, opening_minor, cleared_in_minor, cleared_out_minor, closing_minor,
    ledger_balance_minor, ledger_outstanding_minor, statement_outstanding_minor, difference_minor,
    snapshot, note, completed_by)
  VALUES (
    p_bank_account_id, v_from,
    (s ->> 'opening_minor')::bigint, (s ->> 'cleared_in_minor')::bigint, (s ->> 'cleared_out_minor')::bigint,
    (s ->> 'closing_minor')::bigint, (s ->> 'ledger_balance_minor')::bigint,
    (s ->> 'ledger_outstanding_minor')::bigint, (s ->> 'statement_outstanding_minor')::bigint, v_diff,
    s, NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid())
  RETURNING id INTO v_id;

  -- Any other bank account with lines in this month that is not complete yet?
  SELECT string_agg(DISTINCT b.bank_name, ', ') INTO v_wait
    FROM public.bank_accounts b
   WHERE b.id <> p_bank_account_id
     AND EXISTS (SELECT 1 FROM public.bank_statement_lines l
                  WHERE l.bank_account_id = b.id AND l.txn_date BETWEEN v_from AND v_to)
     AND NOT public.fn_bank__rec_closed(b.id, v_from);

  IF v_wait IS NULL THEN
    IF NOT public.fn_books_locked(v_to) THEN
      INSERT INTO public.period_locks (locked_through, note, locked_by)
      VALUES (v_to, 'Bank reconciliation completed for ' || to_char(v_from, 'FMMonth YYYY'), auth.uid());
    END IF;
    v_lock := true;
    UPDATE public.bank_reconciliations SET period_locked = true
     WHERE period_month = v_from AND reopened_at IS NULL;
  END IF;

  RETURN jsonb_build_object('id', v_id, 'period_locked', v_lock, 'waiting_for', v_wait, 'difference_minor', v_diff);
END;
$$;

-- Admin only. The reconciliation is kept, marked reopened. The period lock is
-- NOT lifted here: that is a separate decision, made in Accounting.
CREATE OR REPLACE FUNCTION public.fn_bank_reopen_rec(p_rec_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only an admin can reopen a reconciliation.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Write why it is being reopened (at least 10 characters).' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.bank_reconciliations
     SET reopened_at = now(), reopened_by = auth.uid(), reopen_reason = btrim(p_reason)
   WHERE id = p_rec_id AND reopened_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'That reconciliation is not open to reopen.'; END IF;
END;
$$;

-- ── 16. Who may call what ────────────────────────────────────────────────────
-- The read policies above run as the logged-in user, so that user must be able
-- to run the three checks they call.
GRANT EXECUTE ON FUNCTION public.fn_can_read_finance(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_is_finance(uuid)       TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin(uuid)            TO authenticated;

-- Everything is taken from PUBLIC, anon and authenticated first (20260922100000
-- grants new functions to authenticated wholesale), then only the functions
-- the browser calls are given back. The fn_bank__ helpers stay internal.
DO $$
DECLARE f record;
  callable text[] := ARRAY[
    'fn_bank_overview', 'fn_bank_line_counts', 'fn_bank_match_candidates', 'fn_bank_rec_statement',
    'fn_bank_set_opening', 'fn_bank_set_ledger_account', 'fn_bank_import_lines',
    'fn_bank_confirm_match', 'fn_bank_confirm_matches', 'fn_bank_receive_invoice',
    'fn_bank_create_expense', 'fn_bank_record_transfer', 'fn_bank_mark_charge', 'fn_bank_split_line',
    'fn_bank_ignore_line', 'fn_bank_pair_reversals', 'fn_bank_apply_rules', 'fn_bank_undo_line',
    'fn_bank_complete_rec', 'fn_bank_reopen_rec'];
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure::text AS sig, p.proname
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname LIKE 'fn\_bank\_%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.proname = ANY (callable) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ── Verify ───────────────────────────────────────────────────────────────────
-- The four accounts.
--
--   SELECT code, name, type, normal_balance FROM public.chart_of_accounts
--    WHERE code IN ('1020', '1030', '2400', '5450') ORDER BY code;
--
-- Each bank account and the ledger account it uses. Give Jaiz 1020 once the
-- account exists under Admin > Bank accounts:
--   SELECT public.fn_bank_set_ledger_account('<bank account id>', '1020');
--
--   SELECT bank_name, account_number, ledger_account_code,
--          statement_opening_date, statement_opening_minor
--     FROM public.bank_accounts ORDER BY sort_order;
--
-- Row level security is on, and only SELECT policies exist for the four
-- tables that are written through functions.
--
--   SELECT tablename, policyname, cmd FROM pg_policies
--    WHERE schemaname = 'public' AND tablename LIKE 'bank\_%' ORDER BY 1, 2;
--
-- What a logged-in user can call. Expect the 20 names in section 16 and no
-- fn_bank__ helper.
--
--   SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'public' AND p.proname LIKE 'fn\_bank\_%'
--      AND has_function_privilege('authenticated', p.oid, 'EXECUTE') ORDER BY 1;
--
--   SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'public' AND p.proname LIKE 'fn\_bank\_%'
--      AND has_function_privilege('anon', p.oid, 'EXECUTE');          -- expect none
--
-- The seed rules.
--
--   SELECT pattern, match_type, direction, action, max_amount_minor / 100 AS max_naira
--     FROM public.bank_narration_rules ORDER BY priority, pattern;
--
-- After an import: lines per account and state.
--
--   SELECT b.bank_name, l.status, count(*), sum(l.credit_minor) / 100.0 AS money_in,
--          sum(l.debit_minor) / 100.0 AS money_out
--     FROM public.bank_statement_lines l JOIN public.bank_accounts b ON b.id = l.bank_account_id
--    GROUP BY 1, 2 ORDER BY 1, 2;
--
-- Every posting made from a statement line has exactly one live entry.
-- Expect no rows.
--
--   SELECT source_id, count(*) FROM public.journal_entries
--    WHERE source_type = 'bank_line' AND reversal_of_id IS NULL AND is_reversed = false
--    GROUP BY 1 HAVING count(*) > 1;
--
-- A posted line whose entry has since been reversed elsewhere. Expect no rows.
--
--   SELECT l.id, l.txn_date, l.narration
--     FROM public.bank_statement_lines l
--    WHERE l.status = 'posted' AND l.treatment IN ('charge', 'transfer', 'account')
--      AND NOT EXISTS (SELECT 1 FROM public.journal_entries je
--                       WHERE je.source_type = 'bank_line' AND je.source_id = l.id
--                         AND je.reversal_of_id IS NULL AND je.is_reversed = false);
