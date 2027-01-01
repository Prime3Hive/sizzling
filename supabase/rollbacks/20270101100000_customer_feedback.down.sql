-- Undoes 20270101100000_customer_feedback.sql. Every response is dropped with
-- the table; export them first if they are wanted. The /feedback page will
-- then fail to send until the table is back.
--
-- fn_rate_limit_public_form keeps its extra 'customer_feedback' branch: with
-- no such table nothing reaches it, and the other two forms are unchanged.
BEGIN;

DROP TABLE IF EXISTS public.customer_feedback;
DROP FUNCTION IF EXISTS public.fn_clean_customer_feedback();
DROP FUNCTION IF EXISTS public.fn_customer_feedback_touch();
DROP FUNCTION IF EXISTS public.fn_notify_customer_feedback();
DELETE FROM public.notifications WHERE type = 'feedback';
DELETE FROM public.public_form_hits WHERE form = 'customer_feedback';

COMMIT;

NOTIFY pgrst, 'reload schema';
