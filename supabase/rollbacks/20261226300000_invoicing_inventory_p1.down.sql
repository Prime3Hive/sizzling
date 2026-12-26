-- Down for 20261226300000_invoicing_inventory_p1.
--
-- Removes the date rule, the customer-link functions (so no link works any
-- more) and the stock history function. The new columns and tables are kept so
-- no data is lost: due dates, payment terms, line discounts, charge lines, the
-- company profile, issued links and the send log all stay where they are. The
-- screens fall back to their earlier behaviour when the functions are missing.
BEGIN;

DO $$ BEGIN IF to_regclass('public.invoices') IS NOT NULL THEN DROP TRIGGER IF EXISTS trg_invoice_dates ON public.invoices; END IF; END $$;
DROP FUNCTION IF EXISTS public.fn_invoice_dates();

DROP FUNCTION IF EXISTS public.get_shared_invoice(text);
DROP FUNCTION IF EXISTS public.create_invoice_share_link(uuid, integer);
DROP FUNCTION IF EXISTS public.revoke_invoice_share_link(uuid, uuid);
DROP FUNCTION IF EXISTS public.fn_can_share_invoice(uuid, uuid);

DROP FUNCTION IF EXISTS public.fn_stock_item_history(uuid, text, date, date, integer, integer);

-- The send log can no longer be written from the browser.
DROP POLICY IF EXISTS "invoice_sends_insert" ON public.invoice_sends;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- To remove the data as well (not reversible):
--
--   DROP TABLE IF EXISTS public.invoice_sends;
--   DROP TABLE IF EXISTS public.invoice_share_links;
--   DROP TABLE IF EXISTS public.company_profile;
--   ALTER TABLE public.invoice_items
--     DROP CONSTRAINT IF EXISTS invoice_items_line_type_check,
--     DROP CONSTRAINT IF EXISTS invoice_items_discount_check,
--     DROP COLUMN IF EXISTS line_type, DROP COLUMN IF EXISTS discount_type,
--     DROP COLUMN IF EXISTS discount_value, DROP COLUMN IF EXISTS discount_amount;
--   ALTER TABLE public.invoices DROP COLUMN IF EXISTS due_date, DROP COLUMN IF EXISTS payment_terms_days;
