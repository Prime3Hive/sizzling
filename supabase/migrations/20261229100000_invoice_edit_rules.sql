-- ═════════════════════════════════════════════════════════════════════════════
-- WHEN AN INVOICE CAN BE EDITED (2026-12-29)
--
-- Needs 20261226100000_books_reconcile.sql first (the invoice lock, credit
-- notes and fn_sync_invoice_settlement).
--
-- Before: an issued invoice could not be changed at all; every correction was a
-- credit note. Now:
--
--   • Quotation                     edited directly, as before.
--   • Issued, not fully paid        can be edited through edit_issued_invoice().
--                                   Its ledger entry and its stock are taken
--                                   back and posted again in the same step. The
--                                   new total may not be less than what has
--                                   already been paid or credited.
--   • Issued and fully paid         locked. A member of staff asks for an edit
--                                   (request_invoice_edit); an admin approves or
--                                   refuses (decide_invoice_edit). One approval
--                                   allows one edit. An admin may edit directly
--                                   but must give a reason, which is kept.
--   • Cancelled                     stays locked. The screen copies it to a new
--                                   document instead.
--
-- Writing to invoices or invoice_items directly is refused exactly as before:
-- the guards only step aside inside edit_issued_invoice().
--
-- The invoice number, quotation number, type and status are never changed by
-- an edit.
--
-- Safe to run more than once.
-- Rollback: supabase/rollbacks/20261229100000_invoice_edit_rules.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Requests to edit a paid invoice
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.invoice_edit_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id    uuid NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  requested_by  uuid NOT NULL,
  reason        text NOT NULL,
  -- pending  → waiting for an admin
  -- approved → may be used for one edit
  -- refused  → closed
  -- used     → the edit was made
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'refused', 'used')),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  used_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_edit_requests_invoice_idx ON public.invoice_edit_requests (invoice_id, created_at DESC);
CREATE INDEX IF NOT EXISTS invoice_edit_requests_open_idx    ON public.invoice_edit_requests (status) WHERE status = 'pending';
-- One open request for an invoice at a time.
CREATE UNIQUE INDEX IF NOT EXISTS invoice_edit_requests_one_open
  ON public.invoice_edit_requests (invoice_id) WHERE status IN ('pending', 'approved');

ALTER TABLE public.invoice_edit_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "invoice_edit_requests_select" ON public.invoice_edit_requests;
CREATE POLICY "invoice_edit_requests_select" ON public.invoice_edit_requests
  FOR SELECT TO authenticated
  USING (
    requested_by = auth.uid()
    OR public.is_admin(auth.uid())
    -- Anyone who can see the invoice can see what was asked about it.
    OR EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_edit_requests.invoice_id)
  );
