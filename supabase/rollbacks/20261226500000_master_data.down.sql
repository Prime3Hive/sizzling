-- Down for 20261226500000_master_data.
--
-- Removes the new rules and functions. The customers, tax_codes and
-- product_bundle_items tables and the new columns are kept, so no customer,
-- price, tax code or bundle is lost. Drop them by hand only if they are empty.
BEGIN;

-- This file undoes 20261226500000_master_data.sql. It is not the migration.
-- Run before that migration, it would only put older function versions back,
-- so it stops instead.
DO $$
BEGIN
  IF to_regclass('public.customers') IS NULL THEN
    RAISE EXCEPTION '20261226500000_master_data has not been applied, so there is nothing to roll back. To apply the migration, run 20261226500000_master_data.sql (the file without ".down").';
  END IF;
END $$;

DO $$ BEGIN IF to_regclass('public.lpos') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_a_lpo_needs_supplier ON public.lpos; END IF; END $$;
DROP FUNCTION IF EXISTS public.fn_lpo_needs_supplier();
DO $$ BEGIN IF to_regclass('public.product_bundle_items') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_guard_bundle_item ON public.product_bundle_items; END IF; END $$;
DROP FUNCTION IF EXISTS public.fn_guard_bundle_item();
DO $$ BEGIN IF to_regclass('public.customers') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_audit_customers ON public.customers; END IF; END $$;
DO $$ BEGIN IF to_regclass('public.payees') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_audit_payees ON public.payees; END IF; END $$;

DROP FUNCTION IF EXISTS public.build_customers_from_documents();
DROP FUNCTION IF EXISTS public.merge_customers(uuid, uuid[]);
DROP FUNCTION IF EXISTS public.fn_customer_statement(uuid, date, date);
DROP FUNCTION IF EXISTS public.merge_payees(uuid, uuid[]);
DROP FUNCTION IF EXISTS public.fn_is_placeholder_customer(text);

-- Back to the three item types, once no item uses the newer ones.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE item_class IN ('packaging', 'consumable', 'service')) THEN
    ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_item_class_check;
    ALTER TABLE public.products ADD CONSTRAINT products_item_class_check
      CHECK (item_class IN ('raw_material', 'finished_good', 'semi_finished'));
  ELSE
    RAISE NOTICE 'Items of type packaging, consumable or service exist; the item type check was left as it is.';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
