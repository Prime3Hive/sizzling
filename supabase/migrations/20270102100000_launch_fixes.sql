-- ═════════════════════════════════════════════════════════════════════════════
-- LAUNCH FIXES (2027-01-02), from the developer fix guide of 1 January 2027
--
--   DEV-01  Admin › Audit log failed with "structure of query does not match
--   DEV-02  function result type" (42804), and Admin › Roles said the role
--           tables were not installed. One cause: staff_profiles.full_name and
--           profiles.full_name are varchar in the live database, and these
--           functions returned them into columns declared text. plpgsql checks
--           that at run time, and the test schema declares the columns text,
--           so no test caught it. The same mistake sat in two more functions
--           the audit had not reached (the Inbox approval queues and the
--           record history panel): all four are cast here.
--   DEV-04  One receivables figure and one meaning of "overdue" for Home,
--           Finance overview, Reports, Invoices and Ledger:
--           fn_receivables_summary(). Overdue = due date before today (Lagos)
--           with a balance still owed. "Over 30 days" is a separate figure.
--   DEV-20  fn_account_totals(): debit and credit per ledger account for a
--           date range, so the trial balance, income statement and balance
--           sheet stop downloading every journal line to add them up.
--
-- Nothing here changes data. Every function keeps its signature, so
-- CREATE OR REPLACE is enough. Safe to run more than once.
-- Rollback: supabase/rollbacks/20270102100000_launch_fixes.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 1. DEV-02: fn_people_access, column 2 ────────────────────────────────────
-- Same body as 20261227100000_role_model.sql with person_name cast to text.

