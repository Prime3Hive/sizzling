-- ═════════════════════════════════════════════════════════════════════════════
-- SELLING ITEMS COME INTO STOCK FROM PRODUCTION (2026-12-28)
--
-- Run sql/M-15-item-type-check.sql and correct the items it lists FIRST, as
-- for 20261228100000: a raw material still marked 'sellable' could not be
-- recorded as received after this.
--
--   • A stock-in recorded as bought ('purchase') is refused for an item on the
--     selling list. Its stock arrives when a production batch is approved.
--   • Goods received on a purchase order already on file still go through.
--   • Count corrections, opening stock, returns and reversals are not touched.
--
-- Safe to run more than once.
-- Rollback: supabase/rollbacks/20261228400000_receive_from_production.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_selling_item_not_bought()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text;
BEGIN
  SELECT name INTO v_name FROM public.products WHERE id = NEW.product_id AND item_type = 'sellable';
  IF FOUND THEN
    RAISE EXCEPTION '% is on the selling list, so it cannot be recorded as bought. Receive it from production instead.', v_name
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_selling_item_not_bought() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_selling_item_not_bought ON public.inventory_movements;
CREATE TRIGGER trg_selling_item_not_bought
  BEFORE INSERT ON public.inventory_movements
  FOR EACH ROW
  WHEN (NEW.movement_type = 'purchase' AND NEW.quantity_change > 0 AND NEW.reference_type IS DISTINCT FROM 'lpo_receipt')
  EXECUTE FUNCTION public.fn_selling_item_not_bought();

COMMIT;
