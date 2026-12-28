-- ═════════════════════════════════════════════════════════════════════════════
-- "NO PERMISSION" MUST BE FALSE, NOT NULL (2026-12-28)
--
-- Needs 20261227100000_role_model.sql. Does nothing if that is not installed.
--
-- fn_can_all() compared the person's scope with 'all'. For someone with no
-- scope at all that is NULL, and through fn_can_read_finance() it reached the
-- checks written as "IF NOT fn_can_read_finance(...) THEN refuse", which NULL
-- passes. In roles mode any signed-in staff could have called the finance
-- report functions. Legacy and shadow mode are not affected.
--
-- Apply this BEFORE the portal is switched to the new roles, and again if
-- 20261227100000 is ever re-run. Safe to run more than once.
-- No rollback: undoing it would reopen the hole.
-- ═════════════════════════════════════════════════════════════════════════════
DO $$
BEGIN
  IF to_regprocedure('public.fn_can_scope(uuid, text, text)') IS NULL THEN RETURN; END IF;
  EXECUTE $f$
    CREATE OR REPLACE FUNCTION public.fn_can_all(_user uuid, _resource text, _action text)
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $q$
      SELECT _user IS NOT NULL AND COALESCE(public.fn_can_scope(_user, _resource, _action) = 'all', false);
    $q$
  $f$;
  REVOKE ALL ON FUNCTION public.fn_can_all(uuid, text, text) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.fn_can_all(uuid, text, text) TO authenticated;
END $$;
