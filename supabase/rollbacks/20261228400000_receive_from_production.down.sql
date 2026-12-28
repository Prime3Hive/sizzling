-- Undoes 20261228400000_receive_from_production.sql.
BEGIN;
DROP TRIGGER IF EXISTS trg_selling_item_not_bought ON public.inventory_movements;
DROP FUNCTION IF EXISTS public.fn_selling_item_not_bought();
COMMIT;
