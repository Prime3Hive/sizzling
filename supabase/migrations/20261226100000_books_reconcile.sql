-- ═════════════════════════════════════════════════════════════════════════════
-- BOOKS (2026-12-26): make the same figure read the same on every screen
--
-- Fix document of 25 Dec 2026, section "P0: Make the books reconcile".
-- Needs 20261225110000_lock_internal_functions_and_open_policies.sql first.
--
--   B3  Revenue split. Sales always credited 4000, whatever their type, so
--       Accounting (which reads the account) and the P&L (which read the
--       sale's type) split the same total differently. Event sales now credit
--       4010 Event Revenue, and the P&L reads the account. One classification,
--       stored on the journal line, read by both.
--
--   B1  Receivables. 1100 becomes a control account: only documents that
--       create or settle a customer balance may post to it. NJC supplies post
--       to the ledger like any invoice (they posted nothing before), and
--       fn_receivables_check() gives the one receivables figure with the
--       ledger beside it.
--
--   B5  Accounts Payable. Settling a payable debited 2000 even when nothing
--       had ever credited it, which is how the balance went negative. The
--       part of a payment that is not backed by a recorded bill now goes to
--       1310 Supplier Prepayments.
--
--   B6  Cash. Cash deposits (Cash to Bank) and a daily cash count, with the
--       counted difference posted to 5460 Cash Over/Short on approval.
--
--   B7  Issued invoices are locked, lines included. Corrections go through a
--       credit note. fn_record_history() returns who changed what, when, with
--       the old and new value.
--
--   B8  An expense cannot be approved without a receipt or a typed reason.
--
-- What this migration does NOT do by itself (each is a decision, see the
-- "Run by hand" block at the end):
--   • It does not backfill NJC supplies into the ledger.
--   • It does not switch inventory to perpetual posting (B4).
--   • It does not touch a closed period. Documents dated in one are skipped
--     and counted in a NOTICE.
--
-- Safe to run more than once.
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 0. Accounts
-- ─────────────────────────────────────────────────────────────────────────────
INSERT INTO public.chart_of_accounts (code, name, type, normal_balance, sort_order) VALUES
  ('1310', 'Supplier Prepayments', 'asset',   'debit', 45),
  ('5460', 'Cash Over/Short',      'expense', 'debit', 172)
ON CONFLICT (code) DO NOTHING;

/** Balance of one account through a date (debits less credits). */
CREATE OR REPLACE FUNCTION public.fn_account_balance(p_code text, p_through date DEFAULT NULL)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(sum(jl.debit - jl.credit), 0)
    FROM public.journal_lines jl
    JOIN public.journal_entries je  ON je.id = jl.entry_id
    JOIN public.chart_of_accounts a ON a.id  = jl.account_id
   WHERE a.code = p_code
     AND (p_through IS NULL OR je.entry_date <= p_through);
$$;
REVOKE ALL ON FUNCTION public.fn_account_balance(text, date) FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. B3: event sales credit 4010, and the P&L reads the account
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_post_sale(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record; lines jsonb; has_pay boolean; dr_code text; rev_code text; vat numeric; net numeric;
BEGIN
  SELECT * INTO s FROM public.sales WHERE id = p_id;
  IF NOT FOUND OR s.status = 'cancelled' OR COALESCE(s.total_amount, 0) <= 0 THEN
    PERFORM public.fn_unpost('sale', p_id); RETURN;
  END IF;

  has_pay := EXISTS (
    SELECT 1 FROM public.payments
    WHERE sale_id = s.id AND status = 'completed' AND COALESCE(amount, 0) > 0
  );

  dr_code := CASE
    WHEN has_pay OR s.status <> 'completed'                THEN '1100'
    WHEN public.fn_money_account(s.payment_method) = '2000' THEN '1100'   -- sold on credit
    WHEN public.fn_money_account(s.payment_method) = '1010' THEN '1010'
    ELSE '1000'
  END;

  -- The same rule fn_post_invoice uses: events are 4010, everything else 4000.
  rev_code := CASE WHEN lower(COALESCE(s.sale_type, 'daily')) = 'event' THEN '4010' ELSE '4000' END;

  vat := LEAST(COALESCE(s.vat_amount, 0), s.total_amount);
  net := s.total_amount - vat;

  lines := jsonb_build_array(
    jsonb_build_object('code', dr_code, 'debit', s.total_amount, 'credit', 0,
      'desc', CASE dr_code WHEN '1000' THEN 'Cash takings ' WHEN '1010' THEN 'Takings banked ' ELSE 'Sale ' END || s.sale_number)
  );
  IF net > 0 THEN
    lines := lines || jsonb_build_array(jsonb_build_object('code', rev_code, 'debit', 0, 'credit', net,
      'desc', CASE rev_code WHEN '4010' THEN 'Event Revenue' ELSE 'Sales Revenue' END));
  END IF;
  IF vat > 0 THEN
    lines := lines || jsonb_build_array(jsonb_build_object('code', '2100', 'debit', 0, 'credit', vat, 'desc', 'Output VAT'));
  END IF;

  PERFORM public.fn_post_entry(s.sale_date, 'Sale ' || s.sale_number || COALESCE(' — ' || s.customer_name, ''),
    'sale', s.id, lines);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_post_sale(uuid) FROM PUBLIC, anon, authenticated;

-- Re-post event sales whose revenue sits in 4000. Append-only: the old entry
-- is reversed on its own date and a new one posted.
DO $$
DECLARE r record; n int := 0; n_skip int := 0;
BEGIN
  FOR r IN
    SELECT s.id, s.sale_date, je.entry_date
      FROM public.sales s
      JOIN public.journal_entries je
        ON je.source_type = 'sale' AND je.source_id = s.id
       AND je.reversal_of_id IS NULL AND je.is_reversed = false
     WHERE lower(COALESCE(s.sale_type, 'daily')) = 'event'
       AND s.status <> 'cancelled'
       AND EXISTS (
         SELECT 1 FROM public.journal_lines l
           JOIN public.chart_of_accounts a ON a.id = l.account_id
          WHERE l.entry_id = je.id AND a.code = '4000')
  LOOP
    IF public.fn_books_locked(r.entry_date) OR public.fn_books_locked(r.sale_date) THEN
      n_skip := n_skip + 1;
      CONTINUE;
    END IF;
    PERFORM public.fn_post_sale(r.id);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'Event sales moved from 4000 to 4010: %, skipped (closed period): %', n, n_skip;
END $$;

-- The P&L. Unchanged except for how a revenue line is classified: by the
-- account it was credited to, which is what Accounting shows.
CREATE OR REPLACE FUNCTION public.fn_profit_and_loss(p_from date, p_to date)
RETURNS TABLE (
  month          date,
  revenue        numeric,
  cogs           numeric,
  gross_profit   numeric,
  opex           numeric,
  payroll        numeric,
  commission     numeric,
  net_profit     numeric,
  sales_daily    numeric,
  sales_event    numeric,
  invoice_daily  numeric,
  invoice_event  numeric,
  other_revenue  numeric
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_can_read_finance(auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to the profit and loss.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'Give a from and to date.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  WITH lines AS (
    SELECT date_trunc('month', je.entry_date)::date AS m,
           a.code, a.type,
           (jl.credit - jl.debit) AS cr,
           (jl.debit - jl.credit) AS dr,
           CASE
             WHEN a.type <> 'income'                                  THEN NULL
             WHEN je.source_type = 'sale' AND a.code = '4010'         THEN 'sales_event'
             WHEN je.source_type = 'sale'                             THEN 'sales_daily'
             WHEN je.source_type IN ('invoice', 'credit_note', 'njc_supply')
                  AND a.code = '4010'                                 THEN 'invoice_event'
             WHEN je.source_type IN ('invoice', 'credit_note', 'njc_supply')
                                                                      THEN 'invoice_daily'
             ELSE 'other'
           END AS rev_kind
      FROM public.journal_lines jl
      JOIN public.journal_entries je   ON je.id = jl.entry_id
      JOIN public.chart_of_accounts a  ON a.id  = jl.account_id
     WHERE je.entry_date BETWEEN p_from AND p_to
       AND a.type IN ('income', 'expense')
       AND je.source_type <> 'year_close'
       AND je.is_reversed = false
       AND je.reversal_of_id IS NULL
  ),
  months AS (
    SELECT generate_series(date_trunc('month', p_from), date_trunc('month', p_to), interval '1 month')::date AS m
  ),
  agg AS (
    SELECT mo.m,
      COALESCE(sum(l.cr) FILTER (WHERE l.rev_kind = 'sales_daily'), 0)   AS sd,
      COALESCE(sum(l.cr) FILTER (WHERE l.rev_kind = 'sales_event'), 0)   AS se,
      COALESCE(sum(l.cr) FILTER (WHERE l.rev_kind = 'invoice_daily'), 0) AS idl,
      COALESCE(sum(l.cr) FILTER (WHERE l.rev_kind = 'invoice_event'), 0) AS ie,
      COALESCE(sum(l.cr) FILTER (WHERE l.rev_kind = 'other'), 0)         AS orv,
      COALESCE(sum(l.dr) FILTER (WHERE l.type = 'expense' AND l.code BETWEEN '5000' AND '5099'), 0) AS cg,
      COALESCE(sum(l.dr) FILTER (WHERE l.type = 'expense' AND l.code BETWEEN '5100' AND '5119'), 0) AS pr,
      COALESCE(sum(l.dr) FILTER (WHERE l.type = 'expense' AND l.code BETWEEN '5120' AND '5129'), 0) AS cm,
      COALESCE(sum(l.dr) FILTER (WHERE l.type = 'expense'
                                   AND NOT (l.code BETWEEN '5000' AND '5129')), 0)              AS ox
      FROM months mo LEFT JOIN lines l ON l.m = mo.m
     GROUP BY mo.m
  ),
  r AS (
    SELECT agg.m,
           round(sd, 2) AS sd, round(se, 2) AS se, round(idl, 2) AS idl,
           round(ie, 2) AS ie, round(orv, 2) AS orv,
           round(cg, 2) AS cg, round(ox, 2) AS ox, round(pr, 2) AS pr, round(cm, 2) AS cm
      FROM agg
  )
  SELECT r.m,
         r.sd + r.se + r.idl + r.ie + r.orv,
         r.cg,
         r.sd + r.se + r.idl + r.ie + r.orv - r.cg,
         r.ox, r.pr, r.cm,
         r.sd + r.se + r.idl + r.ie + r.orv - r.cg - r.ox - r.pr - r.cm,
         r.sd, r.se, r.idl, r.ie, r.orv
    FROM r ORDER BY r.m;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_profit_and_loss(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_profit_and_loss(date, date) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. B1: Accounts Receivable is a control account
-- ─────────────────────────────────────────────────────────────────────────────
-- Only a document that creates or settles a customer balance may post to 1100.
-- A reversal carries the source type of the entry it reverses, so reversing any
-- of these still works. A manual journal to 1100 is refused: it would move the
-- ledger away from the invoices with no document to explain the difference.
CREATE OR REPLACE FUNCTION public.fn_guard_control_account()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_code text; v_source text;
BEGIN
  SELECT code INTO v_code FROM public.chart_of_accounts WHERE id = NEW.account_id;
  IF v_code IS DISTINCT FROM '1100' THEN RETURN NEW; END IF;

  SELECT source_type INTO v_source FROM public.journal_entries WHERE id = NEW.entry_id;
  IF COALESCE(v_source, 'manual') NOT IN (
       'invoice', 'invoice_payment', 'sale', 'payment',
       'njc_supply', 'njc_supply_payment', 'credit_note', 'credit_refund') THEN
    RAISE EXCEPTION 'Accounts Receivable (1100) is a control account. It is moved only by invoices, sales, their payments and credit notes, not by a % journal. Record the invoice, payment or credit note instead.',
      COALESCE(v_source, 'manual')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_control_account ON public.journal_lines;
CREATE TRIGGER trg_guard_control_account
  BEFORE INSERT ON public.journal_lines
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_control_account();

-- ── NJC supplies post like an invoice ───────────────────────────────────────
ALTER TABLE public.njc_supplies ADD COLUMN IF NOT EXISTS paid_on        date;
ALTER TABLE public.njc_supplies ADD COLUMN IF NOT EXISTS payment_method text;
COMMENT ON COLUMN public.njc_supplies.paid_on IS
  'The day the money reached the bank. The receipt is posted on this date, so it can be matched to the statement.';

CREATE OR REPLACE FUNCTION public.fn_post_njc_supply(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record; j jsonb; vat numeric; net numeric; ref text; cash_code text; lines jsonb;
BEGIN
  SELECT * INTO s FROM public.njc_supplies WHERE id = p_id;
  IF FOUND THEN j := to_jsonb(s); END IF;

  IF NOT FOUND
     OR (j ->> 'cancelled_at') IS NOT NULL
     OR COALESCE(s.total_amount, 0) <= 0 THEN
    PERFORM public.fn_unpost('njc_supply_payment', p_id);
    PERFORM public.fn_unpost('njc_supply', p_id);
    RETURN;
  END IF;

  ref := COALESCE(NULLIF(btrim(s.invoice_title), ''), 'NJC supply of ' || to_char(s.supply_date, 'DD Mon YYYY'));
  vat := LEAST(COALESCE(s.vat_amount, 0), s.total_amount);
  net := s.total_amount - vat;

  lines := jsonb_build_array(
    jsonb_build_object('code', '1100', 'debit', s.total_amount, 'credit', 0, 'desc', 'NJC supply ' || ref));
  IF net > 0 THEN
    lines := lines || jsonb_build_array(jsonb_build_object('code', '4000', 'debit', 0, 'credit', net, 'desc', 'Revenue'));
  END IF;
  IF vat > 0 THEN
    lines := lines || jsonb_build_array(jsonb_build_object('code', '2100', 'debit', 0, 'credit', vat, 'desc', 'VAT'));
  END IF;
  PERFORM public.fn_post_entry(s.supply_date, 'NJC supply — ' || ref, 'njc_supply', s.id, lines);

  -- Only "paid" settles the balance. The record holds no part-payment amount,
  -- so a part-paid supply stays owed in full until it is marked paid.
  IF lower(COALESCE(s.payment_status, '')) = 'paid' THEN
    cash_code := (SELECT code FROM public.chart_of_accounts
                   WHERE id = public.fn_cash_acct(COALESCE(j ->> 'payment_method', 'bank transfer')));
    PERFORM public.fn_post_entry(
      COALESCE((j ->> 'paid_on')::date, s.supply_date),
      'NJC payment — ' || ref, 'njc_supply_payment', s.id,
      jsonb_build_array(
        jsonb_build_object('code', cash_code, 'debit', s.total_amount, 'credit', 0, 'desc', 'Receipt ' || ref),
        jsonb_build_object('code', '1100',    'debit', 0, 'credit', s.total_amount, 'desc', 'AR settled')));
  ELSE
    PERFORM public.fn_unpost('njc_supply_payment', p_id);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_post_njc_supply(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_post_njc_supply()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.fn_post_njc_supply(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_post_njc_supply ON public.njc_supplies;
CREATE TRIGGER trg_auto_post_njc_supply
  AFTER INSERT OR UPDATE ON public.njc_supplies
  FOR EACH ROW EXECUTE FUNCTION public.trg_post_njc_supply();

/**
 * Post every NJC supply that is not in the ledger yet. Run once, by hand, after
 * checking none of them was also raised as an ordinary invoice (see the end of
 * this file). Supplies dated in a closed period are skipped.
 */
CREATE OR REPLACE FUNCTION public.fn_backfill_njc_ledger()
RETURNS TABLE (posted integer, skipped_closed_period integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; n int := 0; n_skip int := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only an admin can post NJC supplies to the ledger.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR r IN SELECT id, supply_date, to_jsonb(n2) AS j FROM public.njc_supplies n2 ORDER BY supply_date LOOP
    IF public.fn_books_locked(r.supply_date)
       OR public.fn_books_locked(COALESCE((r.j ->> 'paid_on')::date, r.supply_date)) THEN
      n_skip := n_skip + 1;
      CONTINUE;
    END IF;
    PERFORM public.fn_post_njc_supply(r.id);
    n := n + 1;
  END LOOP;
  RETURN QUERY SELECT n, n_skip;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_backfill_njc_ledger() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_backfill_njc_ledger() TO authenticated;

-- ── Credit notes (also I7) ──────────────────────────────────────────────────
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS amount_credited numeric(14,2) NOT NULL DEFAULT 0;

CREATE SEQUENCE IF NOT EXISTS public.credit_note_seq;

CREATE TABLE IF NOT EXISTS public.credit_notes (
  id                  uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_number       text          NOT NULL UNIQUE,
  invoice_id          uuid          NOT NULL REFERENCES public.invoices(id) ON DELETE RESTRICT,
  credit_date         date          NOT NULL DEFAULT current_date,
  amount              numeric(14,2) NOT NULL CHECK (amount > 0),         -- gross, VAT included
  tax_amount          numeric(14,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  reason              text          NOT NULL CHECK (length(btrim(reason)) >= 10),
  refund_amount       numeric(14,2) NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
  refund_method       text,
  refund_date         date,
  created_by          uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          timestamptz   NOT NULL DEFAULT now(),
  cancelled_at        timestamptz,
  cancelled_by        uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
  cancellation_reason text,
  CONSTRAINT credit_notes_tax_within_amount   CHECK (tax_amount <= amount),
  CONSTRAINT credit_notes_refund_within_amount CHECK (refund_amount <= amount)
);
CREATE INDEX IF NOT EXISTS idx_credit_notes_invoice ON public.credit_notes(invoice_id);

ALTER TABLE public.credit_notes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "credit_notes_read" ON public.credit_notes;
CREATE POLICY "credit_notes_read" ON public.credit_notes
  FOR SELECT TO authenticated USING ((SELECT public.fn_can_read_finance((SELECT auth.uid()))));
-- No write policies: rows are written by the functions below.
REVOKE ALL ON public.credit_notes FROM PUBLIC, anon;
GRANT SELECT ON public.credit_notes TO authenticated;

/** What an invoice has had settled: payments plus tax withheld plus credit notes. */
CREATE OR REPLACE FUNCTION public.fn_sync_invoice_settlement(p_invoice_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE inv_total numeric; paid_sum numeric; credit_sum numeric;
BEGIN
  SELECT COALESCE(sum(amount + COALESCE(wht_amount, 0)), 0) INTO paid_sum
    FROM public.invoice_payments WHERE invoice_id = p_invoice_id;
  -- A refund hands money back, so it no longer counts as credit against the invoice.
  SELECT COALESCE(sum(amount - refund_amount), 0) INTO credit_sum
    FROM public.credit_notes WHERE invoice_id = p_invoice_id AND cancelled_at IS NULL;
  SELECT total_amount INTO inv_total FROM public.invoices WHERE id = p_invoice_id;

  UPDATE public.invoices
     SET amount_paid     = paid_sum,
         amount_credited = credit_sum,
         payment_status  = CASE
           WHEN paid_sum + credit_sum <= 0          THEN 'unpaid'
           WHEN paid_sum + credit_sum >= inv_total  THEN 'paid'
           ELSE 'partial'
         END,
         updated_at = now()
   WHERE id = p_invoice_id
     AND (amount_paid IS DISTINCT FROM paid_sum
          OR amount_credited IS DISTINCT FROM credit_sum
          OR payment_status IS DISTINCT FROM CASE
               WHEN paid_sum + credit_sum <= 0          THEN 'unpaid'
               WHEN paid_sum + credit_sum >= inv_total  THEN 'paid'
               ELSE 'partial' END);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_sync_invoice_settlement(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sync_invoice_amount_paid()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.fn_sync_invoice_settlement(COALESCE(NEW.invoice_id, OLD.invoice_id));
  RETURN NULL;
END;
$$;

-- A payment may not take an invoice past what is still owed after credit notes.
CREATE OR REPLACE FUNCTION public.fn_guard_invoice_payment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE inv record; paid_others numeric; credited numeric;
BEGIN
  SELECT status, total_amount, invoice_number, quotation_number
    INTO inv FROM public.invoices WHERE id = NEW.invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment references a non-existent invoice';
  END IF;
  IF inv.status <> 'invoice' THEN
    RAISE EXCEPTION 'Payments can only be recorded against an issued invoice (% is %)',
      COALESCE(inv.invoice_number, inv.quotation_number), inv.status;
  END IF;

  SELECT COALESCE(sum(amount + COALESCE(wht_amount, 0)), 0) INTO paid_others
    FROM public.invoice_payments WHERE invoice_id = NEW.invoice_id AND id <> NEW.id;
  SELECT COALESCE(sum(amount - refund_amount), 0) INTO credited
    FROM public.credit_notes WHERE invoice_id = NEW.invoice_id AND cancelled_at IS NULL;

  IF paid_others + credited + NEW.amount + COALESCE(NEW.wht_amount, 0) > COALESCE(inv.total_amount, 0) + 0.01 THEN
    RAISE EXCEPTION 'Payment of % would exceed the balance due on % (total %, already paid %, credited %)',
      NEW.amount + COALESCE(NEW.wht_amount, 0), COALESCE(inv.invoice_number, inv.quotation_number),
      inv.total_amount, paid_others, credited;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_post_credit_note(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; rev_code text; net numeric; lines jsonb; cash_code text;
BEGIN
  SELECT cn.*, i.invoice_type, i.invoice_number, i.customer_name
    INTO c FROM public.credit_notes cn JOIN public.invoices i ON i.id = cn.invoice_id
   WHERE cn.id = p_id;
  IF NOT FOUND OR c.cancelled_at IS NOT NULL THEN
    PERFORM public.fn_unpost('credit_refund', p_id);
    PERFORM public.fn_unpost('credit_note', p_id);
    RETURN;
  END IF;

  rev_code := CASE WHEN c.invoice_type = 'event' THEN '4010' ELSE '4000' END;
  net := c.amount - c.tax_amount;

  lines := '[]'::jsonb;
  IF net > 0 THEN
    lines := lines || jsonb_build_array(jsonb_build_object('code', rev_code, 'debit', net, 'credit', 0, 'desc', 'Revenue credited'));
  END IF;
  IF c.tax_amount > 0 THEN
    lines := lines || jsonb_build_array(jsonb_build_object('code', '2100', 'debit', c.tax_amount, 'credit', 0, 'desc', 'VAT credited'));
  END IF;
  lines := lines || jsonb_build_array(jsonb_build_object('code', '1100', 'debit', 0, 'credit', c.amount,
    'desc', 'Credit note ' || c.credit_number));

  PERFORM public.fn_post_entry(c.credit_date,
    'Credit note ' || c.credit_number || ' against ' || COALESCE(c.invoice_number, 'invoice')
      || COALESCE(' — ' || c.customer_name, ''),
    'credit_note', c.id, lines);

  IF c.refund_amount > 0 THEN
    cash_code := (SELECT code FROM public.chart_of_accounts
                   WHERE id = public.fn_cash_acct(COALESCE(c.refund_method, 'bank transfer')));
    PERFORM public.fn_post_entry(COALESCE(c.refund_date, c.credit_date),
      'Refund on credit note ' || c.credit_number || COALESCE(' — ' || c.customer_name, ''),
      'credit_refund', c.id,
      jsonb_build_array(
        jsonb_build_object('code', '1100',    'debit', c.refund_amount, 'credit', 0, 'desc', 'Refund to customer'),
        jsonb_build_object('code', cash_code, 'debit', 0, 'credit', c.refund_amount, 'desc', 'Refund paid')));
  ELSE
    PERFORM public.fn_unpost('credit_refund', p_id);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_post_credit_note(uuid) FROM PUBLIC, anon, authenticated;

/**
 * Raise a credit note against an issued invoice.
 *
 * p_amount is gross. VAT is taken in the invoice's own proportion. The credit
 * may not exceed what the invoice was for. When the customer has already paid
 * more than the invoice is worth after the credit, the difference is owed back
 * to them: pass it as p_refund_amount with how it was paid.
 */
CREATE OR REPLACE FUNCTION public.issue_credit_note(
  p_invoice_id uuid, p_amount numeric, p_reason text,
  p_credit_date date DEFAULT NULL,
  p_refund_amount numeric DEFAULT 0, p_refund_method text DEFAULT NULL, p_refund_date date DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE inv record; credited numeric; paid numeric; v_tax numeric; v_id uuid; v_no text;
        v_date date := COALESCE(p_credit_date, (now() AT TIME ZONE 'Africa/Lagos')::date);
        v_refund numeric := round(COALESCE(p_refund_amount, 0), 2);
        v_overpaid numeric;
BEGIN
  IF NOT public.fn_is_finance(auth.uid()) THEN
    RAISE EXCEPTION 'Only Finance can raise a credit note.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_amount IS NULL OR round(p_amount, 2) <= 0 THEN
    RAISE EXCEPTION 'Enter the amount to credit.' USING ERRCODE = 'check_violation';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Say why the invoice is being credited (at least 10 characters).' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND OR inv.status <> 'invoice' THEN
    RAISE EXCEPTION 'A credit note can only be raised against an issued invoice.' USING ERRCODE = 'check_violation';
  END IF;
  IF v_date < inv.issue_date THEN
    RAISE EXCEPTION 'A credit note cannot be dated before its invoice (%).', inv.issue_date USING ERRCODE = 'check_violation';
  END IF;

  SELECT COALESCE(sum(amount), 0) INTO credited
    FROM public.credit_notes WHERE invoice_id = p_invoice_id AND cancelled_at IS NULL;
  IF credited + round(p_amount, 2) > inv.total_amount + 0.005 THEN
    RAISE EXCEPTION 'Credit of % is more than is left to credit on % (invoice %, already credited %).',
      round(p_amount, 2), inv.invoice_number, inv.total_amount, credited USING ERRCODE = 'check_violation';
  END IF;

  SELECT COALESCE(sum(amount + COALESCE(wht_amount, 0)), 0) INTO paid
    FROM public.invoice_payments WHERE invoice_id = p_invoice_id;
  SELECT COALESCE(sum(refund_amount), 0) INTO v_overpaid   -- refunds already made
    FROM public.credit_notes WHERE invoice_id = p_invoice_id AND cancelled_at IS NULL;
  v_overpaid := GREATEST(paid - v_overpaid - (inv.total_amount - credited - round(p_amount, 2)), 0);
  IF v_refund > v_overpaid + 0.005 THEN
    RAISE EXCEPTION 'A refund of % is more than the customer has overpaid (%).', v_refund, v_overpaid
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_refund > 0 AND public.fn_money_account(p_refund_method) NOT IN ('1000', '1010') THEN
    RAISE EXCEPTION 'Say how the refund was paid: cash or transfer.' USING ERRCODE = 'check_violation';
  END IF;

  v_tax := CASE WHEN COALESCE(inv.total_amount, 0) > 0
                THEN round(round(p_amount, 2) * COALESCE(inv.tax_amount, 0) / inv.total_amount, 2) ELSE 0 END;
  v_no  := 'CN-' || to_char(v_date, 'YYYY') || '-' || lpad(nextval('public.credit_note_seq')::text, 4, '0');

  INSERT INTO public.credit_notes
    (credit_number, invoice_id, credit_date, amount, tax_amount, reason,
     refund_amount, refund_method, refund_date, created_by)
  VALUES (v_no, p_invoice_id, v_date, round(p_amount, 2), v_tax, btrim(p_reason),
          v_refund, CASE WHEN v_refund > 0 THEN p_refund_method END,
          CASE WHEN v_refund > 0 THEN COALESCE(p_refund_date, v_date) END, auth.uid())
  RETURNING id INTO v_id;

  PERFORM public.fn_post_credit_note(v_id);
  PERFORM public.fn_sync_invoice_settlement(p_invoice_id);
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_credit_note(uuid, numeric, text, date, numeric, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_credit_note(uuid, numeric, text, date, numeric, text, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_credit_note(p_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record;
BEGIN
  IF NOT public.fn_is_finance(auth.uid()) THEN
    RAISE EXCEPTION 'Only Finance can cancel a credit note.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Say why the credit note is being cancelled (at least 10 characters).' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO c FROM public.credit_notes WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR c.cancelled_at IS NOT NULL THEN RETURN; END IF;

  UPDATE public.credit_notes
     SET cancelled_at = now(), cancelled_by = auth.uid(), cancellation_reason = btrim(p_reason)
   WHERE id = p_id;
  PERFORM public.fn_post_credit_note(p_id);
  PERFORM public.fn_sync_invoice_settlement(c.invoice_id);
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_credit_note(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_credit_note(uuid, text) TO authenticated;

-- ── The one receivables figure ──────────────────────────────────────────────
-- documents_total is what customers owe according to the documents; it is the
-- figure Invoices and the Finance overview show. ledger_balance is account
-- 1100, which is what the balance sheet shows. They agree when difference = 0.
CREATE OR REPLACE FUNCTION public.fn_receivables_check()
RETURNS TABLE (
  invoices_outstanding numeric,
  sales_outstanding    numeric,
  njc_outstanding      numeric,
  documents_total      numeric,
  ledger_balance       numeric,
  difference           numeric
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_inv numeric; v_sales numeric; v_njc numeric; v_ledger numeric;
BEGIN
  IF NOT public.fn_can_read_finance(auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to finance figures.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT COALESCE(sum(GREATEST(total_amount - COALESCE(amount_paid, 0) - COALESCE(amount_credited, 0), 0)), 0)
    INTO v_inv FROM public.invoices WHERE status = 'invoice';

  -- A sale is a receivable when its live ledger entry debited 1100.
  SELECT COALESCE(sum(GREATEST(s.total_amount - COALESCE(p.paid, 0), 0)), 0) INTO v_sales
    FROM public.sales s
    LEFT JOIN LATERAL (
      SELECT sum(amount) AS paid FROM public.payments
       WHERE sale_id = s.id AND status = 'completed') p ON true
   WHERE s.status <> 'cancelled'
     AND EXISTS (
       SELECT 1 FROM public.journal_entries je
         JOIN public.journal_lines l      ON l.entry_id = je.id
         JOIN public.chart_of_accounts a  ON a.id = l.account_id
        WHERE je.source_type = 'sale' AND je.source_id = s.id
          AND je.reversal_of_id IS NULL AND je.is_reversed = false
          AND a.code = '1100' AND l.debit > 0);

  SELECT COALESCE(sum(n.total_amount), 0) INTO v_njc
    FROM public.njc_supplies n
   WHERE lower(COALESCE(n.payment_status, '')) <> 'paid'
     AND EXISTS (
       SELECT 1 FROM public.journal_entries je
        WHERE je.source_type = 'njc_supply' AND je.source_id = n.id
          AND je.reversal_of_id IS NULL AND je.is_reversed = false);

  v_ledger := public.fn_account_balance('1100');

  RETURN QUERY SELECT round(v_inv, 2), round(v_sales, 2), round(v_njc, 2),
                      round(v_inv + v_sales + v_njc, 2), round(v_ledger, 2),
                      round(v_ledger - (v_inv + v_sales + v_njc), 2);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_receivables_check() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_receivables_check() TO authenticated;

/** Where the balance of a control account comes from, by kind of document. */
CREATE OR REPLACE FUNCTION public.fn_account_by_source(p_code text)
RETURNS TABLE (source_type text, entries bigint, debits numeric, credits numeric, balance numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_can_read_finance(auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to finance figures.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT je.source_type, count(DISTINCT je.id), round(sum(jl.debit), 2), round(sum(jl.credit), 2),
         round(sum(jl.debit - jl.credit), 2)
    FROM public.journal_lines jl
    JOIN public.journal_entries je  ON je.id = jl.entry_id
    JOIN public.chart_of_accounts a ON a.id  = jl.account_id
   WHERE a.code = p_code
   GROUP BY je.source_type
   ORDER BY abs(sum(jl.debit - jl.credit)) DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_account_by_source(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_account_by_source(text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. B5: a supplier payment settles a recorded bill, or it is a prepayment
-- ─────────────────────────────────────────────────────────────────────────────
-- Accounts Payable is debited only for what the payable's own expense credited
-- to it. Anything beyond that was never booked as owed, so paying it is money
-- out ahead of a bill: 1310 Supplier Prepayments, where it can be seen and
-- cleared by recording the bill.
CREATE OR REPLACE FUNCTION public.fn_post_payable_settlement(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p record; v_cash text; lines jsonb; v_amount numeric; v_billed numeric := 0; v_prepaid numeric;
BEGIN
  SELECT * INTO p FROM public.payables WHERE id = p_id;

  IF NOT FOUND OR p.status <> 'paid' OR COALESCE(p.amount_minor, 0) <= 0 THEN
    PERFORM public.fn_unpost('payable_settlement', p_id);
    RETURN;
  END IF;

  v_amount := p.amount_minor / 100.0;
  v_cash := public.fn_expense_credit_code(COALESCE(p.payment_method, 'cash'));
  -- A settlement must move money, never re-open a payable against itself.
  IF v_cash = '2000' THEN v_cash := '1000'; END IF;

  IF p.expense_id IS NOT NULL THEN
    SELECT COALESCE(sum(jl.credit - jl.debit), 0) INTO v_billed
      FROM public.journal_entries je
      JOIN public.journal_lines jl     ON jl.entry_id = je.id
      JOIN public.chart_of_accounts a  ON a.id = jl.account_id
     WHERE je.source_type = 'expense' AND je.source_id = p.expense_id
       AND je.reversal_of_id IS NULL AND je.is_reversed = false
       AND a.code = '2000';
  END IF;
  v_billed  := LEAST(GREATEST(v_billed, 0), v_amount);
  v_prepaid := v_amount - v_billed;

  lines := '[]'::jsonb;
  IF v_billed > 0 THEN
    lines := lines || jsonb_build_array(jsonb_build_object('code', '2000', 'debit', v_billed, 'credit', 0,
      'desc', 'Settled ' || COALESCE(p.supplier, '')));
  END IF;
  IF v_prepaid > 0 THEN
    lines := lines || jsonb_build_array(jsonb_build_object('code', '1310', 'debit', v_prepaid, 'credit', 0,
      'desc', 'Paid with no bill on record: ' || COALESCE(p.supplier, '')));
  END IF;
  lines := lines || jsonb_build_array(jsonb_build_object('code', v_cash, 'debit', 0, 'credit', v_amount, 'desc', 'Payment'));

  PERFORM public.fn_post_entry(
    COALESCE(p.paid_at::date, current_date),
    'Payable settled — ' || COALESCE(p.supplier, ''),
    'payable_settlement', p.id, lines);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_post_payable_settlement(uuid) FROM PUBLIC, anon, authenticated;

-- Restate settlements already posted. fn_post_entry leaves an entry alone when
-- the lines come out the same, so only the unbacked ones change.
DO $$
DECLARE r record; n int := 0; n_skip int := 0; before numeric; after numeric;
BEGIN
  before := public.fn_account_balance('2000');
  FOR r IN SELECT id, paid_at::date AS d FROM public.payables WHERE status = 'paid' LOOP
    IF public.fn_books_locked(COALESCE(r.d, current_date)) THEN
      n_skip := n_skip + 1;
      CONTINUE;
    END IF;
    PERFORM public.fn_post_payable_settlement(r.id);
    n := n + 1;
  END LOOP;
  after := public.fn_account_balance('2000');
  RAISE NOTICE 'Payable settlements checked: %, skipped (closed period): %. Accounts Payable (credit balance) was %, is now %. Supplier Prepayments: %.',
    n, n_skip, -before, -after, public.fn_account_balance('1310');
END $$;

/** Accounts Payable in the ledger beside the unpaid bills it should equal. */
CREATE OR REPLACE FUNCTION public.fn_payables_check()
RETURNS TABLE (unpaid_bills numeric, ledger_balance numeric, difference numeric, supplier_prepayments numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_bills numeric; v_ledger numeric;
BEGIN
  IF NOT public.fn_can_read_finance(auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to finance figures.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT COALESCE(sum(amount_minor), 0) / 100.0 INTO v_bills FROM public.payables WHERE status = 'unpaid';
  v_ledger := -public.fn_account_balance('2000');   -- a liability: shown as a positive amount owed
  RETURN QUERY SELECT round(v_bills, 2), round(v_ledger, 2), round(v_ledger - v_bills, 2),
                      round(public.fn_account_balance('1310'), 2);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_payables_check() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_payables_check() TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. B6: cash deposits and the daily cash count
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cash_transfers (
  id                  uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_date       date          NOT NULL,
  from_code           text          NOT NULL,
  to_code             text          NOT NULL,
  amount              numeric(14,2) NOT NULL CHECK (amount > 0),
  reference           text,
  note                text,
  created_by          uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          timestamptz   NOT NULL DEFAULT now(),
  cancelled_at        timestamptz,
  cancelled_by        uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
  cancellation_reason text,
  CONSTRAINT cash_transfers_two_accounts CHECK (from_code <> to_code)
);
CREATE INDEX IF NOT EXISTS idx_cash_transfers_date ON public.cash_transfers(transfer_date DESC);

CREATE TABLE IF NOT EXISTS public.cash_counts (
  id            uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  count_date    date          NOT NULL UNIQUE,
  counted       numeric(14,2) NOT NULL CHECK (counted >= 0),
  expected      numeric(14,2) NOT NULL,           -- ledger Cash at the end of count_date, when counted
  note          text,
  status        text          NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved')),
  counted_by    uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
  counted_at    timestamptz   NOT NULL DEFAULT now(),
  approved_by   uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at   timestamptz,
  posted_variance numeric(14,2)
);

ALTER TABLE public.cash_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_counts    ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cash_transfers_read" ON public.cash_transfers;
CREATE POLICY "cash_transfers_read" ON public.cash_transfers
  FOR SELECT TO authenticated USING ((SELECT public.fn_can_read_finance((SELECT auth.uid()))));
DROP POLICY IF EXISTS "cash_counts_read" ON public.cash_counts;
CREATE POLICY "cash_counts_read" ON public.cash_counts
  FOR SELECT TO authenticated USING ((SELECT public.fn_can_read_finance((SELECT auth.uid()))));
REVOKE ALL ON public.cash_transfers, public.cash_counts FROM PUBLIC, anon;
GRANT SELECT ON public.cash_transfers, public.cash_counts TO authenticated;

/** Cash and bank accounts: the 1000 to 1099 range of the chart. */
CREATE OR REPLACE FUNCTION public.fn_is_money_account(p_code text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.chart_of_accounts
                  WHERE code = p_code AND type = 'asset' AND is_active AND code BETWEEN '1000' AND '1099');
$$;
REVOKE ALL ON FUNCTION public.fn_is_money_account(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_post_cash_transfer(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t record;
BEGIN
  SELECT * INTO t FROM public.cash_transfers WHERE id = p_id;
  IF NOT FOUND OR t.cancelled_at IS NOT NULL THEN
    PERFORM public.fn_unpost('cash_transfer', p_id); RETURN;
  END IF;
  PERFORM public.fn_post_entry(t.transfer_date,
    CASE WHEN t.from_code = '1000' THEN 'Cash deposited' ELSE 'Transfer between accounts' END
      || COALESCE(' — ' || NULLIF(btrim(t.reference), ''), ''),
    'cash_transfer', t.id,
    jsonb_build_array(
      jsonb_build_object('code', t.to_code,   'debit', t.amount, 'credit', 0, 'desc', 'Received from ' || t.from_code),
      jsonb_build_object('code', t.from_code, 'debit', 0, 'credit', t.amount, 'desc', 'Moved to ' || t.to_code)));
END;
$$;
REVOKE ALL ON FUNCTION public.fn_post_cash_transfer(uuid) FROM PUBLIC, anon, authenticated;

/** Move money between cash and bank accounts. A cash deposit is 1000 to 1010. */
CREATE OR REPLACE FUNCTION public.record_cash_transfer(
  p_date date, p_from text, p_to text, p_amount numeric,
  p_reference text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT public.fn_is_finance(auth.uid()) THEN
    RAISE EXCEPTION 'Only Finance can record a deposit or transfer.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Africa/Lagos')::date THEN
    RAISE EXCEPTION 'Give the date the money moved. It cannot be in the future.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_amount IS NULL OR round(p_amount, 2) <= 0 THEN
    RAISE EXCEPTION 'Enter the amount moved.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_from = p_to OR NOT public.fn_is_money_account(p_from) OR NOT public.fn_is_money_account(p_to) THEN
    RAISE EXCEPTION 'Choose two different cash or bank accounts.' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.cash_transfers (transfer_date, from_code, to_code, amount, reference, note, created_by)
  VALUES (p_date, p_from, p_to, round(p_amount, 2),
          NULLIF(public.fn_clean_text(p_reference), ''), NULLIF(public.fn_clean_text(p_note), ''), auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.fn_post_cash_transfer(v_id);
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_cash_transfer(date, text, text, numeric, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_cash_transfer(date, text, text, numeric, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_cash_transfer(p_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_is_finance(auth.uid()) THEN
    RAISE EXCEPTION 'Only Finance can cancel a deposit or transfer.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Say why it is being cancelled (at least 10 characters).' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.cash_transfers
     SET cancelled_at = now(), cancelled_by = auth.uid(), cancellation_reason = btrim(p_reason)
   WHERE id = p_id AND cancelled_at IS NULL;
  PERFORM public.fn_post_cash_transfer(p_id);
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_cash_transfer(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_cash_transfer(uuid, text) TO authenticated;

/** Record the cash counted at the end of a day. One count per day; recounting replaces it until approved. */
CREATE OR REPLACE FUNCTION public.record_cash_count(p_date date, p_counted numeric, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; v_expected numeric; v_status text;
BEGIN
  IF NOT public.fn_is_finance(auth.uid()) THEN
    RAISE EXCEPTION 'Only Finance can record a cash count.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Africa/Lagos')::date THEN
    RAISE EXCEPTION 'Give the day the cash was counted. It cannot be in the future.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_counted IS NULL OR p_counted < 0 THEN
    RAISE EXCEPTION 'Enter the cash counted.' USING ERRCODE = 'check_violation';
  END IF;

  SELECT status INTO v_status FROM public.cash_counts WHERE count_date = p_date;
  IF v_status = 'approved' THEN
    RAISE EXCEPTION 'The count for % is approved and cannot be changed.', p_date USING ERRCODE = 'check_violation';
  END IF;

  v_expected := round(public.fn_account_balance('1000', p_date), 2);
  INSERT INTO public.cash_counts (count_date, counted, expected, note, counted_by)
  VALUES (p_date, round(p_counted, 2), v_expected, NULLIF(public.fn_clean_text(p_note), ''), auth.uid())
  ON CONFLICT (count_date) DO UPDATE
    SET counted = EXCLUDED.counted, expected = EXCLUDED.expected, note = EXCLUDED.note,
        counted_by = EXCLUDED.counted_by, counted_at = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_cash_count(date, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_cash_count(date, numeric, text) TO authenticated;

/**
 * Approve a count. The difference between the ledger and the cash counted is
 * posted to 5460 Cash Over/Short on the count date, so Cash equals the count.
 * A difference needs a note saying what was found. Admin only, and not the
 * person who counted.
 */
CREATE OR REPLACE FUNCTION public.approve_cash_count(p_id uuid)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; v_expected numeric; v_var numeric;
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only an admin can approve a cash count.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO c FROM public.cash_counts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such cash count.'; END IF;
  IF c.status = 'approved' THEN RETURN c.posted_variance; END IF;
  IF c.counted_by = auth.uid()
     AND (SELECT count(*) FROM public.user_roles WHERE role = 'admin' AND role_status = 'approved') > 1 THEN
    RAISE EXCEPTION 'A count is approved by someone other than the person who counted.' USING ERRCODE = 'check_violation';
  END IF;

  v_expected := round(public.fn_account_balance('1000', c.count_date), 2);
  v_var := c.counted - v_expected;          -- positive: more cash than the books say
  IF v_var <> 0 AND length(btrim(COALESCE(c.note, ''))) < 10 THEN
    RAISE EXCEPTION 'The count differs from the books by %. Add a note saying why before it is approved.', v_var
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_var <> 0 THEN
    PERFORM public.fn_post_entry(c.count_date,
      'Cash count: counted ' || to_char(c.counted, 'FM999,999,999,990.00')
        || ', books ' || to_char(v_expected, 'FM999,999,999,990.00'),
      'cash_count', c.id,
      CASE WHEN v_var > 0 THEN jsonb_build_array(
        jsonb_build_object('code', '1000', 'debit', v_var, 'credit', 0, 'desc', 'Cash over'),
        jsonb_build_object('code', '5460', 'debit', 0, 'credit', v_var, 'desc', 'Cash over'))
      ELSE jsonb_build_array(
        jsonb_build_object('code', '5460', 'debit', -v_var, 'credit', 0, 'desc', 'Cash short'),
        jsonb_build_object('code', '1000', 'debit', 0, 'credit', -v_var, 'desc', 'Cash short'))
      END);
  END IF;

  UPDATE public.cash_counts
     SET status = 'approved', approved_by = auth.uid(), approved_at = now(),
         expected = v_expected, posted_variance = v_var
   WHERE id = p_id;
  RETURN v_var;
END;
$$;
REVOKE ALL ON FUNCTION public.approve_cash_count(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_cash_count(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. B7: an issued invoice is locked
-- ─────────────────────────────────────────────────────────────────────────────
-- Before: amounts, dates and type were locked; the customer, the wording and
-- the lines were not. Now nothing on an issued invoice changes except what the
-- system itself maintains (payment and credit totals, archive and cancel
-- marks). A few fields added after the invoice was issued may be filled in
-- once while they are still empty. Everything else is corrected by a credit
-- note.
CREATE OR REPLACE FUNCTION public.fn_guard_invoice_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  free_keys  text[] := ARRAY['status', 'amount_paid', 'amount_credited', 'payment_status',
                             'updated_at', 'updated_by', 'archived', 'archived_at', 'archived_by',
                             'cancelled_at', 'cancelled_by', 'cancellation_reason',
                             -- The link to the customer record. The name printed on the
                             -- invoice stays locked; merging duplicates re-points the link.
                             'customer_id'];
  fill_once  text[] := ARRAY['due_date', 'payment_terms_days', 'customer_tin'];
  o jsonb; n jsonb; k text; changed text;
BEGIN
  IF OLD.status = 'invoice' AND NEW.status = 'quotation' THEN
    RAISE EXCEPTION 'Invoice % has been issued and cannot revert to a quotation. Raise a credit note instead.',
      COALESCE(OLD.invoice_number, OLD.quotation_number);
  END IF;

  IF OLD.status = 'cancelled' AND NEW.status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION '% is cancelled and cannot be brought back. Raise a new document.',
      COALESCE(OLD.invoice_number, OLD.quotation_number)
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status IN ('invoice', 'cancelled') THEN
    o := to_jsonb(OLD) - free_keys;
    n := to_jsonb(NEW) - free_keys;
    FOREACH k IN ARRAY fill_once LOOP
      IF o -> k IS NULL OR o -> k = 'null'::jsonb THEN
        o := o - k; n := n - k;
      END IF;
    END LOOP;

    IF o IS DISTINCT FROM n THEN
      SELECT string_agg(key, ', ' ORDER BY key) INTO changed
        FROM (SELECT key FROM jsonb_each(n) WHERE n -> key IS DISTINCT FROM o -> key
              UNION SELECT key FROM jsonb_each(o) WHERE NOT n ? key) d;
      RAISE EXCEPTION '% is % and cannot be edited (%). Raise a credit note to correct it.',
        COALESCE(OLD.invoice_number, OLD.quotation_number),
        CASE OLD.status WHEN 'invoice' THEN 'issued' ELSE OLD.status END, changed
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- No cancelling an invoice that has collected money or been credited.
  IF NEW.status = 'cancelled' AND OLD.status = 'invoice'
     AND (COALESCE(OLD.amount_paid, 0) > 0 OR COALESCE(OLD.amount_credited, 0) > 0) THEN
    RAISE EXCEPTION 'Invoice % has payments or credit notes against it and cannot be cancelled. Raise a credit note for what is left.',
      COALESCE(OLD.invoice_number, OLD.quotation_number)
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_invoice_update ON public.invoices;
CREATE TRIGGER trg_guard_invoice_update
  BEFORE UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_invoice_update();

-- The lines of an issued (or cancelled) invoice cannot be added to, changed or
-- removed. A quotation's lines stay editable.
CREATE OR REPLACE FUNCTION public.fn_guard_invoice_item()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text; v_ref text; v_invoice uuid;
BEGIN
  v_invoice := CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
  SELECT status, COALESCE(invoice_number, quotation_number) INTO v_status, v_ref
    FROM public.invoices WHERE id = v_invoice;
  -- When the invoice itself is being removed there is no parent row left to protect.
  IF NOT FOUND THEN RETURN COALESCE(NEW, OLD); END IF;

  IF v_status IN ('invoice', 'cancelled') THEN
    RAISE EXCEPTION 'The lines of % cannot be changed once it is issued. Raise a credit note to correct it.', v_ref
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.invoice_id IS DISTINCT FROM OLD.invoice_id THEN
    RAISE EXCEPTION 'A line cannot be moved to another document.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_invoice_item ON public.invoice_items;
CREATE TRIGGER trg_guard_invoice_item
  BEFORE INSERT OR UPDATE OR DELETE ON public.invoice_items
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_invoice_item();

-- Line changes are logged too (a quotation's lines can still change).
DO $$
DECLARE t text;
BEGIN
  IF to_regprocedure('public.fn_audit_row()') IS NULL THEN RETURN; END IF;
  FOREACH t IN ARRAY ARRAY['invoice_items', 'credit_notes', 'njc_supplies', 'cash_transfers', 'cash_counts'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%s ON public.%I', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_audit_%s AFTER INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.fn_audit_row()', t, t);
  END LOOP;
END $$;

/**
 * Field-level history of one record: who, when, which field, old value, new
 * value. Reads audit_log, which only admins can read directly; this lets
 * anyone who can read finance see the history of a finance record.
 */
CREATE OR REPLACE FUNCTION public.fn_record_history(p_table text, p_id uuid)
RETURNS TABLE (
  occurred_at timestamptz, actor uuid, actor_name text, action text,
  field text, old_value text, new_value text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_table NOT IN ('invoices', 'invoice_payments', 'expenses', 'sales', 'payments', 'payables',
                     'payroll_records', 'credit_notes', 'njc_supplies', 'cash_transfers', 'cash_counts') THEN
    RAISE EXCEPTION 'No history is kept for %.', p_table USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT (CASE WHEN p_table = 'payroll_records' THEN public.is_admin(auth.uid())
               ELSE public.fn_can_read_finance(auth.uid()) END) THEN
    RAISE EXCEPTION 'You do not have access to this history.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT al.occurred_at, al.actor,
         (SELECT pr.full_name FROM public.profiles pr WHERE pr.user_id = al.actor),
         al.action, d.key,
         CASE WHEN jsonb_typeof(al.old_data -> d.key) = 'null' THEN NULL ELSE al.old_data ->> d.key END,
         CASE WHEN jsonb_typeof(al.new_data -> d.key) = 'null' THEN NULL ELSE al.new_data ->> d.key END
    FROM public.audit_log al
    CROSS JOIN LATERAL (
      -- An insert or delete is one row with no field; an update is one row per changed field.
      SELECT NULL::text AS key WHERE al.action <> 'UPDATE'
      UNION ALL
      SELECT e.key FROM jsonb_each(al.new_data) e
       WHERE al.action = 'UPDATE'
         AND e.key NOT IN ('updated_at', 'updated_by')
         AND e.value IS DISTINCT FROM al.old_data -> e.key
    ) d
   WHERE al.table_name = p_table AND al.record_id = p_id
   ORDER BY al.occurred_at DESC, d.key;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_record_history(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_record_history(text, uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. B8: no approval without a receipt or a typed reason
-- ─────────────────────────────────────────────────────────────────────────────
-- Applies when an expense becomes approved. Expenses already approved are not
-- re-checked, so nothing breaks on the 136 that have neither; they are listed
-- under Expenses > No receipt for follow-up.
CREATE OR REPLACE FUNCTION public.fn_guard_expense_approval()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE becoming_approved boolean;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.status IS DISTINCT FROM OLD.status
     AND auth.uid() IS NOT NULL
     AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only an admin can change the approval status of an expense';
  END IF;

  becoming_approved :=
       (TG_OP = 'INSERT' AND COALESCE(NEW.status, 'approved') = 'approved')
    OR (TG_OP = 'UPDATE' AND NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved');

  -- An expense made from an approved staff report, or one that corrects an
  -- earlier expense, is supported by that record. Say so on the expense.
  IF TG_OP = 'INSERT'
     AND NULLIF(btrim(COALESCE(NEW.receipt_path, '')), '') IS NULL
     AND NULLIF(btrim(COALESCE(NEW.no_receipt_reason, '')), '') IS NULL THEN
    NEW.no_receipt_reason := CASE COALESCE(NEW.source, 'capture')
      WHEN 'report'     THEN 'Supported by the approved staff report'
      WHEN 'correction' THEN 'Corrects an earlier expense that was recorded without a receipt'
      ELSE NULL END;
  END IF;

  IF becoming_approved AND NEW.cancelled_at IS NULL
     AND NULLIF(btrim(COALESCE(NEW.receipt_path, '')), '') IS NULL
     AND length(btrim(COALESCE(NEW.no_receipt_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'This expense has no receipt. Attach one, or type why there is none (at least 10 characters), before it is approved.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND becoming_approved THEN
    NEW.approved_by := auth.uid();
    NEW.approved_at := now();
  END IF;
  RETURN NEW;
END;
$$;

-- Named to sort after trg_guard_expense_insert, which writes the reason for a
-- goods-received expense ("Supported by the goods received note ...").
DROP TRIGGER IF EXISTS trg_guard_expense_approval ON public.expenses;
DROP TRIGGER IF EXISTS trg_guard_expense_z_approval ON public.expenses;
CREATE TRIGGER trg_guard_expense_z_approval
  BEFORE INSERT OR UPDATE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_expense_approval();

/** Same day, same amount, same description: the duplicate the approver is warned about. */
CREATE OR REPLACE FUNCTION public.fn_exact_duplicate_expenses(p_expense_id uuid)
RETURNS TABLE (id uuid, date date, amount numeric, description text, payee_name text, status text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT o.id, o.date, o.amount, o.description, o.payee_name, o.status
    FROM public.expenses e
    JOIN public.expenses o
      ON o.id <> e.id
     AND o.date = e.date
     AND o.amount_minor = e.amount_minor
     AND lower(btrim(COALESCE(o.description, ''))) = lower(btrim(COALESCE(e.description, '')))
     AND o.cancelled_at IS NULL
     AND COALESCE(o.status, 'approved') <> 'rejected'
   WHERE e.id = p_expense_id
   ORDER BY o.created_at
   LIMIT 5;
$$;
REVOKE ALL ON FUNCTION public.fn_exact_duplicate_expenses(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_exact_duplicate_expenses(uuid) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ── Run by hand ──────────────────────────────────────────────────────────────
-- 1. NJC supplies (B1, R4). First make sure no NJC supply was also raised as an
--    ordinary invoice, or its revenue would be counted twice:
--
--      SELECT n.supply_date, n.invoice_title, n.total_amount, i.invoice_number, i.issue_date
--        FROM public.njc_supplies n
--        JOIN public.invoices i ON i.status = 'invoice' AND i.total_amount = n.total_amount
--         AND i.issue_date BETWEEN n.supply_date - 7 AND n.supply_date + 7;
--
--    For each supply already paid, enter the day the money arrived (NJC
--    Supplies > edit > Paid on) so the receipt lands on the statement date.
--    Then post them:
--
--      SELECT * FROM public.fn_backfill_njc_ledger();
--
-- 2. Inventory (B4). Purchases are costed when bought and 1200 stays at nil
--    until the stock value is posted. In Accounting > Books Check > Inventory,
--    post the stock value with offset 5010 (stock bought this year was expensed
--    this year). To have every receipt and issue post to 1200 from then on:
--
--      UPDATE public.inventory_settings SET perpetual_inventory_ledger = true;
--
--    Do this at a month end, straight after posting the stock value.
--
-- ── Verify ───────────────────────────────────────────────────────────────────
-- Event sales still credited to 4000. Expect zero rows outside closed periods.
--
--   SELECT s.sale_number, s.sale_date FROM public.sales s
--     JOIN public.journal_entries je ON je.source_type = 'sale' AND je.source_id = s.id
--      AND je.reversal_of_id IS NULL AND NOT je.is_reversed
--     JOIN public.journal_lines l ON l.entry_id = je.id
--     JOIN public.chart_of_accounts a ON a.id = l.account_id AND a.code = '4000'
--    WHERE lower(COALESCE(s.sale_type, 'daily')) = 'event' AND s.status <> 'cancelled';
--
-- Receivables: one figure, and where the ledger balance comes from.
--
--   SELECT * FROM public.fn_receivables_check();
--   SELECT * FROM public.fn_account_by_source('1100');
--
-- Accounts Payable is zero or positive and equals the unpaid bills.
--
--   SELECT * FROM public.fn_payables_check();
--   SELECT * FROM public.fn_account_by_source('2000');
--
-- A manual journal to 1100 is refused (run inside a transaction and roll back).
-- An issued invoice cannot be edited:
--
--   BEGIN;
--   UPDATE public.invoices SET customer_name = customer_name || ' x'
--    WHERE id = (SELECT id FROM public.invoices WHERE status = 'invoice' LIMIT 1);   -- expect an error
--   ROLLBACK;
