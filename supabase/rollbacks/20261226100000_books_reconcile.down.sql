-- Down for 20261226100000_books_reconcile.
--
-- Puts the replaced functions back as the earlier migrations left them and
-- removes the new guards and functions. It does NOT undo postings: event sales
-- moved to 4010, restated payable settlements, NJC supplies, credit notes, cash
-- transfers and cash counts stay in the ledger (it is append-only). The new
-- tables and columns are kept so no data is lost.
BEGIN;

-- This file undoes 20261226100000_books_reconcile.sql. It is not the migration.
-- Run before that migration, it would only put older function versions back,
-- so it stops instead.
DO $$
BEGIN
  IF to_regclass('public.credit_notes') IS NULL THEN
    RAISE EXCEPTION '20261226100000_books_reconcile has not been applied, so there is nothing to roll back. To apply the migration, run 20261226100000_books_reconcile.sql (the file without ".down").';
  END IF;
END $$;

DO $$ BEGIN IF to_regclass('public.journal_lines') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_guard_control_account ON public.journal_lines; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.njc_supplies') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_auto_post_njc_supply ON public.njc_supplies; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.invoice_items') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_guard_invoice_item ON public.invoice_items; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.expenses') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_guard_expense_z_approval ON public.expenses; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.invoice_items') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_audit_invoice_items ON public.invoice_items; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.credit_notes') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_audit_credit_notes ON public.credit_notes; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.njc_supplies') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_audit_njc_supplies ON public.njc_supplies; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.cash_transfers') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_audit_cash_transfers ON public.cash_transfers; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.cash_counts') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_audit_cash_counts ON public.cash_counts; END IF; END $$;

DROP FUNCTION IF EXISTS public.fn_guard_control_account();
DROP FUNCTION IF EXISTS public.trg_post_njc_supply();
DROP FUNCTION IF EXISTS public.fn_post_njc_supply(uuid);
DROP FUNCTION IF EXISTS public.fn_backfill_njc_ledger();
DROP FUNCTION IF EXISTS public.fn_guard_invoice_item();
DROP FUNCTION IF EXISTS public.fn_record_history(text, uuid);
DROP FUNCTION IF EXISTS public.fn_exact_duplicate_expenses(uuid);
DROP FUNCTION IF EXISTS public.fn_receivables_check();
DROP FUNCTION IF EXISTS public.fn_payables_check();
DROP FUNCTION IF EXISTS public.fn_account_by_source(text);
DROP FUNCTION IF EXISTS public.issue_credit_note(uuid, numeric, text, date, numeric, text, date);
DROP FUNCTION IF EXISTS public.cancel_credit_note(uuid, text);
DROP FUNCTION IF EXISTS public.fn_post_credit_note(uuid);
DROP FUNCTION IF EXISTS public.record_cash_transfer(date, text, text, numeric, text, text);
DROP FUNCTION IF EXISTS public.cancel_cash_transfer(uuid, text);
DROP FUNCTION IF EXISTS public.fn_post_cash_transfer(uuid);
DROP FUNCTION IF EXISTS public.record_cash_count(date, numeric, text);
DROP FUNCTION IF EXISTS public.approve_cash_count(uuid);
DROP FUNCTION IF EXISTS public.fn_is_money_account(text);

