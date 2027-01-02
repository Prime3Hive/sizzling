-- ═════════════════════════════════════════════════════════════════════════════
-- START-UP AND HOME IN ONE CALL EACH (2027-01-02), fix guide DEV-19 and DEV-21
--
--   DEV-19  fn_startup(): the signed-in person's role row, department, both
--           permission sets, what fn_my_access() answers, whether admins need
--           the second sign-in step, and their staff profile. The app asked
--           for these in four rounds, one after another, before any page
--           could ask for its own data.
--   DEV-21  fn_home_summary(): Home's tiles, six-month revenue series and
--           low-stock line. Every figure comes from a function another screen
--           already uses (fn_profit_and_loss, fn_cash_collected,
--           fn_receivables_summary), so Home cannot drift from Finance.
--
-- Both only read. Each part of fn_home_summary is null for someone who may
-- not see it. The app works without this migration: it falls back to the
-- separate requests.
--
-- Needs 20270102100000_launch_fixes.sql (fn_receivables_summary) first.
-- Safe to run more than once.
-- Rollback: supabase/rollbacks/20270102200000_startup_and_home.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 1. DEV-19: everything the app reads at start-up ──────────────────────────
-- SECURITY DEFINER, and every part is tied to auth.uid(): nobody can ask for
-- another person's role, permissions or profile through it.

CREATE OR REPLACE FUNCTION public.fn_startup()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid    uuid := auth.uid();
  v_role   public.user_roles%ROWTYPE;
  v_access jsonb;
  v_mfa    boolean := false;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO v_role FROM public.user_roles WHERE user_id = v_uid LIMIT 1;

  -- The role tables and the security settings arrived in later migrations.
  IF to_regproc('public.fn_my_access') IS NOT NULL THEN
    EXECUTE 'SELECT public.fn_my_access()' INTO v_access;
  END IF;
  IF to_regclass('public.security_settings') IS NOT NULL THEN
    EXECUTE 'SELECT COALESCE((SELECT require_admin_mfa FROM public.security_settings WHERE id = 1), false)' INTO v_mfa;
  END IF;

  RETURN jsonb_build_object(
    'user_role', CASE WHEN v_role.user_id IS NULL THEN NULL ELSE to_jsonb(v_role) END,
    'department', (SELECT to_jsonb(d) FROM public.departments d WHERE d.id = v_role.department_id),
    'department_permissions', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('module_name', dp.module_name::text, 'can_view', dp.can_view,
               'can_create', dp.can_create, 'can_update', dp.can_update, 'can_delete', dp.can_delete))
        FROM public.department_permissions dp WHERE dp.department_id = v_role.department_id), '[]'::jsonb),
    'user_permissions', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('module_name', up.module_name::text, 'can_view', up.can_view,
               'can_create', up.can_create, 'can_update', up.can_update, 'can_delete', up.can_delete))
        FROM public.user_permissions up WHERE up.user_id = v_uid), '[]'::jsonb),
    'access', v_access,
    'require_admin_mfa', COALESCE(v_mfa, false),
    'staff_profile', (
      SELECT jsonb_build_object('id', sp.id, 'full_name', sp.full_name::text, 'position', sp.position::text,
               'department', (SELECT d.name::text FROM public.departments d WHERE d.id = sp.department_id))
        FROM public.staff_profiles sp WHERE sp.linked_user_id = v_uid LIMIT 1)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_startup() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_startup() TO authenticated;

-- ── 2. DEV-21: Home's figures ────────────────────────────────────────────────
-- "to_date" and "last_to_date" are the month so far and the same days of last
-- month, so the change badge compares like with like (DEV-08). Dates are
-- Lagos dates.

CREATE OR REPLACE FUNCTION public.fn_home_summary()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid        uuid := auth.uid();
  v_today      date := (now() AT TIME ZONE 'Africa/Lagos')::date;
  v_month      date := date_trunc('month', (now() AT TIME ZONE 'Africa/Lagos'))::date;
  v_six        date;
  v_last_start date;
  v_last_same  date;
  v_roles      boolean := false;
  v_finance    jsonb;
  v_payroll    jsonb;
  v_stock      jsonb;
  v_ok         boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  v_six        := (v_month - interval '5 months')::date;
  v_last_start := (v_month - interval '1 month')::date;
  -- The 31st against a 30-day month stops at that month's last day.
  v_last_same  := LEAST(v_last_start + (v_today - v_month), v_month - 1);
  IF to_regproc('public.fn_access_mode') IS NOT NULL THEN
    EXECUTE 'SELECT public.fn_access_mode() = ''roles''' INTO v_roles;
  END IF;

  IF public.fn_can_read_finance(v_uid) THEN
    v_finance := jsonb_build_object(
      'months', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('month', p.month, 'revenue', p.revenue,
                 'cost', p.cogs + p.opex + p.payroll + p.commission) ORDER BY p.month)
          FROM public.fn_profit_and_loss(v_six, v_today) p), '[]'::jsonb),
      'to_date', (
        SELECT jsonb_build_object('revenue', COALESCE(sum(p.revenue), 0),
                 'cost', COALESCE(sum(p.cogs + p.opex + p.payroll + p.commission), 0))
          FROM public.fn_profit_and_loss(v_month, v_today) p),
      'last_to_date', (
        SELECT jsonb_build_object('revenue', COALESCE(sum(p.revenue), 0),
                 'cost', COALESCE(sum(p.cogs + p.opex + p.payroll + p.commission), 0))
          FROM public.fn_profit_and_loss(v_last_start, v_last_same) p),
      'cash', public.fn_cash_collected(v_month, v_today),
      'receivables', (SELECT to_jsonb(r) FROM public.fn_receivables_summary() r));
  END IF;

  -- Payroll waiting to be paid: for those who may see payroll.
  IF v_roles THEN EXECUTE 'SELECT public.fn_can_all($1, ''payroll'', ''view'')' INTO v_ok USING v_uid;
  ELSE v_ok := public.is_admin(v_uid); END IF;
  IF v_ok THEN
    SELECT jsonb_build_object('pending_amount', COALESCE(sum(pr.net_pay), 0), 'pending_count', count(*))
      INTO v_payroll
      FROM public.payroll_records pr
     WHERE pr.status = 'pending' AND pr.cancelled_at IS NULL;
  END IF;

  -- Items at or below their reorder level. An item with no reorder level is
  -- not tracked and never counts (src/lib/stockStatus.ts).
  IF v_roles THEN EXECUTE 'SELECT public.fn_can($1, ''item'', ''view'')' INTO v_ok USING v_uid;
  ELSE v_ok := public.is_admin(v_uid) OR public.has_department_permission(v_uid, 'inventory', 'view'); END IF;
  IF v_ok THEN
    WITH low AS (
      SELECT s.name::text AS name FROM public.skus s
       WHERE NOT COALESCE(s.is_archived, false)
         AND COALESCE(s.reorder_level, 0) > 0
         AND COALESCE(s.stock_quantity, 0) <= s.reorder_level)
    SELECT jsonb_build_object(
             'low_count', (SELECT count(*) FROM low),
             'low_names', COALESCE((SELECT jsonb_agg(f.name ORDER BY f.name)
                                      FROM (SELECT name FROM low ORDER BY name LIMIT 3) f), '[]'::jsonb))
      INTO v_stock;
  END IF;

  RETURN jsonb_build_object('today', v_today, 'finance', v_finance, 'payroll', v_payroll, 'stock', v_stock);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_home_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_home_summary() TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
