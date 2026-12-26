-- Rollback for 20261226400000_signup_verification.sql
--
-- Pending sign-ups become visible to approvers again whether or not the email
-- address was verified. Safe to run more than once.

BEGIN;

DROP POLICY IF EXISTS "Unverified sign-ups are hidden until the email is confirmed" ON public.user_roles;
DROP FUNCTION IF EXISTS public.fn_unverified_signups();
DROP FUNCTION IF EXISTS public.fn_email_confirmed(uuid);

COMMIT;

NOTIFY pgrst, 'reload schema';
