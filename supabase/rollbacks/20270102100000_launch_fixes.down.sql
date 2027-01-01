-- Rollback for 20270102100000_launch_fixes.sql
--
-- Removes the two functions that migration added. The app falls back to its
-- own sums when they are missing.
--
-- The four functions it re-created with a ::text cast (fn_people_access,
-- fn_audit_feed, fn_my_approvals, fn_record_history) are left as they are:
-- the cast changes no result, and the versions before it failed with 42804 on
-- the live database. To restore those all the same, re-run their definitions
-- from 20261227100000_role_model.sql, 20261227200000_approval_engine.sql and
-- 20261226100000_books_reconcile.sql.

BEGIN;
DROP FUNCTION IF EXISTS public.fn_receivables_summary();
DROP FUNCTION IF EXISTS public.fn_account_totals(date, date);
COMMIT;

NOTIFY pgrst, 'reload schema';