-- No write policies: rows are written by the functions below.
REVOKE ALL ON public.invoice_edit_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.invoice_edit_requests TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Who may edit an invoice: the same people the invoices_update policy lets
--    change a quotation.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_can_edit_invoice(p_owner uuid, p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_user IS NOT NULL AND (
    p_owner = p_user
    OR public.is_admin(p_user)
    OR public.has_role(p_user, 'hr')
    OR public.has_department_permission(p_user, 'invoices', 'update')
  );
$$;
REVOKE ALL ON FUNCTION public.fn_can_edit_invoice(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. The guards step aside for edit_issued_invoice(), and only for it
-- ─────────────────────────────────────────────────────────────────────────────
-- app.invoice_edit holds the id of the invoice being edited, for the length of
-- that one transaction. It is set by edit_issued_invoice() and nowhere else:
-- set_config() is not reachable through the API.
CREATE OR REPLACE FUNCTION public.fn_guard_invoice_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  free_keys  text[] := ARRAY['status', 'amount_paid', 'amount_credited', 'payment_status',
                             'updated_at', 'updated_by', 'archived', 'archived_at', 'archived_by',
                             'cancelled_at', 'cancelled_by', 'cancellation_reason',
                             -- The link to the customer record. The name printed on the
                             -- invoice stays locked; merging duplicates re-points the link.
                             'customer_id'];
  -- What an edit may change. Not the numbers, the type or who raised it.
  edit_keys  text[] := ARRAY['customer_name', 'customer_email', 'customer_phone', 'customer_address', 'customer_tin',
                             'event_name', 'event_date', 'event_venue', 'number_of_guests',
                             'subtotal', 'discount_percent', 'discount_amount', 'tax_percent', 'tax_amount',
                             'service_charge_percent', 'service_charge_amount',
                             'waiter_required', 'number_of_waiters', 'cost_per_waiter', 'waiter_total',
                             'total_amount', 'issue_date', 'due_date', 'payment_terms_days',
                             'notes', 'terms', 'account_name', 'account_number', 'bank_name'];
  fill_once  text[] := ARRAY['due_date', 'payment_terms_days', 'customer_tin'];
  editing    boolean := COALESCE(current_setting('app.invoice_edit', true), '') = OLD.id::text;
  o jsonb; n jsonb; k text; changed text;
BEGIN
  IF OLD.status = 'invoice' AND NEW.status = 'quotation' THEN
    RAISE EXCEPTION 'Invoice % has been issued and cannot revert to a quotation. Edit it, or raise a credit note.',
      COALESCE(OLD.invoice_number, OLD.quotation_number);
  END IF;

  IF OLD.status = 'cancelled' AND NEW.status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION '% is cancelled and cannot be brought back. Copy it to a new document.',
      COALESCE(OLD.invoice_number, OLD.quotation_number)
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status IN ('invoice', 'cancelled') THEN
    IF editing AND OLD.status = 'invoice' THEN
      free_keys := free_keys || edit_keys;
    END IF;
    o := to_jsonb(OLD) - free_keys;
    n := to_jsonb(NEW) - free_keys;
    FOREACH k IN ARRAY fill_once LOOP
      IF o -> k IS NULL OR o -> k = 'null'::jsonb THEN
        o := o - k; n := n - k;
      END IF;
    END LOOP;

    IF o IS DISTINCT FROM n THEN
      SELECT string_agg(key, ', ' ORDER BY key) INTO changed
        FROM (SELECT key FROM jsonb_each(n) WHERE n -> key IS DISTINCT FROM o -> key
              UNION SELECT key FROM jsonb_each(o) WHERE NOT n ? key) d;
      IF OLD.status = 'cancelled' THEN
        RAISE EXCEPTION '% is cancelled and cannot be edited (%). Copy it to a new document.',
          COALESCE(OLD.invoice_number, OLD.quotation_number), changed
          USING ERRCODE = 'check_violation';
      END IF;
      RAISE EXCEPTION '% is issued and cannot be changed this way (%). Open it and choose Edit, or raise a credit note.',
        COALESCE(OLD.invoice_number, OLD.quotation_number), changed
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- No cancelling an invoice that has collected money or been credited.
  IF NEW.status = 'cancelled' AND OLD.status = 'invoice'
     AND (COALESCE(OLD.amount_paid, 0) > 0 OR COALESCE(OLD.amount_credited, 0) > 0) THEN
    RAISE EXCEPTION 'Invoice % has payments or credit notes against it and cannot be cancelled. Raise a credit note for what is left.',
      COALESCE(OLD.invoice_number, OLD.quotation_number)
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_guard_invoice_item()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text; v_ref text; v_invoice uuid;
BEGIN
  v_invoice := CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
  SELECT status, COALESCE(invoice_number, quotation_number) INTO v_status, v_ref
    FROM public.invoices WHERE id = v_invoice;
  -- When the invoice itself is being removed there is no parent row left to protect.
  IF NOT FOUND THEN RETURN COALESCE(NEW, OLD); END IF;

  IF TG_OP = 'UPDATE' AND NEW.invoice_id IS DISTINCT FROM OLD.invoice_id THEN
    RAISE EXCEPTION 'A line cannot be moved to another document.' USING ERRCODE = 'check_violation';
  END IF;

  IF v_status = 'cancelled' THEN
    RAISE EXCEPTION 'The lines of % cannot be changed: it is cancelled. Copy it to a new document.', v_ref
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_status = 'invoice'
     AND COALESCE(current_setting('app.invoice_edit', true), '') <> v_invoice::text THEN
    RAISE EXCEPTION 'The lines of % cannot be changed this way once it is issued. Open it and choose Edit, or raise a credit note.', v_ref
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Ask for, and decide, an edit to a paid invoice
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.request_invoice_edit(p_invoice_id uuid, p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); inv record; v_id uuid; v_ref text;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Sign in first.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id;
  IF NOT FOUND OR NOT public.fn_can_edit_invoice(inv.user_id, uid) THEN
    RAISE EXCEPTION 'You don''t have access to edit this invoice.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_ref := COALESCE(inv.invoice_number, inv.quotation_number);
  IF inv.status <> 'invoice' OR inv.payment_status <> 'paid' THEN
    RAISE EXCEPTION '% does not need approval to be edited.', v_ref USING ERRCODE = 'check_violation';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Say what needs to change and why (at least 10 characters).' USING ERRCODE = 'check_violation';
  END IF;

  SELECT id INTO v_id FROM public.invoice_edit_requests
   WHERE invoice_id = p_invoice_id AND status IN ('pending', 'approved');
  IF FOUND THEN
    RAISE EXCEPTION 'There is already an edit request open for %.', v_ref USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.invoice_edit_requests (invoice_id, requested_by, reason)
  VALUES (p_invoice_id, uid, btrim(p_reason))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.request_invoice_edit(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_invoice_edit(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.decide_invoice_edit(p_request_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); req record;
BEGIN
  IF uid IS NULL OR NOT public.is_admin(uid) THEN
    RAISE EXCEPTION 'Only an admin can decide an edit request.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO req FROM public.invoice_edit_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That request no longer exists.' USING ERRCODE = 'check_violation';
  END IF;
  IF req.status <> 'pending' THEN
    RAISE EXCEPTION 'That request has already been %.', req.status USING ERRCODE = 'check_violation';
  END IF;
  IF req.requested_by = uid THEN
    RAISE EXCEPTION 'You cannot decide your own request.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT COALESCE(p_approve, false) AND length(btrim(COALESCE(p_note, ''))) < 5 THEN
    RAISE EXCEPTION 'Say why the request is refused.' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.invoice_edit_requests
     SET status = CASE WHEN p_approve THEN 'approved' ELSE 'refused' END,
         decided_by = uid, decided_at = now(), decision_note = NULLIF(btrim(COALESCE(p_note, '')), '')
   WHERE id = p_request_id;
END;
$$;
REVOKE ALL ON FUNCTION public.decide_invoice_edit(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_invoice_edit(uuid, boolean, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Edit an issued invoice
-- ─────────────────────────────────────────────────────────────────────────────
-- p_header: the fields to change, by column name. Anything not in the list of
--           editable fields is ignored, so the number, type and status cannot
--           be changed here.
-- p_items:  the full set of lines after the edit; they replace the old ones.
-- p_reason: needed when an admin edits a paid invoice without a request.
CREATE OR REPLACE FUNCTION public.edit_issued_invoice(
  p_invoice_id uuid, p_header jsonb, p_items jsonb, p_reason text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid      uuid := auth.uid();
  inv      record;
  v_ref    text;
  v_req    uuid;
  v_cols   text;
  v_settled numeric;
  v_total  numeric;
  v_date   date;
  editable text[] := ARRAY['customer_name', 'customer_email', 'customer_phone', 'customer_address', 'customer_tin',
                           'customer_id',
                           'event_name', 'event_date', 'event_venue', 'number_of_guests',
                           'subtotal', 'discount_percent', 'discount_amount', 'tax_percent', 'tax_amount',
                           'service_charge_percent', 'service_charge_amount',
                           'waiter_required', 'number_of_waiters', 'cost_per_waiter', 'waiter_total',
                           'total_amount', 'issue_date', 'due_date', 'payment_terms_days',
                           'notes', 'terms', 'account_name', 'account_number', 'bank_name'];
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Sign in first.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND OR NOT public.fn_can_edit_invoice(inv.user_id, uid) THEN
    RAISE EXCEPTION 'You don''t have access to edit this invoice.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_ref := COALESCE(inv.invoice_number, inv.quotation_number);

  IF inv.status = 'cancelled' THEN
    RAISE EXCEPTION '% is cancelled and cannot be edited. Copy it to a new document.', v_ref USING ERRCODE = 'check_violation';
  ELSIF inv.status <> 'invoice' THEN
    RAISE EXCEPTION '% is a quotation: edit it directly.', v_ref USING ERRCODE = 'check_violation';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_items) e WHERE btrim(COALESCE(e ->> 'description', '')) <> '') THEN
    RAISE EXCEPTION 'An invoice needs at least one line.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_header IS NULL OR jsonb_typeof(p_header) <> 'object' THEN
    p_header := '{}'::jsonb;
  END IF;

  -- A closed month stays closed.
  IF to_regprocedure('public.fn_books_locked(date)') IS NOT NULL THEN
    v_date := COALESCE(NULLIF(p_header ->> 'issue_date', '')::date, inv.issue_date);
    IF public.fn_books_locked(inv.issue_date) OR public.fn_books_locked(v_date) THEN
      RAISE EXCEPTION '% is dated in a period that has been closed. Raise a credit note instead.', v_ref
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Paid in full: an approved request, or an admin who says why.
  IF inv.payment_status = 'paid' THEN
    IF public.is_admin(uid) THEN
      SELECT id INTO v_req FROM public.invoice_edit_requests
       WHERE invoice_id = inv.id AND status IN ('pending', 'approved')
       FOR UPDATE;
      IF FOUND THEN
        UPDATE public.invoice_edit_requests
           SET status = 'used', used_at = now(),
               decided_by = COALESCE(decided_by, uid), decided_at = COALESCE(decided_at, now())
         WHERE id = v_req;
      ELSE
        IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
          RAISE EXCEPTION '% has been paid. Say why it is being edited (at least 10 characters).', v_ref
            USING ERRCODE = 'check_violation';
        END IF;
        INSERT INTO public.invoice_edit_requests
          (invoice_id, requested_by, reason, status, decided_by, decided_at, decision_note, used_at)
        VALUES (inv.id, uid, btrim(p_reason), 'used', uid, now(), 'Edited by an admin', now());
      END IF;
    ELSE
      SELECT id INTO v_req FROM public.invoice_edit_requests
       WHERE invoice_id = inv.id AND status = 'approved' AND requested_by = uid
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION '% has been paid and is locked. Ask an admin to approve an edit.', v_ref
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      UPDATE public.invoice_edit_requests SET status = 'used', used_at = now() WHERE id = v_req;
    END IF;
  END IF;

  PERFORM set_config('app.invoice_edit', inv.id::text, true);

  -- Stock the old lines took comes back (with its cost-of-sales entry), so the
  -- new lines can take theirs afresh.
  IF to_regprocedure('public.fn_reverse_invoice_movements(uuid)') IS NOT NULL THEN
    EXECUTE 'SELECT public.fn_reverse_invoice_movements($1)' USING inv.id;
  END IF;

  -- The lines: out with the old set, in with the new. Only columns the table
  -- has, and only those the caller sent, so a line keeps the table's defaults
  -- for anything left out.
  DELETE FROM public.invoice_items WHERE invoice_id = inv.id;
  SELECT string_agg(format('%I', c.column_name), ', ' ORDER BY c.ordinal_position) INTO v_cols
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.table_name = 'invoice_items'
     AND c.column_name NOT IN ('id', 'invoice_id', 'created_at')
     AND c.is_generated = 'NEVER'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e WHERE e ? c.column_name);
  EXECUTE format(
    'INSERT INTO public.invoice_items (invoice_id, %1$s)
     SELECT $1, %1$s FROM jsonb_populate_recordset(NULL::public.invoice_items, $2) r
      WHERE btrim(COALESCE(r.description, '''')) <> ''''', v_cols)
    USING inv.id, p_items;

  -- The header: only editable fields, and only the ones that really differ, so
  -- an edit that leaves the amounts alone posts nothing to the ledger.
  SELECT string_agg(format('%I', c.column_name), ', ' ORDER BY c.ordinal_position) INTO v_cols
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.table_name = 'invoices'
     AND c.column_name = ANY (editable)
     AND p_header ? c.column_name
     AND (p_header -> c.column_name) IS DISTINCT FROM (to_jsonb(inv) -> c.column_name);
  IF v_cols IS NOT NULL THEN
    EXECUTE format(
      'UPDATE public.invoices SET (%1$s) = (SELECT %1$s FROM jsonb_populate_record(NULL::public.invoices, $2)),
              updated_by = $3, updated_at = now()
        WHERE id = $1', v_cols)
      USING inv.id, p_header, uid;
  ELSE
    UPDATE public.invoices SET updated_by = uid, updated_at = now() WHERE id = inv.id;
  END IF;

  SELECT total_amount, COALESCE(amount_paid, 0) + COALESCE(amount_credited, 0)
    INTO v_total, v_settled
    FROM public.invoices WHERE id = inv.id;
  IF COALESCE(v_total, 0) <= 0 THEN
    RAISE EXCEPTION 'The total of % must be more than zero. Cancel the invoice instead.', v_ref
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_total < v_settled THEN
    RAISE EXCEPTION 'The new total of % (%) is less than what has already been paid or credited (%). Raise a credit note for a reduction.',
      v_ref, to_char(v_total, 'FM999,999,999,990.00'), to_char(v_settled, 'FM999,999,999,990.00')
      USING ERRCODE = 'check_violation';
  END IF;

  -- Paid, part paid or unpaid, against the new total.
  PERFORM public.fn_sync_invoice_settlement(inv.id);

  -- The new lines take their stock. Not enough on hand stops the whole edit.
  IF to_regprocedure('public.fn_consume_invoice_stock(uuid)') IS NOT NULL THEN
    EXECUTE 'SELECT public.fn_consume_invoice_stock($1)' USING inv.id;
  END IF;

  PERFORM set_config('app.invoice_edit', '', true);
END;
$$;
REVOKE ALL ON FUNCTION public.edit_issued_invoice(uuid, jsonb, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_issued_invoice(uuid, jsonb, jsonb, text) TO authenticated;

COMMIT;
