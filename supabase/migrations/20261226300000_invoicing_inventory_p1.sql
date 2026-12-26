-- ═════════════════════════════════════════════════════════════════════════════
-- Invoicing and inventory, part 1 (2026-12-26)
--
-- Needs 20261226100000_books_reconcile.sql first (the invoice lock: an issued
-- invoice may only have due_date, payment_terms_days and customer_tin filled
-- in while they are empty, which is what the backfill below relies on).
--
--   I5   Due dates. invoices.due_date and invoices.payment_terms_days (0 = due
--        on receipt). A trigger fills the due date when none is given, counts
--        it again from the invoice date when a quotation from an earlier day
--        is converted, and refuses dates out of order on new and changed rows:
--        due date on or after the issue date; on a quotation, valid-until on
--        or after the issue date. Rows already saved are not re-checked, so an
--        old quotation with a bad valid-until can still be paid or cancelled.
--        Backfill: due_date = issue_date where it is empty.
--   I12  Line discounts and charge lines. invoice_items.line_type
--        (item | delivery | packaging), discount_type (percent | amount),
--        discount_value and discount_amount. total_price stays the line's net,
--        so everything that sums it is unchanged. Existing lines become plain
--        items with no discount.
--   I13  invoices.customer_tin (already added by 20260723120000; repeated here
--        for databases that missed it). company_profile holds the seller's
--        name, address and TIN for invoices and the structured export.
--   I9   Customer links. invoice_share_links holds one row per link: only the
--        SHA-256 of the token is stored, with an expiry and a revoke mark.
--        get_shared_invoice(token) is the one thing anon may call: it returns
--        the single document the token belongs to, with only the fields a
--        customer should see, and nothing for an unknown, expired or revoked
--        token. Tokens are 64 hex characters built from two random UUIDs (244
--        random bits), so they cannot be guessed or enumerated; there is no
--        per-address rate limit here (put one at the edge if wanted).
--        invoice_sends logs each send.
--   S11  fn_stock_item_history pages one item's movements on the server, with
--        the balance after each, so the item page no longer loads them all.
--
-- This migration changes no amount, status or stock quantity. The only rows it
-- updates are invoices with no due date.
--
-- Safe to run more than once.
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. I5 / I13: columns on invoices
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS customer_tin       text,
  ADD COLUMN IF NOT EXISTS due_date           date,
  ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.invoices.due_date IS
  'When payment is due. Ageing and overdue run from this, never from valid_until.';
COMMENT ON COLUMN public.invoices.payment_terms_days IS
  'Days from the invoice date to the due date. 0 = due on receipt.';
COMMENT ON COLUMN public.invoices.valid_until IS
  'Quotations only: the last day the quoted prices hold. Not a due date.';

-- Backfill before the date rules go on. The invoice lock lets due_date be set
-- once while it is empty, on issued and cancelled documents too.
UPDATE public.invoices
   SET due_date = issue_date
 WHERE due_date IS NULL;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. I5: due date default and date order
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_invoice_dates()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_issued_on date;
  v_changed   boolean;
