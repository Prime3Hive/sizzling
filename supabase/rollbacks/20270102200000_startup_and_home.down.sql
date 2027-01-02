-- Rollback for 20270102200000_startup_and_home.sql. The app falls back to its
-- separate requests when these are missing.
BEGIN;
DROP FUNCTION IF EXISTS public.fn_startup();
DROP FUNCTION IF EXISTS public.fn_home_summary();
COMMIT;

NOTIFY pgrst, 'reload schema';
