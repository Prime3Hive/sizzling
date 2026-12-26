-- ═════════════════════════════════════════════════════════════════════════════
-- SECURITY (2026-12-26): unverified sign-ups stay out of the approval queue
--
-- Needs 20261225100000_security_advisor_fixes.sql first (new accounts are
-- created 'pending' by handle_new_user_role()).
--
-- Sign-up is public, and every new account gets a pending row in user_roles
-- the moment it is created, before the person has clicked the link in the
-- verification email. Anyone could fill the approval queue with addresses
-- they do not own, and an approver had no way to tell a real colleague from a
-- typed-in address. Approval stays; what changes is when a request can be
-- seen:
--
--   1. A pending row in user_roles is visible to other people only once
--      auth.users.email_confirmed_at is set for that account. This is a
--      RESTRICTIVE select policy, so it narrows whatever permissive policies
--      exist ("Admins can manage all user roles" in this repo, possibly others
--      in production) without having to know their names. The inbox and User
--      Management both read user_roles through the API, so both drop
--      unverified requests with no change to their queries.
--      A person can always read their own row. Approved rows are untouched.
--      Because UPDATE ... WHERE also has to pass select policies, an
--      unverified request cannot be approved through the API either.
--
--   2. fn_unverified_signups() gives an admin the user ids that are being
--      held back, so User Management can leave those names out of its people
--      list instead of showing them with no role.
--
-- Nothing is deleted. When the person verifies their email the request
-- appears in the queue on its own. If "Confirm email" is switched off in
-- Supabase Auth, email_confirmed_at is set at sign-up and this changes
-- nothing: keep it switched on (see DEPLOYMENT.md).
--
-- Safe to run more than once.
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 1. Has this account confirmed its email? ─────────────────────────────────
-- SECURITY DEFINER because the API roles cannot read auth.users. It answers
-- only for the caller's own account or for a caller whose own role is
-- approved, so a pending account cannot use it to probe other accounts.
CREATE OR REPLACE FUNCTION public.fn_email_confirmed(_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user_id IS NOT NULL
     AND (
       _user_id = (SELECT auth.uid())
       OR EXISTS (
         SELECT 1 FROM public.user_roles me
          WHERE me.user_id = (SELECT auth.uid()) AND me.role_status = 'approved'
       )
     )
     AND EXISTS (
       SELECT 1 FROM auth.users u
        WHERE u.id = _user_id AND u.email_confirmed_at IS NOT NULL
     );
$$;

REVOKE ALL ON FUNCTION public.fn_email_confirmed(uuid) FROM PUBLIC, anon;
-- Policies run as the person querying, so authenticated needs EXECUTE.
GRANT EXECUTE ON FUNCTION public.fn_email_confirmed(uuid) TO authenticated;

-- ── 2. Pending rows of unverified accounts are hidden from everyone else ─────
DROP POLICY IF EXISTS "Unverified sign-ups are hidden until the email is confirmed" ON public.user_roles;
CREATE POLICY "Unverified sign-ups are hidden until the email is confirmed"
  ON public.user_roles
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR role_status IS DISTINCT FROM 'pending'
    OR public.fn_email_confirmed(user_id)
  );

COMMENT ON POLICY "Unverified sign-ups are hidden until the email is confirmed" ON public.user_roles IS
  'security-20261226: a pending role row is readable by other users only after auth.users.email_confirmed_at is set.';

-- ── 3. The accounts being held back, for the admin people list ───────────────
CREATE OR REPLACE FUNCTION public.fn_unverified_signups()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ur.user_id
    FROM public.user_roles ur
    JOIN auth.users u ON u.id = ur.user_id
   WHERE ur.role_status = 'pending'
     AND u.email_confirmed_at IS NULL
     AND public.is_admin((SELECT auth.uid()));
$$;

REVOKE ALL ON FUNCTION public.fn_unverified_signups() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_unverified_signups() TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ── Verify ───────────────────────────────────────────────────────────────────
-- The policy exists and is restrictive. Expect one row, permissive = RESTRICTIVE.
--
--   SELECT policyname, permissive, cmd, roles FROM pg_policies
--    WHERE schemaname = 'public' AND tablename = 'user_roles'
--      AND policyname = 'Unverified sign-ups are hidden until the email is confirmed';
--
-- RLS is on for user_roles (the policy does nothing otherwise). Expect true.
--
--   SELECT relrowsecurity FROM pg_class WHERE oid = 'public.user_roles'::regclass;
--
-- Requests currently held back (run in the SQL editor, which bypasses RLS).
--
--   SELECT ur.user_id, u.email, u.created_at
--     FROM public.user_roles ur JOIN auth.users u ON u.id = ur.user_id
--    WHERE ur.role_status = 'pending' AND u.email_confirmed_at IS NULL
--    ORDER BY u.created_at DESC;
--
-- Optional housekeeping, by hand and only after reading the list above:
-- accounts that never verified after 7 days can be removed in Supabase >
-- Authentication > Users. Check afterwards that the profile and user_roles
-- rows for that user id are gone too.