-- Sales credit 4000 whatever their type.
CREATE OR REPLACE FUNCTION public.fn_post_sale(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record; lines jsonb; has_pay boolean; dr_code text; vat numeric; net numeric;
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

  vat := LEAST(COALESCE(s.vat_amount, 0), s.total_amount);
  net := s.total_amount - vat;

  lines := jsonb_build_array(
    jsonb_build_object('code', dr_code, 'debit', s.total_amount, 'credit', 0,
      'desc', CASE dr_code WHEN '1000' THEN 'Cash takings ' WHEN '1010' THEN 'Takings banked ' ELSE 'Sale ' END || s.sale_number)
  );
  IF net > 0 THEN
    lines := lines || jsonb_build_array(jsonb_build_object('code', '4000', 'debit', 0, 'credit', net, 'desc', 'Sales Revenue'));
  END IF;
  IF vat > 0 THEN
    lines := lines || jsonb_build_array(jsonb_build_object('code', '2100', 'debit', 0, 'credit', vat, 'desc', 'Output VAT'));
  END IF;

  PERFORM public.fn_post_entry(s.sale_date, 'Sale ' || s.sale_number || COALESCE(' — ' || s.customer_name, ''),
    'sale', s.id, lines);
END;
$$;

-- The P&L classifies revenue by the document's type again.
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
             WHEN a.type <> 'income'           THEN NULL
             WHEN je.source_type = 'sale'
                  AND s.sale_type = 'event'    THEN 'sales_event'
             WHEN je.source_type = 'sale'      THEN 'sales_daily'
             WHEN je.source_type = 'invoice'
                  AND i.invoice_type = 'event' THEN 'invoice_event'
             WHEN je.source_type = 'invoice'   THEN 'invoice_daily'
             ELSE 'other'
           END AS rev_kind
      FROM public.journal_lines jl
      JOIN public.journal_entries je   ON je.id = jl.entry_id
      JOIN public.chart_of_accounts a  ON a.id  = jl.account_id
      LEFT JOIN public.sales s    ON je.source_type = 'sale'    AND s.id = je.source_id
      LEFT JOIN public.invoices i ON je.source_type = 'invoice' AND i.id = je.source_id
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
    -- Round the parts first and add the rounded parts, so the total is the sum
    -- of what is shown, to the kobo.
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

-- A settlement debits 2000 in full.
CREATE OR REPLACE FUNCTION public.fn_post_payable_settlement(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p record; v_cash text; lines jsonb;
BEGIN
  SELECT * INTO p FROM public.payables WHERE id = p_id;

  IF NOT FOUND OR p.status <> 'paid' OR COALESCE(p.amount_minor, 0) <= 0 THEN
    PERFORM public.fn_unpost('payable_settlement', p_id);
    RETURN;
  END IF;

  v_cash := public.fn_expense_credit_code(COALESCE(p.payment_method, 'cash'));
  -- A settlement must move money, never re-open a payable against itself.
  IF v_cash = '2000' THEN v_cash := '1000'; END IF;

  lines := jsonb_build_array(
    jsonb_build_object('code', '2000', 'debit', p.amount_minor / 100.0, 'credit', 0,
                       'desc', 'Settled ' || COALESCE(p.supplier, '')),
    jsonb_build_object('code', v_cash, 'debit', 0, 'credit', p.amount_minor / 100.0,
                       'desc', 'Payment')
  );

  PERFORM public.fn_post_entry(
    COALESCE(p.paid_at::date, current_date),
    'Payable settled — ' || COALESCE(p.supplier, ''),
    'payable_settlement', p.id, lines);
END;
$$;

-- Payments alone settle an invoice.
CREATE OR REPLACE FUNCTION public.sync_invoice_amount_paid()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inv_id uuid;
  inv_total numeric;
  paid_sum  numeric;
BEGIN
  inv_id := COALESCE(NEW.invoice_id, OLD.invoice_id);

  SELECT COALESCE(SUM(amount + COALESCE(wht_amount, 0)), 0) INTO paid_sum
  FROM public.invoice_payments WHERE invoice_id = inv_id;

  SELECT total_amount INTO inv_total
  FROM public.invoices WHERE id = inv_id;

  UPDATE public.invoices
  SET amount_paid    = paid_sum,
      payment_status = CASE
        WHEN paid_sum <= 0            THEN 'unpaid'
        WHEN paid_sum >= inv_total    THEN 'paid'
        ELSE 'partial'
      END,
      updated_at = now()
  WHERE id = inv_id;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_guard_invoice_payment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE inv record; paid_others numeric;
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

  SELECT COALESCE(SUM(amount + COALESCE(wht_amount, 0)), 0) INTO paid_others
  FROM public.invoice_payments
  WHERE invoice_id = NEW.invoice_id AND id <> NEW.id;

  IF paid_others + NEW.amount + COALESCE(NEW.wht_amount, 0) > COALESCE(inv.total_amount, 0) + 0.01 THEN
    RAISE EXCEPTION 'Payment of % (+% WHT) would exceed the balance due on % (total %, already settled %)',
      NEW.amount, COALESCE(NEW.wht_amount, 0), COALESCE(inv.invoice_number, inv.quotation_number),
      inv.total_amount, paid_others;
  END IF;

  RETURN NEW;
END;
$$;

DROP FUNCTION IF EXISTS public.fn_sync_invoice_settlement(uuid);
DROP FUNCTION IF EXISTS public.fn_account_balance(text, date);

-- Only amounts, dates and type are locked on an issued invoice.
CREATE OR REPLACE FUNCTION public.fn_guard_invoice_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- An issued invoice can never go back to being a quotation.
  IF OLD.status = 'invoice' AND NEW.status = 'quotation' THEN
    RAISE EXCEPTION 'Invoice % has been issued and cannot revert to a quotation. Cancel it and raise a new document instead.',
      COALESCE(OLD.invoice_number, OLD.quotation_number);
  END IF;

  -- Financial substance of an issued invoice is immutable (corrections go
  -- through cancellation / a new document, preserving the audit trail).
  IF OLD.status = 'invoice' AND NEW.status = 'invoice' THEN
    IF NEW.total_amount           IS DISTINCT FROM OLD.total_amount
    OR NEW.subtotal               IS DISTINCT FROM OLD.subtotal
    OR NEW.tax_amount             IS DISTINCT FROM OLD.tax_amount
    OR NEW.tax_percent            IS DISTINCT FROM OLD.tax_percent
    OR NEW.discount_amount        IS DISTINCT FROM OLD.discount_amount
    OR NEW.discount_percent       IS DISTINCT FROM OLD.discount_percent
    OR NEW.service_charge_amount  IS DISTINCT FROM OLD.service_charge_amount
    OR NEW.service_charge_percent IS DISTINCT FROM OLD.service_charge_percent
    OR NEW.waiter_total           IS DISTINCT FROM OLD.waiter_total
    OR NEW.issue_date             IS DISTINCT FROM OLD.issue_date
    OR NEW.invoice_type           IS DISTINCT FROM OLD.invoice_type THEN
      RAISE EXCEPTION 'Invoice % is issued — its amounts, dates and type are locked. Cancel and re-issue to correct it.',
        COALESCE(OLD.invoice_number, OLD.quotation_number);
    END IF;
  END IF;

  -- No cancelling away an invoice that has collected money (B2).
  IF NEW.status = 'cancelled' AND OLD.status = 'invoice'
     AND COALESCE(OLD.amount_paid, 0) > 0 THEN
    RAISE EXCEPTION 'Invoice % has % recorded in payments. Remove or reverse its payments before cancelling.',
      COALESCE(OLD.invoice_number, OLD.quotation_number), OLD.amount_paid;
  END IF;

  RETURN NEW;
END;
$$;

-- Approval needs an admin, and nothing else.
CREATE OR REPLACE FUNCTION public.fn_guard_expense_approval()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- auth.uid() IS NULL means a service-role/SQL-console operation (RLS already
  -- blocks anonymous API writes), so only authenticated non-admins are stopped.
  IF TG_OP = 'UPDATE'
     AND NEW.status IS DISTINCT FROM OLD.status
     AND auth.uid() IS NOT NULL
     AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only an admin can change the approval status of an expense';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' THEN
    NEW.approved_by := auth.uid();
    NEW.approved_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DO $$ BEGIN IF to_regclass('public.expenses') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_guard_expense_approval ON public.expenses; END IF; END $$;
CREATE TRIGGER trg_guard_expense_approval
  BEFORE UPDATE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_expense_approval();

REVOKE ALL ON FUNCTION public.fn_post_sale(uuid), public.fn_post_payable_settlement(uuid)
  FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
