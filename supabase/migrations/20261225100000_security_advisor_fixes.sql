-- ═════════════════════════════════════════════════════════════════════════════
-- SECURITY ADVISOR FIXES (2026-12-25)
--
-- Three fixes. The first two clear the CRITICAL alerts in the Supabase Security
-- Advisor; the third closes a hole the advisor cannot see.
--
--   1. public.expenses_backup_20261117  — "RLS Disabled in Public" and
--      "Sensitive Columns Exposed" (bank_account).
--      The table was created by hand in the SQL editor, so it has no RLS and
--      carries the default grants to `authenticated`. Any logged-in account
--      could read, change or delete every row. RLS is switched on with no
--      policies and the API roles lose their grants. The data is kept; only
--      the SQL editor and service_role can reach it afterwards.
--
--   2. public.product_stock_used        — "Security Definer View".
--      The view ran with its owner's privileges and so ignored the caller's
--      RLS on inventory_movements. It now runs as the caller.
--
--   3. Signup trigger: new accounts were auto-approved and chose their own
--      department. handle_new_user_role() inserted role_status = 'approved'
--      and read department_id from auth.users.raw_user_meta_data, which the
--      person signing up controls. With public sign-up enabled, anyone could
--      register straight into Administration or Finance. New accounts are now
--      'pending' with no department until an admin approves them in User
--      Management or the inbox (both already handle pending accounts).
--      Existing rows in user_roles are not touched.
--
-- Safe to run more than once.
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 1. Lock the hand-made backup table out of the API ────────────────────────
-- Guarded: the table exists in production only, not in a database built from
-- the migrations.
DO $$
BEGIN
  IF to_regclass('public.expenses_backup_20261117') IS NOT NULL THEN
    ALTER TABLE public.expenses_backup_20261117 ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.expenses_backup_20261117 FROM PUBLIC, anon, authenticated;
  ELSE
    RAISE NOTICE 'public.expenses_backup_20261117 not found; nothing to lock.';
  END IF;
END $$;

-- ── 2. The view obeys the caller's RLS ───────────────────────────────────────
-- inventory_movements is readable by every authenticated user
-- ("inventory_movements_read"), so the figures the view returns do not change.
ALTER VIEW IF EXISTS public.product_stock_used SET (security_invoker = true);

-- ── 3. New sign-ups wait for an admin ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.handle_new_user_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- No role or department is taken from the sign-up request. An admin assigns
  -- the department and approves the account.
  INSERT INTO public.user_roles (user_id, role, department_id, role_status)
  VALUES (NEW.user_id, 'employee', NULL, 'pending');
  RETURN NEW;
END;
$$;

-- A row inserted without an explicit status should not be approved either.
ALTER TABLE public.user_roles ALTER COLUMN role_status SET DEFAULT 'pending';

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ── Verify ───────────────────────────────────────────────────────────────────
-- RLS on, and no grants left for the API roles. Expect rls = true, zero grants.
--
--   SELECT relrowsecurity AS rls FROM pg_class
--    WHERE oid = 'public.expenses_backup_20261117'::regclass;
--
--   SELECT grantee, privilege_type FROM information_schema.role_table_grants
--    WHERE table_schema = 'public' AND table_name = 'expenses_backup_20261117'
--      AND grantee IN ('anon', 'authenticated', 'PUBLIC');
--
-- The view runs as the caller. Expect {security_invoker=true}.
--
--   SELECT reloptions FROM pg_class WHERE oid = 'public.product_stock_used'::regclass;
--
-- Accounts that were auto-approved before this fix and may need a second look:
-- employees nobody linked to a staff profile.
--
--   SELECT ur.user_id, p.full_name, ur.department_id, ur.created_at
--     FROM public.user_roles ur
--     JOIN public.profiles p ON p.user_id = ur.user_id
--    WHERE ur.role = 'employee' AND ur.role_status = 'approved'
--      AND NOT EXISTS (SELECT 1 FROM public.staff_profiles sp
--                       WHERE sp.linked_user_id = ur.user_id)
--    ORDER BY ur.created_at DESC;
