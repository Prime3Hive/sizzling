-- ═════════════════════════════════════════════════════════════════════════════
-- MASTER DATA (2026-12-26): customers, suppliers, tax codes, item fields, bundles
--
-- Fix document of 25 Dec 2026: I2, I4 (data side), S6, S7 and the catalogue.
-- Needs 20261226100000_books_reconcile.sql first.
--
--   I2  Customers are records, not text copied from old documents. Invoices and
--       sales link to one. Duplicates are merged with merge_customers().
--       fn_customer_statement() is the statement of account.
--   S7  Suppliers (the payees table) gain contacts, bank details and terms, and
--       merge_payees() folds "Market", "MARKET" and "MARKETS" into one. A new
--       purchase order must pick a supplier record.
--   I4  Tax codes live on the item: standard 7.5%, zero-rated, exempt, with a
--       flag for whether the selling price already includes VAT.
--   S6  Items gain barcode, tax code, pack quantity, preferred supplier and
--       storage location, and three more types: packaging, consumable, service.
--       (Item code, selling price, type and shelf life already exist as
--       skus.sku_code, products.price, products.item_class and
--       products.shelf_life_days.)
--   Bundles: a combo or platter is a product made of other products.
--
-- Nothing here creates customers or products by itself. The customer list is
-- built from past documents by build_customers_from_documents(), run from the
-- Customers page, and the menu is loaded from the Catalogue page.
--
-- Safe to run more than once.
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Customers
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.customers (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text        NOT NULL CHECK (btrim(name) <> ''),
  customer_type      text        NOT NULL DEFAULT 'organisation'
                       CHECK (customer_type IN ('individual', 'organisation', 'government')),
  tin                text,
  email              text,
  phone              text,
  address            text,
  payment_terms_days integer     NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
  -- Names a payment may arrive under: a director, a driver, an old spelling.
  payer_aliases      text[]      NOT NULL DEFAULT '{}',
  notes              text,
  is_active          boolean     NOT NULL DEFAULT true,
  merged_into        uuid        REFERENCES public.customers(id) ON DELETE SET NULL,
  created_by         uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- One live record per name, ignoring case and spacing.
CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_name_live
  ON public.customers (lower(regexp_replace(btrim(name), '\s+', ' ', 'g')))
  WHERE merged_into IS NULL;

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "customers_read" ON public.customers;
CREATE POLICY "customers_read" ON public.customers
  FOR SELECT TO authenticated USING ((SELECT public.fn_is_approved_user((SELECT auth.uid()))));
-- Anyone who can raise a quotation can add the customer it is for. Editing a
-- record's terms, TIN and aliases, and merging, is Finance.
DROP POLICY IF EXISTS "customers_insert" ON public.customers;
CREATE POLICY "customers_insert" ON public.customers
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.fn_is_approved_user((SELECT auth.uid()))) AND merged_into IS NULL);
DROP POLICY IF EXISTS "customers_update" ON public.customers;
CREATE POLICY "customers_update" ON public.customers
  FOR UPDATE TO authenticated
  USING ((SELECT public.fn_is_finance((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.fn_is_finance((SELECT auth.uid()))));
REVOKE ALL ON public.customers FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.customers TO authenticated;

ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL;
ALTER TABLE public.sales    ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_invoices_customer ON public.invoices(customer_id);
CREATE INDEX IF NOT EXISTS idx_sales_customer    ON public.sales(customer_id);

/** A name that is not a customer: a walk-in, or a daily sales report filed as an invoice. */
CREATE OR REPLACE FUNCTION public.fn_is_placeholder_customer(p_name text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT COALESCE(btrim(p_name), '') = ''
      OR p_name ~* '^\s*walk[\s-]*in'
      OR p_name ~* '^\s*sales\s+report'
      OR p_name ~* '^\s*(n/?a|none|unknown|customer|cash)\s*$';
$$;

/**
 * Create customer records from the names on past invoices and sales, and link
 * each document to its customer. Names that differ only by case or spacing
 * become one customer; walk-ins and "Sales Report" entries are skipped.
 * Returns how many customers were created and how many documents were linked.
 */
CREATE OR REPLACE FUNCTION public.build_customers_from_documents()
RETURNS TABLE (customers_created integer, invoices_linked integer, sales_linked integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n_c int := 0; n_i int := 0; n_s int := 0; r record; v_id uuid;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.fn_is_finance(auth.uid()) THEN
    RAISE EXCEPTION 'Only Finance can build the customer list.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  FOR r IN
    WITH names AS (
      SELECT lower(regexp_replace(btrim(i.customer_name), '\s+', ' ', 'g')) AS k,
             regexp_replace(btrim(i.customer_name), '\s+', ' ', 'g')        AS name,
             to_jsonb(i) AS j, i.created_at
        FROM public.invoices i
       WHERE NOT public.fn_is_placeholder_customer(i.customer_name)
      UNION ALL
      SELECT lower(regexp_replace(btrim(s.customer_name), '\s+', ' ', 'g')),
             regexp_replace(btrim(s.customer_name), '\s+', ' ', 'g'),
             to_jsonb(s), (to_jsonb(s) ->> 'created_at')::timestamptz
        FROM public.sales s
       WHERE NOT public.fn_is_placeholder_customer(s.customer_name)
    )
    -- The most recent document supplies the spelling and the contact details.
    SELECT DISTINCT ON (k) k, name,
           NULLIF(btrim(j ->> 'customer_email'), '')   AS email,
           NULLIF(btrim(j ->> 'customer_phone'), '')   AS phone,
           NULLIF(btrim(j ->> 'customer_address'), '') AS address,
           NULLIF(btrim(j ->> 'customer_tin'), '')     AS tin
      FROM names ORDER BY k, created_at DESC NULLS LAST
  LOOP
    SELECT id INTO v_id FROM public.customers
     WHERE merged_into IS NULL AND lower(regexp_replace(btrim(name), '\s+', ' ', 'g')) = r.k;
    IF v_id IS NULL THEN
      -- A name that was merged away points at the record it was merged into.
      SELECT merged_into INTO v_id FROM public.customers
       WHERE merged_into IS NOT NULL AND lower(regexp_replace(btrim(name), '\s+', ' ', 'g')) = r.k LIMIT 1;
    END IF;
    IF v_id IS NULL THEN
      INSERT INTO public.customers (name, email, phone, address, tin, created_by)
      VALUES (r.name, r.email, r.phone, r.address, r.tin, auth.uid())
      RETURNING id INTO v_id;
      n_c := n_c + 1;
    END IF;

    WITH u AS (
      UPDATE public.invoices SET customer_id = v_id
       WHERE customer_id IS NULL
         AND lower(regexp_replace(btrim(customer_name), '\s+', ' ', 'g')) = r.k RETURNING 1)
    SELECT n_i + count(*) INTO n_i FROM u;
    WITH u AS (
      UPDATE public.sales SET customer_id = v_id
       WHERE customer_id IS NULL
         AND lower(regexp_replace(btrim(customer_name), '\s+', ' ', 'g')) = r.k RETURNING 1)
    SELECT n_s + count(*) INTO n_s FROM u;
  END LOOP;

  RETURN QUERY SELECT n_c, n_i, n_s;
END;
$$;
REVOKE ALL ON FUNCTION public.build_customers_from_documents() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.build_customers_from_documents() TO authenticated;

/**
 * Fold duplicate customers into one. Their documents move to the record kept,
 * their names and aliases become its payer aliases (so a payment under an old
 * spelling still suggests the right customer), and the duplicates are retired,
 * not deleted.
 */
CREATE OR REPLACE FUNCTION public.merge_customers(p_keep uuid, p_merge uuid[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int := 0; v_aliases text[];
BEGIN
  IF NOT public.fn_is_finance(auth.uid()) THEN
    RAISE EXCEPTION 'Only Finance can merge customers.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_keep = ANY (p_merge) THEN
    RAISE EXCEPTION 'The customer to keep cannot also be merged away.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customers WHERE id = p_keep AND merged_into IS NULL) THEN
    RAISE EXCEPTION 'The customer to keep does not exist or was itself merged.' USING ERRCODE = 'check_violation';
  END IF;

  SELECT array_agg(DISTINCT a) INTO v_aliases FROM (
    SELECT c.name AS a FROM public.customers c WHERE c.id = ANY (p_merge) AND c.merged_into IS NULL
    UNION
    SELECT unnest(c.payer_aliases) FROM public.customers c WHERE c.id = ANY (p_merge) AND c.merged_into IS NULL
  ) x WHERE btrim(a) <> '';

  UPDATE public.invoices SET customer_id = p_keep WHERE customer_id = ANY (p_merge);
  UPDATE public.sales    SET customer_id = p_keep WHERE customer_id = ANY (p_merge);
  -- Records merged earlier into one of these now point at the record kept.
  UPDATE public.customers SET merged_into = p_keep WHERE merged_into = ANY (p_merge);

  WITH u AS (
    UPDATE public.customers SET merged_into = p_keep, is_active = false, updated_at = now()
     WHERE id = ANY (p_merge) AND merged_into IS NULL RETURNING 1)
  SELECT count(*) INTO n FROM u;

  UPDATE public.customers k
     SET payer_aliases = (SELECT COALESCE(array_agg(DISTINCT a), '{}')
                            FROM unnest(k.payer_aliases || COALESCE(v_aliases, '{}')) a
                           WHERE lower(a) <> lower(k.name)),
         updated_at = now()
   WHERE k.id = p_keep;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.merge_customers(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_customers(uuid, uuid[]) TO authenticated;

/**
 * Statement of account: every invoice, payment, credit note and refund for one
 * customer in a period, with a running balance. The first row is the balance
 * brought forward.
 */
CREATE OR REPLACE FUNCTION public.fn_customer_statement(p_customer uuid, p_from date, p_to date)
RETURNS TABLE (entry_date date, kind text, reference text, description text,
               debit numeric, credit numeric, balance numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_can_read_finance(auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to customer statements.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'Give a from and to date.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  WITH moves AS (
    SELECT i.issue_date AS d, 1 AS ord, 'invoice'::text AS k, i.invoice_number AS ref,
           'Invoice'::text AS descr, i.total_amount AS dr, 0::numeric AS cr, i.created_at AS at
      FROM public.invoices i
     WHERE i.customer_id = p_customer AND i.status = 'invoice'
    UNION ALL
    SELECT ip.payment_date, 2, 'payment', i.invoice_number,
           'Payment' || CASE WHEN COALESCE(ip.wht_amount, 0) > 0 THEN ' (incl. tax withheld)' ELSE '' END,
           0, ip.amount + COALESCE(ip.wht_amount, 0), NULL::timestamptz
      FROM public.invoice_payments ip JOIN public.invoices i ON i.id = ip.invoice_id
     WHERE i.customer_id = p_customer AND i.status = 'invoice'
    UNION ALL
    SELECT cn.credit_date, 3, 'credit_note', cn.credit_number, 'Credit note: ' || cn.reason,
           0, cn.amount, cn.created_at
      FROM public.credit_notes cn JOIN public.invoices i ON i.id = cn.invoice_id
     WHERE i.customer_id = p_customer AND cn.cancelled_at IS NULL
    UNION ALL
    SELECT COALESCE(cn.refund_date, cn.credit_date), 4, 'refund', cn.credit_number, 'Refund paid',
           cn.refund_amount, 0, cn.created_at
      FROM public.credit_notes cn JOIN public.invoices i ON i.id = cn.invoice_id
     WHERE i.customer_id = p_customer AND cn.cancelled_at IS NULL AND cn.refund_amount > 0
  ),
  opening AS (
    SELECT COALESCE(sum(dr - cr), 0) AS b FROM moves WHERE d < p_from
  ),
  rows AS (
    SELECT p_from AS d, 0 AS ord, 'brought_forward'::text AS k, NULL::text AS ref,
           'Balance brought forward'::text AS descr,
           GREATEST((SELECT b FROM opening), 0) AS dr, GREATEST(-(SELECT b FROM opening), 0) AS cr,
           NULL::timestamptz AS at
    UNION ALL
    SELECT d, ord, k, ref, descr, dr, cr, at FROM moves WHERE d BETWEEN p_from AND p_to
  )
  SELECT r.d, r.k, r.ref, r.descr, round(r.dr, 2), round(r.cr, 2),
         round(sum(r.dr - r.cr) OVER (ORDER BY r.d, r.ord, r.at NULLS LAST, r.ref
                                      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW), 2)
    FROM rows r
   ORDER BY r.d, r.ord, r.at NULLS LAST, r.ref;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_customer_statement(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_customer_statement(uuid, date, date) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Suppliers
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.payees
  ADD COLUMN IF NOT EXISTS email               text,
  ADD COLUMN IF NOT EXISTS address             text,
  ADD COLUMN IF NOT EXISTS bank_name           text,
  ADD COLUMN IF NOT EXISTS bank_account_number text,
  ADD COLUMN IF NOT EXISTS bank_account_name   text,
  ADD COLUMN IF NOT EXISTS payment_terms_days  integer NOT NULL DEFAULT 0;

/** Fold duplicate suppliers into one: their expenses and purchase orders move to the record kept. */
CREATE OR REPLACE FUNCTION public.merge_payees(p_keep uuid, p_merge uuid[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int := 0; v_name text;
BEGIN
  IF NOT public.fn_is_finance(auth.uid()) THEN
    RAISE EXCEPTION 'Only Finance can merge suppliers.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_keep = ANY (p_merge) THEN
    RAISE EXCEPTION 'The supplier to keep cannot also be merged away.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT name INTO v_name FROM public.payees WHERE id = p_keep;
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'The supplier to keep does not exist.' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.expenses SET payee_id = p_keep WHERE payee_id = ANY (p_merge);
  IF to_regclass('public.expense_line') IS NOT NULL THEN
    EXECUTE 'UPDATE public.expense_line SET payee_id = $1 WHERE payee_id = ANY ($2)' USING p_keep, p_merge;
  END IF;
  IF to_regclass('public.lpos') IS NOT NULL THEN
    -- Both columns together, so the purchase order shows the surviving name.
    EXECUTE 'UPDATE public.lpos SET payee_id = $1, supplier_name = $2 WHERE payee_id = ANY ($3)'
      USING p_keep, v_name, p_merge;
  END IF;
  IF to_regclass('public.products') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'preferred_payee_id') THEN
    EXECUTE 'UPDATE public.products SET preferred_payee_id = $1 WHERE preferred_payee_id = ANY ($2)' USING p_keep, p_merge;
  END IF;

  WITH d AS (DELETE FROM public.payees WHERE id = ANY (p_merge) RETURNING 1)
  SELECT count(*) INTO n FROM d;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.merge_payees(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_payees(uuid, uuid[]) TO authenticated;

-- A new purchase order names a supplier record. Typing a name no longer makes
-- a new supplier on the fly, which is how "Market", "MARKETS" and
-- "Market, Zartech" came to be three suppliers. Fires before
-- trg_lpo_supplier_rules, which then copies the record's spelling.
DO $$
BEGIN
  IF to_regclass('public.lpos') IS NULL THEN RETURN; END IF;

  CREATE OR REPLACE FUNCTION public.fn_lpo_needs_supplier()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
  BEGIN
    IF NEW.payee_id IS NULL THEN
      RAISE EXCEPTION 'Choose the supplier from the supplier list. Add them there first if they are new.'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT name INTO NEW.supplier_name FROM public.payees WHERE id = NEW.payee_id;
    IF NEW.supplier_name IS NULL THEN
      RAISE EXCEPTION 'That supplier is no longer on the list.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END;
  $f$;

  DROP TRIGGER IF EXISTS trg_a_lpo_needs_supplier ON public.lpos;
  CREATE TRIGGER trg_a_lpo_needs_supplier
    BEFORE INSERT ON public.lpos
    FOR EACH ROW EXECUTE FUNCTION public.fn_lpo_needs_supplier();
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Tax codes and item fields
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tax_codes (
  code       text         PRIMARY KEY,
  name       text         NOT NULL,
  rate       numeric(6,3) NOT NULL CHECK (rate >= 0 AND rate <= 100),
  is_active  boolean      NOT NULL DEFAULT true,
  sort_order integer      NOT NULL DEFAULT 0
);
INSERT INTO public.tax_codes (code, name, rate, sort_order) VALUES
  ('STD',    'Standard rate (7.5%)', 7.5, 10),
  ('ZERO',   'Zero-rated',           0,   20),
  ('EXEMPT', 'Exempt',               0,   30)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE public.tax_codes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tax_codes_read" ON public.tax_codes;
CREATE POLICY "tax_codes_read" ON public.tax_codes
  FOR SELECT TO authenticated USING ((SELECT public.fn_is_approved_user((SELECT auth.uid()))));
DROP POLICY IF EXISTS "tax_codes_admin_write" ON public.tax_codes;
CREATE POLICY "tax_codes_admin_write" ON public.tax_codes
  FOR ALL TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));
REVOKE ALL ON public.tax_codes FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.tax_codes TO authenticated;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS barcode            text,
  ADD COLUMN IF NOT EXISTS tax_code           text NOT NULL DEFAULT 'STD' REFERENCES public.tax_codes(code),
  -- Menu prices include VAT: net price = price / (1 + rate).
  ADD COLUMN IF NOT EXISTS price_includes_vat boolean NOT NULL DEFAULT true,
  -- Pieces in one pack as sold. Selling one pack takes this many from stock.
  ADD COLUMN IF NOT EXISTS pack_quantity      numeric(12,3) NOT NULL DEFAULT 1 CHECK (pack_quantity > 0),
  ADD COLUMN IF NOT EXISTS preferred_payee_id uuid REFERENCES public.payees(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS storage_location   text;
CREATE UNIQUE INDEX IF NOT EXISTS uq_products_barcode ON public.products (barcode) WHERE barcode IS NOT NULL;

-- Three more item types beside raw material, finished good and semi-finished.
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_item_class_check;
ALTER TABLE public.products ADD CONSTRAINT products_item_class_check
  CHECK (item_class IN ('raw_material', 'finished_good', 'semi_finished', 'packaging', 'consumable', 'service'));

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Bundles: combos and platters
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.product_bundle_items (
  bundle_product_id    uuid          NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  component_product_id uuid          NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  -- Pieces of the component in one bundle.
  quantity             numeric(12,3) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (bundle_product_id, component_product_id),
  CONSTRAINT bundle_not_its_own_component CHECK (bundle_product_id <> component_product_id)
);
CREATE INDEX IF NOT EXISTS idx_bundle_items_component ON public.product_bundle_items(component_product_id);

ALTER TABLE public.product_bundle_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bundle_items_read" ON public.product_bundle_items;
CREATE POLICY "bundle_items_read" ON public.product_bundle_items
  FOR SELECT TO authenticated USING ((SELECT public.fn_is_approved_user((SELECT auth.uid()))));
DROP POLICY IF EXISTS "bundle_items_write" ON public.product_bundle_items;
CREATE POLICY "bundle_items_write" ON public.product_bundle_items
  FOR ALL TO authenticated
  USING ((SELECT public.fn_has_module_permission((SELECT auth.uid()), 'inventory', 'update')))
  WITH CHECK ((SELECT public.fn_has_module_permission((SELECT auth.uid()), 'inventory', 'update')));
REVOKE ALL ON public.product_bundle_items FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_bundle_items TO authenticated;

-- A bundle is made of ordinary products, never of other bundles: selling one
-- must come down to pieces that are on the shelf.
CREATE OR REPLACE FUNCTION public.fn_guard_bundle_item()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.product_bundle_items WHERE bundle_product_id = NEW.component_product_id) THEN
    RAISE EXCEPTION 'A bundle cannot contain another bundle. Add its contents instead.' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.product_bundle_items WHERE component_product_id = NEW.bundle_product_id) THEN
    RAISE EXCEPTION 'This product is part of a bundle, so it cannot become one.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_bundle_item ON public.product_bundle_items;
CREATE TRIGGER trg_guard_bundle_item
  BEFORE INSERT OR UPDATE ON public.product_bundle_items
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_bundle_item();

DO $$
DECLARE t text;
BEGIN
  IF to_regprocedure('public.fn_audit_row()') IS NULL THEN RETURN; END IF;
  FOREACH t IN ARRAY ARRAY['customers', 'payees'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%s ON public.%I', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_audit_%s AFTER INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.fn_audit_row()', t, t);
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ── Verify ───────────────────────────────────────────────────────────────────
-- After "Build customer list" on the Customers page. Documents still unlinked
-- should be walk-ins and sales reports only.
--
--   SELECT customer_name, count(*) FROM public.invoices
--    WHERE customer_id IS NULL AND status <> 'cancelled' GROUP BY 1 ORDER BY 2 DESC;
--
-- Likely duplicate customers and suppliers to merge (same first word).
--
--   SELECT lower(split_part(name, ' ', 1)) AS k, array_agg(name ORDER BY name)
--     FROM public.customers WHERE merged_into IS NULL GROUP BY 1 HAVING count(*) > 1;
--   SELECT lower(regexp_replace(name, '[^a-zA-Z]', '', 'g')) AS k, array_agg(name)
--     FROM public.payees GROUP BY 1 HAVING count(*) > 1;
--
-- A purchase order without a supplier record is refused (roll back after).
--
--   BEGIN; INSERT INTO public.lpos (supplier_name) VALUES ('Market'); ROLLBACK;
