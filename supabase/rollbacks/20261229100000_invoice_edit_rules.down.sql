-- Undoes 20261229100000_invoice_edit_rules.sql: issued invoices are fully locked again
-- (the guards as 20261226100000_books_reconcile.sql left them). Edit requests are
-- dropped with their history; export the table first if it is wanted.
BEGIN;

DROP FUNCTION IF EXISTS public.edit_issued_invoice(uuid, jsonb, jsonb, text);
DROP FUNCTION IF EXISTS public.decide_invoice_edit(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.request_invoice_edit(uuid, text);
DROP FUNCTION IF EXISTS public.fn_can_edit_invoice(uuid, uuid);
DROP TABLE IF EXISTS public.invoice_edit_requests;

CREATE OR REPLACE FUNCTION public.fn_guard_invoice_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  free_keys  text[] := ARRAY['status', 'amount_paid', 'amount_credited', 'payment_status',
                             'updated_at', 'updated_by', 'archived', 'archived_at', 'archived_by',
                             'cancelled_at', 'cancelled_by', 'cancellation_reason',
                             -- The link to the customer record. The name printed on the
                             -- invoice stays locked; merging duplicates re-points the link.
                             'customer_id'];
  fill_once  text[] := ARRAY['due_date', 'payment_terms_days', 'customer_tin'];
  o jsonb; n jsonb; k text; changed text;
BEGIN
  IF OLD.status = 'invoice' AND NEW.status = 'quotation' THEN
    RAISE EXCEPTION 'Invoice % has been issued and cannot revert to a quotation. Raise a credit note instead.',
      COALESCE(OLD.invoice_number, OLD.quotation_number);
  END IF;

  IF OLD.status = 'cancelled' AND NEW.status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION '% is cancelled and cannot be brought back. Raise a new document.',
      COALESCE(OLD.invoice_number, OLD.quotation_number)
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status IN ('invoice', 'cancelled') THEN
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
      RAISE EXCEPTION '% is % and cannot be edited (%). Raise a credit note to correct it.',
        COALESCE(OLD.invoice_number, OLD.quotation_number),
        CASE OLD.status WHEN 'invoice' THEN 'issued' ELSE OLD.status END, changed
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

  IF v_status IN ('invoice', 'cancelled') THEN
    RAISE EXCEPTION 'The lines of % cannot be changed once it is issued. Raise a credit note to correct it.', v_ref
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.invoice_id IS DISTINCT FROM OLD.invoice_id THEN
    RAISE EXCEPTION 'A line cannot be moved to another document.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

COMMIT;