CREATE OR REPLACE FUNCTION public.fn_people_access()
RETURNS TABLE (user_id uuid, person_name text, email text, legacy_role text, role_status text, department_id uuid,
               roles text[], conflicts text[], last_sign_in timestamptz, is_shared boolean, is_emergency boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT (public.is_admin(auth.uid()) OR public.fn_can(auth.uid(), 'user', 'view')
          OR public.fn_can(auth.uid(), 'user', 'approve')) THEN
    RAISE EXCEPTION 'You do not have access to this list.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT x.user_id,
         COALESCE((SELECT sp.full_name FROM public.staff_profiles sp WHERE sp.linked_user_id = x.user_id LIMIT 1), p.full_name)::text,
         u.email::text, x.role::text, x.role_status::text, x.department_id,
         COALESCE(h.roles, '{}'), public.fn_role_conflicts(x.user_id, COALESCE(h.roles, '{}')),
         u.last_sign_in_at, s.shared_user_id = x.user_id, s.emergency_user_id = x.user_id
    FROM public.user_roles x
    JOIN auth.users u ON u.id = x.user_id
    LEFT JOIN public.profiles p ON p.user_id = x.user_id
    LEFT JOIN LATERAL (SELECT array_agg(ur.role_key ORDER BY r.sort_order) AS roles
                         FROM public.rbac_user_roles ur JOIN public.rbac_roles r ON r.key = ur.role_key
                        WHERE ur.user_id = x.user_id) h ON true
    CROSS JOIN public.access_settings s
   ORDER BY 2;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_people_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_people_access() TO authenticated;

-- ── 2. DEV-01: fn_audit_feed, columns 7 and 9 ────────────────────────────────
-- Same body as 20261227100000_role_model.sql with the two names cast to text.

CREATE OR REPLACE FUNCTION public.fn_audit_feed(
  p_area   text DEFAULT 'all',
  p_from   timestamptz DEFAULT NULL,
  p_to     timestamptz DEFAULT NULL,
  p_before bigint DEFAULT NULL,
  p_limit  integer DEFAULT 100
)
RETURNS TABLE (id bigint, occurred_at timestamptz, table_name text, record_id uuid, action text,
               actor uuid, actor_name text, subject_user uuid, subject_name text,
               old_data jsonb, new_data jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT (public.is_admin(auth.uid()) OR public.fn_can(auth.uid(), 'audit_log', 'view')) THEN
    RAISE EXCEPTION 'You do not have access to the audit log.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH picked AS (
    SELECT al.*
      FROM public.audit_log al
     WHERE (p_before IS NULL OR al.id < p_before)
       AND (p_from IS NULL OR al.occurred_at >= p_from)
       AND (p_to IS NULL OR al.occurred_at < p_to)
       AND CASE COALESCE(p_area, 'all')
             WHEN 'access'    THEN al.table_name IN ('user_roles', 'user_permissions', 'department_permissions', 'departments',
                                     'security_settings', 'rbac_user_roles', 'rbac_role_permissions', 'rbac_conflict_exceptions',
                                     'approval_limits', 'approval_delegations', 'access_requests', 'user_invitations',
                                     'access_settings', 'access_reviews', 'access_review_items', 'emergency_access')
             WHEN 'exports'   THEN al.action = 'EXPORT'
             WHEN 'approvals' THEN al.action = 'UPDATE'
                                   AND (al.old_data ->> 'status') IS DISTINCT FROM (al.new_data ->> 'status')
                                   AND (al.new_data ->> 'status') IN ('approved', 'rejected', 'paid', 'published', 'fulfilled')
             WHEN 'voids'     THEN (al.action = 'DELETE' AND al.table_name NOT IN ('user_permissions', 'department_permissions', 'rbac_user_roles'))
                                   OR (al.action = 'UPDATE' AND (
                                         ((al.old_data ->> 'status') IS DISTINCT FROM (al.new_data ->> 'status')
                                            AND (al.new_data ->> 'status') IN ('cancelled', 'void', 'voided', 'reversed'))
                                         OR ((al.old_data ->> 'cancelled_at') IS NULL AND (al.new_data ->> 'cancelled_at') IS NOT NULL)))
             ELSE true
           END
     ORDER BY al.id DESC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
  ),
  shaped AS (
    SELECT p.*,
           CASE WHEN p.table_name IN ('user_roles', 'user_permissions', 'rbac_user_roles', 'rbac_conflict_exceptions',
                                      'access_requests', 'access_review_items')
                THEN COALESCE(p.new_data ->> 'user_id', p.old_data ->> 'user_id')::uuid
                WHEN p.table_name = 'approval_delegations'
                THEN COALESCE(p.new_data ->> 'delegate', p.old_data ->> 'delegate')::uuid END AS subj,
           CASE WHEN p.action = 'UPDATE' THEN
             (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
                FROM jsonb_each(p.old_data) e
               WHERE e.value IS DISTINCT FROM p.new_data -> e.key
                 AND e.key NOT IN ('updated_at', 'assigned_at'))
           ELSE p.old_data END AS old_d,
           CASE WHEN p.action = 'UPDATE' THEN
             (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
                FROM jsonb_each(p.new_data) e
               WHERE e.value IS DISTINCT FROM p.old_data -> e.key
                 AND e.key NOT IN ('updated_at', 'assigned_at'))
           ELSE p.new_data END AS new_d
      FROM picked p
  )
  SELECT s.id, s.occurred_at, s.table_name::text, s.record_id, s.action::text,
         s.actor, COALESCE(sa.full_name, pa.full_name)::text, s.subj, COALESCE(ss.full_name, ps.full_name)::text,
         s.old_d, s.new_d
    FROM shaped s
    LEFT JOIN public.profiles pa ON pa.user_id = s.actor
    LEFT JOIN public.profiles ps ON ps.user_id = s.subj
    LEFT JOIN LATERAL (SELECT sp.full_name FROM public.staff_profiles sp WHERE sp.linked_user_id = s.actor LIMIT 1) sa ON true
    LEFT JOIN LATERAL (SELECT sp.full_name FROM public.staff_profiles sp WHERE sp.linked_user_id = s.subj LIMIT 1) ss ON true
   ORDER BY s.id DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_audit_feed(text, timestamptz, timestamptz, bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_audit_feed(text, timestamptz, timestamptz, bigint, integer) TO authenticated;

-- ── 3. The same defect in the Inbox approval queues ──────────────────────────
-- Same body as 20261227200000_approval_engine.sql with preparer_name cast.
-- Created only where the approval engine is installed.

DO $do$
BEGIN
  IF to_regproc('public.fn_my_approvals') IS NULL THEN
    RAISE NOTICE 'approval engine not installed: fn_my_approvals left alone';
    RETURN;
  END IF;
  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.fn_my_approvals()
RETURNS TABLE (kind text, record_id uuid, title text, detail text, amount numeric, tier integer,
               prepared_by uuid, preparer_name text, waiting_since timestamptz, can_decide boolean, why_not text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT public.fn_is_approved_user(v_uid) THEN RETURN; END IF;
  RETURN QUERY
  WITH q AS (
    SELECT 'purchase_order'::text AS kind, l.id AS record_id,
           ('Purchase order ' || COALESCE(l.lpo_number, ''))::text AS title, l.supplier_name::text AS detail,
           l.total_amount::numeric AS amount, l.created_by AS prepared_by, l.created_at::timestamptz AS waiting_since
      FROM public.lpos l
     WHERE l.status = 'draft' AND l.approved_by IS NULL AND l.rejected_at IS NULL
       AND public.fn_engine_actor_ok('purchase_order')
    UNION ALL
    SELECT 'journal', j.id, 'Journal: ' || j.memo, to_char(j.entry_date, 'DD Mon YYYY'), j.total, j.prepared_by, j.prepared_at
      FROM public.journal_requests j
     WHERE j.status = 'pending' AND public.fn_engine_actor_ok('journal')
    UNION ALL
    SELECT 'stock_adjustment', s.id, 'Stock correction', COALESCE(s.summary, s.note), NULL::numeric, s.requested_by, s.requested_at
      FROM public.stock_adjustment_requests s
     WHERE s.status = 'pending' AND public.fn_engine_actor_ok('stock_adjustment')
    UNION ALL
    SELECT 'supplier_payment', p.id, 'Pay ' || COALESCE(p.supplier, 'supplier'), p.description::text,
           p.amount_minor::numeric / 100, p.created_by, p.created_at::timestamptz
      FROM public.payables p
     WHERE p.status = 'unpaid' AND p.approved_by IS NULL AND public.fn_engine_actor_ok('supplier_payment')
  )
  SELECT q.kind::text, q.record_id, q.title::text, q.detail::text, q.amount, public.fn_approval_tier(q.amount),
         q.prepared_by,
         COALESCE((SELECT sp.full_name FROM public.staff_profiles sp WHERE sp.linked_user_id = q.prepared_by LIMIT 1),
                  (SELECT pr.full_name FROM public.profiles pr WHERE pr.user_id = q.prepared_by))::text,
         q.waiting_since,
         -- Before roles mode the old rules decide, so everything listed can be decided.
         public.fn_access_mode() <> 'roles'
           OR (public.fn_may_approve(v_uid, q.kind, CASE WHEN q.kind IN ('journal', 'stock_adjustment') THEN NULL ELSE q.amount END, q.prepared_by) ->> 'ok')::boolean,
         CASE WHEN public.fn_access_mode() = 'roles'
              THEN public.fn_may_approve(v_uid, q.kind, CASE WHEN q.kind IN ('journal', 'stock_adjustment') THEN NULL ELSE q.amount END, q.prepared_by) ->> 'reason' END
    FROM q
   ORDER BY q.waiting_since;
END;
$$
  $fn$;
  REVOKE ALL ON FUNCTION public.fn_my_approvals() FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.fn_my_approvals() TO authenticated;
END
$do$;

-- ── 4. The same defect in the record history panel ───────────────────────────
-- Same body as 20261226100000_books_reconcile.sql with actor_name cast.

CREATE OR REPLACE FUNCTION public.fn_record_history(p_table text, p_id uuid)
RETURNS TABLE (
  occurred_at timestamptz, actor uuid, actor_name text, action text,
  field text, old_value text, new_value text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_table NOT IN ('invoices', 'invoice_payments', 'expenses', 'sales', 'payments', 'payables',
                     'payroll_records', 'credit_notes', 'njc_supplies', 'cash_transfers', 'cash_counts') THEN
    RAISE EXCEPTION 'No history is kept for %.', p_table USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT (CASE WHEN p_table = 'payroll_records' THEN public.is_admin(auth.uid())
               ELSE public.fn_can_read_finance(auth.uid()) END) THEN
    RAISE EXCEPTION 'You do not have access to this history.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT al.occurred_at, al.actor,
         (SELECT pr.full_name FROM public.profiles pr WHERE pr.user_id = al.actor)::text,
         al.action::text, d.key,
         CASE WHEN jsonb_typeof(al.old_data -> d.key) = 'null' THEN NULL ELSE al.old_data ->> d.key END,
         CASE WHEN jsonb_typeof(al.new_data -> d.key) = 'null' THEN NULL ELSE al.new_data ->> d.key END
    FROM public.audit_log al
    CROSS JOIN LATERAL (
      -- An insert or delete is one row with no field; an update is one row per changed field.
      SELECT NULL::text AS key WHERE al.action <> 'UPDATE'
      UNION ALL
      SELECT e.key FROM jsonb_each(al.new_data) e
       WHERE al.action = 'UPDATE'
         AND e.key NOT IN ('updated_at', 'updated_by')
         AND e.value IS DISTINCT FROM al.old_data -> e.key
    ) d
   WHERE al.table_name = p_table AND al.record_id = p_id
   ORDER BY al.occurred_at DESC, d.key;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_record_history(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_record_history(text, uuid) TO authenticated;

-- ── 5. DEV-04: one receivables figure, one meaning of overdue ────────────────
-- The three amounts, the total, and the ledger balance come straight from
-- fn_receivables_check(), which Books Check already uses, so this can never
-- disagree with it. That call also does the permission check.
--
-- Overdue follows src/lib/invoiceAgeing.ts: an invoice with a balance, not
-- marked paid, whose due date is before today. An invoice saved before due
-- dates existed falls back to its issue date plus its payment terms.

CREATE OR REPLACE FUNCTION public.fn_receivables_summary()
RETURNS TABLE (
  invoices_outstanding numeric,
  sales_outstanding    numeric,
  njc_outstanding      numeric,
  total                numeric,
  ledger_balance       numeric,
  difference           numeric,
  open_invoices        integer,
  overdue_count        integer,
  overdue_amount       numeric,
  over_30_count        integer,
  over_30_amount       numeric,
  over_90_count        integer,
  over_90_amount       numeric
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c       record;
  v_today date := (now() AT TIME ZONE 'Africa/Lagos')::date;
BEGIN
  SELECT * INTO c FROM public.fn_receivables_check();

  RETURN QUERY
  WITH open AS (
    SELECT GREATEST(i.total_amount - COALESCE(i.amount_paid, 0) - COALESCE(i.amount_credited, 0), 0)::numeric AS owed,
           CASE WHEN COALESCE(i.payment_status::text, '') = 'paid' THEN 0
                ELSE v_today - COALESCE(i.due_date, i.issue_date::date + GREATEST(COALESCE(i.payment_terms_days, 0), 0))
           END AS late
      FROM public.invoices i
     WHERE i.status = 'invoice'
  )
  SELECT c.invoices_outstanding::numeric, c.sales_outstanding::numeric, c.njc_outstanding::numeric,
         c.documents_total::numeric, c.ledger_balance::numeric, c.difference::numeric,
         count(*) FILTER (WHERE o.owed > 0)::integer,
         count(*) FILTER (WHERE o.owed > 0 AND o.late > 0)::integer,
         round(COALESCE(sum(o.owed) FILTER (WHERE o.late > 0), 0), 2),
         count(*) FILTER (WHERE o.owed > 0 AND o.late > 30)::integer,
         round(COALESCE(sum(o.owed) FILTER (WHERE o.late > 30), 0), 2),
         count(*) FILTER (WHERE o.owed > 0 AND o.late > 90)::integer,
         round(COALESCE(sum(o.owed) FILTER (WHERE o.late > 90), 0), 2)
    FROM open o;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_receivables_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_receivables_summary() TO authenticated;

-- ── 6. DEV-20: ledger totals per account ─────────────────────────────────────
-- The rules are the ones Admin › Accounting applied in the browser:
--   * p_from NULL  = balances as at p_to: every line counts. A reversed entry
--                    and its reversal cancel each other.
--   * p_from given = activity in a period: the year-end closing entry is left
--                    out, and so is a cancelled pair, whose two halves can be
--                    dated in different months.
-- Not SECURITY DEFINER: the caller's own row-level rules on journal_lines and
-- journal_entries decide what is counted, exactly as when the page read the
-- rows itself.

CREATE OR REPLACE FUNCTION public.fn_account_totals(p_from date DEFAULT NULL, p_to date DEFAULT NULL)
RETURNS TABLE (account_id uuid, debit numeric, credit numeric, line_count bigint, moved boolean)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT l.account_id,
         COALESCE(sum(l.debit), 0)::numeric,
         COALESCE(sum(l.credit), 0)::numeric,
         count(*),
         COALESCE(bool_or(COALESCE(l.debit, 0) > 0 OR COALESCE(l.credit, 0) > 0), false)
    FROM public.journal_lines l
    JOIN public.journal_entries je ON je.id = l.entry_id
   WHERE je.entry_date::date <= COALESCE(p_to, (now() AT TIME ZONE 'Africa/Lagos')::date)
     AND (p_from IS NULL
          OR (je.entry_date::date >= p_from
              AND je.source_type IS DISTINCT FROM 'year_close'
              AND NOT (COALESCE(je.is_reversed, false) OR je.reversal_of_id IS NOT NULL)))
   GROUP BY l.account_id;
$$;
REVOKE ALL ON FUNCTION public.fn_account_totals(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_account_totals(date, date) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
