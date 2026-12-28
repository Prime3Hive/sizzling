-- Undoes 20261228100000_lpo_not_for_sale.sql. No data is changed.
BEGIN;
DROP TRIGGER IF EXISTS trg_zz_lpo_item_not_for_sale ON public.lpo_items;
DROP FUNCTION IF EXISTS public.fn_lpo_item_not_for_sale();
ALTER TABLE public.products ALTER COLUMN item_type SET DEFAULT 'sellable';
COMMIT;
