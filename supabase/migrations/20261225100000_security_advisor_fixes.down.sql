-- ─────────────────────────────────────────────────────────────────────────────
-- ROLLBACK of 20261225100000_security_advisor_fixes.sql
--
-- Reopens all three holes: the backup table is readable and writable by every
-- logged-in account again, the view bypasses RLS again, and new sign-ups are
-- auto-approved into a department of their own choosing. Only run this if the
-- fix itself broke something, and re-apply it as soon as that is sorted out.
--
-- Accounts that signed up as 'pending' while the fix was live stay pending.
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.expenses_backup_20261117') IS NOT NULL THEN
    ALTER TABLE public.expenses_backup_20261117 DISABLE ROW LEVEL SECURITY;
    GRANT ALL ON public.expenses_backup_20261117 TO authenticated;
  END IF;
END $$;

ALTER VIEW IF EXISTS public.product_stock_used SET (security_invoker = false);

CREATE OR REPLACE FUNCTION public.handle_new_user_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _dept_id uuid;
BEGIN
  SELECT (raw_user_meta_data ->> 'department_id')::uuid INTO _dept_id
  FROM auth.users WHERE id = NEW.user_id;

  INSERT INTO public.user_roles (user_id, role, department_id, role_status)
  VALUES (NEW.user_id, 'employee', _dept_id, 'approved');
  RETURN NEW;
END;
$$;

ALTER TABLE public.user_roles ALTER COLUMN role_status SET DEFAULT 'approved';

COMMIT;

NOTIFY pgrst, 'reload schema';
