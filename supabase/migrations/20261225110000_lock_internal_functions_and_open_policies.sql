-- ═════════════════════════════════════════════════════════════════════════════
-- SECURITY (2026-12-25, part 2): internal ledger functions and open policies
--
-- Needs 20261225100000_security_advisor_fixes.sql first.
--
--   A. Internal posting functions are no longer callable from the browser.
--      20260922100000 granted EXECUTE on every function in public to
--      `authenticated`. That includes the SECURITY DEFINER functions the
--      triggers use to write the ledger, and they do not check who is calling:
--      any logged-in account could run
--          select fn_post_entry(...)      -- post any journal entry
--          select fn_reverse_entry(id)    -- reverse any journal entry
--          select fn_post_payroll(id)     -- and so on
--      through /rest/v1/rpc. EXECUTE is revoked from PUBLIC, anon and
--      authenticated on the functions listed below. Triggers and other
--      SECURITY DEFINER functions still reach them, because those run as the
--      function owner; service_role keeps its grant.
--
--      Production is ahead of the migration files in this repo, so the revoke
--      checks the live database first. A function is left alone, with a
--      WARNING, if a policy, a view, a column default, a check constraint or a
--      SECURITY INVOKER function calls it, because those run as the logged-in
--      user and would break. Read the output for WARNING lines after running.
--
--   B. "Any logged-in user" now means "any approved user".
--      Policies written as USING (true) / WITH CHECK (true) let every account
--      through, including one that has signed up and is still pending. They
--      are changed in place to require an approved row in user_roles. Nothing
--      changes for approved staff. The two public website forms
--      (contact_messages, subscribers) are left as they are.
--
--      This does NOT narrow access between departments: any approved user can
--      still create, edit and delete purchase orders (lpos and its three
--      child tables). That needs a decision on which departments own
--      procurement.
--
-- Safe to run more than once.
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── A. Internal posting functions ────────────────────────────────────────────
DO $$
DECLARE
  -- Called only by triggers and by other SECURITY DEFINER functions. None is
  -- called by the app. fn_post_expense_claim and fn_grn_expense are left out
  -- on purpose: both were granted to authenticated deliberately.
  internal text[] := ARRAY[
    'fn_post_entry', 'fn_reverse_entry', 'fn_unpost',
    'fn_post_commission', 'fn_post_expense', 'fn_post_invoice',
    'fn_post_invoice_payment', 'fn_post_payable_settlement', 'fn_post_payment',
    'fn_post_payroll', 'fn_post_sale', 'fn_post_stock_movement',
    'fn_ledger_post_invoice', 'fn_ledger_post_invoice_payment',
    'fn_ledger_post_sale', 'fn_ledger_unpost_revenue',
    'fn_consume_invoice_stock', 'fn_reverse_invoice_movements',
    'fn_restock_receipt_item'
  ];
  f       record;
  pat     text;
  used_by text;
BEGIN
  FOR f IN
    SELECT p.oid, p.proname, p.oid::regprocedure::text AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = ANY (internal) AND p.prosecdef
    ORDER BY p.proname
  LOOP
    pat := '\m' || f.proname || '\s*\(';
    used_by := NULL;

    -- A SECURITY INVOKER function runs as the logged-in user. Comments and
    -- string literals are stripped so a name in an error message is not a call.
    SELECT 'function ' || q.proname INTO used_by
    FROM pg_proc q
    JOIN pg_namespace qn ON qn.oid = q.pronamespace
    WHERE qn.nspname = 'public' AND NOT q.prosecdef AND q.oid <> f.oid
      AND regexp_replace(
            regexp_replace(COALESCE(q.prosrc, ''), '--[^\n]*', '', 'g'),
            '''[^'']*''', '', 'g') ~* pat
    LIMIT 1;

    IF used_by IS NULL THEN
      SELECT 'policy "' || policyname || '" on ' || tablename INTO used_by
      FROM pg_policies
      WHERE COALESCE(qual, '') || ' ' || COALESCE(with_check, '') ~* pat
      LIMIT 1;
    END IF;

    IF used_by IS NULL THEN
      SELECT 'view ' || schemaname || '.' || viewname INTO used_by
      FROM pg_views
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema') AND definition ~* pat
      LIMIT 1;
    END IF;

    IF used_by IS NULL THEN
      SELECT 'a column default on ' || d.adrelid::regclass::text INTO used_by
      FROM pg_attrdef d
      WHERE pg_get_expr(d.adbin, d.adrelid) ~* pat
      LIMIT 1;
    END IF;

    IF used_by IS NULL THEN
      SELECT 'check constraint ' || c.conname INTO used_by
      FROM pg_constraint c
      WHERE c.contype = 'c' AND pg_get_constraintdef(c.oid) ~* pat
      LIMIT 1;
    END IF;

    IF used_by IS NOT NULL THEN
      RAISE WARNING 'Left callable: % is used by %, which runs as the logged-in user.', f.sig, used_by;
      CONTINUE;
    END IF;

    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    RAISE NOTICE 'Revoked from the API roles: %', f.sig;
  END LOOP;
