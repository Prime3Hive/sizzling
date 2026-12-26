-- Rollback of 20261226600000_access_controls.sql.
--
-- Puts the permission checks back as they were and removes the disable, second
-- step and audit pieces. Logins that are 'disabled' or 'rejected' KEEP that
-- status: turning them back on is a decision for a person, not a rollback.
-- Their Supabase Auth ban is lifted only by enable_user(), so enable anyone
-- who should return BEFORE running this. audit_log rows are kept.

BEGIN;

-- This file undoes 20261226600000_access_controls.sql. It is not the migration.
-- Run before that migration, it would only put older function versions back,
-- so it stops instead.
DO $$
BEGIN
  IF to_regclass('public.security_settings') IS NULL THEN
    RAISE EXCEPTION '20261226600000_access_controls has not been applied, so there is nothing to roll back. To apply the migration, run 20261226600000_access_controls.sql (the file without ".down").';
  END IF;
END $$;

DO $$ BEGIN IF to_regclass('public.invoices') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_guard_invoice_cancel ON public.invoices; END IF; END $$;
DROP FUNCTION IF EXISTS public.fn_guard_invoice_cancel();

DO $$ BEGIN IF to_regclass('public.staff_profiles') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_leaver_disables_login ON public.staff_profiles; END IF; END $$;
DROP FUNCTION IF EXISTS public.fn_leaver_disables_login();

DROP TRIGGER IF EXISTS trg_guard_user_role ON public.user_roles;
DROP FUNCTION IF EXISTS public.fn_guard_user_role();
DROP FUNCTION IF EXISTS public.disable_user(uuid, text);
DROP FUNCTION IF EXISTS public.enable_user(uuid);
DROP FUNCTION IF EXISTS public.fn_set_auth_block(uuid, boolean);
DROP FUNCTION IF EXISTS public.fn_approved_admins_other_than(uuid);

DROP FUNCTION IF EXISTS public.fn_audit_feed(text, timestamptz, timestamptz, bigint, integer);
DROP FUNCTION IF EXISTS public.log_export(text, text, integer);
DROP TRIGGER IF EXISTS trg_audit_user_roles             ON public.user_roles;
DROP TRIGGER IF EXISTS trg_audit_user_permissions       ON public.user_permissions;
DROP TRIGGER IF EXISTS trg_audit_department_permissions ON public.department_permissions;
DO $$ BEGIN IF to_regclass('public.departments') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_audit_departments ON public.departments; END IF; END $$;
-- fn_audit_row() keeps its newer body: it does everything the old one did and
-- no longer fails on a table whose id is not a uuid. Export rows stay in the
-- log, so the action check keeps 'EXPORT'.

-- is_admin() without the second step.
CREATE OR REPLACE FUNCTION public.is_admin(_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role = 'admin'
      AND role_status = 'approved'
  );
$$;
DROP FUNCTION IF EXISTS public.set_require_admin_mfa(boolean);
DROP TABLE IF EXISTS public.security_settings;
DROP FUNCTION IF EXISTS public.fn_session_has_mfa();

-- has_department_permission() reading the department grid only.
CREATE OR REPLACE FUNCTION public.has_department_permission(_user_id uuid, _module text, _action text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.department_permissions dp
      ON dp.department_id = ur.department_id
    WHERE ur.user_id     = _user_id
      AND ur.role_status = 'approved'
      AND dp.module_name = _module
      AND CASE _action
            WHEN 'view'   THEN dp.can_view
            WHEN 'create' THEN dp.can_create
            WHEN 'update' THEN dp.can_update
            WHEN 'delete' THEN dp.can_delete
            ELSE false
          END
  );
$$;

DROP POLICY IF EXISTS "user_permissions_read" ON public.user_permissions;
CREATE POLICY "user_permissions_read" ON public.user_permissions
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = auth.uid() AND ur.role = 'admin')
  );
DROP POLICY IF EXISTS "user_permissions_admin_write" ON public.user_permissions;
CREATE POLICY "user_permissions_admin_write" ON public.user_permissions
  FOR ALL TO authenticated
  USING     (EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = auth.uid() AND ur.role = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = auth.uid() AND ur.role = 'admin'));

-- The status check goes, so the old code can write whatever it wrote before.
-- The disabled_* columns stay: they say who shut each login and when.
ALTER TABLE public.user_roles DROP CONSTRAINT IF EXISTS user_roles_role_status_check;

COMMIT;

NOTIFY pgrst, 'reload schema';
