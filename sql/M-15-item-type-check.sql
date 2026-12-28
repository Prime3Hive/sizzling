-- ═════════════════════════════════════════════════════════════════════════════
-- M-15 — Is every item marked correctly as "for sale" or "not for sale"?
--
-- Run BEFORE 20261228100000_lpo_not_for_sale.sql and before the new version of
-- the portal goes live. After those, an item marked 'sellable' cannot be put on
-- a purchase order.
--
-- Block 1 is READ-ONLY. Block 2 changes only the items you list in it.
-- ═════════════════════════════════════════════════════════════════════════════

-- 1. Every item that needs a look, with the evidence. No rows = nothing to fix.
WITH facts AS (
  SELECT p.id, p.name, p.category, p.item_type, p.item_class,
         (SELECT count(*) FROM public.lpo_items l WHERE l.product_id = p.id)      AS on_purchase_orders,
         (SELECT count(*) FROM public.inventory_movements m
           WHERE m.product_id = p.id AND m.movement_type = 'purchase')            AS times_received,
         (SELECT count(*) FROM public.invoice_items i WHERE i.product_id = p.id)  AS on_invoices,
         EXISTS (SELECT 1 FROM public.recipe_lines r WHERE r.product_id = p.id)   AS recipe_ingredient,
         (EXISTS (SELECT 1 FROM public.recipes r WHERE r.output_product_id = p.id)
          OR EXISTS (SELECT 1 FROM public.production_runs r WHERE r.output_product_id = p.id)) AS made_here
    FROM public.products p
    LEFT JOIN public.skus s ON s.id = p.sku_id
   WHERE NOT COALESCE(s.is_archived, false)
), judged AS (
  SELECT f.*,
    CASE
      WHEN item_type = 'sellable' AND on_invoices > 0 AND (on_purchase_orders > 0 OR times_received > 0) AND NOT made_here
        THEN '1. DECIDE: both bought and sold. Bought ready-made to resell?'
      WHEN item_type = 'sellable' AND on_invoices = 0 AND NOT made_here
           AND (on_purchase_orders > 0 OR times_received > 0 OR recipe_ingredient)
        THEN '2. CHANGE to non_sellable: bought or used as an ingredient, never invoiced'
      WHEN item_type = 'sellable' AND on_invoices = 0 AND NOT made_here AND item_class <> 'finished_good'
        THEN '3. CHECK: marked for sale, but never sold, made or bought'
      WHEN item_type = 'non_sellable' AND on_invoices > 0
        THEN '4. CHECK: marked not for sale, but it is on invoices'
    END AS finding
  FROM facts f
)
SELECT finding, name, category, item_type, item_class, on_purchase_orders, times_received,
       on_invoices, recipe_ingredient, made_here, id
  FROM judged
 WHERE finding IS NOT NULL
 ORDER BY finding, name;

-- 2. Correct the items. Replace the ids with the ones you agreed from block 1,
--    remove the leading dashes, and run it. The row count should match your list.
--
-- UPDATE public.products SET item_type = 'non_sellable'
--  WHERE id IN (
--    '00000000-0000-0000-0000-000000000000'
--  )
-- RETURNING name, item_type;