BEGIN
  NEW.payment_terms_days := COALESCE(NEW.payment_terms_days, 0);
  IF NEW.payment_terms_days < 0 THEN
    RAISE EXCEPTION 'Payment terms cannot be a negative number of days.' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.due_date IS NULL THEN
      NEW.due_date := COALESCE(NEW.issue_date, current_date) + NEW.payment_terms_days;
    END IF;
    v_changed := true;
  ELSE
    IF NEW.status = 'invoice' AND OLD.status IS DISTINCT FROM 'invoice' THEN
      -- A quotation becoming an invoice. Terms run from the invoice date: when
      -- the quotation was written on an earlier day, count the due date again
      -- from today, unless this same update sets a due date of its own. A
      -- document written and issued on the same day keeps the date it was
      -- given (that is a sale invoiced in one step, possibly back-dated).
      v_issued_on := (COALESCE(NEW.converted_at, now()) AT TIME ZONE 'Africa/Lagos')::date;
      IF NEW.due_date IS NULL
         OR (NEW.due_date IS NOT DISTINCT FROM OLD.due_date
             AND (NEW.created_at AT TIME ZONE 'Africa/Lagos')::date < v_issued_on) THEN
        NEW.due_date := GREATEST(NEW.issue_date, v_issued_on) + NEW.payment_terms_days;
      END IF;
    ELSIF NEW.due_date IS NULL
       OR (NEW.due_date IS NOT DISTINCT FROM OLD.due_date
           AND OLD.status = 'quotation'
           AND (NEW.issue_date IS DISTINCT FROM OLD.issue_date
                OR NEW.payment_terms_days IS DISTINCT FROM OLD.payment_terms_days)) THEN
      -- The issue date or the terms of a quotation moved and the due date was
      -- left alone (an older screen does not send one): keep it in step.
      NEW.due_date := NEW.issue_date + NEW.payment_terms_days;
    END IF;

    v_changed := NEW.issue_date         IS DISTINCT FROM OLD.issue_date
              OR NEW.due_date           IS DISTINCT FROM OLD.due_date
              OR NEW.valid_until        IS DISTINCT FROM OLD.valid_until
              OR NEW.payment_terms_days IS DISTINCT FROM OLD.payment_terms_days
              OR (NEW.status = 'invoice' AND OLD.status IS DISTINCT FROM 'invoice');
  END IF;

  -- Only what is being written now is checked; rows saved before this rule
  -- are left as they are until someone changes their dates.
  IF v_changed AND NEW.status IS DISTINCT FROM 'cancelled' THEN
    IF NEW.due_date < NEW.issue_date THEN
      RAISE EXCEPTION 'The due date (%) cannot be before the issue date (%).',
        to_char(NEW.due_date, 'DD Mon YYYY'), to_char(NEW.issue_date, 'DD Mon YYYY')
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'quotation' AND NEW.valid_until IS NOT NULL AND NEW.valid_until < NEW.issue_date THEN
      RAISE EXCEPTION 'Valid until (%) cannot be before the issue date (%).',
        to_char(NEW.valid_until, 'DD Mon YYYY'), to_char(NEW.issue_date, 'DD Mon YYYY')
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_invoice_dates() FROM PUBLIC, anon, authenticated;

