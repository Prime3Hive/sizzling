-- Down for 20261227100000_role_model.
--
-- Puts the old checks back exactly as 20261226600000_access_controls.sql left
-- them and removes the roles-mode policies and functions. The role tables,
-- assignments, requests, invitations, reviews and limits are KEPT, so nothing
-- the Owner decided is lost; drop them by hand only if you mean to.
-- If the mode is 'roles' it is first set back to 'legacy', which restores each
-- person's old role.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.access_settings') IS NULL THEN
    RAISE EXCEPTION '20261227100000_role_model has not been applied, so there is nothing to roll back. To apply the migration, run 20261227100000_role_model.sql (the file without ".down").';
  END IF;
  IF to_regprocedure('public.fn_may_approve(uuid,text,numeric,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back 20261227200000_approval_engine first: its rules call functions from this migration.';
  END IF;
  IF to_regprocedure('public.set_access_mode(text)') IS NOT NULL THEN
    PERFORM public.set_access_mode('legacy');
  END IF;
END $$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT policyname, tablename FROM pg_policies
            WHERE schemaname = 'public' AND policyname ~ '^rbac_(require|allow)_(select|insert|update|delete)$|^rbac_read_everything$|^rbac_scope_select$'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.is_admin(_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
     WHERE user_id = _user_id AND role = 'admin' AND role_status = 'approved'
  )
  AND (
    _user_id IS DISTINCT FROM (SELECT auth.uid())
    OR NOT COALESCE((SELECT require_admin_mfa FROM public.security_settings WHERE id = 1), false)
    OR public.fn_session_has_mfa()
  );
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT pg_get_function_identity_arguments(p.oid) AS args
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = 'has_role' AND p.pronargs = 2
  LOOP
    EXECUTE format($f$
      CREATE OR REPLACE FUNCTION public.has_role(%s)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $b$
        SELECT EXISTS (SELECT 1 FROM public.user_roles
                        WHERE user_id = $1 AND role::text = $2::text AND role_status = 'approved');
      $b$;$f$, f.args);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.has_department_permission(_user_id uuid, _module text, _action text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN _user_id IS NULL THEN false
    WHEN NOT EXISTS (SELECT 1 FROM public.user_roles
                      WHERE user_id = _user_id AND role_status = 'approved') THEN false
    WHEN EXISTS (SELECT 1 FROM public.user_permissions
                  WHERE user_id = _user_id AND module_name = _module) THEN
      COALESCE((SELECT CASE _action
                         WHEN 'view'   THEN can_view
                         WHEN 'create' THEN can_create
                         WHEN 'update' THEN can_update
                         WHEN 'delete' THEN can_delete
                         ELSE false END
                  FROM public.user_permissions
                 WHERE user_id = _user_id AND module_name = _module), false)
    ELSE EXISTS (
      SELECT 1
        FROM public.user_roles ur
        JOIN public.department_permissions dp ON dp.department_id = ur.department_id
       WHERE ur.user_id = _user_id
         AND dp.module_name = _module
         AND CASE _action
               WHEN 'view'   THEN dp.can_view
               WHEN 'create' THEN dp.can_create
               WHEN 'update' THEN dp.can_update
               WHEN 'delete' THEN dp.can_delete
               ELSE false END)
  END;
$$;

CREATE OR REPLACE FUNCTION public.fn_has_module_permission(_user_id uuid, _module text, _action text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN _user_id IS NULL THEN false
    WHEN public.is_admin(_user_id) THEN true
    ELSE public.has_department_permission(_user_id, _module, _action)
  END;
$$;

CREATE OR REPLACE FUNCTION public.fn_is_finance(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_user IS NULL
      OR public.is_admin(p_user)
      OR public.has_department_permission(p_user, 'finance', 'update');
$$;

CREATE OR REPLACE FUNCTION public.fn_can_read_finance(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_user IS NULL
      OR public.is_admin(p_user)
      OR public.has_role(p_user, 'manager')
      OR public.has_department_permission(p_user, 'finance', 'view');
$$;

CREATE OR REPLACE FUNCTION public.handle_new_user_role()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.user_roles (user_id, role, department_id, role_status)
  VALUES (NEW.user_id, 'employee', NULL, 'pending');
  RETURN NEW;
END;
$$;

-- fn_guard_user_role keeps its newer body (it only adds a pass for the role
-- sync, which no longer runs). fn_audit_feed keeps its wider table list.

DROP FUNCTION IF EXISTS public.fn_my_access();
DROP FUNCTION IF EXISTS public.fn_people_access() CASCADE;
DROP FUNCTION IF EXISTS public.start_access_review();
DROP FUNCTION IF EXISTS public.decide_access_review_item(uuid, uuid, boolean, boolean);
DROP FUNCTION IF EXISTS public.complete_access_review(uuid);
DROP FUNCTION IF EXISTS public.log_emergency_use();
DROP FUNCTION IF EXISTS public.claim_invitation();
DROP FUNCTION IF EXISTS public.invite_user(text, text[], uuid, uuid);
DROP FUNCTION IF EXISTS public.cancel_invitation(uuid);
DROP FUNCTION IF EXISTS public.set_access_mode(text);
DROP FUNCTION IF EXISTS public.set_public_signup(boolean);
DROP FUNCTION IF EXISTS public.set_special_accounts(uuid, uuid);
DROP FUNCTION IF EXISTS public.set_department_head(uuid, uuid);
DROP FUNCTION IF EXISTS public.cancel_delegation(uuid);
DROP FUNCTION IF EXISTS public.set_delegation(uuid, date, date, text);
DROP FUNCTION IF EXISTS public.set_approval_limit(integer, numeric);
DROP FUNCTION IF EXISTS public.revoke_conflict_exception(uuid);
DROP FUNCTION IF EXISTS public.grant_conflict_exception(uuid, text, text, text, date);
DROP FUNCTION IF EXISTS public.decide_access_request(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.request_access(uuid, text[], text);
DROP FUNCTION IF EXISTS public.set_user_roles(uuid, text[], uuid);
DROP FUNCTION IF EXISTS public.log_access_shadow(text, boolean, boolean);
DROP FUNCTION IF EXISTS public.fn_enforce(text, text);
DROP FUNCTION IF EXISTS public.fn_apply_rbac_policies();

-- Policies on the kept tables call these, so the policies go first.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT policyname, tablename FROM pg_policies
            WHERE schemaname = 'public'
              AND tablename IN ('rbac_user_roles', 'rbac_conflict_exceptions', 'access_requests', 'user_invitations',
                                'access_reviews', 'access_review_items', 'access_shadow_log', 'approval_delegations')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;
DROP FUNCTION IF EXISTS public.fn_manages_access();
DROP FUNCTION IF EXISTS public.fn_reads_everything();
DROP FUNCTION IF EXISTS public.fn_table_rule_ok(text, text, text);
DROP FUNCTION IF EXISTS public.fn_sync_legacy_role(uuid);
DROP FUNCTION IF EXISTS public.fn_role_conflicts(uuid, text[]);
DROP FUNCTION IF EXISTS public.fn_access_actor_ok(text);
DROP FUNCTION IF EXISTS public.fn_shadow_note(uuid, text, boolean, boolean, text);
DROP FUNCTION IF EXISTS public.fn_holds_role(uuid, text[]);
DROP FUNCTION IF EXISTS public.fn_legacy_module_from_roles(uuid, text, text);
DROP FUNCTION IF EXISTS public.fn_is_department_head_of(uuid, uuid);
DROP FUNCTION IF EXISTS public.can(text, text);
DROP FUNCTION IF EXISTS public.fn_can_all(uuid, text, text);
DROP FUNCTION IF EXISTS public.fn_can(uuid, text, text);
DROP FUNCTION IF EXISTS public.fn_can_scope(uuid, text, text);
DROP FUNCTION IF EXISTS public.fn_user_role_keys(uuid);
DROP FUNCTION IF EXISTS public.fn_public_signup();
DROP FUNCTION IF EXISTS public.fn_access_mode();
-- access_settings is the marker that this migration was applied; it goes last.
DROP TABLE IF EXISTS public.access_settings;

COMMIT;

NOTIFY pgrst, 'reload schema';
