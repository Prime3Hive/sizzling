-- ═════════════════════════════════════════════════════════════════════════════
-- ACCESS CONTROLS (2026-12-26): fix document v2, roles and access
--
-- Covers G1, G3 (database side), G4 and the server half of A12, A19 and A22.
-- The twelve-role model (G5 to G14) is not here: it waits on the Owner's
-- decisions listed under "Open items" in the document.
--
--   G1   A login can be disabled, and a sign-up rejected. user_roles.role_status
--        gains 'disabled' and 'rejected'. Every access rule in this database
--        already asks for 'approved', so either status shuts the person out of
--        the data at once. disable_user() also ends their sessions and bans the
--        account in Supabase Auth so a new sign-in is refused. Marking a staff
--        record as left disables the linked login in the same transaction.
--   --   Nobody changes their own role, status or department, and the last
--        approved admin cannot be demoted, disabled or deleted. The screen
--        already said so; now the database does.
--   A12  has_department_permission() read the department grid only, while the
--        screens obey a person's own setting first. A person set to "No access"
--        personally was still served by the database through their department,
--        and a person granted an area personally was refused. It now applies
--        the personal setting first, as the screens do.
--   --   user_permissions policies asked for the admin role without asking that
--        it be approved. They now use is_admin().
--   A19  Cancelling an issued invoice needs Invoices: Full control (or admin).
--        Having created it is no longer enough.
--   G3   security_settings.require_admin_mfa. When on, is_admin() is true for
--        the signed-in person only if they passed the second sign-in step in
--        this session. It can only be switched on by an admin who has passed
--        it, so the switch cannot lock the last admin out.
--   G4   Role, department and access changes are written to audit_log by
--        trigger. Exports are logged through log_export(). fn_audit_feed()
--        serves the Audit log screen.
--
-- Safe to run more than once. Rollback: supabase/rollbacks/20261226600000_access_controls.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Status of a login
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.user_roles
  ADD COLUMN IF NOT EXISTS disabled_at     timestamptz,
  ADD COLUMN IF NOT EXISTS disabled_by     uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS disabled_reason text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'user_roles_role_status_check' AND conrelid = 'public.user_roles'::regclass) THEN
    -- NOT VALID: new and changed rows are checked; an odd value already in the
    -- table does not stop this migration.
    ALTER TABLE public.user_roles ADD CONSTRAINT user_roles_role_status_check
      CHECK (role_status IN ('approved', 'pending', 'disabled', 'rejected')) NOT VALID;
  END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Second sign-in step for admins
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.security_settings (
  id                integer     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  require_admin_mfa boolean     NOT NULL DEFAULT false,
  updated_by        uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.security_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.security_settings ENABLE ROW LEVEL SECURITY;
-- Everyone signed in may read the one flag: the app needs it to know whether
-- to ask for the code. It is changed only through set_require_admin_mfa().
DROP POLICY IF EXISTS "security_settings_read" ON public.security_settings;
CREATE POLICY "security_settings_read" ON public.security_settings
  FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.security_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.security_settings TO authenticated;

/** Did the caller pass the second sign-in step in this session? */
CREATE OR REPLACE FUNCTION public.fn_session_has_mfa()
RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', '') = 'aal2';
$$;
REVOKE ALL ON FUNCTION public.fn_session_has_mfa() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_session_has_mfa() TO authenticated;

-- is_admin(): as before, plus the second step when the setting is on. The
-- check applies to the caller asking about themselves, which is how every
-- policy and function uses it. Asking about someone else (a list of admins to
-- notify, the last-admin count) answers from the role alone.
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

/** Switch the admin second step on or off. Turning it on needs a session that has passed it. */
CREATE OR REPLACE FUNCTION public.set_require_admin_mfa(p_on boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles
                  WHERE user_id = auth.uid() AND role = 'admin' AND role_status = 'approved') THEN
    RAISE EXCEPTION 'Only an admin can change sign-in security.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT public.fn_session_has_mfa() THEN
    RAISE EXCEPTION 'Set up the second sign-in step on your own account, and sign in with it, before changing this.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.security_settings
     SET require_admin_mfa = COALESCE(p_on, false), updated_by = auth.uid(), updated_at = now()
   WHERE id = 1;
  RETURN COALESCE(p_on, false);
END;
$$;
REVOKE ALL ON FUNCTION public.set_require_admin_mfa(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_require_admin_mfa(boolean) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. One permission rule for screens and database
-- ─────────────────────────────────────────────────────────────────────────────
-- A person's own setting for an area decides, whether it gives more or less
-- than the department. With no setting of their own, the department decides.
-- Same order as hasPermission() in src/hooks/useRoles.tsx.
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

DROP POLICY IF EXISTS "user_permissions_read" ON public.user_permissions;
CREATE POLICY "user_permissions_read" ON public.user_permissions
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT public.is_admin((SELECT auth.uid()))));
DROP POLICY IF EXISTS "user_permissions_admin_write" ON public.user_permissions;
CREATE POLICY "user_permissions_admin_write" ON public.user_permissions
  FOR ALL TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Rules on changing a login
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_approved_admins_other_than(p_user uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::int FROM public.user_roles
   WHERE role = 'admin' AND role_status = 'approved' AND user_id IS DISTINCT FROM p_user;
$$;
REVOKE ALL ON FUNCTION public.fn_approved_admins_other_than(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_guard_user_role()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid      uuid := auth.uid();
  was_admin  boolean := OLD.role::text = 'admin' AND OLD.role_status = 'approved';
  still_admin boolean := TG_OP = 'UPDATE' AND NEW.role::text = 'admin' AND NEW.role_status = 'approved';
BEGIN
  -- v_uid is null in the SQL editor and for the service role: no person to hold to the rule.
  IF v_uid IS NOT NULL AND OLD.user_id = v_uid THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'You cannot remove your own access.' USING ERRCODE = 'insufficient_privilege';
    ELSIF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.role_status IS DISTINCT FROM OLD.role_status
       OR NEW.department_id IS DISTINCT FROM OLD.department_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'You cannot change your own role, status or department. Ask another admin.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  IF was_admin AND NOT still_admin AND public.fn_approved_admins_other_than(OLD.user_id) = 0 THEN
    RAISE EXCEPTION 'This is the only admin. Make someone else an admin first.' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;

  -- Keep the "disabled" stamp in step with the status, however it was changed.
  IF NEW.role_status IN ('disabled', 'rejected') AND OLD.role_status IS DISTINCT FROM NEW.role_status THEN
    NEW.disabled_at := COALESCE(NEW.disabled_at, now());
    NEW.disabled_by := COALESCE(NEW.disabled_by, v_uid);
  ELSIF NEW.role_status IN ('approved', 'pending') AND OLD.role_status IN ('disabled', 'rejected') THEN
    NEW.disabled_at := NULL; NEW.disabled_by := NULL; NEW.disabled_reason := NULL;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_user_role ON public.user_roles;
CREATE TRIGGER trg_guard_user_role
  BEFORE UPDATE OR DELETE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_user_role();

/**
 * End a person's sessions and stop (or allow again) new sign-ins in Supabase
 * Auth. Returns what it managed to do. The data rules do not depend on this:
 * a status other than 'approved' already refuses every read and write.
 */
CREATE OR REPLACE FUNCTION public.fn_set_auth_block(p_user uuid, p_block boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_sessions boolean := false; v_banned boolean := false;
BEGIN
  IF p_block THEN
    BEGIN
      -- Refresh tokens go with their session (ON DELETE CASCADE).
      EXECUTE 'DELETE FROM auth.sessions WHERE user_id = $1' USING p_user;
      v_sessions := true;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Could not end sessions for %: %', p_user, SQLERRM;
    END;
  END IF;
  BEGIN
    EXECUTE 'UPDATE auth.users SET banned_until = $2 WHERE id = $1'
      USING p_user, CASE WHEN p_block THEN 'infinity'::timestamptz END;
    v_banned := true;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Could not % sign-in for %: %', CASE WHEN p_block THEN 'block' ELSE 'unblock' END, p_user, SQLERRM;
  END;
  RETURN jsonb_build_object('sessions_ended', v_sessions, 'sign_in_updated', v_banned);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_set_auth_block(uuid, boolean) FROM PUBLIC, anon, authenticated;

/** Disable a login (a leaver, a compromised account) or reject a sign-up. The account and its history are kept. */
CREATE OR REPLACE FUNCTION public.disable_user(p_user uuid, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.user_roles%ROWTYPE; v_status text;
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only an admin can disable a login.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_user = auth.uid() THEN
    RAISE EXCEPTION 'You cannot disable your own login.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM public.user_roles WHERE user_id = p_user FOR UPDATE;
  -- A sign-up that was never approved is rejected; anyone else is disabled.
  v_status := CASE WHEN FOUND AND r.role_status IN ('pending', 'rejected') THEN 'rejected' ELSE 'disabled' END;

  IF FOUND THEN
    UPDATE public.user_roles
       SET role_status = v_status, disabled_at = now(), disabled_by = auth.uid(),
           disabled_reason = NULLIF(btrim(p_reason), '')
     WHERE user_id = p_user;
  ELSE
    -- An account with no role row can do nothing, but give it one so the
    -- status shows and the record says who shut it and when.
    INSERT INTO public.user_roles (user_id, role, role_status, disabled_at, disabled_by, disabled_reason)
    VALUES (p_user, 'employee', 'disabled', now(), auth.uid(), NULLIF(btrim(p_reason), ''));
  END IF;
  RETURN public.fn_set_auth_block(p_user, true) || jsonb_build_object('status', v_status);
END;
$$;
REVOKE ALL ON FUNCTION public.disable_user(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.disable_user(uuid, text) TO authenticated;

/** Let a disabled or rejected login back in. A sign-up that never verified its email stays waiting. */
CREATE OR REPLACE FUNCTION public.enable_user(p_user uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only an admin can enable a login.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.user_roles SET role_status = 'approved', assigned_by = auth.uid(), assigned_at = now()
   WHERE user_id = p_user AND role_status IN ('disabled', 'rejected');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That login is not disabled.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN public.fn_set_auth_block(p_user, false) || jsonb_build_object('status', 'approved');
END;
$$;
REVOKE ALL ON FUNCTION public.enable_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enable_user(uuid) TO authenticated;

-- Marking a staff record as left disables the linked login in the same step.
-- Reinstating the staff record does not enable it again: that is an admin's
-- decision, made in People & access.
DO $$
BEGIN
  IF to_regclass('public.staff_profiles') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'public' AND table_name = 'staff_profiles' AND column_name = 'employment_status') THEN
    RAISE NOTICE 'staff_profiles.employment_status not found: leaver trigger skipped.';
    RETURN;
  END IF;

  CREATE OR REPLACE FUNCTION public.fn_leaver_disables_login()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
  DECLARE v_role text; v_status text;
  BEGIN
    IF NEW.linked_user_id IS NULL OR NEW.employment_status IS DISTINCT FROM 'inactive'
       OR OLD.employment_status IS NOT DISTINCT FROM 'inactive' THEN
      RETURN NEW;
    END IF;
    SELECT role::text, role_status INTO v_role, v_status FROM public.user_roles WHERE user_id = NEW.linked_user_id;
    IF NOT FOUND OR v_status IN ('disabled', 'rejected') THEN RETURN NEW; END IF;
    IF NEW.linked_user_id = auth.uid() THEN
      RAISE EXCEPTION 'You cannot mark your own staff record as left.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_role = 'admin' AND v_status = 'approved'
       AND public.fn_approved_admins_other_than(NEW.linked_user_id) = 0 THEN
      RAISE EXCEPTION 'This person is the only admin. Make someone else an admin before marking them as left.'
        USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.user_roles
       SET role_status = 'disabled', disabled_at = now(), disabled_by = auth.uid(),
           disabled_reason = 'Marked as left' || COALESCE(' on ' || NEW.exit_date::text, '')
     WHERE user_id = NEW.linked_user_id;
    PERFORM public.fn_set_auth_block(NEW.linked_user_id, true);
    RETURN NEW;
  END;
  $f$;

  DROP TRIGGER IF EXISTS trg_leaver_disables_login ON public.staff_profiles;
  CREATE TRIGGER trg_leaver_disables_login
    AFTER UPDATE OF employment_status ON public.staff_profiles
    FOR EACH ROW EXECUTE FUNCTION public.fn_leaver_disables_login();
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Cancelling an issued invoice
-- ─────────────────────────────────────────────────────────────────────────────
-- The update policy lets the person who created a document change it, so a
-- login with only the Create level could cancel an invoice it had issued. A
-- quotation is still the creator's to withdraw.
DO $$
BEGIN
  IF to_regclass('public.invoices') IS NULL THEN RETURN; END IF;

  CREATE OR REPLACE FUNCTION public.fn_guard_invoice_cancel()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
  BEGIN
    IF OLD.status = 'invoice' AND NEW.status = 'cancelled' AND auth.uid() IS NOT NULL
       AND NOT public.is_admin(auth.uid())
       AND NOT public.has_department_permission(auth.uid(), 'invoices', 'update') THEN
      RAISE EXCEPTION 'Cancelling an issued invoice needs Full control of invoices. Ask Finance to cancel it or raise a credit note.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END;
  $f$;

  DROP TRIGGER IF EXISTS trg_guard_invoice_cancel ON public.invoices;
  CREATE TRIGGER trg_guard_invoice_cancel
    BEFORE UPDATE OF status ON public.invoices
    FOR EACH ROW EXECUTE FUNCTION public.fn_guard_invoice_cancel();
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Audit log: access changes, exports, and a feed for the screen
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.audit_log DROP CONSTRAINT IF EXISTS audit_log_action_check;
ALTER TABLE public.audit_log ADD CONSTRAINT audit_log_action_check
  CHECK (action IN ('INSERT', 'UPDATE', 'DELETE', 'EXPORT'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_roles', 'user_permissions', 'department_permissions', 'departments', 'security_settings'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%s ON public.%I', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_audit_%s AFTER INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.fn_audit_row()', t, t);
  END LOOP;
END $$;

-- security_settings has an integer key, so fn_audit_row()'s uuid cast of "id"
-- would fail on it. Take the id only when it is a uuid.
CREATE OR REPLACE FUNCTION public.fn_audit_row()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := COALESCE(to_jsonb(NEW) ->> 'id', to_jsonb(OLD) ->> 'id');
BEGIN
  INSERT INTO public.audit_log (table_name, record_id, action, actor, old_data, new_data)
  VALUES (
    TG_TABLE_NAME,
    CASE WHEN v_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v_id::uuid END,
    TG_OP,
    auth.uid(),
    CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END,
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END
  );
  RETURN COALESCE(NEW, OLD);
END;
$$;

/** Record that the caller exported a table. Called by the export menu just before the file is made. */
CREATE OR REPLACE FUNCTION public.log_export(p_what text, p_format text, p_rows integer DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_is_approved_user(auth.uid()) THEN
    RAISE EXCEPTION 'Sign in to export.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.audit_log (table_name, action, actor, new_data)
  VALUES ('export', 'EXPORT', auth.uid(),
          jsonb_build_object('what', left(COALESCE(p_what, ''), 200),
                             'format', left(COALESCE(p_format, ''), 10),
                             'rows', p_rows));
END;
$$;
REVOKE ALL ON FUNCTION public.log_export(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_export(text, text, integer) TO authenticated;

/**
 * The audit log, newest first, with names. p_area narrows it:
 *   access    roles, departments, personal access, sign-in security
 *   approvals a status change on an expense, leave request, attendance week,
 *             stock request, production run or payroll record
 *   voids     a cancellation or a deletion of a financial document
 *   exports   exports
 * Only the fields that changed are returned for an update, so a salary or a
 * bank number that did not change is not sent to the screen.
 */
CREATE OR REPLACE FUNCTION public.fn_audit_feed(
  p_area   text DEFAULT 'all',
  p_from   timestamptz DEFAULT NULL,
  p_to     timestamptz DEFAULT NULL,
  p_before bigint DEFAULT NULL,
  p_limit  integer DEFAULT 100
)
RETURNS TABLE (id bigint, occurred_at timestamptz, table_name text, record_id uuid, action text,
               actor uuid, actor_name text, subject_user uuid, subject_name text,
               old_data jsonb, new_data jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to the audit log.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH picked AS (
    SELECT al.*
      FROM public.audit_log al
     WHERE (p_before IS NULL OR al.id < p_before)
       AND (p_from IS NULL OR al.occurred_at >= p_from)
       AND (p_to IS NULL OR al.occurred_at < p_to)
       AND CASE COALESCE(p_area, 'all')
             WHEN 'access'    THEN al.table_name IN ('user_roles', 'user_permissions', 'department_permissions', 'departments', 'security_settings')
             WHEN 'exports'   THEN al.action = 'EXPORT'
             WHEN 'approvals' THEN al.action = 'UPDATE'
                                   AND (al.old_data ->> 'status') IS DISTINCT FROM (al.new_data ->> 'status')
                                   AND (al.new_data ->> 'status') IN ('approved', 'rejected', 'paid', 'published', 'fulfilled')
             WHEN 'voids'     THEN (al.action = 'DELETE' AND al.table_name NOT IN ('user_permissions', 'department_permissions'))
                                   OR (al.action = 'UPDATE' AND (
                                         ((al.old_data ->> 'status') IS DISTINCT FROM (al.new_data ->> 'status')
                                            AND (al.new_data ->> 'status') IN ('cancelled', 'void', 'voided', 'reversed'))
                                         OR ((al.old_data ->> 'cancelled_at') IS NULL AND (al.new_data ->> 'cancelled_at') IS NOT NULL)))
             ELSE true
           END
     ORDER BY al.id DESC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
  ),
  shaped AS (
    SELECT p.*,
           -- Who the row is about, when it is about a login.
           CASE WHEN p.table_name IN ('user_roles', 'user_permissions')
                THEN COALESCE(p.new_data ->> 'user_id', p.old_data ->> 'user_id')::uuid END AS subj,
           CASE WHEN p.action = 'UPDATE' THEN
             (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
                FROM jsonb_each(p.old_data) e
               WHERE e.value IS DISTINCT FROM p.new_data -> e.key
                 AND e.key NOT IN ('updated_at', 'assigned_at'))
           ELSE p.old_data END AS old_d,
           CASE WHEN p.action = 'UPDATE' THEN
             (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
                FROM jsonb_each(p.new_data) e
               WHERE e.value IS DISTINCT FROM p.old_data -> e.key
                 AND e.key NOT IN ('updated_at', 'assigned_at'))
           ELSE p.new_data END AS new_d
      FROM picked p
  )
  SELECT s.id, s.occurred_at, s.table_name, s.record_id, s.action,
         s.actor, COALESCE(sa.full_name, pa.full_name), s.subj, COALESCE(ss.full_name, ps.full_name),
         s.old_d, s.new_d
    FROM shaped s
    LEFT JOIN public.profiles pa ON pa.user_id = s.actor
    LEFT JOIN public.profiles ps ON ps.user_id = s.subj
    LEFT JOIN LATERAL (SELECT sp.full_name FROM public.staff_profiles sp WHERE sp.linked_user_id = s.actor LIMIT 1) sa ON true
    LEFT JOIN LATERAL (SELECT sp.full_name FROM public.staff_profiles sp WHERE sp.linked_user_id = s.subj LIMIT 1) ss ON true
   ORDER BY s.id DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_audit_feed(text, timestamptz, timestamptz, bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_audit_feed(text, timestamptz, timestamptz, bigint, integer) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ── Verify ───────────────────────────────────────────────────────────────────
-- The helper can reach Supabase Auth. Run on a test login, never your own.
-- Expect {"sessions_ended": true, "sign_in_updated": true}; then undo it.
--
--   SELECT public.fn_set_auth_block('<test user id>', true);
--   SELECT public.fn_set_auth_block('<test user id>', false);
--
-- If either is false, the role that owns the function cannot write to the auth
-- schema. Disabled people are still refused all data; to stop the sign-in
-- itself, ban them in Supabase > Authentication > Users.
--
-- Status values in use. Anything other than the four names needs correcting,
-- then: ALTER TABLE public.user_roles VALIDATE CONSTRAINT user_roles_role_status_check;
--
--   SELECT role_status, count(*) FROM public.user_roles GROUP BY 1;
--
-- People whose own setting now decides an area differently from their
-- department. Read this list with the Owner before and after applying.
--
--   SELECT p.full_name, up.module_name,
--          up.can_view AS own_view, up.can_create AS own_add, up.can_update AS own_edit, up.can_delete AS own_delete,
--          dp.can_view AS dept_view, dp.can_create AS dept_add, dp.can_update AS dept_edit, dp.can_delete AS dept_delete
--     FROM public.user_permissions up
--     JOIN public.user_roles ur ON ur.user_id = up.user_id
--     LEFT JOIN public.profiles p ON p.user_id = up.user_id
--     LEFT JOIN public.department_permissions dp
--            ON dp.department_id = ur.department_id AND dp.module_name = up.module_name
--    WHERE (up.can_view, up.can_create, up.can_update, up.can_delete)
--          IS DISTINCT FROM (COALESCE(dp.can_view, false), COALESCE(dp.can_create, false),
--                            COALESCE(dp.can_update, false), COALESCE(dp.can_delete, false))
--    ORDER BY 1, 2;
--
-- Staff already marked as left whose login is still open (the trigger acts on
-- new changes only). Disable each from People & access.
--
--   SELECT sp.full_name, sp.exit_date, ur.role, ur.role_status
--     FROM public.staff_profiles sp JOIN public.user_roles ur ON ur.user_id = sp.linked_user_id
--    WHERE sp.employment_status = 'inactive' AND ur.role_status = 'approved';
--
-- Emergency: an admin lost their authenticator and the second step is required.
-- In the SQL editor:
--
--   UPDATE public.security_settings SET require_admin_mfa = false WHERE id = 1;