END $$;

-- ── B. "Any logged-in user" becomes "any approved user" ──────────────────────
CREATE OR REPLACE FUNCTION public.fn_is_approved_user(_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND role_status = 'approved'
  );
$$;

REVOKE ALL ON FUNCTION public.fn_is_approved_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_is_approved_user(uuid) TO authenticated;

-- Each policy changed here is tagged with a comment so the rollback can find
-- exactly these and put them back.
DO $$
DECLARE
  p    record;
  expr text := '((SELECT public.fn_is_approved_user((SELECT auth.uid()))))';
  note text;
BEGIN
  FOR p IN
    SELECT pol.polname, c.relname,
           pg_get_expr(pol.polqual,      pol.polrelid) AS qual,
           pg_get_expr(pol.polwithcheck, pol.polrelid) AS chk
    FROM pg_policy pol
    JOIN pg_class c     ON c.oid = pol.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname NOT IN ('contact_messages', 'subscribers')
      -- {0} is PUBLIC, which includes authenticated.
      AND (pol.polroles = '{0}'::oid[] OR 'authenticated'::regrole::oid = ANY (pol.polroles))
      AND (pg_get_expr(pol.polqual, pol.polrelid) = 'true'
           OR pg_get_expr(pol.polwithcheck, pol.polrelid) = 'true')
    ORDER BY c.relname, pol.polname
  LOOP
    note := 'security-20261225:';
    IF p.qual = 'true' THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING %s', p.polname, p.relname, expr);
      note := note || ' using';
    END IF;
    IF p.chk = 'true' THEN
      EXECUTE format('ALTER POLICY %I ON public.%I WITH CHECK %s', p.polname, p.relname, expr);
      note := note || ' check';
    END IF;
    EXECUTE format('COMMENT ON POLICY %I ON public.%I IS %L', p.polname, p.relname, note);
    RAISE NOTICE 'Approved users only: policy "%" on %', p.polname, p.relname;
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ── Verify ───────────────────────────────────────────────────────────────────
-- Internal functions a logged-in user can still call. Expect zero rows, or only
-- the ones named in a WARNING above.
--
--   SELECT p.oid::regprocedure
--     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'public'
--      AND p.proname IN ('fn_post_entry','fn_reverse_entry','fn_unpost','fn_post_commission',
--        'fn_post_expense','fn_post_invoice','fn_post_invoice_payment','fn_post_payable_settlement',
--        'fn_post_payment','fn_post_payroll','fn_post_sale','fn_post_stock_movement',
--        'fn_ledger_post_invoice','fn_ledger_post_invoice_payment','fn_ledger_post_sale',
--        'fn_ledger_unpost_revenue','fn_consume_invoice_stock','fn_reverse_invoice_movements',
--        'fn_restock_receipt_item')
--      AND has_function_privilege('authenticated', p.oid, 'EXECUTE');
--
-- Always-true policies left. Expect only contact_messages and subscribers.
--
--   SELECT tablename, policyname, cmd FROM pg_policies
--    WHERE schemaname = 'public' AND (qual = 'true' OR with_check = 'true');
--
-- The policies this migration changed.
--
--   SELECT c.relname, pol.polname, obj_description(pol.oid, 'pg_policy')
--     FROM pg_policy pol JOIN pg_class c ON c.oid = pol.polrelid
--    WHERE obj_description(pol.oid, 'pg_policy') LIKE 'security-20261225:%'
--    ORDER BY 1, 2;