-- Named to run after trg_guard_invoice_update and trg_invoice_customer_rules
-- (BEFORE triggers fire in name order), so the lock has already had its say
-- and a new quotation already has its default valid-until.
DROP TRIGGER IF EXISTS trg_invoice_dates ON public.invoices;
CREATE TRIGGER trg_invoice_dates
  BEFORE INSERT OR UPDATE OF issue_date, due_date, valid_until, payment_terms_days, status
  ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.fn_invoice_dates();

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. I12: line discounts and charge lines
-- ─────────────────────────────────────────────────────────────────────────────
-- Adding a column with a constant default rewrites no row and fires no trigger,
-- so this is safe on the lines of issued invoices.
ALTER TABLE public.invoice_items
  ADD COLUMN IF NOT EXISTS line_type       text          NOT NULL DEFAULT 'item',
  ADD COLUMN IF NOT EXISTS discount_type   text,
  ADD COLUMN IF NOT EXISTS discount_value  numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_amount numeric(12,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoice_items_line_type_check'
                   AND conrelid = 'public.invoice_items'::regclass) THEN
    ALTER TABLE public.invoice_items ADD CONSTRAINT invoice_items_line_type_check
      CHECK (line_type IN ('item', 'delivery', 'packaging'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoice_items_discount_check'
                   AND conrelid = 'public.invoice_items'::regclass) THEN
    ALTER TABLE public.invoice_items ADD CONSTRAINT invoice_items_discount_check
      CHECK ((discount_type IS NULL OR discount_type IN ('percent', 'amount'))
             AND discount_value >= 0 AND discount_amount >= 0
             AND (discount_type IS DISTINCT FROM 'percent' OR discount_value <= 100));
  END IF;
END $$;

COMMENT ON COLUMN public.invoice_items.line_type IS
  'item = goods or a service; delivery and packaging are charge lines (VAT applies, the document discount and service charge do not).';
COMMENT ON COLUMN public.invoice_items.discount_amount IS
  'The line''s own discount in naira. total_price is the line after it.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. I13: the seller's details
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.company_profile (
  id         boolean     PRIMARY KEY DEFAULT true CHECK (id),   -- one row
  name       text        NOT NULL DEFAULT 'Sizzling Spices',
  tagline    text,
  address    text,
  phone      text,
  email      text,
  tin        text,
  rc_number  text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.company_profile (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.company_profile ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "company_profile_select" ON public.company_profile;
CREATE POLICY "company_profile_select" ON public.company_profile
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) IS NOT NULL);

DROP POLICY IF EXISTS "company_profile_admin_write" ON public.company_profile;
CREATE POLICY "company_profile_admin_write" ON public.company_profile
  FOR ALL TO authenticated
  USING (public.is_admin((SELECT auth.uid())))
  WITH CHECK (public.is_admin((SELECT auth.uid())));

REVOKE ALL ON public.company_profile FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.company_profile TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. I9: customer links and the send log
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.invoice_share_links (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id     uuid        NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  token_hash     text        NOT NULL UNIQUE,          -- SHA-256 of the token; the token itself is never stored
  expires_at     timestamptz NOT NULL,
  revoked_at     timestamptz,
  revoked_by     uuid,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_viewed_at timestamptz,
  view_count     integer     NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS invoice_share_links_invoice_idx ON public.invoice_share_links (invoice_id);

CREATE TABLE IF NOT EXISTS public.invoice_sends (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id    uuid        NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  share_link_id uuid        REFERENCES public.invoice_share_links(id) ON DELETE SET NULL,
  channel       text        NOT NULL CHECK (channel IN ('whatsapp', 'email', 'link')),
  recipient     text,
  sent_by       uuid        DEFAULT auth.uid(),
  sent_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_sends_invoice_idx ON public.invoice_sends (invoice_id, sent_at DESC);

ALTER TABLE public.invoice_share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_sends       ENABLE ROW LEVEL SECURITY;

-- Both follow the invoice: the subquery runs under the caller's own access to
-- invoices, so whoever can see an invoice can see its links and sends.
DROP POLICY IF EXISTS "invoice_share_links_select" ON public.invoice_share_links;
CREATE POLICY "invoice_share_links_select" ON public.invoice_share_links
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_id));

DROP POLICY IF EXISTS "invoice_sends_select" ON public.invoice_sends;
CREATE POLICY "invoice_sends_select" ON public.invoice_sends
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_id));

DROP POLICY IF EXISTS "invoice_sends_insert" ON public.invoice_sends;
CREATE POLICY "invoice_sends_insert" ON public.invoice_sends
  FOR INSERT TO authenticated
  WITH CHECK (sent_by = (SELECT auth.uid())
              AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_id));

-- Links are made and revoked only through the functions below.
REVOKE ALL ON public.invoice_share_links FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.invoice_sends       FROM PUBLIC, anon, authenticated;
GRANT SELECT         ON public.invoice_share_links TO authenticated;
GRANT SELECT, INSERT ON public.invoice_sends       TO authenticated;

-- May this user see this invoice? The same test the invoices_select policy
-- applies to owners, admins and departments with invoice access.
CREATE OR REPLACE FUNCTION public.fn_can_share_invoice(p_invoice_id uuid, p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.invoices i
     WHERE i.id = p_invoice_id
       AND (i.user_id = p_user
            OR public.is_admin(p_user)
            OR public.has_department_permission(p_user, 'invoices', 'view')));
