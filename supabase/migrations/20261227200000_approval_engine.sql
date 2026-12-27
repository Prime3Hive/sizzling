-- ═════════════════════════════════════════════════════════════════════════════
-- APPROVAL ENGINE (2026-12-27): fix document v2, G8, G9, G10
--
-- Needs 20261227100000_role_model.sql first.
--
-- One rule for every approval: fn_may_approve(approver, resource, amount,
-- preparer). The approver must hold <resource>.approve (or be the preparer's
-- department head, for claims, leave and attendance), must not be the
-- preparer, and their tier must cover the amount (approval_limits). A stand-in
-- named by an approver for today's date carries that approver's authority, and
-- the approval is marked as delegated. Every approval is written to
-- approval_records with preparer, approver, amount and tier.
--
-- How strictly it applies follows access_settings.mode (fn_enforce):
--   legacy  nothing is refused or recorded as a breach.
--   shadow  nothing is refused; each breach is noted in access_shadow_log.
--   roles   a breach is refused.
--
-- Three holes are closed in EVERY mode, because they are open today:
--   * An expense could be inserted already "approved" by someone who may not
--     approve. It is now saved as pending.
--   * A stock request could be approved by its own requester through the API,
--     and leave could be inserted already approved. Both are refused.
--   * Any active login could create, change or delete any purchase order or
--     goods received note. Now: admin, manager, or Inventory: Record.
--
-- Workflows
--   expenses          approver is not the maker; tier by amount
--   leave             approver is not the requester
--   attendance week   approver is not the person who marked or submitted it
--   stock request     approver is not the requester; the approver cannot issue
--   production run    approver is not the recorder (admins included)
--   purchase order    new step: approve before it is sent; tier by total;
--                     goods are received by someone other than its creator
--   payroll           new step: Owner approves; paid by someone other than
--                     the person who prepared it
--   supplier payment  new step: approve before paying; payer is not approver
--   journal           new: prepared as a request, posted when approved
--   stock correction  new: requested, posted when someone else approves
--   credit note       issued only by someone whose tier covers the amount
--
-- Safe to run more than once.
-- Rollback: supabase/rollbacks/20261227200000_approval_engine.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.fn_enforce(text,text)') IS NULL THEN
    RAISE EXCEPTION 'Apply 20261227100000_role_model.sql first.';
  END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. The rule
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.approval_records (
  id             bigserial     PRIMARY KEY,
  resource       text          NOT NULL,
  record_id      uuid,
  amount         numeric(14,2),
  tier           integer,
  prepared_by    uuid,
  approved_by    uuid,
  -- Set when the approver acted as someone's stand-in.
  delegated_from uuid,
  -- false: allowed because the mode was legacy or shadow, though the rule said no.
  within_rules   boolean       NOT NULL DEFAULT true,
  note           text,
  decided_at     timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_approval_records_record ON public.approval_records(resource, record_id);
ALTER TABLE public.approval_records ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS approval_records_read ON public.approval_records;
CREATE POLICY approval_records_read ON public.approval_records FOR SELECT TO authenticated
  USING (prepared_by = (SELECT auth.uid()) OR approved_by = (SELECT auth.uid())
         OR (SELECT public.is_admin((SELECT auth.uid()))) OR (SELECT public.fn_can((SELECT auth.uid()), 'audit_log', 'view')));
REVOKE ALL ON public.approval_records FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.approval_records TO authenticated;

/** The tier an amount needs. No amount: the lowest. */
CREATE OR REPLACE FUNCTION public.fn_approval_tier(_amount numeric)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT min(tier) FROM public.approval_limits
      WHERE _amount IS NULL OR max_amount IS NULL OR abs(_amount) <= max_amount), 1);
