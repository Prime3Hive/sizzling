-- Undoes 20261228200000_yaji_inventory.sql. Products, batches, stock and ledger
-- entries stay; only the Yaji marking, access and functions go.
BEGIN;
DO $$ BEGIN
  IF to_regprocedure('public.fn_can_produce(uuid, text, uuid)') IS NULL THEN RAISE EXCEPTION 'nothing to roll back'; END IF;
END $$;

DROP POLICY IF EXISTS "production_runs_yaji_read" ON public.production_runs;
DROP POLICY IF EXISTS "production_run_inputs_yaji_read" ON public.production_run_inputs;
DROP POLICY IF EXISTS "production_run_costs_yaji_read" ON public.production_run_costs;
DROP POLICY IF EXISTS "recipes_yaji_read" ON public.recipes;
DROP POLICY IF EXISTS "recipes_yaji_write" ON public.recipes;
DROP POLICY IF EXISTS "recipe_lines_yaji_read" ON public.recipe_lines;
DROP POLICY IF EXISTS "recipe_lines_yaji_write" ON public.recipe_lines;
DROP POLICY IF EXISTS "recipe_costs_yaji_read" ON public.recipe_costs;
DROP POLICY IF EXISTS "recipe_costs_yaji_write" ON public.recipe_costs;

DROP FUNCTION IF EXISTS public.update_production_run(uuid, jsonb);

CREATE OR REPLACE FUNCTION public.fn_notify_production_approvers(p_run_id uuid, p_title text, p_message text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE rec uuid;
BEGIN
  SELECT recorded_by INTO rec FROM public.production_runs WHERE id = p_run_id;
  INSERT INTO public.notifications (user_id, title, message, type, related_id)
  SELECT DISTINCT ur.user_id, p_title, p_message, 'production', p_run_id
  FROM public.user_roles ur
  WHERE ur.role_status = 'approved'
    AND ur.user_id IS DISTINCT FROM rec
    AND public.fn_has_module_permission(ur.user_id, 'production', 'update');
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_production_run(p_run jsonb)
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
BEGIN
  IF NOT public.fn_has_module_permission(uid, 'production', 'create') THEN
    RAISE EXCEPTION 'You don''t have permission to record production.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  out_pid := NULLIF(p_run->>'output_product_id', '')::uuid;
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

  INSERT INTO public.production_runs
    (recipe_id, output_product_id, production_date, batches, output_qty, output_unit, output_factor,
     warehouse_id, notes, recorded_by)
  VALUES
    (NULLIF(p_run->>'recipe_id', '')::uuid, out_pid, d, NULLIF(p_run->>'batches', '')::numeric, qty,
     NULLIF(p_run->>'output_unit', ''), COALESCE(NULLIF(p_run->>'output_factor', '')::numeric, 1),
     NULLIF(p_run->>'warehouse_id', '')::uuid, NULLIF(btrim(COALESCE(p_run->>'notes', '')), ''), uid)
  RETURNING id, run_number INTO v_run, run_no;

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

  lot_no := public.fn_next_lot_number(out_pid, d);
  INSERT INTO public.stock_lots (lot_number, product_id, production_run_id, produced_on, expires_on, qty_produced, status)
  VALUES (lot_no, out_pid, v_run, d,
          CASE WHEN prod.shelf_life_days IS NOT NULL THEN d + prod.shelf_life_days END,
          qty, 'pending')
  RETURNING id INTO v_lot;
  UPDATE public.production_runs SET lot_id = v_lot WHERE id = v_run;

  PERFORM public.fn_notify_production_approvers(v_run,
    'Production waiting for approval',
    format('%s: %s %s of %s, lot %s.', run_no, rtrim(rtrim(to_char(qty, 'FM9999999990.9999'), '0'), '.'),
           COALESCE(prod.uom, 'unit'), prod.name, lot_no));

  RETURN v_run;
END;
$$;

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
  IF NOT public.fn_has_module_permission(uid, 'production', 'update') THEN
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
  IF NOT public.fn_has_module_permission(uid, 'production', 'update') THEN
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
  IF NOT (r.recorded_by = uid OR public.fn_has_module_permission(uid, 'production', 'update')) THEN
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
  IF NOT public.fn_has_module_permission(uid, 'production', 'update') THEN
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
      IF available IS NULL THEN CONTINUE; END IF;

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

DROP FUNCTION IF EXISTS public.fn_save_production_run(jsonb, uuid);
DROP FUNCTION IF EXISTS public.fn_yaji_finance(date, date);
DROP FUNCTION IF EXISTS public.move_stock_to_yaji(uuid, uuid, numeric, text);
DROP FUNCTION IF EXISTS public.set_yaji_material(uuid, boolean);
DROP FUNCTION IF EXISTS public.add_yaji_material(text, text, text);
DROP FUNCTION IF EXISTS public.setup_yaji();
DROP FUNCTION IF EXISTS public.fn_can_produce(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.fn_yaji_can(uuid, text);
DROP FUNCTION IF EXISTS public.fn_is_yaji(uuid);

DO $$ BEGIN
  IF to_regclass('public.rbac_roles') IS NULL THEN RETURN; END IF;
  DELETE FROM public.rbac_legacy_map WHERE module = 'yaji';
  DELETE FROM public.rbac_user_roles WHERE role_key = 'yaji_keeper';
  DELETE FROM public.rbac_role_permissions WHERE permission_key LIKE 'yaji.%';
  DELETE FROM public.rbac_permissions WHERE resource = 'yaji';
  DELETE FROM public.rbac_roles WHERE key = 'yaji_keeper';
END $$;

ALTER TABLE public.production_runs DROP COLUMN IF EXISTS edited_at, DROP COLUMN IF EXISTS edited_by;
ALTER TABLE public.products DROP COLUMN IF EXISTS product_line;
COMMIT;
NOTIFY pgrst, 'reload schema';
