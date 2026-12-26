-- ─────────────────────────────────────────────────────────────────────────────
-- ROLLBACK of 20261225110000_lock_internal_functions_and_open_policies.sql
--
-- Reopens both holes: every logged-in account can call the internal ledger
-- functions again, and pending accounts can read and write through the
-- always-true policies again. Only run this if the fix itself broke something,
-- and re-apply it as soon as that is sorted out.
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

-- ── B. Put the tagged policies back to USING (true) / WITH CHECK (true) ──────
DO $$
DECLARE p record;
BEGIN
  FOR p IN
    SELECT pol.polname, c.relname, obj_description(pol.oid, 'pg_policy') AS note
    FROM pg_policy pol
    JOIN pg_class c     ON c.oid = pol.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND obj_description(pol.oid, 'pg_policy') LIKE 'security-20261225:%'
  LOOP
    IF p.note LIKE '% using%' THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING (true)', p.polname, p.relname);
    END IF;
    IF p.note LIKE '% check%' THEN
      EXECUTE format('ALTER POLICY %I ON public.%I WITH CHECK (true)', p.polname, p.relname);
    END IF;
    EXECUTE format('COMMENT ON POLICY %I ON public.%I IS NULL', p.polname, p.relname);
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.fn_is_approved_user(uuid);

-- ── A. Hand the internal functions back to authenticated ─────────────────────
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure::text AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
      AND p.proname IN (
        'fn_post_entry', 'fn_reverse_entry', 'fn_unpost',
        'fn_post_commission', 'fn_post_expense', 'fn_post_invoice',
        'fn_post_invoice_payment', 'fn_post_payable_settlement', 'fn_post_payment',
        'fn_post_payroll', 'fn_post_sale', 'fn_post_stock_movement',
        'fn_ledger_post_invoice', 'fn_ledger_post_invoice_payment',
        'fn_ledger_post_sale', 'fn_ledger_unpost_revenue',
        'fn_consume_invoice_stock', 'fn_reverse_invoice_movements',
        'fn_restock_receipt_item')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
