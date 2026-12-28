-- ═════════════════════════════════════════════════════════════════════════════
-- PURCHASE ORDERS: NOTHING FROM THE SELLING LIST (2026-12-28)
--
-- Run sql/M-15-item-type-check.sql FIRST and correct the items it lists.
-- products.item_type has defaulted to 'sellable' since June 2026, so a raw
-- material nobody classified would be refused on purchase orders after this.
--
--   • A purchase order line for an item with item_type = 'sellable' is refused.
--     Those are made here and sold on invoices.
--   • Lines already on file are not touched: goods can still be received on
--     them. The rule runs when a line is added or its item is changed.
--   • A line that matches no item (free text) is still allowed.
--   • New items default to 'non_sellable'. Putting an item on the selling list
--     becomes a deliberate choice (the Catalogue does it).
--
-- Safe to run more than once.
-- Rollback: supabase/rollbacks/20261228100000_lpo_not_for_sale.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE public.products ALTER COLUMN item_type SET DEFAULT 'non_sellable';

CREATE OR REPLACE FUNCTION public.fn_lpo_item_not_for_sale()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text;
BEGIN
  IF NEW.product_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id THEN RETURN NEW; END IF;
  SELECT name INTO v_name FROM public.products WHERE id = NEW.product_id AND item_type = 'sellable';
  IF FOUND THEN
    RAISE EXCEPTION '% is on the selling list, so it cannot go on a purchase order. Order the raw materials for it instead.', v_name
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_lpo_item_not_for_sale() FROM PUBLIC, anon, authenticated;

-- Triggers run in name order: after trg_resolve_lpo_item_product has worked out
-- product_id from the sku or the name.
DROP TRIGGER IF EXISTS trg_zz_lpo_item_not_for_sale ON public.lpo_items;
CREATE TRIGGER trg_zz_lpo_item_not_for_sale
  BEFORE INSERT OR UPDATE OF product_id, sku_id, item_name ON public.lpo_items
  FOR EACH ROW EXECUTE FUNCTION public.fn_lpo_item_not_for_sale();

COMMIT;