$$;
REVOKE ALL ON FUNCTION public.fn_can_share_invoice(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- A new link for one invoice. The token is returned once and never stored.
CREATE OR REPLACE FUNCTION public.create_invoice_share_link(p_invoice_id uuid, p_days integer DEFAULT 30)
RETURNS TABLE (token text, link_id uuid, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid    uuid := auth.uid();
  v_status text;
  v_token  text;
  v_id     uuid;
  v_until  timestamptz;
BEGIN
  IF NOT public.fn_can_share_invoice(p_invoice_id, v_uid) THEN
    RAISE EXCEPTION 'You don''t have access to this invoice.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT i.status INTO v_status FROM public.invoices i WHERE i.id = p_invoice_id;
  IF v_status = 'cancelled' THEN
    RAISE EXCEPTION 'A cancelled document cannot be sent.' USING ERRCODE = 'check_violation';
  END IF;
  -- Nobody sends one invoice fifty times a day; this stops a runaway script.
  IF (SELECT count(*) FROM public.invoice_share_links l
       WHERE l.invoice_id = p_invoice_id AND l.created_at > now() - interval '1 day') >= 50 THEN
    RAISE EXCEPTION 'Too many links were made for this invoice today. Try again tomorrow.' USING ERRCODE = 'check_violation';
  END IF;

  -- Two random UUIDs: 244 random bits, 64 hex characters.
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_until := now() + make_interval(days => LEAST(GREATEST(COALESCE(p_days, 30), 1), 365));

  INSERT INTO public.invoice_share_links (invoice_id, token_hash, expires_at, created_by)
  VALUES (p_invoice_id, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_until, v_uid)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_token, v_id, v_until;
END;
$$;
REVOKE ALL ON FUNCTION public.create_invoice_share_link(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_invoice_share_link(uuid, integer) TO authenticated;

-- Withdraw one link, or every live link of an invoice. Returns how many.
CREATE OR REPLACE FUNCTION public.revoke_invoice_share_link(p_link_id uuid DEFAULT NULL, p_invoice_id uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_invoice uuid := p_invoice_id;
  v_count   integer;
BEGIN
  IF p_link_id IS NOT NULL THEN
    SELECT l.invoice_id INTO v_invoice FROM public.invoice_share_links l WHERE l.id = p_link_id;
  END IF;
  IF v_invoice IS NULL OR NOT public.fn_can_share_invoice(v_invoice, v_uid) THEN
    RAISE EXCEPTION 'You don''t have access to this invoice.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.invoice_share_links l
     SET revoked_at = now(), revoked_by = v_uid
   WHERE l.invoice_id = v_invoice
     AND (p_link_id IS NULL OR l.id = p_link_id)
     AND l.revoked_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_invoice_share_link(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_invoice_share_link(uuid, uuid) TO authenticated;

-- The customer's view. Callable without signing in, so it is written to give
-- away nothing: one document per token, a fixed list of fields, and the same
-- empty answer for a token that is unknown, expired, revoked or malformed.
CREATE OR REPLACE FUNCTION public.get_shared_invoice(p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_link    public.invoice_share_links%ROWTYPE;
  v_invoice jsonb;
  v_items   jsonb;
  v_seller  jsonb;
  -- What a customer sees. No internal ids, no staff, no audit or ledger fields.
  inv_keys  text[] := ARRAY[
    'quotation_number', 'invoice_number', 'invoice_type', 'status',
    'customer_name', 'customer_email', 'customer_phone', 'customer_address', 'customer_tin',
    'event_name', 'event_date', 'event_venue', 'number_of_guests',
    'subtotal', 'discount_percent', 'discount_amount', 'tax_percent', 'tax_amount',
    'service_charge_percent', 'service_charge_amount',
    'waiter_required', 'number_of_waiters', 'cost_per_waiter', 'waiter_total',
    'total_amount', 'amount_paid', 'amount_credited', 'payment_status',
    'issue_date', 'valid_until', 'due_date', 'payment_terms_days', 'converted_at',
    'notes', 'terms', 'bank_name', 'account_number', 'account_name'];
  item_keys text[] := ARRAY[
    'description', 'item_details', 'quantity', 'unit', 'unit_price', 'total_price', 'sort_order',
    'line_type', 'discount_type', 'discount_value', 'discount_amount'];
BEGIN
  IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_link
    FROM public.invoice_share_links l
   WHERE l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     AND l.revoked_at IS NULL
     AND l.expires_at > now();
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(to_jsonb(i)) e WHERE e.key = ANY (inv_keys))
    INTO v_invoice
    FROM public.invoices i
   WHERE i.id = v_link.invoice_id;
  IF v_invoice IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(x.line ORDER BY x.sort_order, x.created_at), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT it.sort_order, it.created_at,
             (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(to_jsonb(it)) e WHERE e.key = ANY (item_keys))
               AS line
        FROM public.invoice_items it
       WHERE it.invoice_id = v_link.invoice_id
    ) x;

  SELECT jsonb_build_object('name', c.name, 'tagline', c.tagline, 'address', c.address, 'phone', c.phone,
                            'email', c.email, 'tin', c.tin, 'rc_number', c.rc_number)
    INTO v_seller
    FROM public.company_profile c
   LIMIT 1;

  UPDATE public.invoice_share_links l
     SET view_count = l.view_count + 1, last_viewed_at = now()
   WHERE l.id = v_link.id;

  RETURN jsonb_build_object(
    'invoice',    v_invoice,
    'items',      v_items,
    'seller',     v_seller,
    'expires_at', v_link.expires_at);
END;
$$;
REVOKE ALL ON FUNCTION public.get_shared_invoice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_shared_invoice(text) TO anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. S11: one item's stock history, a page at a time
-- ─────────────────────────────────────────────────────────────────────────────
-- Each row carries the balance it left behind, worked backwards from the
-- stock on hand, so a page in the middle of a long history is still right.
-- Movements from before the item's latest unit change or opening count are in
-- another unit: they are listed, marked is_old, and left out of the balance.
--
-- SECURITY INVOKER on purpose: it reads inventory_movements, products and skus
-- with the caller's own row-level access, and so can show nothing the tables
-- would not.
CREATE OR REPLACE FUNCTION public.fn_stock_item_history(
  p_sku_id uuid,
  p_type   text    DEFAULT NULL,
  p_from   date    DEFAULT NULL,
  p_to     date    DEFAULT NULL,
  p_limit  integer DEFAULT 25,
  p_offset integer DEFAULT 0
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_ids     uuid[];
  v_on_hand numeric;
  v_reset   timestamptz;
  v_out     jsonb;
BEGIN
  SELECT array_agg(p.id) INTO v_ids FROM public.products p WHERE p.sku_id = p_sku_id;
  SELECT s.stock_quantity INTO v_on_hand FROM public.skus s WHERE s.id = p_sku_id;
  v_ids := COALESCE(v_ids, '{}');
  SELECT max(c.changed_at) INTO v_reset FROM public.product_unit_changes c WHERE c.product_id = ANY (v_ids);

  WITH base AS (
    SELECT m.*, (v_reset IS NOT NULL AND m.created_at < v_reset) AS is_old
      FROM public.inventory_movements m
     WHERE m.product_id = ANY (v_ids)
  ), w AS (
    SELECT b.*,
           CASE WHEN b.is_old THEN NULL
                ELSE COALESCE(v_on_hand, 0) - COALESCE(sum(CASE WHEN b.is_old THEN 0 ELSE b.quantity_change END) OVER (
                       ORDER BY b.occurred_on DESC, b.created_at DESC, b.id DESC
                       ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)
           END AS balance
      FROM base b
  ), f AS (
    SELECT * FROM w
     WHERE (p_type IS NULL OR w.movement_type = p_type)
       AND (p_from IS NULL OR w.occurred_on >= p_from)
       AND (p_to   IS NULL OR w.occurred_on <= p_to)
  )
  SELECT jsonb_build_object(
    'total',     (SELECT count(*) FROM f),
    'all_total', (SELECT count(*) FROM w),
    'total_in',  (SELECT COALESCE(sum(f.quantity_change) FILTER (WHERE f.quantity_change > 0 AND NOT f.is_old), 0) FROM f),
    'total_out', (SELECT COALESCE(-sum(f.quantity_change) FILTER (WHERE f.quantity_change < 0 AND NOT f.is_old), 0) FROM f),
    'rows',      (SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.occurred_on DESC, x.created_at DESC, x.id DESC), '[]'::jsonb)
                    FROM (SELECT * FROM f
                           ORDER BY f.occurred_on DESC, f.created_at DESC, f.id DESC
                           LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 1000)
                          OFFSET GREATEST(COALESCE(p_offset, 0), 0)) x),
    -- Closing balance on each day with a movement (the date filter applies, the type filter does not).
    'chart',     (SELECT COALESCE(jsonb_agg(jsonb_build_object('date', d.occurred_on, 'balance', d.balance) ORDER BY d.occurred_on), '[]'::jsonb)
                    FROM (SELECT DISTINCT ON (w.occurred_on) w.occurred_on, w.balance
                            FROM w
                           WHERE NOT w.is_old
                             AND (p_from IS NULL OR w.occurred_on >= p_from)
                             AND (p_to   IS NULL OR w.occurred_on <= p_to)
                           ORDER BY w.occurred_on, w.created_at DESC, w.id DESC) d)
  ) INTO v_out;

  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_stock_item_history(uuid, text, date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_stock_item_history(uuid, text, date, date, integer, integer) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ── Verify ───────────────────────────────────────────────────────────────────
-- Every document has a due date on or after its issue date. Expect zero rows
-- for the first; the second lists rows saved before this rule whose dates are
-- out of order (they are left alone until edited).
--
--   SELECT count(*) FROM public.invoices WHERE due_date IS NULL;
--   SELECT COALESCE(invoice_number, quotation_number), status, issue_date, due_date, valid_until
--     FROM public.invoices
--    WHERE due_date < issue_date OR (status = 'quotation' AND valid_until < issue_date);
--
-- The date rule refuses a bad date (run inside a transaction and roll back):
--
--   BEGIN;
--   UPDATE public.invoices SET due_date = issue_date - 1
--    WHERE id = (SELECT id FROM public.invoices WHERE status = 'quotation' LIMIT 1);   -- expect an error
--   ROLLBACK;
--
-- Lines are all plain items with no discount straight after this runs.
--
--   SELECT line_type, count(*), sum(discount_amount) FROM public.invoice_items GROUP BY 1;
--
-- Who may call what. Expect anon = true only for get_shared_invoice.
--
--   SELECT p.proname,
--          has_function_privilege('anon', p.oid, 'EXECUTE')          AS anon,
--          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated
--     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'public'
--      AND p.proname IN ('get_shared_invoice', 'create_invoice_share_link', 'revoke_invoice_share_link',
--                        'fn_can_share_invoice', 'fn_invoice_dates', 'fn_stock_item_history');
--
-- anon can read none of the new tables. Expect false, false, false.
--
--   SELECT has_table_privilege('anon', 'public.invoice_share_links', 'SELECT'),
--          has_table_privilege('anon', 'public.invoice_sends', 'SELECT'),
--          has_table_privilege('anon', 'public.company_profile', 'SELECT');
--
-- A made-up token returns nothing.
--
--   SELECT public.get_shared_invoice(repeat('0', 64));     -- expect NULL
--
-- Set the seller's TIN (also editable under Admin > Bank accounts):
--
--   UPDATE public.company_profile SET tin = '<TIN>', rc_number = '<RC number>';
