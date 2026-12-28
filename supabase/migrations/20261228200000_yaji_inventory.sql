-- ═════════════════════════════════════════════════════════════════════════════
-- YAJI INVENTORY (2026-12-28)
--
-- Needs 20261027100000_production.sql and 20261123200000_inventory_units.sql.
-- If the access migrations of 26-27 December are going in, apply them FIRST
-- (file-name order): the Yaji role below is only added when their tables exist.
--
-- Yaji runs on the production module: raw materials → a batch is recorded →
-- someone else approves it → materials leave stock and bottles enter it, with
-- the ledger entries production already makes. What is new:
--
--   • products.product_line = 'yaji' marks the four products and the raw
--     materials kept for them.
--   • Stock is counted in 250 g bottles: 1 kg = 4 bottles.
--   • Permission area 'yaji' (view, create = record batches, update = approve,
--     recipes). It reaches Yaji items only. Production access covers Yaji too.
--   • A batch that is still waiting can be corrected: update_production_run().
--   • move_stock_to_yaji() moves an ingredient from the main store at its cost.
--   • An invoice for Yaji that was never produced is refused.
--   • fn_yaji_finance(): produced, sold, revenue, cost and losses by month.
--
-- Nothing is created on running this. The four products are set up from the
-- Yaji page (setup_yaji).
--
-- Safe to run more than once.
-- Rollback: supabase/rollbacks/20261228200000_yaji_inventory.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 1. What is Yaji, and who may work on it ─────────────────────────────────
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS product_line text;
DO $$ BEGIN
  ALTER TABLE public.products ADD CONSTRAINT products_product_line_check
    CHECK (product_line IS NULL OR product_line IN ('yaji'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS idx_products_line ON public.products(product_line) WHERE product_line IS NOT NULL;

ALTER TABLE public.production_runs
  ADD COLUMN IF NOT EXISTS edited_at timestamptz,
  ADD COLUMN IF NOT EXISTS edited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.fn_is_yaji(p_product_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.products WHERE id = p_product_id AND product_line = 'yaji');
$$;
REVOKE ALL ON FUNCTION public.fn_is_yaji(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_is_yaji(uuid) TO authenticated;

/** Yaji access, or production access, which covers every line. */
CREATE OR REPLACE FUNCTION public.fn_yaji_can(_user_id uuid, _action text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.fn_has_module_permission(_user_id, 'yaji', _action)
      OR public.fn_has_module_permission(_user_id, 'production', _action);
$$;
REVOKE ALL ON FUNCTION public.fn_yaji_can(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_yaji_can(uuid, text) TO authenticated;

/** May this person record ('create') or approve ('update') production of this item? */
CREATE OR REPLACE FUNCTION public.fn_can_produce(_user_id uuid, _action text, _product_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.fn_has_module_permission(_user_id, 'production', _action)
      OR (public.fn_is_yaji(_product_id) AND public.fn_has_module_permission(_user_id, 'yaji', _action));
$$;
REVOKE ALL ON FUNCTION public.fn_can_produce(uuid, text, uuid) FROM PUBLIC, anon, authenticated;

-- The new role model, when it is installed.
DO $$
BEGIN
  IF to_regclass('public.rbac_roles') IS NULL THEN RETURN; END IF;
  INSERT INTO public.rbac_roles (key, name, purpose, sort_order, approval_tier, requires_mfa, passes_legacy_admin, is_addon) VALUES
    ('yaji_keeper', 'Yaji keeper', 'Add-on: runs the Yaji inventory. Records Yaji batches for someone else to approve.', 140, 0, false, false, true)
  ON CONFLICT (key) DO NOTHING;
  INSERT INTO public.rbac_permissions (key, resource, action) VALUES
    ('yaji.view', 'yaji', 'view'), ('yaji.create', 'yaji', 'create'), ('yaji.approve', 'yaji', 'approve'), ('yaji.export', 'yaji', 'export')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.rbac_role_permissions (role_key, permission_key, scope)
  SELECT v.r, v.p, 'all'
    FROM (VALUES ('yaji_keeper', 'yaji.view'), ('yaji_keeper', 'yaji.create'),
                 ('ops_manager', 'yaji.view'), ('ops_manager', 'yaji.approve'),
                 ('finance_manager', 'yaji.view'), ('owner', 'yaji.view'),
                 ('auditor', 'yaji.view'), ('auditor', 'yaji.export')) v(r, p)
   WHERE EXISTS (SELECT 1 FROM public.rbac_roles x WHERE x.key = v.r)
  ON CONFLICT DO NOTHING;
  INSERT INTO public.rbac_legacy_map (module, action, permission_key, needs_all) VALUES
    ('yaji', 'view', 'yaji.view', true), ('yaji', 'create', 'yaji.create', true), ('yaji', 'update', 'yaji.approve', true)
  ON CONFLICT DO NOTHING;
END $$;

-- ── 2. Reading and writing, for Yaji items only ─────────────────────────────
DROP POLICY IF EXISTS "production_runs_yaji_read" ON public.production_runs;
CREATE POLICY "production_runs_yaji_read" ON public.production_runs FOR SELECT TO authenticated
  USING ((SELECT public.fn_yaji_can((SELECT auth.uid()), 'view')) AND public.fn_is_yaji(output_product_id));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['production_run_inputs', 'production_run_costs'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_yaji_read', t);
    EXECUTE format($p$CREATE POLICY %I ON public.%I FOR SELECT TO authenticated
      USING ((SELECT public.fn_yaji_can((SELECT auth.uid()), 'view'))
         AND EXISTS (SELECT 1 FROM public.production_runs r WHERE r.id = run_id AND public.fn_is_yaji(r.output_product_id)))$p$,
      t || '_yaji_read', t);
  END LOOP;

  DROP POLICY IF EXISTS "recipes_yaji_read" ON public.recipes;
  CREATE POLICY "recipes_yaji_read" ON public.recipes FOR SELECT TO authenticated
    USING ((SELECT public.fn_yaji_can((SELECT auth.uid()), 'view')) AND public.fn_is_yaji(output_product_id));
  DROP POLICY IF EXISTS "recipes_yaji_write" ON public.recipes;
  CREATE POLICY "recipes_yaji_write" ON public.recipes FOR ALL TO authenticated
    USING ((SELECT public.fn_yaji_can((SELECT auth.uid()), 'update')) AND public.fn_is_yaji(output_product_id))
    WITH CHECK ((SELECT public.fn_yaji_can((SELECT auth.uid()), 'update')) AND public.fn_is_yaji(output_product_id));

  FOREACH t IN ARRAY ARRAY['recipe_lines', 'recipe_costs'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_yaji_read', t);
    EXECUTE format($p$CREATE POLICY %I ON public.%I FOR SELECT TO authenticated
      USING ((SELECT public.fn_yaji_can((SELECT auth.uid()), 'view'))
         AND EXISTS (SELECT 1 FROM public.recipes r WHERE r.id = recipe_id AND public.fn_is_yaji(r.output_product_id)))$p$,
      t || '_yaji_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_yaji_write', t);
    EXECUTE format($p$CREATE POLICY %I ON public.%I FOR ALL TO authenticated
      USING ((SELECT public.fn_yaji_can((SELECT auth.uid()), 'update'))
         AND EXISTS (SELECT 1 FROM public.recipes r WHERE r.id = recipe_id AND public.fn_is_yaji(r.output_product_id)))
      WITH CHECK ((SELECT public.fn_yaji_can((SELECT auth.uid()), 'update'))
         AND EXISTS (SELECT 1 FROM public.recipes r WHERE r.id = recipe_id AND public.fn_is_yaji(r.output_product_id)))$p$,
      t || '_yaji_write', t);
  END LOOP;
END $$;

-- ── 3. Recording, correcting and deciding batches ───────────────────────────
-- The functions of 20261027100000, asking fn_can_produce() instead of
-- production access alone.
CREATE OR REPLACE FUNCTION public.fn_notify_production_approvers(p_run_id uuid, p_title text, p_message text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE rec uuid; prod uuid;
BEGIN
  SELECT recorded_by, output_product_id INTO rec, prod FROM public.production_runs WHERE id = p_run_id;
  INSERT INTO public.notifications (user_id, title, message, type, related_id)
  SELECT DISTINCT ur.user_id, p_title, p_message, 'production', p_run_id
  FROM public.user_roles ur
  WHERE ur.role_status = 'approved'
    AND ur.user_id IS DISTINCT FROM rec
    AND public.fn_can_produce(ur.user_id, 'update', prod);
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_save_production_run(p_run jsonb, p_run_id uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid      uuid := auth.uid();
  out_pid  uuid;
  prod     record;
  d        date;
  qty      numeric;
  actual   numeric;
  v_run    uuid;
  run_no   text;
  v_lot    uuid;
  lot_no   text;
  ln       jsonb;
  used     integer := 0;
  pos      integer := 0;
  old      record;
BEGIN
  out_pid := NULLIF(p_run->>'output_product_id', '')::uuid;
  IF NOT public.fn_can_produce(uid, 'create', out_pid) THEN
    RAISE EXCEPTION 'You don''t have permission to record production of this item.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, name, uom, item_class, shelf_life_days INTO prod FROM public.products WHERE id = out_pid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose what was produced.'; END IF;
  IF prod.item_class NOT IN ('finished_good', 'semi_finished') THEN
    RAISE EXCEPTION '% is set up as a raw material. Mark it as a finished or semi-finished item before recording production of it.', prod.name;
  END IF;

  d := COALESCE(NULLIF(p_run->>'production_date', '')::date, current_date);
  IF d > current_date THEN RAISE EXCEPTION 'Production can''t be dated in the future.'; END IF;
  qty := NULLIF(p_run->>'output_qty', '')::numeric;
  IF qty IS NULL OR qty <= 0 THEN RAISE EXCEPTION 'Enter how much was produced.'; END IF;
  IF jsonb_typeof(p_run->'inputs') IS DISTINCT FROM 'array' OR jsonb_array_length(p_run->'inputs') = 0 THEN
    RAISE EXCEPTION 'Add the raw materials used.';
  END IF;

  IF p_run_id IS NOT NULL THEN
    SELECT * INTO old FROM public.production_runs WHERE id = p_run_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Production run not found.'; END IF;
    IF old.recorded_by IS DISTINCT FROM uid AND NOT public.is_admin(uid) THEN
      RAISE EXCEPTION 'Only the person who recorded this batch can edit it.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF old.status <> 'submitted' THEN
      RAISE EXCEPTION 'This batch is already %, so it can''t be edited. Reverse it and record it again.', old.status USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.production_runs SET
      recipe_id = NULLIF(p_run->>'recipe_id', '')::uuid, output_product_id = out_pid, production_date = d,
      batches = NULLIF(p_run->>'batches', '')::numeric, output_qty = qty,
      output_unit = NULLIF(p_run->>'output_unit', ''),
      output_factor = COALESCE(NULLIF(p_run->>'output_factor', '')::numeric, 1),
      warehouse_id = NULLIF(p_run->>'warehouse_id', '')::uuid,
      notes = NULLIF(btrim(COALESCE(p_run->>'notes', '')), ''),
      edited_at = now(), edited_by = uid
    WHERE id = p_run_id RETURNING id, run_number INTO v_run, run_no;
    DELETE FROM public.production_run_inputs WHERE run_id = v_run;
    DELETE FROM public.production_run_costs  WHERE run_id = v_run;
  ELSE
  INSERT INTO public.production_runs
    (recipe_id, output_product_id, production_date, batches, output_qty, output_unit, output_factor,
     warehouse_id, notes, recorded_by)
  VALUES
    (NULLIF(p_run->>'recipe_id', '')::uuid, out_pid, d, NULLIF(p_run->>'batches', '')::numeric, qty,
     NULLIF(p_run->>'output_unit', ''), COALESCE(NULLIF(p_run->>'output_factor', '')::numeric, 1),
     NULLIF(p_run->>'warehouse_id', '')::uuid, NULLIF(btrim(COALESCE(p_run->>'notes', '')), ''), uid)
  RETURNING id, run_number INTO v_run, run_no;
  END IF;

  FOR ln IN SELECT * FROM jsonb_array_elements(p_run->'inputs') LOOP
    IF NULLIF(ln->>'product_id', '') IS NULL THEN CONTINUE; END IF;
    IF (ln->>'product_id')::uuid = out_pid THEN
      RAISE EXCEPTION 'An item can''t be an ingredient of itself.';
    END IF;
    actual := COALESCE(NULLIF(ln->>'actual_qty', '')::numeric, 0);
    IF actual < 0 THEN RAISE EXCEPTION 'Quantities used can''t be negative.'; END IF;
    pos := pos + 1;
    INSERT INTO public.production_run_inputs
      (run_id, product_id, standard_qty, actual_qty, unit_name, factor, sort_order)
    VALUES
      (v_run, (ln->>'product_id')::uuid, NULLIF(ln->>'standard_qty', '')::numeric, actual,
       NULLIF(ln->>'unit_name', ''), COALESCE(NULLIF(ln->>'factor', '')::numeric, 1), pos);
    IF actual > 0 THEN used := used + 1; END IF;
  END LOOP;
  -- Someone with Yaji access only works from the Yaji store.
  IF NOT public.fn_has_module_permission(uid, 'production', 'create')
     AND EXISTS (SELECT 1 FROM public.production_run_inputs i
                  WHERE i.run_id = v_run AND NOT public.fn_is_yaji(i.product_id)) THEN
    RAISE EXCEPTION 'Only Yaji raw materials can go into a Yaji batch. Add the item to the Yaji raw materials first.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF used = 0 THEN RAISE EXCEPTION 'Enter the quantity used for at least one raw material.'; END IF;

  pos := 0;
  IF jsonb_typeof(p_run->'costs') = 'array' THEN
    FOR ln IN SELECT * FROM jsonb_array_elements(p_run->'costs') LOOP
      CONTINUE WHEN COALESCE(NULLIF(ln->>'amount', '')::numeric, 0) <= 0;
      pos := pos + 1;
      INSERT INTO public.production_run_costs (run_id, description, amount, sort_order)
      VALUES (v_run, COALESCE(NULLIF(btrim(ln->>'description'), ''), 'Production expense'),
              round((ln->>'amount')::numeric, 2), pos);
    END LOOP;
  END IF;

  IF p_run_id IS NOT NULL THEN
    v_lot := old.lot_id;
    -- The lot number carries the item and the date, so it changes with them.
    IF old.output_product_id = out_pid AND old.production_date = d THEN
      SELECT lot_number INTO lot_no FROM public.stock_lots WHERE id = v_lot;
    ELSE
      lot_no := public.fn_next_lot_number(out_pid, d);
    END IF;
    UPDATE public.stock_lots SET lot_number = lot_no, product_id = out_pid, produced_on = d, qty_produced = qty,
           expires_on = CASE WHEN prod.shelf_life_days IS NOT NULL THEN d + prod.shelf_life_days END
     WHERE id = v_lot;
  ELSE
    lot_no := public.fn_next_lot_number(out_pid, d);
    INSERT INTO public.stock_lots (lot_number, product_id, production_run_id, produced_on, expires_on, qty_produced, status)
    VALUES (lot_no, out_pid, v_run, d,
            CASE WHEN prod.shelf_life_days IS NOT NULL THEN d + prod.shelf_life_days END,
            qty, 'pending')
    RETURNING id INTO v_lot;
    UPDATE public.production_runs SET lot_id = v_lot WHERE id = v_run;
  END IF;

  PERFORM public.fn_notify_production_approvers(v_run,
    CASE WHEN p_run_id IS NULL THEN 'Production waiting for approval' ELSE 'Production changed, waiting for approval' END,
    format('%s: %s %s of %s, lot %s.', run_no, rtrim(rtrim(to_char(qty, 'FM9999999990.9999'), '0'), '.'),
           COALESCE(prod.uom, 'unit'), prod.name, lot_no));

  RETURN v_run;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_save_production_run(jsonb, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_production_run(p_run jsonb)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT public.fn_save_production_run(p_run, NULL);
$$;

/** Correct a batch that is still waiting for approval. Its recorder, or an admin. */
CREATE OR REPLACE FUNCTION public.update_production_run(p_run_id uuid, p_run jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_run_id IS NULL THEN RAISE EXCEPTION 'Production run not found.'; END IF;
  RETURN public.fn_save_production_run(p_run, p_run_id);
END;
$$;
REVOKE ALL ON FUNCTION public.update_production_run(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_production_run(uuid, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.approve_production_run(p_run_id uuid, p_note text DEFAULT NULL)
RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid      uuid := auth.uid();
  r        record;
  i        record;
  pname    text;
  lot_no   text;
  cost     numeric;
  lc       numeric;
  mat      numeric := 0;
  oth      numeric := 0;
  total    numeric;
  ucost    numeric;
  wh       uuid;
  inv_id   uuid;
  acct     text;
  credits  jsonb := '{}'::jsonb;
  lines    jsonb;
  k        text;
BEGIN
  IF NOT public.fn_can_produce(uid, 'update', (SELECT output_product_id FROM public.production_runs WHERE id = p_run_id)) THEN
    RAISE EXCEPTION 'You don''t have permission to approve production.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO r FROM public.production_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Production run not found.'; END IF;
  IF r.status <> 'submitted' THEN RAISE EXCEPTION 'This production run is already %.', r.status; END IF;
  IF r.recorded_by = uid AND NOT public.is_admin(uid) THEN
    RAISE EXCEPTION 'Someone other than the person who recorded this run must approve it.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT name INTO pname FROM public.products WHERE id = r.output_product_id;
  SELECT lot_number INTO lot_no FROM public.stock_lots WHERE id = r.lot_id;

  -- Materials out, each at its current moving-average cost.
  FOR i IN SELECT * FROM public.production_run_inputs WHERE run_id = r.id ORDER BY sort_order LOOP
    CONTINUE WHEN COALESCE(i.actual_qty, 0) <= 0;
    cost := COALESCE(public.fn_product_cost(i.product_id), 0);
    PERFORM public.fn_deplete_stock(
      i.product_id, i.actual_qty, 'production_issue', 'production', r.id, r.production_date,
      'Used in ' || r.run_number || COALESCE(' — ' || pname, ''), cost, uid, NULL);
    lc := round(i.actual_qty * cost, 2);
    UPDATE public.production_run_inputs SET unit_cost = round(cost, 4), line_cost = lc WHERE id = i.id;
    mat := mat + lc;
    acct := public.fn_inventory_account(i.product_id);
    credits := jsonb_set(credits, ARRAY[acct], to_jsonb(COALESCE((credits->>acct)::numeric, 0) + lc));
  END LOOP;

  SELECT COALESCE(SUM(amount), 0) INTO oth FROM public.production_run_costs WHERE run_id = r.id;
  total := mat + oth;
  ucost := round(total / r.output_qty, 4);

  -- Batch in.
  wh := r.warehouse_id;
  IF wh IS NULL THEN
    SELECT warehouse_id INTO wh FROM public.inventory
    WHERE product_id = r.output_product_id ORDER BY quantity DESC, id LIMIT 1;
  END IF;
  IF wh IS NULL THEN SELECT id INTO wh FROM public.warehouses ORDER BY created_at LIMIT 1; END IF;
  IF wh IS NULL THEN RAISE EXCEPTION 'Set up a warehouse before recording production.'; END IF;

  SELECT id INTO inv_id FROM public.inventory
  WHERE product_id = r.output_product_id AND warehouse_id = wh LIMIT 1;
  IF inv_id IS NOT NULL THEN
    UPDATE public.inventory SET quantity = quantity + r.output_qty, last_updated = now(), updated_at = now()
    WHERE id = inv_id;
  ELSE
    INSERT INTO public.inventory (product_id, warehouse_id, quantity, reorder_level)
    VALUES (r.output_product_id, wh, r.output_qty, 10);
  END IF;

  INSERT INTO public.inventory_movements
    (product_id, warehouse_id, movement_type, quantity_change, reference_type, reference_id,
     occurred_on, note, unit_cost, created_by, lot_id)
  VALUES
    (r.output_product_id, wh, 'production_output', r.output_qty, 'production', r.id,
     r.production_date, 'Produced — ' || r.run_number || COALESCE(', lot ' || lot_no, ''),
     NULLIF(ucost, 0), uid, r.lot_id);

  -- Ledger: value moves from materials (and absorbed expenses) into the batch.
  IF total > 0 THEN
    lines := jsonb_build_array(jsonb_build_object(
      'code', public.fn_inventory_account(r.output_product_id), 'debit', total, 'credit', 0,
      'desc', 'Produced into stock' || COALESCE(' — lot ' || lot_no, '')));
    FOR k IN SELECT jsonb_object_keys(credits) LOOP
      IF (credits->>k)::numeric > 0 THEN
        lines := lines || jsonb_build_array(jsonb_build_object(
          'code', k, 'debit', 0, 'credit', (credits->>k)::numeric, 'desc', 'Materials used in production'));
      END IF;
    END LOOP;
    IF oth > 0 THEN
      lines := lines || jsonb_build_array(jsonb_build_object(
        'code', '5050', 'debit', 0, 'credit', oth, 'desc', 'Production expenses absorbed into stock'));
    END IF;
    PERFORM public.fn_post_entry(
      r.production_date, 'Production ' || r.run_number || COALESCE(' — ' || pname, ''),
      'production', r.id, lines);
  END IF;

  UPDATE public.stock_lots SET status = 'active', unit_cost = ucost WHERE id = r.lot_id;
  UPDATE public.production_runs
  SET status = 'approved', material_cost = mat, other_cost = oth, total_cost = total, unit_cost = ucost,
      decided_by = uid, decided_at = now(), decision_note = NULLIF(btrim(COALESCE(p_note, '')), '')
  WHERE id = r.id;

  IF r.recorded_by IS NOT NULL AND r.recorded_by <> uid THEN
    INSERT INTO public.notifications (user_id, title, message, type, related_id)
    VALUES (r.recorded_by, 'Production approved',
            format('%s (%s%s) was approved and is now in stock.', r.run_number, pname, COALESCE(', lot ' || lot_no, ''))
              || COALESCE(' ' || NULLIF(btrim(COALESCE(p_note, '')), ''), ''),
            'production', r.id);
  END IF;

  RETURN ucost;
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_production_run(p_run_id uuid, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); r record; pname text;
BEGIN
  IF NOT public.fn_can_produce(uid, 'update', (SELECT output_product_id FROM public.production_runs WHERE id = p_run_id)) THEN
    RAISE EXCEPTION 'You don''t have permission to reject production.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO r FROM public.production_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Production run not found.'; END IF;
  IF r.status <> 'submitted' THEN RAISE EXCEPTION 'This production run is already %.', r.status; END IF;

  UPDATE public.production_runs
  SET status = 'rejected', decided_by = uid, decided_at = now(),
      decision_note = NULLIF(btrim(COALESCE(p_note, '')), '')
  WHERE id = r.id;
  UPDATE public.stock_lots SET status = 'void' WHERE id = r.lot_id;

  SELECT name INTO pname FROM public.products WHERE id = r.output_product_id;
  IF r.recorded_by IS NOT NULL AND r.recorded_by <> uid THEN
    INSERT INTO public.notifications (user_id, title, message, type, related_id)
    VALUES (r.recorded_by, 'Production rejected',
            format('%s (%s) was rejected.', r.run_number, pname)
              || COALESCE(' Reason: ' || NULLIF(btrim(COALESCE(p_note, '')), ''), ''),
            'production', r.id);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_production_run(p_run_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); r record;
BEGIN
  SELECT * INTO r FROM public.production_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Production run not found.'; END IF;
  IF NOT (r.recorded_by IS NOT DISTINCT FROM uid OR public.fn_can_produce(uid, 'update', r.output_product_id)) THEN
    RAISE EXCEPTION 'Only the person who recorded this run can withdraw it.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF r.status <> 'submitted' THEN RAISE EXCEPTION 'This production run is already %.', r.status; END IF;

  UPDATE public.production_runs SET status = 'cancelled', decided_by = uid, decided_at = now() WHERE id = r.id;
  UPDATE public.stock_lots SET status = 'void' WHERE id = r.lot_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reverse_production_run(p_run_id uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); r record; l record; mv record;
BEGIN
  IF NOT public.fn_can_produce(uid, 'update', (SELECT output_product_id FROM public.production_runs WHERE id = p_run_id)) THEN
    RAISE EXCEPTION 'You don''t have permission to reverse production.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Give a reason for reversing this run.';
  END IF;

  SELECT * INTO r FROM public.production_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Production run not found.'; END IF;
  IF r.status <> 'approved' THEN RAISE EXCEPTION 'Only an approved run can be reversed (this one is %).', r.status; END IF;

  SELECT * INTO l FROM public.stock_lots WHERE id = r.lot_id FOR UPDATE;
  IF FOUND AND l.qty_remaining < r.output_qty THEN
    RAISE EXCEPTION 'Lot % has already been partly used or sold (% of % left). Reverse those movements first, or write the rest off instead.',
      l.lot_number,
      rtrim(rtrim(to_char(l.qty_remaining, 'FM9999999990.9999'), '0'), '.'),
      rtrim(rtrim(to_char(r.output_qty, 'FM9999999990.9999'), '0'), '.');
  END IF;

  -- Batch out first, then materials back.
  FOR mv IN
    SELECT m.* FROM public.inventory_movements m
    WHERE m.reference_type = 'production' AND m.reference_id = r.id
      AND m.reverses_movement_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.inventory_movements x WHERE x.reverses_movement_id = m.id)
    ORDER BY (m.movement_type = 'production_output') DESC, m.created_at
  LOOP
    IF mv.warehouse_id IS NOT NULL THEN
      UPDATE public.inventory
      SET quantity = quantity - mv.quantity_change, last_updated = now(), updated_at = now()
      WHERE product_id = mv.product_id AND warehouse_id = mv.warehouse_id;
    END IF;
    INSERT INTO public.inventory_movements
      (product_id, warehouse_id, movement_type, quantity_change, reference_type, reference_id,
       occurred_on, note, unit_cost, reverses_movement_id, lot_id, created_by)
    VALUES
      (mv.product_id, mv.warehouse_id, 'reversal', -mv.quantity_change, 'production', r.id,
       current_date, 'Reversal of ' || r.run_number || ': ' || btrim(p_reason),
       mv.unit_cost, mv.id, mv.lot_id, uid);
  END LOOP;

  PERFORM public.fn_unpost('production', r.id);

  UPDATE public.stock_lots SET status = 'void' WHERE id = r.lot_id;
  UPDATE public.production_runs
  SET status = 'reversed', reversed_by = uid, reversed_at = now(), reversal_reason = btrim(p_reason)
  WHERE id = r.id;
END;
$$;

-- ── 4. Invoices cannot sell Yaji that was never produced ────────────────────
CREATE OR REPLACE FUNCTION public.fn_consume_invoice_stock(p_invoice_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  inv        record;
  it         record;
  has_moves  boolean;
  available  numeric;
  cost       numeric;
  amt        numeric;
  cogs_total numeric := 0;
  cogs_rm    numeric := 0;
  cogs_fg    numeric := 0;
  pname      text;
  allowed    boolean;
  d          date;
  lines      jsonb;
BEGIN
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id;
  IF NOT FOUND THEN RETURN; END IF;

  has_moves := EXISTS (
    SELECT 1 FROM public.inventory_movements m
    WHERE m.reference_type = 'invoice' AND m.reference_id = p_invoice_id
      AND m.reverses_movement_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.inventory_movements r WHERE r.reverses_movement_id = m.id)
  );

  IF inv.status = 'invoice' AND NOT has_moves THEN
    SELECT allow_negative_stock INTO allowed FROM public.inventory_settings WHERE singleton;
    d := COALESCE(inv.converted_at::date, inv.issue_date);

    FOR it IN
      SELECT product_id, SUM(quantity) AS quantity
      FROM public.invoice_items
      WHERE invoice_id = p_invoice_id AND product_id IS NOT NULL AND quantity > 0
      GROUP BY product_id
    LOOP
      SELECT SUM(quantity) INTO available FROM public.inventory WHERE product_id = it.product_id;
      IF available IS NULL THEN
        -- Never stocked. Most items are let through as before; Yaji is not:
        -- a bottle nobody has produced cannot be sold.
        IF NOT public.fn_is_yaji(it.product_id) THEN CONTINUE; END IF;
        available := 0;
      END IF;

      IF available < it.quantity AND NOT COALESCE(allowed, false) THEN
        SELECT name INTO pname FROM public.products WHERE id = it.product_id;
        RAISE EXCEPTION 'Insufficient stock to issue this invoice: % has % on hand but % is being invoiced. Adjust stock or the line quantity first.',
          COALESCE(pname, it.product_id::text), available, it.quantity;
      END IF;

      cost := public.fn_product_cost(it.product_id);
      PERFORM public.fn_deplete_stock(
        it.product_id, it.quantity, 'sale', 'invoice', p_invoice_id, d,
        'Invoice ' || COALESCE(inv.invoice_number, inv.quotation_number), cost, NULL);

      amt := round(it.quantity * COALESCE(cost, 0), 2);
      cogs_total := cogs_total + amt;
      IF public.fn_inventory_account(it.product_id) = '1210' THEN
        cogs_fg := cogs_fg + amt;
      ELSE
        cogs_rm := cogs_rm + amt;
      END IF;
    END LOOP;

    IF cogs_total > 0 THEN
      lines := jsonb_build_array(
        jsonb_build_object('code', '5000', 'debit', cogs_total, 'credit', 0, 'desc', 'Cost of goods sold'));
      IF cogs_rm > 0 THEN
        lines := lines || jsonb_build_array(
          jsonb_build_object('code', '1200', 'debit', 0, 'credit', cogs_rm, 'desc', 'Inventory consumed'));
      END IF;
      IF cogs_fg > 0 THEN
        lines := lines || jsonb_build_array(
          jsonb_build_object('code', '1210', 'debit', 0, 'credit', cogs_fg, 'desc', 'Finished goods sold'));
      END IF;
      PERFORM public.fn_post_entry(
        d,
        'COGS — Invoice ' || COALESCE(inv.invoice_number, inv.quotation_number),
        'invoice_cogs', p_invoice_id, lines);
    END IF;

  ELSIF inv.status <> 'invoice' AND has_moves THEN
    PERFORM public.fn_reverse_invoice_movements(p_invoice_id);
  END IF;
END;
$$;

-- ── 5. Setting up the products and raw materials ────────────────────────────
/**
 * Create or adopt the four products: 250 g bottles at ₦8,000, 1 kg = 4 bottles.
 * Existing products of the same name are used. Running it again changes nothing
 * that is already set up. Returns what happened to each.
 */
CREATE OR REPLACE FUNCTION public.setup_yaji()
RETURNS TABLE (item text, result text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid(); w record; p record; pid uuid; moved boolean; v_unit text;
BEGIN
  IF NOT (public.fn_yaji_can(uid, 'update') OR public.fn_has_module_permission(uid, 'inventory', 'update')) THEN
    RAISE EXCEPTION 'You don''t have permission to set up Yaji products.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('setup_yaji'));

  FOR w IN SELECT * FROM (VALUES ('Beef Yaji', 'BFY'), ('Garlic Yaji', 'GLY'), ('Daddawa Yaji', 'DDY'), ('Danwake Yaji', 'DWY')) v(name, code) LOOP
    item := w.name;
    SELECT * INTO p FROM public.products WHERE lower(btrim(name)) = lower(w.name)
     ORDER BY (product_line = 'yaji') DESC NULLS LAST, created_at LIMIT 1;

    IF NOT FOUND THEN
      INSERT INTO public.products (name, category, price, cost_price, uom, item_type, item_class, lot_code, product_line, user_id, created_by)
      VALUES (w.name, 'Yaji', 8000, 0, 'bottle', 'sellable', 'finished_good', w.code, 'yaji', uid, uid)
      RETURNING id INTO pid;
      -- Tax fields exist once the master data migration is in.
      IF EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'price_includes_vat') THEN
        EXECUTE 'UPDATE public.products SET tax_code = ''STD'', price_includes_vat = true WHERE id = $1' USING pid;
      END IF;
      result := 'created';
    ELSIF p.product_line = 'yaji' THEN
      pid := p.id; result := 'already set up';
    ELSE
      pid := p.id;
      v_unit := public.fn_normalise_unit(p.uom);
      moved := EXISTS (SELECT 1 FROM public.inventory_movements WHERE product_id = pid)
            OR EXISTS (SELECT 1 FROM public.inventory WHERE product_id = pid AND quantity <> 0);
      IF moved AND v_unit NOT IN ('bottle', 'piece', 'pack') THEN
        result := format('not added: it already has stock counted in %s, not bottles', v_unit);
        RETURN NEXT; CONTINUE;
      END IF;
      UPDATE public.products SET product_line = 'yaji', item_type = 'sellable', item_class = 'finished_good', price = 8000,
             lot_code = COALESCE(NULLIF(lot_code, ''), w.code), uom = CASE WHEN moved THEN uom ELSE 'bottle' END
       WHERE id = pid;
      result := 'existing product added';
    END IF;

    INSERT INTO public.product_units (product_id, unit_name, factor, created_by)
    VALUES (pid, 'kg', 4, uid) ON CONFLICT DO NOTHING;
    RETURN NEXT;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.setup_yaji() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.setup_yaji() TO authenticated;

/** A new raw material kept for Yaji only. It starts with no stock. */
CREATE OR REPLACE FUNCTION public.add_yaji_material(p_name text, p_uom text, p_category text DEFAULT 'Dry Goods & Seasonings')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); v_name text := regexp_replace(btrim(COALESCE(p_name, '')), '\s+', ' ', 'g'); pid uuid;
BEGIN
  IF NOT (public.fn_yaji_can(uid, 'create') OR public.fn_yaji_can(uid, 'update') OR public.fn_has_module_permission(uid, 'inventory', 'update')) THEN
    RAISE EXCEPTION 'You don''t have permission to add Yaji raw materials.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(v_name) < 2 THEN RAISE EXCEPTION 'Name the raw material.' USING ERRCODE = 'check_violation'; END IF;
  IF EXISTS (SELECT 1 FROM public.products WHERE lower(btrim(name)) = lower(v_name)) THEN
    RAISE EXCEPTION '"%" is already an item. For a separate Yaji stock of it, name this one "% (Yaji)".', v_name, v_name USING ERRCODE = 'unique_violation';
  END IF;
  INSERT INTO public.products (name, category, price, cost_price, uom, item_type, item_class, product_line, user_id, created_by)
  VALUES (v_name, COALESCE(NULLIF(btrim(p_category), ''), 'Dry Goods & Seasonings'), 0, 0, p_uom, 'non_sellable', 'raw_material', 'yaji', uid, uid)
  RETURNING id INTO pid;
  IF public.fn_normalise_unit(p_uom) = 'kg' THEN
    INSERT INTO public.product_units (product_id, unit_name, factor, created_by) VALUES (pid, 'gram', 0.001, uid) ON CONFLICT DO NOTHING;
  END IF;
  RETURN pid;
END;
$$;
REVOKE ALL ON FUNCTION public.add_yaji_material(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_yaji_material(text, text, text) TO authenticated;

/** Put an existing raw material on the Yaji list with the stock it has, or take it off. */
CREATE OR REPLACE FUNCTION public.set_yaji_material(p_product_id uuid, p_on boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p record;
BEGIN
  IF NOT (public.fn_yaji_can(auth.uid(), 'update') OR public.fn_has_module_permission(auth.uid(), 'inventory', 'update')) THEN
    RAISE EXCEPTION 'You don''t have permission to change the Yaji raw materials.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, name, item_type INTO p FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item not found.'; END IF;
  IF p.item_type = 'sellable' THEN
    RAISE EXCEPTION '% is on the selling list, so it can''t be a raw material.', p.name USING ERRCODE = 'check_violation';
  END IF;
  IF NOT p_on AND EXISTS (SELECT 1 FROM public.recipe_lines l JOIN public.recipes r ON r.id = l.recipe_id
                           WHERE l.product_id = p.id AND r.is_active AND public.fn_is_yaji(r.output_product_id)) THEN
    RAISE EXCEPTION '% is used in a Yaji recipe. Take it out of the recipe first.', p.name USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.products SET product_line = CASE WHEN p_on THEN 'yaji' END WHERE id = p.id;
END;
$$;
REVOKE ALL ON FUNCTION public.set_yaji_material(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_yaji_material(uuid, boolean) TO authenticated;

-- ── 6. From the main store to Yaji ──────────────────────────────────────────
/**
 * Move stock of one raw material into its Yaji counterpart, at its cost. Both
 * sit in the same inventory account, so the ledger does not change: only which
 * item holds the value. Taking from the main store needs inventory access.
 */
CREATE OR REPLACE FUNCTION public.move_stock_to_yaji(p_from uuid, p_to uuid, p_qty numeric, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid(); a record; b record; ref uuid := gen_random_uuid();
  have numeric; b_have numeric; v_cost numeric; inv_id uuid; wh uuid; v_note text;
BEGIN
  IF NOT public.fn_has_module_permission(uid, 'inventory', 'create') THEN
    RAISE EXCEPTION 'Moving stock out of the main store needs inventory access.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN RAISE EXCEPTION 'Enter how much to move.' USING ERRCODE = 'check_violation'; END IF;
  IF p_from = p_to THEN RAISE EXCEPTION 'Choose two different items.' USING ERRCODE = 'check_violation'; END IF;

  -- Locked in a fixed order, so two moves in opposite directions cannot deadlock.
  PERFORM 1 FROM public.products WHERE id IN (p_from, p_to) ORDER BY id FOR UPDATE;
  SELECT id, name, uom, item_type, product_line, cost_price INTO a FROM public.products WHERE id = p_from;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item not found.'; END IF;
  SELECT id, name, uom, item_type, product_line, cost_price INTO b FROM public.products WHERE id = p_to;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item not found.'; END IF;
  IF b.product_line IS DISTINCT FROM 'yaji' OR b.item_type = 'sellable' THEN
    RAISE EXCEPTION '% is not a Yaji raw material.', b.name USING ERRCODE = 'check_violation';
  END IF;
  IF a.product_line = 'yaji' OR a.item_type = 'sellable' THEN
    RAISE EXCEPTION '% is not a raw material in the main store.', a.name USING ERRCODE = 'check_violation';
  END IF;
  IF public.fn_normalise_unit(a.uom) IS DISTINCT FROM public.fn_normalise_unit(b.uom) THEN
    RAISE EXCEPTION '% is counted in % and % in %. They must use the same unit.', a.name, a.uom, b.name, b.uom USING ERRCODE = 'check_violation';
  END IF;
  IF public.fn_inventory_account(a.id) <> public.fn_inventory_account(b.id) THEN
    RAISE EXCEPTION '% and % are not the same type of item.', a.name, b.name USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(SUM(quantity), 0) INTO have FROM public.inventory WHERE product_id = a.id;
  IF have < p_qty THEN
    RAISE EXCEPTION 'Only % % of % in the main store.', trim_scale(have), a.uom, a.name USING ERRCODE = 'check_violation';
  END IF;

  v_cost := COALESCE(public.fn_product_cost(a.id), 0);
  v_note := format('Moved from %s to %s', a.name, b.name) || COALESCE(' — ' || NULLIF(btrim(p_note), ''), '');
  PERFORM public.fn_deplete_stock(a.id, p_qty, 'transfer', 'yaji_move', ref, current_date, v_note, v_cost, uid);

  SELECT COALESCE(SUM(quantity), 0) INTO b_have FROM public.inventory WHERE product_id = b.id;
  SELECT id, warehouse_id INTO inv_id, wh FROM public.inventory WHERE product_id = b.id ORDER BY quantity DESC, id LIMIT 1;
  IF inv_id IS NOT NULL THEN
    UPDATE public.inventory SET quantity = quantity + p_qty, last_updated = now(), updated_at = now() WHERE id = inv_id;
  ELSE
    SELECT id INTO wh FROM public.warehouses ORDER BY created_at LIMIT 1;
    IF wh IS NULL THEN RAISE EXCEPTION 'Set up a warehouse before recording stock.'; END IF;
    INSERT INTO public.inventory (product_id, warehouse_id, quantity, reorder_level) VALUES (b.id, wh, p_qty, 0);
  END IF;
  INSERT INTO public.inventory_movements
    (product_id, warehouse_id, movement_type, quantity_change, reference_type, reference_id, occurred_on, note, unit_cost, created_by)
  VALUES (b.id, wh, 'transfer', p_qty, 'yaji_move', ref, current_date, v_note, NULLIF(v_cost, 0), uid);

  -- Average cost, as for a purchase. With nothing on hand, the arriving cost.
  UPDATE public.products
     SET cost_price = CASE WHEN b_have <= 0 THEN round(v_cost, 4)
                           ELSE round((b_have * COALESCE(b.cost_price, 0) + p_qty * v_cost) / (b_have + p_qty), 4) END
   WHERE id = b.id;
END;
$$;
REVOKE ALL ON FUNCTION public.move_stock_to_yaji(uuid, uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.move_stock_to_yaji(uuid, uuid, numeric, text) TO authenticated;

-- ── 7. Finance ──────────────────────────────────────────────────────────────
/**
 * One row per month and product. Revenue is the invoice line after its own and
 * the document discount, before VAT, dated like the ledger (issue date). Cost
 * of sales and losses come from the stock movements, so they match what was
 * posted. Credit notes are per invoice, not per item, and are not deducted.
 */
CREATE OR REPLACE FUNCTION public.fn_yaji_finance(p_from date, p_to date)
RETURNS TABLE (month date, product_id uuid, produced numeric, material_cost numeric, other_cost numeric,
               sold numeric, revenue numeric, cost_of_sales numeric, losses numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.fn_can_read_finance(auth.uid()) OR public.fn_yaji_can(auth.uid(), 'update'), false) THEN
    RAISE EXCEPTION 'You don''t have permission to see Yaji finances.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  WITH y AS (SELECT id FROM public.products WHERE product_line = 'yaji' AND item_type = 'sellable'),
  inv AS (
    SELECT i.id, COALESCE(i.issue_date, i.converted_at::date) AS d, COALESCE(i.discount_percent, 0) AS disc
      FROM public.invoices i WHERE i.status = 'invoice'
       AND COALESCE(i.issue_date, i.converted_at::date) BETWEEN p_from AND p_to),
  parts AS (
    SELECT r.production_date AS d, r.output_product_id AS pid, r.output_qty AS q, COALESCE(r.material_cost, 0) AS mat, COALESCE(r.other_cost, 0) AS oth,
           0::numeric AS s, 0::numeric AS rev, 0::numeric AS cogs, 0::numeric AS lost
      FROM public.production_runs r JOIN y ON y.id = r.output_product_id
     WHERE r.status = 'approved' AND r.production_date BETWEEN p_from AND p_to
    UNION ALL
    SELECT inv.d, it.product_id, 0, 0, 0, it.quantity, it.total_price * (1 - inv.disc / 100), 0, 0
      FROM inv JOIN public.invoice_items it ON it.invoice_id = inv.id JOIN y ON y.id = it.product_id
    UNION ALL
    SELECT inv.d, m.product_id, 0, 0, 0, 0, 0, -m.quantity_change * COALESCE(m.unit_cost, 0), 0
      FROM inv JOIN public.inventory_movements m ON m.reference_type = 'invoice' AND m.reference_id = inv.id JOIN y ON y.id = m.product_id
    UNION ALL
    SELECT m.occurred_on, m.product_id, 0, 0, 0, 0, 0, 0,
           -m.quantity_change * COALESCE(NULLIF(m.unit_cost, 0), public.fn_product_cost(m.product_id), 0)
      FROM public.inventory_movements m JOIN y ON y.id = m.product_id
     WHERE m.movement_type IN ('usage', 'adjustment', 'stock_take') AND COALESCE(m.reference_type, '') <> 'opening'
       AND m.occurred_on BETWEEN p_from AND p_to)
  SELECT date_trunc('month', d)::date, pid, SUM(q), round(SUM(mat), 2), round(SUM(oth), 2), SUM(s),
         round(SUM(rev), 2), round(SUM(cogs), 2), round(SUM(lost), 2)
    FROM parts GROUP BY 1, 2 ORDER BY 1, 2;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_yaji_finance(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_yaji_finance(date, date) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