$$;
REVOKE ALL ON FUNCTION public.fn_approval_tier(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_approval_tier(numeric) TO authenticated;

/** The highest tier a person may decide for a resource, in their own right. 0: none. */
CREATE OR REPLACE FUNCTION public.fn_own_approval_tier(_user uuid, _resource text, _preparer uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT GREATEST(
    COALESCE((SELECT max(GREATEST(r.approval_tier, 1))
                FROM public.fn_user_role_keys(_user) k
                JOIN public.rbac_roles r ON r.key = k
                JOIN public.rbac_role_permissions rp ON rp.role_key = k AND rp.permission_key = _resource || '.approve'), 0),
    -- A department head decides their own team's claims, leave, attendance and scores, at the first tier.
    CASE WHEN _resource IN ('expense', 'leave', 'attendance', 'kpi')
              AND public.fn_is_department_head_of(_user, _preparer) THEN 1 ELSE 0 END);
$$;
REVOKE ALL ON FUNCTION public.fn_own_approval_tier(uuid, text, uuid) FROM PUBLIC, anon, authenticated;

/**
 * May this person approve this? Returns {ok, reason, tier, delegated_from}.
 * Answers by the new roles whatever the mode; fn_enforce decides what a "no" does.
 */
CREATE OR REPLACE FUNCTION public.fn_may_approve(_approver uuid, _resource text, _amount numeric, _preparer uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_need int := public.fn_approval_tier(_amount); v_own int; v_from uuid; v_label text;
BEGIN
  IF _approver IS NULL THEN RETURN jsonb_build_object('ok', true, 'tier', v_need); END IF;   -- SQL editor
  IF _approver = _preparer THEN
    RETURN jsonb_build_object('ok', false, 'tier', v_need,
      'reason', 'Someone other than the person who prepared this must approve it.');
  END IF;

  v_own := public.fn_own_approval_tier(_approver, _resource, _preparer);
  IF v_own >= v_need THEN RETURN jsonb_build_object('ok', true, 'tier', v_need); END IF;

  -- Standing in for someone who could, and who is not the preparer.
  SELECT d.approver INTO v_from
    FROM public.approval_delegations d
   WHERE d.delegate = _approver AND d.cancelled_at IS NULL
     AND current_date BETWEEN d.starts_on AND d.ends_on
     AND d.approver IS DISTINCT FROM _preparer
     AND public.fn_own_approval_tier(d.approver, _resource, _preparer) >= v_need
   ORDER BY d.created_at DESC LIMIT 1;
  IF v_from IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'tier', v_need, 'delegated_from', v_from);
  END IF;

  SELECT approver INTO v_label FROM public.approval_limits WHERE tier = v_need;
  RETURN jsonb_build_object('ok', false, 'tier', v_need, 'reason',
    CASE WHEN v_own = 0 THEN 'You do not have permission to approve this.'
         ELSE 'This is above your approval limit. It needs: ' || COALESCE(v_label, 'a higher approver') || '.' END);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_may_approve(uuid, text, numeric, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_may_approve(uuid, text, numeric, uuid) TO authenticated;

/** Apply the rule to an approval that is happening now, and record it. */
CREATE OR REPLACE FUNCTION public.fn_engine_approve(_resource text, _record uuid, _amount numeric, _preparer uuid, _note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid(); v jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;
  v := public.fn_may_approve(v_uid, _resource, _amount, _preparer);
  IF NOT (v ->> 'ok')::boolean THEN
    PERFORM public.fn_enforce(_resource || ':approve', v ->> 'reason');   -- raises in roles mode
  END IF;
  INSERT INTO public.approval_records (resource, record_id, amount, tier, prepared_by, approved_by, delegated_from, within_rules, note)
  VALUES (_resource, _record, _amount, (v ->> 'tier')::int, _preparer, v_uid,
          NULLIF(v ->> 'delegated_from', '')::uuid, (v ->> 'ok')::boolean, NULLIF(btrim(_note), ''));
END;
$$;
REVOKE ALL ON FUNCTION public.fn_engine_approve(text, uuid, numeric, uuid, text) FROM PUBLIC, anon, authenticated;

/** Who may decide today, before the roles decide: admins, and managers for stock and purchasing. */
CREATE OR REPLACE FUNCTION public.fn_engine_actor_ok(_resource text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN public.fn_access_mode() = 'roles'
    THEN public.fn_own_approval_tier((SELECT auth.uid()), _resource, NULL) > 0
         OR EXISTS (SELECT 1 FROM public.approval_delegations d
                     WHERE d.delegate = (SELECT auth.uid()) AND d.cancelled_at IS NULL
                       AND current_date BETWEEN d.starts_on AND d.ends_on
                       AND public.fn_own_approval_tier(d.approver, _resource, NULL) > 0)
    ELSE public.is_admin((SELECT auth.uid()))
         OR (_resource IN ('stock_request', 'purchase_order', 'stock_adjustment')
             AND EXISTS (SELECT 1 FROM public.user_roles x
                          WHERE x.user_id = (SELECT auth.uid()) AND x.role::text = 'manager' AND x.role_status = 'approved'))
  END;
$$;
REVOKE ALL ON FUNCTION public.fn_engine_actor_ok(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_engine_actor_ok(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_engine_flag(_on boolean)
RETURNS void LANGUAGE sql SET search_path = public AS $$
  SELECT set_config('app.engine_post', CASE WHEN _on THEN '1' ELSE '' END, true);
$$;
REVOKE ALL ON FUNCTION public.fn_engine_flag(boolean) FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Expenses
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.expenses') IS NULL THEN RETURN; END IF;
  ALTER TABLE public.expenses
    ADD COLUMN IF NOT EXISTS created_by   uuid,
    ADD COLUMN IF NOT EXISTS submitted_by uuid;

  CREATE OR REPLACE FUNCTION public.fn_engine_expense()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
  DECLARE
    v_uid   uuid := auth.uid();
    v_src   text := COALESCE(NEW.source, 'capture');
    v_maker uuid := COALESCE(NEW.submitted_by, NEW.created_by, v_uid);
    v_amt   numeric := COALESCE(NEW.amount_minor::numeric / 100, NEW.amount);
    v_mode  text;
  BEGIN
    -- Goods received, bank imports, settlements and corrections are made by
    -- the system from a record that was itself approved.
    IF v_uid IS NULL OR v_src NOT IN ('capture', 'report', 'claim') THEN RETURN NEW; END IF;

    IF TG_OP = 'INSERT' AND COALESCE(NEW.status, 'approved') = 'approved' THEN
      v_mode := public.fn_access_mode();
      -- Saved as approved by someone who cannot approve expenses: it waits. Every mode.
      IF NOT (CASE WHEN v_mode = 'roles' THEN public.fn_own_approval_tier(v_uid, 'expense', v_maker) > 0
                   ELSE public.is_admin(v_uid) END) THEN
        NEW.status := 'pending'; NEW.approved_by := NULL; NEW.approved_at := NULL;
        RETURN NEW;
      END IF;
      -- Their own entry, or one above their limit: in roles mode it waits for someone else.
      IF NOT (public.fn_may_approve(v_uid, 'expense', v_amt, v_maker) ->> 'ok')::boolean THEN
        IF v_mode = 'roles' THEN
          NEW.status := 'pending'; NEW.approved_by := NULL; NEW.approved_at := NULL;
          RETURN NEW;
        END IF;
        PERFORM public.fn_enforce('expense:approve', 'An expense was saved as approved by the person who entered it, or above their limit.');
      END IF;
      NEW.approved_by := COALESCE(NEW.approved_by, v_uid);
      NEW.approved_at := COALESCE(NEW.approved_at, now());
      INSERT INTO public.approval_records (resource, record_id, amount, tier, prepared_by, approved_by, within_rules)
      VALUES ('expense', NEW.id, v_amt, public.fn_approval_tier(v_amt), v_maker, v_uid,
              (public.fn_may_approve(v_uid, 'expense', v_amt, v_maker) ->> 'ok')::boolean);
    ELSIF TG_OP = 'UPDATE' AND NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' THEN
      PERFORM public.fn_engine_approve('expense', NEW.id, v_amt, COALESCE(OLD.submitted_by, OLD.created_by));
    END IF;
    RETURN NEW;
  END;
  $f$;

  -- Sorts before trg_guard_expense_z_approval, which stamps approved_by on update.
  DROP TRIGGER IF EXISTS trg_guard_expense_y_engine ON public.expenses;
  CREATE TRIGGER trg_guard_expense_y_engine
    BEFORE INSERT OR UPDATE ON public.expenses
    FOR EACH ROW EXECUTE FUNCTION public.fn_engine_expense();
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Leave, attendance, stock requests, production
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.staff_leave_requests') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.fn_engine_leave()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
    DECLARE v_uid uuid := auth.uid();
    BEGIN
      IF v_uid IS NULL THEN RETURN NEW; END IF;
      IF TG_OP = 'INSERT' THEN
        -- A request starts as pending, whoever sends it. Every mode.
        IF COALESCE(NEW.status, 'pending') <> 'pending' THEN
          NEW.status := 'pending'; NEW.responded_by := NULL; NEW.responded_at := NULL;
        END IF;
      ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approved', 'rejected') THEN
        NEW.responded_by := v_uid;
        NEW.responded_at := COALESCE(NEW.responded_at, now());
        IF NEW.status = 'approved' THEN
          PERFORM public.fn_engine_approve('leave', NEW.id, NULL, OLD.user_id);
        END IF;
      END IF;
      RETURN NEW;
    END;
    $f$;
    DROP TRIGGER IF EXISTS trg_engine_leave ON public.staff_leave_requests;
    CREATE TRIGGER trg_engine_leave BEFORE INSERT OR UPDATE ON public.staff_leave_requests
      FOR EACH ROW EXECUTE FUNCTION public.fn_engine_leave();
  END IF;

  IF to_regclass('public.attendance_weeks') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.fn_engine_attendance()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
    BEGIN
      IF NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' THEN
        PERFORM public.fn_engine_approve('attendance', NEW.id, NULL, COALESCE(OLD.submitted_by, OLD.prepared_by));
      END IF;
      RETURN NEW;
    END;
    $f$;
    DROP TRIGGER IF EXISTS trg_engine_attendance ON public.attendance_weeks;
    CREATE TRIGGER trg_engine_attendance BEFORE UPDATE ON public.attendance_weeks
      FOR EACH ROW EXECUTE FUNCTION public.fn_engine_attendance();
  END IF;

  IF to_regclass('public.inventory_requests') IS NOT NULL THEN
    ALTER TABLE public.inventory_requests ADD COLUMN IF NOT EXISTS fulfilled_by uuid;

    CREATE OR REPLACE FUNCTION public.fn_engine_stock_request()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
    DECLARE v_uid uuid := auth.uid();
    BEGIN
      IF v_uid IS NULL OR NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;

      IF NEW.status IN ('approved', 'rejected') THEN
        -- The row rule lets a requester edit their own request. It must not let
        -- them decide it. Every mode.
        IF NOT public.fn_engine_actor_ok('stock_request') THEN
          RAISE EXCEPTION 'You do not have permission to decide stock requests.' USING ERRCODE = 'insufficient_privilege';
        END IF;
        NEW.approved_by := v_uid;
        NEW.approved_at := COALESCE(NEW.approved_at, now());
        IF NEW.status = 'approved' THEN
          PERFORM public.fn_engine_approve('stock_request', NEW.id, NULL, OLD.user_id);
        END IF;
      ELSIF NEW.status = 'fulfilled' THEN
        NEW.fulfilled_by := v_uid;
        IF v_uid = OLD.approved_by THEN
          PERFORM public.fn_enforce('stock_request:complete', 'The person who approved a stock request cannot also issue it. Ask the storekeeper.');
        END IF;
      END IF;
      RETURN NEW;
    END;
    $f$;
    DROP TRIGGER IF EXISTS trg_engine_stock_request ON public.inventory_requests;
    CREATE TRIGGER trg_engine_stock_request BEFORE UPDATE ON public.inventory_requests
      FOR EACH ROW EXECUTE FUNCTION public.fn_engine_stock_request();
  END IF;

  IF to_regclass('public.production_runs') IS NOT NULL THEN
    -- approve_production_run() already refuses the recorder, except an admin. This closes the exception.
    CREATE OR REPLACE FUNCTION public.fn_engine_production()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
    BEGIN
      IF NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' THEN
        PERFORM public.fn_engine_approve('production', NEW.id, NULL, OLD.recorded_by);
      END IF;
      RETURN NEW;
    END;
    $f$;
    DROP TRIGGER IF EXISTS trg_engine_production ON public.production_runs;
    CREATE TRIGGER trg_engine_production BEFORE UPDATE ON public.production_runs
      FOR EACH ROW EXECUTE FUNCTION public.fn_engine_production();
  END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Purchasing: approve the order, someone else receives the goods
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE t text; op text;
BEGIN
  IF to_regclass('public.lpos') IS NULL THEN RETURN; END IF;

  ALTER TABLE public.lpos
    ADD COLUMN IF NOT EXISTS approved_by   uuid,
    ADD COLUMN IF NOT EXISTS approved_at   timestamptz,
    ADD COLUMN IF NOT EXISTS approval_note text,
    ADD COLUMN IF NOT EXISTS rejected_at   timestamptz;

  -- Who may write purchasing records at all. Every mode.
  CREATE OR REPLACE FUNCTION public.fn_can_write_purchasing()
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $f$
    SELECT CASE WHEN public.fn_access_mode() = 'roles' THEN
      public.fn_can((SELECT auth.uid()), 'purchase_order', 'create')
      OR public.fn_can((SELECT auth.uid()), 'purchase_order', 'approve')
      OR public.fn_can((SELECT auth.uid()), 'goods_received', 'create')
    ELSE
      public.is_admin((SELECT auth.uid()))
      OR EXISTS (SELECT 1 FROM public.user_roles x
                  WHERE x.user_id = (SELECT auth.uid()) AND x.role::text = 'manager' AND x.role_status = 'approved')
      OR public.has_department_permission((SELECT auth.uid()), 'inventory', 'create')
    END;
  $f$;
  REVOKE ALL ON FUNCTION public.fn_can_write_purchasing() FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.fn_can_write_purchasing() TO authenticated;

  FOREACH t IN ARRAY ARRAY['lpos', 'lpo_items', 'lpo_receipts', 'lpo_receipt_items'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    FOREACH op IN ARRAY ARRAY['insert', 'update', 'delete'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'purchasing_write_' || op, t);
      EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR %s TO authenticated %s ((SELECT public.fn_can_write_purchasing()))',
        'purchasing_write_' || op, t, upper(op), CASE op WHEN 'insert' THEN 'WITH CHECK' ELSE 'USING' END);
    END LOOP;
  END LOOP;

  CREATE OR REPLACE FUNCTION public.fn_engine_lpo()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
  DECLARE v_uid uuid := auth.uid(); v_flag boolean := COALESCE(current_setting('app.engine_post', true), '') = '1';
  BEGIN
    IF v_uid IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'INSERT' THEN
      NEW.created_by := COALESCE(NEW.created_by, v_uid);
      NEW.approved_by := NULL; NEW.approved_at := NULL;
    ELSIF NOT v_flag AND (NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at) THEN
      -- The approval stamp is written by decide_lpo() only.
      NEW.approved_by := OLD.approved_by; NEW.approved_at := OLD.approved_at;
    END IF;

    -- Changing what was approved takes the approval away.
    IF TG_OP = 'UPDATE' AND OLD.approved_by IS NOT NULL AND NOT v_flag
       AND (NEW.total_amount IS DISTINCT FROM OLD.total_amount OR NEW.payee_id IS DISTINCT FROM OLD.payee_id)
       AND OLD.status = 'draft' THEN
      NEW.approved_by := NULL; NEW.approved_at := NULL;
    END IF;

    IF NEW.approved_by IS NULL AND NEW.status IN ('sent', 'received', 'partially_received')
       AND (TG_OP = 'INSERT' OR OLD.status = 'draft') THEN
      PERFORM public.fn_enforce('purchase_order:unapproved', 'This purchase order has not been approved. Ask for approval before sending it.');
    END IF;
    RETURN NEW;
  END;
  $f$;
  DROP TRIGGER IF EXISTS trg_zz_engine_lpo ON public.lpos;
  CREATE TRIGGER trg_zz_engine_lpo BEFORE INSERT OR UPDATE ON public.lpos
    FOR EACH ROW EXECUTE FUNCTION public.fn_engine_lpo();

  IF to_regclass('public.lpo_receipts') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.fn_engine_lpo_receipt()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
    DECLARE v_uid uuid := auth.uid(); l record;
    BEGIN
      IF v_uid IS NULL THEN RETURN NEW; END IF;
      NEW.received_by := v_uid;                       -- not whatever the browser sent
      SELECT created_by, approved_by, status, lpo_number INTO l FROM public.lpos WHERE id = NEW.lpo_id;
      IF l.created_by = v_uid THEN
        PERFORM public.fn_enforce('goods_received:own_order', 'Goods are received by someone other than the person who raised the purchase order.');
      END IF;
      IF l.approved_by IS NULL AND l.status = 'draft' THEN
        PERFORM public.fn_enforce('goods_received:unapproved', 'This purchase order has not been approved, so goods cannot be received against it.');
      END IF;
      RETURN NEW;
    END;
    $f$;
    DROP TRIGGER IF EXISTS trg_engine_lpo_receipt ON public.lpo_receipts;
    CREATE TRIGGER trg_engine_lpo_receipt BEFORE INSERT ON public.lpo_receipts
      FOR EACH ROW EXECUTE FUNCTION public.fn_engine_lpo_receipt();
  END IF;

  IF to_regprocedure('public.fn_audit_row()') IS NOT NULL THEN
    FOREACH t IN ARRAY ARRAY['lpos', 'lpo_receipts'] LOOP
      IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
      EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%s ON public.%I', t, t);
      EXECUTE format('CREATE TRIGGER trg_audit_%s AFTER INSERT OR UPDATE OR DELETE ON public.%I
                        FOR EACH ROW EXECUTE FUNCTION public.fn_audit_row()', t, t);
    END LOOP;
  END IF;
END $$;

/** Approve or refuse a purchase order. Not its creator, and within the approver's limit. */
CREATE OR REPLACE FUNCTION public.decide_lpo(p_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l record;
BEGIN
  IF NOT public.fn_engine_actor_ok('purchase_order') THEN
    RAISE EXCEPTION 'You do not have permission to approve purchase orders.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO l FROM public.lpos WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such purchase order.' USING ERRCODE = 'check_violation'; END IF;
  IF l.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft purchase order can be decided.' USING ERRCODE = 'check_violation'; END IF;
  IF l.approved_by IS NOT NULL AND p_approve THEN RETURN 'approved'; END IF;

  PERFORM public.fn_engine_flag(true);
  IF p_approve THEN
    PERFORM public.fn_engine_approve('purchase_order', p_id, l.total_amount, l.created_by, p_note);
    UPDATE public.lpos SET approved_by = auth.uid(), approved_at = now(), approval_note = NULLIF(btrim(p_note), ''), rejected_at = NULL
     WHERE id = p_id;
  ELSE
    IF length(btrim(COALESCE(p_note, ''))) < 5 THEN
      RAISE EXCEPTION 'Say why it is refused, so the person who raised it can correct it.' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.lpos SET approved_by = NULL, approved_at = NULL, approval_note = btrim(p_note), rejected_at = now() WHERE id = p_id;
  END IF;
  PERFORM public.fn_engine_flag(false);

  IF l.created_by IS NOT NULL AND l.created_by <> auth.uid() THEN
    INSERT INTO public.notifications (user_id, title, message, type, related_id)
    VALUES (l.created_by, 'Purchase order ' || CASE WHEN p_approve THEN 'approved' ELSE 'refused' END,
            COALESCE(l.lpo_number, 'Your purchase order') || CASE WHEN p_approve THEN ' was approved and can be sent.'
              ELSE ' was refused: ' || btrim(p_note) END, 'inventory', p_id);
  END IF;
  RETURN CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;
END;
$$;
REVOKE ALL ON FUNCTION public.decide_lpo(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_lpo(uuid, boolean, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Payroll and supplier payments: approve, then someone else pays
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.payroll_records') IS NOT NULL THEN
    ALTER TABLE public.payroll_records
      ADD COLUMN IF NOT EXISTS approved_by uuid,
      ADD COLUMN IF NOT EXISTS approved_at timestamptz,
      ADD COLUMN IF NOT EXISTS paid_by     uuid;

    CREATE OR REPLACE FUNCTION public.fn_engine_payroll()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
    DECLARE v_uid uuid := auth.uid(); v_flag boolean := COALESCE(current_setting('app.engine_post', true), '') = '1';
    BEGIN
      IF v_uid IS NULL THEN RETURN NEW; END IF;
      IF TG_OP = 'INSERT' THEN
        NEW.approved_by := NULL; NEW.approved_at := NULL; NEW.paid_by := NULL;
        RETURN NEW;
      END IF;
      IF NOT v_flag AND NEW.approved_by IS DISTINCT FROM OLD.approved_by THEN
        NEW.approved_by := OLD.approved_by; NEW.approved_at := OLD.approved_at;
      END IF;
      -- A changed amount is a new thing to approve.
      IF OLD.approved_by IS NOT NULL AND NOT v_flag AND NEW.net_pay IS DISTINCT FROM OLD.net_pay
         AND OLD.status IS DISTINCT FROM 'paid' THEN
        NEW.approved_by := NULL; NEW.approved_at := NULL;
      END IF;
      IF NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid' THEN
        NEW.paid_by := v_uid;
        IF NEW.approved_by IS NULL THEN
          PERFORM public.fn_enforce('payroll:unapproved', 'Payroll is approved by the Owner before it is paid.');
        END IF;
        IF v_uid = OLD.user_id THEN
          PERFORM public.fn_enforce('payroll:self_pay', 'Payroll cannot be paid by the person who prepared it.');
        END IF;
        IF v_uid = NEW.approved_by THEN
          PERFORM public.fn_enforce('payroll:approver_pays', 'Payroll cannot be paid by the person who approved it.');
        END IF;
      END IF;
      RETURN NEW;
    END;
    $f$;
    DROP TRIGGER IF EXISTS trg_engine_payroll ON public.payroll_records;
    CREATE TRIGGER trg_engine_payroll BEFORE INSERT OR UPDATE ON public.payroll_records
      FOR EACH ROW EXECUTE FUNCTION public.fn_engine_payroll();
  END IF;

  IF to_regclass('public.payables') IS NOT NULL THEN
    ALTER TABLE public.payables
      ADD COLUMN IF NOT EXISTS created_by  uuid,
      ADD COLUMN IF NOT EXISTS approved_by uuid,
      ADD COLUMN IF NOT EXISTS approved_at timestamptz,
      ADD COLUMN IF NOT EXISTS paid_by     uuid;

    CREATE OR REPLACE FUNCTION public.fn_engine_payable()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
    DECLARE v_uid uuid := auth.uid(); v_flag boolean := COALESCE(current_setting('app.engine_post', true), '') = '1';
    BEGIN
      IF v_uid IS NULL THEN RETURN NEW; END IF;
      IF NOT v_flag AND NEW.approved_by IS DISTINCT FROM OLD.approved_by THEN
        NEW.approved_by := OLD.approved_by; NEW.approved_at := OLD.approved_at;
      END IF;
      IF NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid' THEN
        NEW.paid_by := v_uid;
        IF NEW.approved_by IS NULL THEN
          PERFORM public.fn_enforce('supplier_payment:unapproved', 'A supplier payment is approved before it is paid.');
        ELSIF v_uid = NEW.approved_by THEN
          PERFORM public.fn_enforce('supplier_payment:approver_pays', 'A supplier payment cannot be paid by the person who approved it.');
        END IF;
      END IF;
      RETURN NEW;
    END;
    $f$;
    DROP TRIGGER IF EXISTS trg_a_engine_payable ON public.payables;
    CREATE TRIGGER trg_a_engine_payable BEFORE UPDATE ON public.payables
      FOR EACH ROW EXECUTE FUNCTION public.fn_engine_payable();
  END IF;
END $$;

/** The Owner approves a payroll run (the rows named). Not rows they prepared. Returns how many were approved. */
CREATE OR REPLACE FUNCTION public.approve_payroll(p_ids uuid[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; n int := 0;
BEGIN
  IF NOT public.fn_engine_actor_ok('payroll') THEN
    RAISE EXCEPTION 'You do not have permission to approve payroll.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.fn_engine_flag(true);
  FOR r IN SELECT id, net_pay, user_id FROM public.payroll_records
            WHERE id = ANY (p_ids) AND approved_by IS NULL AND status IS DISTINCT FROM 'paid' FOR UPDATE
  LOOP
    -- Each payslip is one person's pay; the limit tiers are for purchases and claims, so no amount is passed.
    PERFORM public.fn_engine_approve('payroll', r.id, NULL, r.user_id);
    UPDATE public.payroll_records SET approved_by = auth.uid(), approved_at = now() WHERE id = r.id;
    n := n + 1;
  END LOOP;
  PERFORM public.fn_engine_flag(false);
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.approve_payroll(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_payroll(uuid[]) TO authenticated;

/** Approve a supplier bill for payment. Not the person who entered it; within the approver's limit. */
CREATE OR REPLACE FUNCTION public.approve_payable(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record;
BEGIN
  IF NOT public.fn_engine_actor_ok('supplier_payment') THEN
    RAISE EXCEPTION 'You do not have permission to approve supplier payments.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM public.payables WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.status = 'paid' THEN
    RAISE EXCEPTION 'That bill is not waiting to be paid.' USING ERRCODE = 'check_violation';
  END IF;
  IF r.approved_by IS NOT NULL THEN RETURN; END IF;
  PERFORM public.fn_engine_flag(true);
  PERFORM public.fn_engine_approve('supplier_payment', p_id, r.amount_minor::numeric / 100, r.created_by);
  UPDATE public.payables SET approved_by = auth.uid(), approved_at = now() WHERE id = p_id;
  PERFORM public.fn_engine_flag(false);
END;
$$;
REVOKE ALL ON FUNCTION public.approve_payable(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_payable(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Journals: prepared as a request, posted when someone else approves
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.journal_requests (
  id            uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_date    date          NOT NULL,
  memo          text          NOT NULL CHECK (length(btrim(memo)) >= 3),
  -- [{code, debit, credit, desc}], as fn_post_entry takes them.
  lines         jsonb         NOT NULL,
  total         numeric(14,2) NOT NULL,
  status        text          NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'rejected', 'withdrawn')),
  prepared_by   uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
  prepared_at   timestamptz   NOT NULL DEFAULT now(),
  decided_by    uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at    timestamptz,
  decision_note text
);
CREATE INDEX IF NOT EXISTS idx_journal_requests_status ON public.journal_requests(status);
ALTER TABLE public.journal_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS journal_requests_read ON public.journal_requests;
CREATE POLICY journal_requests_read ON public.journal_requests FOR SELECT TO authenticated
  USING (prepared_by = (SELECT auth.uid()) OR (SELECT public.fn_can_read_finance((SELECT auth.uid()))));
REVOKE ALL ON public.journal_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.journal_requests TO authenticated;

/** Prepare a journal for approval. It must balance and use live accounts. Nothing is posted yet. */
CREATE OR REPLACE FUNCTION public.submit_journal(p_date date, p_memo text, p_lines jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; v_dr numeric; v_cr numeric; v_bad text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_is_finance(auth.uid()) THEN
    RAISE EXCEPTION 'Only Finance can prepare a journal.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_date IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) < 2 THEN
    RAISE EXCEPTION 'A journal needs a date and at least two lines.' USING ERRCODE = 'check_violation';
  END IF;
  IF to_regprocedure('public.fn_books_locked(date)') IS NOT NULL AND public.fn_books_locked(p_date) THEN
    RAISE EXCEPTION 'The books are closed for that date.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(sum((l ->> 'debit')::numeric), 0), COALESCE(sum((l ->> 'credit')::numeric), 0),
         string_agg(l ->> 'code', ', ') FILTER (WHERE NOT EXISTS (
           SELECT 1 FROM public.chart_of_accounts a WHERE a.code = l ->> 'code' AND a.is_active))
    INTO v_dr, v_cr, v_bad
    FROM jsonb_array_elements(p_lines) l;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'Not an account in use: %', v_bad USING ERRCODE = 'check_violation';
  END IF;
  IF v_dr <= 0 OR round(v_dr, 2) <> round(v_cr, 2) THEN
    RAISE EXCEPTION 'The journal does not balance: debits % and credits %.', v_dr, v_cr USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.journal_requests (entry_date, memo, lines, total, prepared_by)
  VALUES (p_date, btrim(p_memo), p_lines, round(v_dr, 2), auth.uid()) RETURNING id INTO v_id;

  INSERT INTO public.notifications (user_id, title, message, type, related_id)
  SELECT DISTINCT ur.user_id, 'Journal to approve', btrim(p_memo) || ' (₦' || to_char(v_dr, 'FM999,999,999,990.00') || ')', 'finance', v_id
    FROM public.rbac_user_roles ur JOIN public.rbac_role_permissions rp ON rp.role_key = ur.role_key
   WHERE rp.permission_key = 'journal.approve' AND ur.user_id <> auth.uid();
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_journal(date, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_journal(date, text, jsonb) TO authenticated;

/** Approve a prepared journal, which posts it, or refuse it with a reason. Not the person who prepared it. */
CREATE OR REPLACE FUNCTION public.decide_journal(p_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.journal_requests%ROWTYPE;
BEGIN
  IF NOT public.fn_engine_actor_ok('journal') THEN
    RAISE EXCEPTION 'You do not have permission to approve journals.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM public.journal_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'pending' THEN
    RAISE EXCEPTION 'That journal is not waiting for a decision.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_approve THEN
    -- The tiers are for spending. A journal moves figures between accounts, so the permission and "not your own" decide.
    PERFORM public.fn_engine_approve('journal', p_id, NULL, r.prepared_by, p_note);
    PERFORM public.fn_engine_flag(true);
    PERFORM public.fn_post_entry(r.entry_date, r.memo, 'manual', r.id, r.lines);
    PERFORM public.fn_engine_flag(false);
  ELSIF length(btrim(COALESCE(p_note, ''))) < 5 THEN
    RAISE EXCEPTION 'Say why it is refused.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.journal_requests
     SET status = CASE WHEN p_approve THEN 'posted' ELSE 'rejected' END,
         decided_by = auth.uid(), decided_at = now(), decision_note = NULLIF(btrim(p_note), '')
   WHERE id = p_id;
  IF r.prepared_by IS NOT NULL AND r.prepared_by <> auth.uid() THEN
    INSERT INTO public.notifications (user_id, title, message, type, related_id)
    VALUES (r.prepared_by, 'Journal ' || CASE WHEN p_approve THEN 'approved and posted' ELSE 'refused' END,
            r.memo || COALESCE(': ' || NULLIF(btrim(p_note), ''), ''), 'finance', p_id);
  END IF;
  RETURN CASE WHEN p_approve THEN 'posted' ELSE 'rejected' END;
END;
$$;
REVOKE ALL ON FUNCTION public.decide_journal(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_journal(uuid, boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.withdraw_journal(p_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.journal_requests SET status = 'withdrawn', decided_at = now()
   WHERE id = p_id AND status = 'pending' AND prepared_by = (SELECT auth.uid());
$$;
REVOKE ALL ON FUNCTION public.withdraw_journal(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.withdraw_journal(uuid) TO authenticated;

DO $$
BEGIN
  IF to_regclass('public.journal_entries') IS NULL THEN RETURN; END IF;
  CREATE OR REPLACE FUNCTION public.fn_engine_journal_direct()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
  BEGIN
    IF NEW.source_type = 'manual' AND auth.uid() IS NOT NULL
       AND COALESCE(current_setting('app.engine_post', true), '') <> '1' THEN
      PERFORM public.fn_enforce('journal:direct', 'A journal is prepared, then posted when someone else approves it.');
    END IF;
    RETURN NEW;
  END;
  $f$;
  DROP TRIGGER IF EXISTS trg_engine_journal_direct ON public.journal_entries;
  CREATE TRIGGER trg_engine_journal_direct BEFORE INSERT ON public.journal_entries
    FOR EACH ROW EXECUTE FUNCTION public.fn_engine_journal_direct();
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Stock corrections: requested, posted when someone else approves
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.stock_adjustment_requests (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The arguments record_stock_movements() will be called with on approval.
  lines         jsonb       NOT NULL,
  note          text        NOT NULL CHECK (length(btrim(note)) >= 10),
  occurred_on   date        NOT NULL DEFAULT current_date,
  summary       text,
  status        text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'rejected', 'withdrawn')),
  requested_by  uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at    timestamptz,
  decision_note text
);
CREATE INDEX IF NOT EXISTS idx_stock_adjustment_requests_status ON public.stock_adjustment_requests(status);
ALTER TABLE public.stock_adjustment_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_adjustment_requests_read ON public.stock_adjustment_requests;
CREATE POLICY stock_adjustment_requests_read ON public.stock_adjustment_requests FOR SELECT TO authenticated
  USING (requested_by = (SELECT auth.uid())
         OR (SELECT public.fn_has_module_permission((SELECT auth.uid()), 'inventory', 'view')));
REVOKE ALL ON public.stock_adjustment_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.stock_adjustment_requests TO authenticated;

/** Ask for a stock correction. The reason is required. Nothing moves until it is approved. */
CREATE OR REPLACE FUNCTION public.request_stock_adjustment(p_lines jsonb, p_note text, p_occurred_on date DEFAULT current_date, p_summary text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT (public.fn_has_module_permission(auth.uid(), 'inventory', 'create')
                                OR public.fn_can(auth.uid(), 'stock_adjustment', 'create')
                                OR public.fn_engine_actor_ok('stock_adjustment')) THEN
    RAISE EXCEPTION 'You do not have permission to request a stock correction.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Add at least one item.' USING ERRCODE = 'check_violation';
  END IF;
  IF length(btrim(COALESCE(p_note, ''))) < 10 THEN
    RAISE EXCEPTION 'Say why the stock is being corrected (at least 10 characters).' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.stock_adjustment_requests (lines, note, occurred_on, summary, requested_by)
  VALUES (p_lines, btrim(p_note), COALESCE(p_occurred_on, current_date), NULLIF(btrim(p_summary), ''), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.request_stock_adjustment(jsonb, text, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_stock_adjustment(jsonb, text, date, text) TO authenticated;

/** Approve a correction, which posts it to stock, or refuse it. Not the person who asked. */
CREATE OR REPLACE FUNCTION public.decide_stock_adjustment(p_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.stock_adjustment_requests%ROWTYPE;
BEGIN
  IF NOT public.fn_engine_actor_ok('stock_adjustment') THEN
    RAISE EXCEPTION 'You do not have permission to approve stock corrections.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM public.stock_adjustment_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'pending' THEN
    RAISE EXCEPTION 'That correction is not waiting for a decision.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_approve THEN
    PERFORM public.fn_engine_approve('stock_adjustment', p_id, NULL, r.requested_by, p_note);
    PERFORM public.fn_engine_flag(true);
    EXECUTE 'SELECT public.record_stock_movements($1, ''adjustment'', $2, $3, NULL, ''manual'', $4)'
      USING r.lines, r.note, r.occurred_on, r.id;
    PERFORM public.fn_engine_flag(false);
  ELSIF length(btrim(COALESCE(p_note, ''))) < 5 THEN
    RAISE EXCEPTION 'Say why it is refused.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.stock_adjustment_requests
     SET status = CASE WHEN p_approve THEN 'posted' ELSE 'rejected' END,
         decided_by = auth.uid(), decided_at = now(), decision_note = NULLIF(btrim(p_note), '')
   WHERE id = p_id;
  IF r.requested_by IS NOT NULL AND r.requested_by <> auth.uid() THEN
    INSERT INTO public.notifications (user_id, title, message, type, related_id)
    VALUES (r.requested_by, 'Stock correction ' || CASE WHEN p_approve THEN 'approved' ELSE 'refused' END,
            COALESCE(r.summary, r.note) || COALESCE(': ' || NULLIF(btrim(p_note), ''), ''), 'inventory', p_id);
  END IF;
  RETURN CASE WHEN p_approve THEN 'posted' ELSE 'rejected' END;
END;
$$;
REVOKE ALL ON FUNCTION public.decide_stock_adjustment(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_stock_adjustment(uuid, boolean, text) TO authenticated;

DO $$
BEGIN
  IF to_regclass('public.inventory_movements') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                     AND table_name = 'inventory_movements' AND column_name = 'movement_type') THEN RETURN; END IF;
  CREATE OR REPLACE FUNCTION public.fn_engine_adjustment_direct()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
  BEGIN
    -- A manual correction. Opening stock, stock takes and reversals have their own reference type.
    IF NEW.movement_type = 'adjustment' AND COALESCE(NEW.reference_type, 'manual') = 'manual'
       AND auth.uid() IS NOT NULL AND COALESCE(current_setting('app.engine_post', true), '') <> '1' THEN
      PERFORM public.fn_enforce('stock_adjustment:direct', 'A stock correction is requested, then posted when someone else approves it.');
    END IF;
    RETURN NEW;
  END;
  $f$;
  DROP TRIGGER IF EXISTS trg_engine_adjustment_direct ON public.inventory_movements;
  CREATE TRIGGER trg_engine_adjustment_direct BEFORE INSERT ON public.inventory_movements
    FOR EACH ROW EXECUTE FUNCTION public.fn_engine_adjustment_direct();
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Credit notes
-- ─────────────────────────────────────────────────────────────────────────────
-- issue_credit_note() posts at once and has no waiting state, so the rule here
-- is authority: the person issuing must be allowed to approve that amount
-- (Finance Manager, or the Owner above the limit). An Accounts Officer asks
-- them to issue it.
DO $$
BEGIN
  IF to_regclass('public.credit_notes') IS NULL THEN RETURN; END IF;
  CREATE OR REPLACE FUNCTION public.fn_engine_credit_note()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
  BEGIN
    PERFORM public.fn_engine_approve('credit_note', NEW.id, NEW.amount, NULL);
    RETURN NEW;
  END;
  $f$;
  DROP TRIGGER IF EXISTS trg_engine_credit_note ON public.credit_notes;
  CREATE TRIGGER trg_engine_credit_note BEFORE INSERT ON public.credit_notes
    FOR EACH ROW EXECUTE FUNCTION public.fn_engine_credit_note();
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 9. What is waiting, and escalation
-- ─────────────────────────────────────────────────────────────────────────────
/**
 * The new approval queues (purchase orders, payroll, supplier payments,
 * journals, stock corrections) that the caller may decide, with the amount,
 * the preparer and the tier. The Inbox adds these to the queues it already has.
 */
CREATE OR REPLACE FUNCTION public.fn_my_approvals()
RETURNS TABLE (kind text, record_id uuid, title text, detail text, amount numeric, tier integer,
               prepared_by uuid, preparer_name text, waiting_since timestamptz, can_decide boolean, why_not text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT public.fn_is_approved_user(v_uid) THEN RETURN; END IF;
  RETURN QUERY
  WITH q AS (
    SELECT 'purchase_order'::text AS kind, l.id AS record_id,
           ('Purchase order ' || COALESCE(l.lpo_number, ''))::text AS title, l.supplier_name::text AS detail,
           l.total_amount::numeric AS amount, l.created_by AS prepared_by, l.created_at::timestamptz AS waiting_since
      FROM public.lpos l
     WHERE l.status = 'draft' AND l.approved_by IS NULL AND l.rejected_at IS NULL
       AND public.fn_engine_actor_ok('purchase_order')
    UNION ALL
    SELECT 'journal', j.id, 'Journal: ' || j.memo, to_char(j.entry_date, 'DD Mon YYYY'), j.total, j.prepared_by, j.prepared_at
      FROM public.journal_requests j
     WHERE j.status = 'pending' AND public.fn_engine_actor_ok('journal')
    UNION ALL
    SELECT 'stock_adjustment', s.id, 'Stock correction', COALESCE(s.summary, s.note), NULL::numeric, s.requested_by, s.requested_at
      FROM public.stock_adjustment_requests s
     WHERE s.status = 'pending' AND public.fn_engine_actor_ok('stock_adjustment')
    UNION ALL
    SELECT 'supplier_payment', p.id, 'Pay ' || COALESCE(p.supplier, 'supplier'), p.description::text,
           p.amount_minor::numeric / 100, p.created_by, p.created_at::timestamptz
      FROM public.payables p
     WHERE p.status = 'unpaid' AND p.approved_by IS NULL AND public.fn_engine_actor_ok('supplier_payment')
  )
  SELECT q.kind, q.record_id, q.title, q.detail, q.amount, public.fn_approval_tier(q.amount),
         q.prepared_by,
         COALESCE((SELECT sp.full_name FROM public.staff_profiles sp WHERE sp.linked_user_id = q.prepared_by LIMIT 1),
                  (SELECT pr.full_name FROM public.profiles pr WHERE pr.user_id = q.prepared_by)),
         q.waiting_since,
         -- Before roles mode the old rules decide, so everything listed can be decided.
         public.fn_access_mode() <> 'roles'
           OR (public.fn_may_approve(v_uid, q.kind, CASE WHEN q.kind IN ('journal', 'stock_adjustment') THEN NULL ELSE q.amount END, q.prepared_by) ->> 'ok')::boolean,
         CASE WHEN public.fn_access_mode() = 'roles'
              THEN public.fn_may_approve(v_uid, q.kind, CASE WHEN q.kind IN ('journal', 'stock_adjustment') THEN NULL ELSE q.amount END, q.prepared_by) ->> 'reason' END
    FROM q
   ORDER BY q.waiting_since;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_my_approvals() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_my_approvals() TO authenticated;

CREATE TABLE IF NOT EXISTS public.approval_escalations (
  resource     text        NOT NULL,
  record_id    uuid        NOT NULL,
  to_tier      integer     NOT NULL,
  escalated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (resource, record_id, to_tier)
);
ALTER TABLE public.approval_escalations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.approval_escalations FROM PUBLIC, anon, authenticated;

/**
 * Anything waiting longer than access_settings.escalation_days is brought to
 * the next tier: its approvers are told, and so is the person who prepared it.
 * Each item escalates once per tier. The app calls this when an approver opens
 * the Inbox; it is also safe to schedule. Returns how many items moved.
 */
CREATE OR REPLACE FUNCTION public.escalate_approvals()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_days int := (SELECT escalation_days FROM public.access_settings WHERE id = 1);
  v_top  int := (SELECT max(tier) FROM public.approval_limits);
  r record; n int := 0; v_to int;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.fn_is_approved_user(auth.uid()) THEN RETURN 0; END IF;
  FOR r IN
    SELECT 'expense'::text AS resource, e.id, COALESCE(e.amount_minor::numeric / 100, e.amount) AS amount,
           COALESCE(e.submitted_by, e.created_by) AS preparer, e.created_at::timestamptz AS since,
           ('Expense: ' || COALESCE(e.description, ''))::text AS title
      FROM public.expenses e WHERE e.status = 'pending' AND e.cancelled_at IS NULL
    UNION ALL
    SELECT 'purchase_order', l.id, l.total_amount, l.created_by, l.created_at::timestamptz, 'Purchase order ' || COALESCE(l.lpo_number, '')
      FROM public.lpos l WHERE l.status = 'draft' AND l.approved_by IS NULL AND l.rejected_at IS NULL
    UNION ALL
    SELECT 'journal', j.id, NULL, j.prepared_by, j.prepared_at, 'Journal: ' || j.memo
      FROM public.journal_requests j WHERE j.status = 'pending'
    UNION ALL
    SELECT 'stock_adjustment', s.id, NULL, s.requested_by, s.requested_at, 'Stock correction'
      FROM public.stock_adjustment_requests s WHERE s.status = 'pending'
  LOOP
    CONTINUE WHEN r.since > now() - make_interval(days => v_days);
    v_to := LEAST(public.fn_approval_tier(r.amount) + 1, v_top);
    BEGIN
      INSERT INTO public.approval_escalations (resource, record_id, to_tier) VALUES (r.resource, r.id, v_to);
    EXCEPTION WHEN unique_violation THEN CONTINUE;
    END;
    INSERT INTO public.notifications (user_id, title, message, type, related_id)
    SELECT DISTINCT t.user_id, 'Waiting more than ' || v_days || ' days',
           r.title || ' has been waiting for approval since ' || to_char(r.since AT TIME ZONE 'Africa/Lagos', 'DD Mon') || '.',
           'approval', r.id
      FROM (SELECT ur.user_id
              FROM public.rbac_user_roles ur
              JOIN public.rbac_roles ro ON ro.key = ur.role_key AND ro.approval_tier >= v_to
              JOIN public.rbac_role_permissions rp ON rp.role_key = ur.role_key AND rp.permission_key = r.resource || '.approve'
            UNION SELECT r.preparer WHERE r.preparer IS NOT NULL) t;
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.escalate_approvals() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.escalate_approvals() TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ── Verify ───────────────────────────────────────────────────────────────────
-- The guards are in place. Expect one row per trigger.
--
--   SELECT event_object_table, trigger_name FROM information_schema.triggers
--    WHERE trigger_schema = 'public' AND trigger_name LIKE '%engine%' GROUP BY 1, 2 ORDER BY 1;
--
-- Who could approve a ₦250,000 expense entered by a given person, under the new roles.
--
--   SELECT p.full_name, public.fn_may_approve(x.user_id, 'expense', 250000, '<preparer user id>')
--     FROM public.user_roles x JOIN public.profiles p ON p.user_id = x.user_id WHERE x.role_status = 'approved';
--
-- During the side-by-side run: approvals the new rules would have refused.
--
--   SELECT resource, count(*) FROM public.approval_records WHERE NOT within_rules GROUP BY 1;
--   SELECT * FROM public.access_shadow_log WHERE check_key LIKE 'rule:%' ORDER BY last_at DESC;
--
-- Purchase orders already sent before this migration are not affected: only a
-- draft needs approval before it can be sent or received against.
