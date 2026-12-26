-- ═════════════════════════════════════════════════════════════════════════════
-- ROLE MODEL (2026-12-27): fix document v2, G5, G6, G7 (bridge), G11, G13, G14
--
-- Needs 20261226600000_access_controls.sql first.
--
-- What this adds
--   G5   Tables: rbac_permissions, rbac_roles, rbac_role_permissions,
--        rbac_user_roles (many roles per person; the name user_roles is taken
--        by the old one-role table), rbac_role_conflicts, approval_limits.
--        Seeded with the twelve roles and the matrix in the document, plus one
--        add-on, "Production recorder", for kitchen staff (see note below).
--   G6   One check: fn_can(user, resource, action), and can(resource, action)
--        for the caller. fn_my_access() gives the app everything it needs to
--        draw menus and buttons.
--   G11  Conflicting roles are refused on one person unless the Owner records
--        an exception with a reason and an end date.
--   G13  Invitations. With public sign-up switched off, an account can be
--        created only for an invited email address.
--   G14  Access review, and a marked emergency account.
--
-- Nothing changes for anyone when this is applied.
--   access_settings.mode decides who is asked:
--     legacy  (default) the old role, department and personal settings decide.
--     shadow  the old settings still decide; the app and the approval rules
--             record what the new roles would have refused or allowed
--             differently, in access_shadow_log. This is the side-by-side run.
--     roles   the new roles decide. is_admin(), has_role(),
--             has_department_permission(), fn_is_finance() and
--             fn_can_read_finance() answer from the role tables, so every
--             existing policy and function follows without being rewritten.
--   Switching to roles is refused until an Owner, a System Administrator and a
--   Finance Manager have been assigned. Switching back is one statement (end
--   of file).
--
-- Known limits of the bridge, to be honest about what "roles" mode delivers
--   * Owner, System Administrator and Finance Manager all pass the old
--     is_admin() check. What separates them: user and access tables can be
--     written only with user.configure, payroll and accounting set-up only
--     with their own permissions (rbac_table_rules), finance functions only
--     with finance permissions, and every approval asks for <resource>.approve
--     (next migration). An old function that asks only is_admin() and is not
--     in those groups still accepts all three.
--   * Data scope (own / department / all) is stored per role and permission
--     and applied to invoices and expenses here. Other "own only" cells of the
--     matrix rely on the existing row rules.
--   * The document says kitchen staff record production "through the Staff
--     role", and also that a Staff account sees only Me and Help. Both cannot
--     hold, so production recording is the add-on role.
--
-- Safe to run more than once. Seeds are inserted only when missing, so a
-- changed limit or matrix is not put back.
-- Rollback: supabase/rollbacks/20261227100000_role_model.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.security_settings') IS NULL THEN
    RAISE EXCEPTION 'Apply 20261226600000_access_controls.sql first.';
  END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Settings
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.access_settings (
  id                integer     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  mode              text        NOT NULL DEFAULT 'legacy' CHECK (mode IN ('legacy', 'shadow', 'roles')),
  -- An approval waiting longer than this moves to the next tier.
  escalation_days   integer     NOT NULL DEFAULT 3 CHECK (escalation_days BETWEEN 1 AND 60),
  -- false: only an invited email address can create an account.
  public_signup     boolean     NOT NULL DEFAULT true,
  -- The old company-wide login, kept so past entries still show an author.
  shared_user_id    uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  -- The sealed Owner-level account. Each use is logged and the Owners are told.
  emergency_user_id uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by        uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.access_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.access_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "access_settings_read" ON public.access_settings;
CREATE POLICY "access_settings_read" ON public.access_settings FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.access_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.access_settings TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_access_mode()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT mode FROM public.access_settings WHERE id = 1), 'legacy');
$$;
REVOKE ALL ON FUNCTION public.fn_access_mode() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_access_mode() TO authenticated;

/** The sign-in page asks this before anyone is signed in. It reveals one yes/no. */
CREATE OR REPLACE FUNCTION public.fn_public_signup()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT public_signup FROM public.access_settings WHERE id = 1), true);
$$;
REVOKE ALL ON FUNCTION public.fn_public_signup() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_public_signup() TO anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Roles, permissions, who holds what
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.rbac_roles (
  key            text    PRIMARY KEY,
  name           text    NOT NULL,
  purpose        text    NOT NULL,
  sort_order     integer NOT NULL DEFAULT 0,
  -- Highest approval tier this role may decide (0: none). See approval_limits.
  approval_tier  integer NOT NULL DEFAULT 0,
  -- Counts only in a session that passed the second sign-in step, once
  -- security_settings.require_admin_mfa is on.
  requires_mfa   boolean NOT NULL DEFAULT false,
  -- Passes the old is_admin() check in roles mode. See "Known limits" above.
  passes_legacy_admin boolean NOT NULL DEFAULT false,
  -- Not one of the twelve: a small extra given beside Staff.
  is_addon       boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.rbac_permissions (
  key      text PRIMARY KEY,          -- resource.action
  resource text NOT NULL,
  action   text NOT NULL CHECK (action IN ('view', 'create', 'edit', 'approve', 'post', 'void', 'export', 'configure')),
  UNIQUE (resource, action)
);

CREATE TABLE IF NOT EXISTS public.rbac_role_permissions (
  role_key       text NOT NULL REFERENCES public.rbac_roles(key) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES public.rbac_permissions(key) ON DELETE CASCADE,
  -- Which records: the person's own, their department's, or all.
  scope          text NOT NULL DEFAULT 'all' CHECK (scope IN ('own', 'department', 'all')),
  PRIMARY KEY (role_key, permission_key)
);
CREATE INDEX IF NOT EXISTS idx_rbac_role_permissions_perm ON public.rbac_role_permissions(permission_key);

CREATE TABLE IF NOT EXISTS public.rbac_user_roles (
  user_id    uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role_key   text        NOT NULL REFERENCES public.rbac_roles(key) ON DELETE RESTRICT,
  granted_by uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  request_id uuid,
  PRIMARY KEY (user_id, role_key)
);

CREATE TABLE IF NOT EXISTS public.rbac_role_conflicts (
  role_a text NOT NULL REFERENCES public.rbac_roles(key) ON DELETE CASCADE,
  role_b text NOT NULL REFERENCES public.rbac_roles(key) ON DELETE CASCADE,
  reason text NOT NULL,
  PRIMARY KEY (role_a, role_b),
  CHECK (role_a < role_b)
);

CREATE TABLE IF NOT EXISTS public.rbac_conflict_exceptions (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role_a      text        NOT NULL,
  role_b      text        NOT NULL,
  reason      text        NOT NULL CHECK (length(btrim(reason)) >= 10),
  ends_on     date        NOT NULL,
  approved_by uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  CHECK (role_a < role_b)
);
CREATE INDEX IF NOT EXISTS idx_rbac_conflict_exceptions_user ON public.rbac_conflict_exceptions(user_id);

CREATE TABLE IF NOT EXISTS public.approval_limits (
  tier       integer       PRIMARY KEY CHECK (tier BETWEEN 1 AND 9),
  label      text          NOT NULL,
  -- Largest amount, in naira, this tier may approve. NULL: no ceiling.
  max_amount numeric(14,2) CHECK (max_amount IS NULL OR max_amount > 0),
  approver   text          NOT NULL,
  updated_by uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz   NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.approval_delegations (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  approver     uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  delegate     uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  starts_on    date        NOT NULL,
  ends_on      date        NOT NULL,
  reason       text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  CHECK (ends_on >= starts_on),
  CHECK (approver <> delegate)
);
CREATE INDEX IF NOT EXISTS idx_approval_delegations_delegate ON public.approval_delegations(delegate);

-- The head of a department approves their own team's leave, attendance, KPI
-- scores and small claims. It is a fact about the department, not a role.
ALTER TABLE public.departments
  ADD COLUMN IF NOT EXISTS head_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.access_requests (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  roles         text[]      NOT NULL,
  reason        text,
  requested_by  uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  status        text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'applied', 'withdrawn')),
  decided_by    uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at    timestamptz,
  decision_note text,
  applied_by    uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  applied_at    timestamptz
);
CREATE INDEX IF NOT EXISTS idx_access_requests_status ON public.access_requests(status);

CREATE TABLE IF NOT EXISTS public.user_invitations (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  email            text        NOT NULL CHECK (email = lower(btrim(email)) AND email LIKE '%_@_%'),
  roles            text[]      NOT NULL DEFAULT '{}',
  staff_profile_id uuid,
  department_id    uuid        REFERENCES public.departments(id) ON DELETE SET NULL,
  invited_by       uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  invited_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '14 days',
  accepted_by      uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  accepted_at      timestamptz,
  cancelled_at     timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_invitations_open
  ON public.user_invitations (email) WHERE accepted_at IS NULL AND cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS public.access_reviews (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  started_by   uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  completed_by uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  completed_at timestamptz
);
CREATE TABLE IF NOT EXISTS public.access_review_items (
  review_id    uuid        NOT NULL REFERENCES public.access_reviews(id) ON DELETE CASCADE,
  user_id      uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  person_name  text,
  legacy_role  text,
  roles        text[]      NOT NULL DEFAULT '{}',
  conflicts    text[]      NOT NULL DEFAULT '{}',
  last_sign_in timestamptz,
  decision     text        CHECK (decision IN ('keep', 'remove')),
  decided_by   uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at   timestamptz,
  PRIMARY KEY (review_id, user_id)
);

-- Each person's old role, saved when roles mode starts and put back if it is left.
CREATE TABLE IF NOT EXISTS public.rbac_legacy_role_backup (
  user_id uuid PRIMARY KEY, role text NOT NULL, saved_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.rbac_legacy_role_backup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rbac_legacy_role_backup FROM PUBLIC, anon, authenticated;

-- What the new roles would have decided differently, while the old ones still decide.
CREATE TABLE IF NOT EXISTS public.access_shadow_log (
  id        bigserial   PRIMARY KEY,
  day       date        NOT NULL DEFAULT current_date,
  user_id   uuid,
  check_key text        NOT NULL,
  legacy    boolean,
  roles     boolean,
  detail    text,
  hits      integer     NOT NULL DEFAULT 1,
  last_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (day, user_id, check_key)
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Seed: roles
-- ─────────────────────────────────────────────────────────────────────────────
INSERT INTO public.rbac_roles (key, name, purpose, sort_order, approval_tier, requires_mfa, passes_legacy_admin, is_addon) VALUES
  ('owner',               'Owner / Director',     'Sees everything. Final approver above limits. Does not enter day-to-day transactions.', 10, 3, true,  true,  false),
  ('sysadmin',            'System Administrator', 'Users, roles, settings, company files. No financial entry or approval.',               20, 0, true,  true,  false),
  ('finance_manager',     'Finance Manager',      'Approves finance transactions, reconciles the bank, closes periods, owns reports.',    30, 2, true,  true,  false),
  ('accounts_officer',    'Accounts Officer',     'Issues invoices, records receipts, enters supplier bills and expenses, prepares journals.', 40, 0, true, false, false),
  ('sales_officer',       'Sales / Events Officer', 'Customers, quotations, event bookings. Sees own customers'' invoices and balances.', 50, 0, false, false, false),
  ('cashier',             'Cashier',              'Shop sales and daily cash-up.',                                                        60, 0, false, false, false),
  ('ops_manager',         'Operations Manager',   'Approves stock requests, production, stock adjustments and purchase orders. Owns recipes.', 70, 1, false, false, false),
  ('storekeeper',         'Storekeeper',          'Receives goods, issues stock, counts stock.',                                          80, 0, false, false, false),
  ('procurement_officer', 'Procurement Officer',  'Suppliers and purchase orders.',                                                       90, 0, false, false, false),
  ('hr_officer',          'HR Officer',           'Staff records, leave, attendance, complaints. Prepares payroll.',                     100, 0, false, false, false),
  ('staff',               'Staff',                'Own profile, payslips, leave, attendance, reports, requests. Everyone who can sign in has this.', 110, 0, false, false, false),
  ('auditor',             'Auditor',              'Read-only access to everything, with export. For the external accountant or auditor.', 120, 0, false, false, false),
  ('production_recorder', 'Production recorder',  'Add-on for kitchen staff: record production runs for someone else to approve.',        130, 0, false, false, true)
ON CONFLICT (key) DO NOTHING;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Seed: the permission matrix
-- ─────────────────────────────────────────────────────────────────────────────
-- Only when the matrix is empty, so later edits are kept.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.rbac_role_permissions) THEN RETURN; END IF;

  CREATE TEMP TABLE _g (role_key text, resource text, actions text, scope text) ON COMMIT DROP;
  INSERT INTO _g VALUES
    -- Owner: view on everything is added below.
    ('owner', 'quotation', 'approve', 'all'), ('owner', 'credit_note', 'approve', 'all'),
    ('owner', 'expense', 'approve', 'all'), ('owner', 'supplier_payment', 'post', 'all'),
    ('owner', 'period', 'void', 'all'), ('owner', 'financial_report', 'export', 'all'),
    ('owner', 'stock_adjustment', 'approve', 'all'), ('owner', 'purchase_order', 'approve', 'all'),
    ('owner', 'stock_report', 'export', 'all'), ('owner', 'salary', 'approve', 'all'),
    ('owner', 'payroll', 'approve', 'all'), ('owner', 'commission', 'approve', 'all'),
    ('owner', 'user', 'approve', 'all'), ('owner', 'approval_limit', 'configure', 'all'),
    ('owner', 'audit_log', 'view', 'all'), ('owner', 'everything', 'view', 'all'),

    ('sysadmin', 'user', 'view,configure', 'all'), ('sysadmin', 'company_settings', 'view,configure', 'all'),
    ('sysadmin', 'audit_log', 'view', 'all'),

    ('finance_manager', 'customer', 'view,edit,approve', 'all'), ('finance_manager', 'quotation', 'view,approve', 'all'),
    ('finance_manager', 'invoice', 'view,approve,void', 'all'), ('finance_manager', 'credit_note', 'view,approve', 'all'),
    ('finance_manager', 'receipt', 'view', 'all'), ('finance_manager', 'shop_sale', 'view', 'all'),
    ('finance_manager', 'cash_up', 'view,approve', 'all'), ('finance_manager', 'expense', 'view,approve', 'all'),
    ('finance_manager', 'supplier_bill', 'view,approve', 'all'), ('finance_manager', 'supplier_payment', 'view,approve', 'all'),
    ('finance_manager', 'journal', 'view,approve', 'all'), ('finance_manager', 'bank_reconciliation', 'view,create,edit,post', 'all'),
    ('finance_manager', 'period', 'view,post', 'all'), ('finance_manager', 'accounts_setup', 'view,configure', 'all'),
    ('finance_manager', 'financial_report', 'view,export', 'all'), ('finance_manager', 'item', 'view,approve', 'all'),
    ('finance_manager', 'goods_received', 'view', 'all'), ('finance_manager', 'stock_issue', 'view', 'all'),
    ('finance_manager', 'stock_count', 'view,approve', 'all'), ('finance_manager', 'stock_adjustment', 'view,approve', 'all'),
    ('finance_manager', 'production', 'view', 'all'), ('finance_manager', 'supplier', 'view,approve', 'all'),
    ('finance_manager', 'purchase_order', 'view', 'all'), ('finance_manager', 'stock_report', 'view,export', 'all'),
    ('finance_manager', 'salary', 'view', 'all'), ('finance_manager', 'payroll', 'view,edit,post', 'all'),
    ('finance_manager', 'commission', 'view,edit', 'all'), ('finance_manager', 'user', 'create', 'all'),
    ('finance_manager', 'bank_account', 'view,configure', 'all'), ('finance_manager', 'company_settings', 'view', 'all'),
    ('finance_manager', 'audit_log', 'view', 'all'), ('finance_manager', 'approval_limit', 'view', 'all'),

    ('accounts_officer', 'customer', 'view,create,edit', 'all'), ('accounts_officer', 'quotation', 'view', 'all'),
    ('accounts_officer', 'invoice', 'view,create,edit,post', 'all'), ('accounts_officer', 'credit_note', 'view,create', 'all'),
    ('accounts_officer', 'receipt', 'view,create', 'all'), ('accounts_officer', 'shop_sale', 'view', 'all'),
    ('accounts_officer', 'cash_up', 'view,edit', 'all'), ('accounts_officer', 'expense', 'view,create,post', 'all'),
    ('accounts_officer', 'supplier_bill', 'view,create', 'all'), ('accounts_officer', 'supplier_payment', 'view,create', 'all'),
    ('accounts_officer', 'journal', 'view,create', 'all'), ('accounts_officer', 'accounts_setup', 'view', 'all'),
    ('accounts_officer', 'financial_report', 'view', 'all'), ('accounts_officer', 'payroll', 'view,post', 'all'),
    ('accounts_officer', 'supplier', 'view', 'all'),

    ('sales_officer', 'customer', 'view,create,edit', 'own'), ('sales_officer', 'quotation', 'view,create,edit', 'own'),
    ('sales_officer', 'invoice', 'view', 'own'), ('sales_officer', 'credit_note', 'create', 'own'),
    ('sales_officer', 'receipt', 'view', 'own'), ('sales_officer', 'financial_report', 'view', 'own'),

    ('cashier', 'customer', 'view', 'all'), ('cashier', 'credit_note', 'create', 'own'),
    ('cashier', 'receipt', 'view,create', 'own'), ('cashier', 'shop_sale', 'view,create', 'own'),
    ('cashier', 'cash_up', 'view,create', 'own'), ('cashier', 'financial_report', 'view', 'own'),

    ('ops_manager', 'item', 'view,create,edit', 'all'), ('ops_manager', 'stock_request', 'view,approve', 'all'),
    ('ops_manager', 'goods_received', 'view', 'all'), ('ops_manager', 'stock_issue', 'view', 'all'),
    ('ops_manager', 'stock_count', 'view,approve', 'all'), ('ops_manager', 'stock_adjustment', 'view,approve', 'all'),
    ('ops_manager', 'production', 'view,approve', 'all'), ('ops_manager', 'supplier', 'view', 'all'),
    ('ops_manager', 'purchase_order', 'view,approve', 'all'), ('ops_manager', 'stock_report', 'view,export', 'all'),
    ('ops_manager', 'kpi', 'view,create,edit', 'all'),

    ('storekeeper', 'item', 'view', 'all'), ('storekeeper', 'stock_request', 'view,post', 'all'),
    ('storekeeper', 'goods_received', 'view,create', 'all'), ('storekeeper', 'stock_issue', 'view,create', 'all'),
    ('storekeeper', 'stock_count', 'view,create', 'all'), ('storekeeper', 'stock_adjustment', 'view,create', 'all'),
    ('storekeeper', 'production', 'view', 'all'), ('storekeeper', 'supplier', 'view', 'all'),
    ('storekeeper', 'purchase_order', 'view', 'all'), ('storekeeper', 'stock_report', 'view', 'all'),

    ('procurement_officer', 'item', 'view', 'all'), ('procurement_officer', 'goods_received', 'view', 'all'),
    ('procurement_officer', 'supplier', 'view,create,edit', 'all'), ('procurement_officer', 'purchase_order', 'view,create,edit', 'all'),
    ('procurement_officer', 'stock_report', 'view', 'all'),

    ('hr_officer', 'staff_record', 'view,create,edit', 'all'), ('hr_officer', 'salary', 'view,create,edit', 'all'),
    ('hr_officer', 'leave', 'view,create,edit', 'all'), ('hr_officer', 'attendance', 'view,create,edit', 'all'),
    ('hr_officer', 'payroll', 'view,create', 'all'), ('hr_officer', 'complaint', 'view,edit', 'all'),
    ('hr_officer', 'kpi', 'view', 'all'), ('hr_officer', 'user', 'create', 'all'),
    ('hr_officer', 'company_settings', 'view', 'all'),

    ('staff', 'staff_record', 'view', 'own'), ('staff', 'salary', 'view', 'own'), ('staff', 'leave', 'view,create', 'own'),
    ('staff', 'attendance', 'view', 'own'), ('staff', 'payroll', 'view', 'own'), ('staff', 'commission', 'view', 'own'),
    ('staff', 'complaint', 'view,create', 'own'), ('staff', 'kpi', 'view', 'own'), ('staff', 'expense', 'view,create', 'own'),
    ('staff', 'stock_request', 'view,create', 'own'), ('staff', 'company_settings', 'view', 'all'),

    ('production_recorder', 'production', 'view,create', 'all'), ('production_recorder', 'item', 'view', 'all'),

    ('auditor', 'audit_log', 'view', 'all'), ('auditor', 'everything', 'view', 'all');

  INSERT INTO public.rbac_permissions (key, resource, action)
  SELECT DISTINCT g.resource || '.' || a, g.resource, a
    FROM _g g, unnest(string_to_array(g.actions, ',')) a
  ON CONFLICT DO NOTHING;
  -- view and export exist for every resource, so "sees everything" can be said in rows.
  INSERT INTO public.rbac_permissions (key, resource, action)
  SELECT DISTINCT p.resource || '.' || a, p.resource, a
    FROM public.rbac_permissions p, unnest(ARRAY['view', 'export']) a
   WHERE p.resource <> 'everything'
  ON CONFLICT DO NOTHING;

  INSERT INTO public.rbac_role_permissions (role_key, permission_key, scope)
  SELECT g.role_key, g.resource || '.' || a, g.scope
    FROM _g g, unnest(string_to_array(g.actions, ',')) a
  ON CONFLICT DO NOTHING;

  -- Owner and Auditor see everything; the Auditor may export it all.
  INSERT INTO public.rbac_role_permissions (role_key, permission_key, scope)
  SELECT r.key, p.key, 'all'
    FROM public.rbac_permissions p
    JOIN (VALUES ('owner'), ('auditor')) r(key) ON true
   WHERE p.action = 'view' OR (r.key = 'auditor' AND p.action = 'export' AND p.resource <> 'everything')
  ON CONFLICT (role_key, permission_key) DO UPDATE SET scope = 'all';
END $$;

INSERT INTO public.rbac_role_conflicts (role_a, role_b, reason) VALUES
  ('finance_manager', 'sysadmin',            'Could grant themselves access and post transactions.'),
  ('accounts_officer', 'sysadmin',           'Could grant themselves access and post transactions.'),
  ('accounts_officer', 'finance_manager',    'Could prepare and approve the same entry.'),
  ('procurement_officer', 'storekeeper',     'Could order and confirm receipt of goods that never arrived.'),
  ('ops_manager', 'storekeeper',             'Could adjust stock and approve the adjustment.'),
  ('cashier', 'finance_manager',             'Could take cash and hide the gap in the bank reconciliation.'),
  ('accounts_officer', 'hr_officer',         'Could add a person and pay them.'),
  ('finance_manager', 'hr_officer',          'Could add a person and pay them.')
ON CONFLICT DO NOTHING;

INSERT INTO public.approval_limits (tier, label, max_amount, approver) VALUES
  (1, 'Up to ₦100,000',    100000,  'Department head or Operations Manager'),
  (2, 'Up to ₦1,000,000',  1000000, 'Finance Manager'),
  (3, 'Above ₦1,000,000',  NULL,    'Owner')
ON CONFLICT (tier) DO NOTHING;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. The check
-- ─────────────────────────────────────────────────────────────────────────────
/**
 * The roles that count for a person right now. Everyone whose login is
 * approved is Staff. A role marked requires_mfa counts for the caller only in
 * a session that passed the second step, once that is required.
 */
CREATE OR REPLACE FUNCTION public.fn_user_role_keys(_user uuid)
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT 'staff'::text
   WHERE EXISTS (SELECT 1 FROM public.user_roles x WHERE x.user_id = _user AND x.role_status = 'approved')
  UNION
  SELECT ur.role_key
    FROM public.rbac_user_roles ur
    JOIN public.rbac_roles r ON r.key = ur.role_key
   WHERE ur.user_id = _user
     AND EXISTS (SELECT 1 FROM public.user_roles x WHERE x.user_id = _user AND x.role_status = 'approved')
     AND (NOT r.requires_mfa
          OR _user IS DISTINCT FROM (SELECT auth.uid())
          OR NOT COALESCE((SELECT require_admin_mfa FROM public.security_settings WHERE id = 1), false)
          OR public.fn_session_has_mfa());
$$;
REVOKE ALL ON FUNCTION public.fn_user_role_keys(uuid) FROM PUBLIC, anon, authenticated;

/** Widest scope a person holds for a permission: 'all', 'department', 'own', or NULL for none. */
CREATE OR REPLACE FUNCTION public.fn_can_scope(_user uuid, _resource text, _action text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE max(CASE rp.scope WHEN 'all' THEN 3 WHEN 'department' THEN 2 ELSE 1 END)
           WHEN 3 THEN 'all' WHEN 2 THEN 'department' WHEN 1 THEN 'own' END
    FROM public.fn_user_role_keys(_user) k
    JOIN public.rbac_role_permissions rp ON rp.role_key = k
   WHERE rp.permission_key = _resource || '.' || _action;
$$;
REVOKE ALL ON FUNCTION public.fn_can_scope(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_can_scope(uuid, text, text) TO authenticated;

/** May this person do this to that kind of record, on at least their own? */
CREATE OR REPLACE FUNCTION public.fn_can(_user uuid, _resource text, _action text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user IS NOT NULL AND public.fn_can_scope(_user, _resource, _action) IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.fn_can(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_can(uuid, text, text) TO authenticated;

/** ...on every record, not only their own. */
CREATE OR REPLACE FUNCTION public.fn_can_all(_user uuid, _resource text, _action text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user IS NOT NULL AND public.fn_can_scope(_user, _resource, _action) = 'all';
$$;
REVOKE ALL ON FUNCTION public.fn_can_all(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_can_all(uuid, text, text) TO authenticated;

/** The same question about the caller. */
CREATE OR REPLACE FUNCTION public.can(_resource text, _action text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.fn_can((SELECT auth.uid()), _resource, _action);
$$;
REVOKE ALL ON FUNCTION public.can(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_is_department_head_of(_head uuid, _member uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _head IS NOT NULL AND _member IS NOT NULL AND _head <> _member AND EXISTS (
    SELECT 1 FROM public.departments d
      JOIN public.user_roles m ON m.department_id = d.id
     WHERE d.head_user_id = _head AND m.user_id = _member);
$$;
REVOKE ALL ON FUNCTION public.fn_is_department_head_of(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_is_department_head_of(uuid, uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. The bridge: the old checks answer from the new tables in roles mode
-- ─────────────────────────────────────────────────────────────────────────────
-- Which new permissions stand for an old "area + switch". needs_all: holding it
-- for your own records only (a Staff expense claim) does not open the area.
CREATE TABLE IF NOT EXISTS public.rbac_legacy_map (
  module         text    NOT NULL,
  action         text    NOT NULL CHECK (action IN ('view', 'create', 'update', 'delete')),
  permission_key text    NOT NULL,
  needs_all      boolean NOT NULL DEFAULT true,
  PRIMARY KEY (module, action, permission_key)
);
INSERT INTO public.rbac_legacy_map (module, action, permission_key, needs_all) VALUES
  ('inventory', 'view', 'item.view', true),
  ('inventory', 'create', 'goods_received.create', true), ('inventory', 'create', 'stock_issue.create', true),
  ('inventory', 'update', 'item.edit', true), ('inventory', 'delete', 'item.edit', true),
  ('production', 'view', 'production.view', true), ('production', 'create', 'production.create', true),
  ('production', 'update', 'production.approve', true),
  ('sales', 'view', 'receipt.view', true), ('sales', 'view', 'shop_sale.view', false),
  ('sales', 'create', 'receipt.create', false), ('sales', 'create', 'shop_sale.create', false),
  ('sales', 'update', 'invoice.void', true), ('sales', 'delete', 'invoice.void', true),
  ('invoices', 'view', 'invoice.view', false), ('invoices', 'view', 'quotation.view', false),
  ('invoices', 'create', 'invoice.create', true), ('invoices', 'create', 'quotation.create', false),
  ('invoices', 'update', 'invoice.create', true), ('invoices', 'update', 'invoice.void', true),
  ('invoices', 'delete', 'invoice.void', true),
  ('budgets', 'view', 'expense.view', true), ('budgets', 'create', 'expense.create', true),
  ('budgets', 'update', 'expense.approve', true), ('budgets', 'delete', 'expense.approve', true),
  ('finance', 'view', 'financial_report.view', true), ('finance', 'view', 'journal.view', true),
  ('finance', 'update', 'journal.create', true), ('finance', 'update', 'journal.approve', true),
  ('reports', 'view', 'financial_report.view', true), ('reports', 'view', 'stock_report.view', true)
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.fn_legacy_module_from_roles(_user uuid, _module text, _action text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.rbac_legacy_map lm
      JOIN public.rbac_role_permissions rp ON rp.permission_key = lm.permission_key
      JOIN public.fn_user_role_keys(_user) k ON k = rp.role_key
     WHERE lm.module = _module AND lm.action = _action
       AND (NOT lm.needs_all OR rp.scope = 'all'));
$$;
REVOKE ALL ON FUNCTION public.fn_legacy_module_from_roles(uuid, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_holds_role(_user uuid, _roles text[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.fn_user_role_keys(_user) k WHERE k = ANY (_roles));
$$;
REVOKE ALL ON FUNCTION public.fn_holds_role(uuid, text[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_admin(_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN public.fn_access_mode() = 'roles' THEN
    EXISTS (SELECT 1 FROM public.fn_user_role_keys(_user_id) k
              JOIN public.rbac_roles r ON r.key = k WHERE r.passes_legacy_admin)
  ELSE
    EXISTS (SELECT 1 FROM public.user_roles
             WHERE user_id = _user_id AND role = 'admin' AND role_status = 'approved')
    AND (_user_id IS DISTINCT FROM (SELECT auth.uid())
         OR NOT COALESCE((SELECT require_admin_mfa FROM public.security_settings WHERE id = 1), false)
         OR public.fn_session_has_mfa())
  END;
$$;

-- has_role(user, role): the second argument is the app_role enum in production.
-- Recreate whatever overloads exist with their own argument list.
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'has_role' AND p.pronargs = 2
  LOOP
    EXECUTE format($f$
      CREATE OR REPLACE FUNCTION public.has_role(%s)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $b$
        SELECT CASE WHEN public.fn_access_mode() = 'roles' THEN
          CASE $2::text
            WHEN 'admin'    THEN public.is_admin($1)
            WHEN 'hr'       THEN public.fn_holds_role($1, ARRAY['hr_officer'])
            WHEN 'manager'  THEN public.fn_holds_role($1, ARRAY['ops_manager', 'procurement_officer'])
            WHEN 'employee' THEN public.fn_holds_role($1, ARRAY['staff'])
                                 AND NOT public.is_admin($1)
                                 AND NOT public.fn_holds_role($1, ARRAY['hr_officer', 'ops_manager', 'procurement_officer'])
            ELSE false END
        ELSE
          EXISTS (SELECT 1 FROM public.user_roles
                   WHERE user_id = $1 AND role::text = $2::text AND role_status = 'approved')
        END;
      $b$;$f$, f.args);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.has_department_permission(_user_id uuid, _module text, _action text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN _user_id IS NULL THEN false
    WHEN NOT EXISTS (SELECT 1 FROM public.user_roles
                      WHERE user_id = _user_id AND role_status = 'approved') THEN false
    WHEN public.fn_access_mode() = 'roles' THEN public.fn_legacy_module_from_roles(_user_id, _module, _action)
    WHEN EXISTS (SELECT 1 FROM public.user_permissions
                  WHERE user_id = _user_id AND module_name = _module) THEN
      COALESCE((SELECT CASE _action
                         WHEN 'view'   THEN can_view
                         WHEN 'create' THEN can_create
                         WHEN 'update' THEN can_update
                         WHEN 'delete' THEN can_delete
                         ELSE false END
                  FROM public.user_permissions
                 WHERE user_id = _user_id AND module_name = _module), false)
    ELSE EXISTS (
      SELECT 1
        FROM public.user_roles ur
        JOIN public.department_permissions dp ON dp.department_id = ur.department_id
       WHERE ur.user_id = _user_id
         AND dp.module_name = _module
         AND CASE _action
               WHEN 'view'   THEN dp.can_view
               WHEN 'create' THEN dp.can_create
               WHEN 'update' THEN dp.can_update
               WHEN 'delete' THEN dp.can_delete
               ELSE false END)
  END;
$$;

-- fn_has_module_permission() asked is_admin() first. In roles mode that would
-- hand every area to the System Administrator, so there it asks the map only.
CREATE OR REPLACE FUNCTION public.fn_has_module_permission(_user_id uuid, _module text, _action text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN _user_id IS NULL THEN false
    WHEN public.fn_access_mode() = 'roles' THEN public.has_department_permission(_user_id, _module, _action)
    WHEN public.is_admin(_user_id) THEN true
    ELSE public.has_department_permission(_user_id, _module, _action)
  END;
$$;

CREATE OR REPLACE FUNCTION public.fn_is_finance(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_user IS NULL   -- SQL console / service role
      OR CASE WHEN public.fn_access_mode() = 'roles'
           THEN public.fn_can(p_user, 'journal', 'create') OR public.fn_can(p_user, 'journal', 'approve')
           ELSE public.is_admin(p_user) OR public.has_department_permission(p_user, 'finance', 'update')
         END;
$$;

CREATE OR REPLACE FUNCTION public.fn_can_read_finance(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_user IS NULL
      OR CASE WHEN public.fn_access_mode() = 'roles'
           THEN public.fn_can_all(p_user, 'financial_report', 'view')
           ELSE public.is_admin(p_user)
                OR public.has_role(p_user, 'manager')
                OR public.has_department_permission(p_user, 'finance', 'view')
         END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Table rules that apply in roles mode only
-- ─────────────────────────────────────────────────────────────────────────────
-- 'require': a restrictive policy. Whatever else allows the write, the person
--            must also hold one of the permissions. This is what stops a
--            Finance Manager managing users and a System Administrator
--            touching payroll, although both pass the old is_admin().
-- 'allow':   an extra permissive policy, for roles the old policies never
--            knew (HR preparing payroll, an Accounts Officer reading journals).
CREATE TABLE IF NOT EXISTS public.rbac_table_rules (
  table_name     text    NOT NULL,
  op             text    NOT NULL CHECK (op IN ('select', 'insert', 'update', 'delete')),
  kind           text    NOT NULL CHECK (kind IN ('require', 'allow')),
  permission_key text    NOT NULL,
  needs_all      boolean NOT NULL DEFAULT true,
  PRIMARY KEY (table_name, op, kind, permission_key)
);
INSERT INTO public.rbac_table_rules (table_name, op, kind, permission_key) VALUES
  ('user_roles', 'insert', 'require', 'user.configure'), ('user_roles', 'update', 'require', 'user.configure'),
  ('user_roles', 'update', 'require', 'user.approve'),   ('user_roles', 'delete', 'require', 'user.configure'),
  ('user_permissions', 'insert', 'require', 'user.configure'), ('user_permissions', 'update', 'require', 'user.configure'),
  ('user_permissions', 'delete', 'require', 'user.configure'),
  ('department_permissions', 'insert', 'require', 'user.configure'), ('department_permissions', 'update', 'require', 'user.configure'),
  ('department_permissions', 'delete', 'require', 'user.configure'),
  ('departments', 'insert', 'require', 'user.configure'), ('departments', 'update', 'require', 'user.configure'),
  ('departments', 'delete', 'require', 'user.configure'),
  ('payroll_records', 'insert', 'require', 'payroll.create'),
  ('payroll_records', 'update', 'require', 'payroll.create'), ('payroll_records', 'update', 'require', 'payroll.edit'),
  ('payroll_records', 'update', 'require', 'payroll.post'),   ('payroll_records', 'update', 'require', 'payroll.approve'),
  ('payroll_records', 'delete', 'require', 'payroll.create'),
  ('payroll_records', 'select', 'allow', 'payroll.view'),
  ('payroll_records', 'insert', 'allow', 'payroll.create'),
  ('payroll_records', 'update', 'allow', 'payroll.create'), ('payroll_records', 'update', 'allow', 'payroll.edit'),
  ('payroll_records', 'update', 'allow', 'payroll.post'),
  ('chart_of_accounts', 'insert', 'require', 'accounts_setup.configure'), ('chart_of_accounts', 'update', 'require', 'accounts_setup.configure'),
  ('chart_of_accounts', 'delete', 'require', 'accounts_setup.configure'),
  ('tax_codes', 'insert', 'require', 'accounts_setup.configure'), ('tax_codes', 'update', 'require', 'accounts_setup.configure'),
  ('period_locks', 'insert', 'require', 'period.post'), ('period_locks', 'update', 'require', 'period.post'),
  ('period_locks', 'update', 'require', 'period.void'), ('period_locks', 'delete', 'require', 'period.void'),
  ('journal_entries', 'select', 'allow', 'journal.view'), ('journal_lines', 'select', 'allow', 'journal.view'),
  ('chart_of_accounts', 'select', 'allow', 'accounts_setup.view')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.fn_table_rule_ok(_table text, _op text, _kind text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    -- Outside roles mode a 'require' rule asks nothing and an 'allow' rule gives nothing.
    WHEN public.fn_access_mode() <> 'roles' THEN _kind = 'require'
    ELSE EXISTS (
      SELECT 1
        FROM public.rbac_table_rules tr
        JOIN public.rbac_role_permissions rp ON rp.permission_key = tr.permission_key
        JOIN public.fn_user_role_keys((SELECT auth.uid())) k ON k = rp.role_key
       WHERE tr.table_name = _table AND tr.op = _op AND tr.kind = _kind
         AND (NOT tr.needs_all OR rp.scope = 'all'))
  END;
$$;
REVOKE ALL ON FUNCTION public.fn_table_rule_ok(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_table_rule_ok(text, text, text) TO authenticated;

/** Owner and Auditor read every table, in roles mode. */
CREATE OR REPLACE FUNCTION public.fn_reads_everything()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.fn_access_mode() = 'roles' AND public.fn_can((SELECT auth.uid()), 'everything', 'view');
$$;
REVOKE ALL ON FUNCTION public.fn_reads_everything() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_reads_everything() TO authenticated;

/** (Re)create the roles-mode policies from rbac_table_rules. Run again after editing that table or adding tables. */
CREATE OR REPLACE FUNCTION public.fn_apply_rbac_policies()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; n int := 0; v_name text;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Run this from the SQL editor.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  FOR r IN SELECT DISTINCT tr.table_name, tr.op, tr.kind FROM public.rbac_table_rules tr
            WHERE to_regclass('public.' || quote_ident(tr.table_name)) IS NOT NULL
  LOOP
    v_name := format('rbac_%s_%s', r.kind, r.op);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_name, r.table_name);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS %s FOR %s TO authenticated %s',
      v_name, r.table_name,
      CASE r.kind WHEN 'require' THEN 'RESTRICTIVE' ELSE 'PERMISSIVE' END,
      upper(r.op),
      CASE r.op
        WHEN 'insert' THEN format('WITH CHECK ((SELECT public.fn_table_rule_ok(%L, %L, %L)))', r.table_name, r.op, r.kind)
        ELSE format('USING ((SELECT public.fn_table_rule_ok(%L, %L, %L)))', r.table_name, r.op, r.kind)
      END);
    n := n + 1;
  END LOOP;

  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
            WHERE ns.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS rbac_read_everything ON public.%I', r.relname);
    EXECUTE format(
      'CREATE POLICY rbac_read_everything ON public.%I AS PERMISSIVE FOR SELECT TO authenticated
         USING ((SELECT public.fn_reads_everything()))', r.relname);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_apply_rbac_policies() FROM PUBLIC, anon, authenticated;

-- Scope on rows, in roles mode: someone who holds a permission for their own
-- records only is shown only the documents they created.
DO $$
BEGIN
  IF to_regclass('public.invoices') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'invoices' AND column_name = 'user_id') THEN
    DROP POLICY IF EXISTS rbac_scope_select ON public.invoices;
    CREATE POLICY rbac_scope_select ON public.invoices AS RESTRICTIVE FOR SELECT TO authenticated
      USING ((SELECT public.fn_access_mode()) <> 'roles'
             OR user_id = (SELECT auth.uid())
             OR (SELECT public.fn_can_all((SELECT auth.uid()), 'invoice', 'view')));
  END IF;
  IF to_regclass('public.expenses') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'submitted_by') THEN
    DROP POLICY IF EXISTS rbac_scope_select ON public.expenses;
    CREATE POLICY rbac_scope_select ON public.expenses AS RESTRICTIVE FOR SELECT TO authenticated
      USING ((SELECT public.fn_access_mode()) <> 'roles'
             OR created_by = (SELECT auth.uid()) OR submitted_by = (SELECT auth.uid())
             OR (SELECT public.fn_can_all((SELECT auth.uid()), 'expense', 'view')));
  END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Shadow log and the rule gate
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_shadow_note(_user uuid, _check text, _legacy boolean, _roles boolean, _detail text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.access_shadow_log (user_id, check_key, legacy, roles, detail)
  VALUES (_user, left(_check, 120), _legacy, _roles, left(_detail, 400))
  ON CONFLICT (day, user_id, check_key)
  DO UPDATE SET hits = public.access_shadow_log.hits + 1, last_at = now(),
                legacy = EXCLUDED.legacy, roles = EXCLUDED.roles, detail = EXCLUDED.detail;
$$;
REVOKE ALL ON FUNCTION public.fn_shadow_note(uuid, text, boolean, boolean, text) FROM PUBLIC, anon, authenticated;

/** The app reports a screen or button the two models decide differently. Shadow mode only. */
CREATE OR REPLACE FUNCTION public.log_access_shadow(p_check text, p_legacy boolean, p_roles boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR public.fn_access_mode() <> 'shadow' OR p_legacy IS NOT DISTINCT FROM p_roles THEN RETURN; END IF;
  PERFORM public.fn_shadow_note(auth.uid(), 'screen:' || COALESCE(p_check, '?'), p_legacy, p_roles, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.log_access_shadow(text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_access_shadow(text, boolean, boolean) TO authenticated;

/**
 * A rule of the new model was broken. In roles mode the action is refused with
 * the message. In shadow mode it goes through and is noted. In legacy mode
 * nothing happens.
 */
CREATE OR REPLACE FUNCTION public.fn_enforce(_rule text, _message text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_mode text := public.fn_access_mode();
BEGIN
  IF v_mode = 'roles' THEN
    RAISE EXCEPTION '%', _message USING ERRCODE = 'insufficient_privilege';
  ELSIF v_mode = 'shadow' THEN
    PERFORM public.fn_shadow_note(auth.uid(), 'rule:' || _rule, true, false, _message);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_enforce(text, text) FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 9. Who may manage access
-- ─────────────────────────────────────────────────────────────────────────────
-- Until roles mode, today's admins set things up. After it, the permission decides.
CREATE OR REPLACE FUNCTION public.fn_access_actor_ok(_permission_action text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN public.fn_access_mode() = 'roles'
    THEN public.fn_can((SELECT auth.uid()), 'user', _permission_action)
    ELSE public.is_admin((SELECT auth.uid())) END;
$$;
REVOKE ALL ON FUNCTION public.fn_access_actor_ok(text) FROM PUBLIC, anon, authenticated;

/** Conflicting pairs among a set of roles that this person has no live exception for, as "Role A + Role B: why". */
CREATE OR REPLACE FUNCTION public.fn_role_conflicts(_user uuid, _roles text[])
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(array_agg(ra.name || ' + ' || rb.name || ': ' || c.reason ORDER BY ra.sort_order, rb.sort_order), '{}')
    FROM public.rbac_role_conflicts c
    JOIN public.rbac_roles ra ON ra.key = c.role_a
    JOIN public.rbac_roles rb ON rb.key = c.role_b
   WHERE c.role_a = ANY (_roles) AND c.role_b = ANY (_roles)
     AND NOT EXISTS (SELECT 1 FROM public.rbac_conflict_exceptions e
                      WHERE e.user_id = _user AND e.role_a = c.role_a AND e.role_b = c.role_b
                        AND e.revoked_at IS NULL AND e.ends_on >= current_date);
$$;
REVOKE ALL ON FUNCTION public.fn_role_conflicts(uuid, text[]) FROM PUBLIC, anon, authenticated;

-- The old one-role column, kept in step in roles mode because some early
-- policies read it directly instead of calling is_admin().
CREATE OR REPLACE FUNCTION public.fn_sync_legacy_role(_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_role text;
BEGIN
  SELECT CASE
           WHEN bool_or(r.passes_legacy_admin) THEN 'admin'
           WHEN bool_or(ur.role_key = 'hr_officer') THEN 'hr'
           WHEN bool_or(ur.role_key IN ('ops_manager', 'procurement_officer')) THEN 'manager'
           ELSE 'employee' END
    INTO v_role
    FROM public.rbac_user_roles ur JOIN public.rbac_roles r ON r.key = ur.role_key
   WHERE ur.user_id = _user;
  PERFORM set_config('app.rbac_sync', '1', true);
  EXECUTE 'UPDATE public.user_roles SET role = $1::' ||
          (SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a
            WHERE a.attrelid = 'public.user_roles'::regclass AND a.attname = 'role') ||
          ' WHERE user_id = $2 AND role::text IS DISTINCT FROM $1'
    USING COALESCE(v_role, 'employee'), _user;
  PERFORM set_config('app.rbac_sync', '', true);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_sync_legacy_role(uuid) FROM PUBLIC, anon, authenticated;

-- The guard from the last migration, taught to let that sync through.
CREATE OR REPLACE FUNCTION public.fn_guard_user_role()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid      uuid := auth.uid();
  was_admin  boolean := OLD.role::text = 'admin' AND OLD.role_status = 'approved';
  still_admin boolean := TG_OP = 'UPDATE' AND NEW.role::text = 'admin' AND NEW.role_status = 'approved';
  v_sync     boolean := COALESCE(current_setting('app.rbac_sync', true), '') = '1';
BEGIN
  IF v_uid IS NOT NULL AND OLD.user_id = v_uid AND NOT v_sync THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'You cannot remove your own access.' USING ERRCODE = 'insufficient_privilege';
    ELSIF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.role_status IS DISTINCT FROM OLD.role_status
       OR NEW.department_id IS DISTINCT FROM OLD.department_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'You cannot change your own role, status or department. Ask another admin.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  IF was_admin AND NOT still_admin AND NOT v_sync AND public.fn_approved_admins_other_than(OLD.user_id) = 0 THEN
    RAISE EXCEPTION 'This is the only admin. Make someone else an admin first.' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;

  IF NEW.role_status IN ('disabled', 'rejected') AND OLD.role_status IS DISTINCT FROM NEW.role_status THEN
    NEW.disabled_at := COALESCE(NEW.disabled_at, now());
    NEW.disabled_by := COALESCE(NEW.disabled_by, v_uid);
  ELSIF NEW.role_status IN ('approved', 'pending') AND OLD.role_status IN ('disabled', 'rejected') THEN
    NEW.disabled_at := NULL; NEW.disabled_by := NULL; NEW.disabled_reason := NULL;
  END IF;
  RETURN NEW;
END;
$$;

/**
 * Give a person exactly these roles (Staff is implied and never listed).
 * Refused when two of them conflict and the Owner has recorded no exception.
 * In roles mode it needs user.configure, an Owner-approved request for exactly
 * these roles, and it cannot be used on yourself.
 */
CREATE OR REPLACE FUNCTION public.set_user_roles(p_user uuid, p_roles text[], p_request uuid DEFAULT NULL)
RETURNS text[] LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_roles text[]; v_conf text[]; v_mode text := public.fn_access_mode(); q public.access_requests%ROWTYPE;
BEGIN
  IF NOT public.fn_access_actor_ok('configure') THEN
    RAISE EXCEPTION 'Only a System Administrator can set roles.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT COALESCE(array_agg(DISTINCT k ORDER BY k), '{}') INTO v_roles
    FROM unnest(COALESCE(p_roles, '{}')) k WHERE k <> 'staff';
  IF EXISTS (SELECT 1 FROM unnest(v_roles) k WHERE NOT EXISTS (SELECT 1 FROM public.rbac_roles r WHERE r.key = k)) THEN
    RAISE EXCEPTION 'Unknown role in the list.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_user AND role_status = 'approved') THEN
    RAISE EXCEPTION 'That login is not active. Approve or enable it first.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_user = (SELECT shared_user_id FROM public.access_settings WHERE id = 1) AND cardinality(v_roles) > 0 THEN
    RAISE EXCEPTION 'This is the shared company login. Give roles to named people, not to it.' USING ERRCODE = 'check_violation';
  END IF;

  IF v_mode = 'roles' THEN
    IF p_user = auth.uid() THEN
      RAISE EXCEPTION 'You cannot change your own access. Another System Administrator must do it.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO q FROM public.access_requests WHERE id = p_request FOR UPDATE;
    IF NOT FOUND OR q.status <> 'approved' OR q.user_id <> p_user
       OR (SELECT COALESCE(array_agg(DISTINCT k ORDER BY k), '{}') FROM unnest(q.roles) k WHERE k <> 'staff') <> v_roles THEN
      RAISE EXCEPTION 'Roles are set from a request the Owner has approved, for exactly the roles approved.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  v_conf := public.fn_role_conflicts(p_user, v_roles);
  IF cardinality(v_conf) > 0 THEN
    RAISE EXCEPTION 'These roles cannot be held by one person: %. The Owner can record an exception with a reason and an end date.',
      array_to_string(v_conf, '; ') USING ERRCODE = 'check_violation';
  END IF;

  DELETE FROM public.rbac_user_roles WHERE user_id = p_user AND role_key <> ALL (v_roles);
  INSERT INTO public.rbac_user_roles (user_id, role_key, granted_by, request_id)
  SELECT p_user, k, auth.uid(), p_request FROM unnest(v_roles) k
  ON CONFLICT (user_id, role_key) DO NOTHING;

  IF p_request IS NOT NULL THEN
    UPDATE public.access_requests SET status = 'applied', applied_by = auth.uid(), applied_at = now()
     WHERE id = p_request AND status = 'approved';
  END IF;
  IF v_mode = 'roles' THEN PERFORM public.fn_sync_legacy_role(p_user); END IF;
  RETURN v_roles;
END;
$$;
REVOKE ALL ON FUNCTION public.set_user_roles(uuid, text[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_user_roles(uuid, text[], uuid) TO authenticated;

/** Ask for a person's roles to be set (joining, or moving job). Anyone who may request, or the old admins before roles mode. */
CREATE OR REPLACE FUNCTION public.request_access(p_user uuid, p_roles text[], p_reason text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; v_roles text[];
BEGIN
  IF NOT (public.fn_can(auth.uid(), 'user', 'create') OR public.fn_can(auth.uid(), 'user', 'configure')
          OR public.fn_access_actor_ok('configure')
          OR public.fn_is_department_head_of(auth.uid(), p_user)) THEN
    RAISE EXCEPTION 'You cannot request access for this person.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT COALESCE(array_agg(DISTINCT k ORDER BY k), '{}') INTO v_roles FROM unnest(COALESCE(p_roles, '{}')) k WHERE k <> 'staff';
  IF EXISTS (SELECT 1 FROM unnest(v_roles) k WHERE NOT EXISTS (SELECT 1 FROM public.rbac_roles r WHERE r.key = k)) THEN
    RAISE EXCEPTION 'Unknown role in the list.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.access_requests SET status = 'withdrawn' WHERE user_id = p_user AND status = 'pending';
  INSERT INTO public.access_requests (user_id, roles, reason, requested_by)
  VALUES (p_user, v_roles, NULLIF(btrim(p_reason), ''), auth.uid()) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.request_access(uuid, text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_access(uuid, text[], text) TO authenticated;

/** The Owner approves or refuses a request. Not their own request, and not about themselves. */
CREATE OR REPLACE FUNCTION public.decide_access_request(p_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE q public.access_requests%ROWTYPE;
BEGIN
  IF NOT public.fn_access_actor_ok('approve') THEN
    RAISE EXCEPTION 'Only the Owner can decide an access request.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO q FROM public.access_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR q.status <> 'pending' THEN
    RAISE EXCEPTION 'That request is not waiting for a decision.' USING ERRCODE = 'check_violation';
  END IF;
  IF public.fn_access_mode() = 'roles' AND (q.requested_by = auth.uid() OR q.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Someone else must decide a request you made, or one about your own access.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.access_requests
     SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
         decided_by = auth.uid(), decided_at = now(), decision_note = NULLIF(btrim(p_note), '')
   WHERE id = p_id;
  RETURN CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;
END;
$$;
REVOKE ALL ON FUNCTION public.decide_access_request(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_access_request(uuid, boolean, text) TO authenticated;

/** The Owner allows one person to hold two conflicting roles, for a stated reason, until a date at most a year away. */
CREATE OR REPLACE FUNCTION public.grant_conflict_exception(p_user uuid, p_role_a text, p_role_b text, p_reason text, p_ends_on date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; a text := least(p_role_a, p_role_b); b text := greatest(p_role_a, p_role_b);
BEGIN
  IF NOT public.fn_access_actor_ok('approve') THEN
    RAISE EXCEPTION 'Only the Owner can allow conflicting roles.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF public.fn_access_mode() = 'roles' AND p_user = auth.uid() THEN
    RAISE EXCEPTION 'You cannot record an exception for yourself.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.rbac_role_conflicts WHERE role_a = a AND role_b = b) THEN
    RAISE EXCEPTION 'Those two roles do not conflict.' USING ERRCODE = 'check_violation';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Give the reason in a sentence.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_ends_on IS NULL OR p_ends_on < current_date OR p_ends_on > current_date + 366 THEN
    RAISE EXCEPTION 'The end date must be within the next twelve months.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.rbac_conflict_exceptions SET revoked_at = now()
   WHERE user_id = p_user AND role_a = a AND role_b = b AND revoked_at IS NULL;
  INSERT INTO public.rbac_conflict_exceptions (user_id, role_a, role_b, reason, ends_on, approved_by)
  VALUES (p_user, a, b, btrim(p_reason), p_ends_on, auth.uid()) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.grant_conflict_exception(uuid, text, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_conflict_exception(uuid, text, text, text, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_conflict_exception(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_access_actor_ok('approve') THEN
    RAISE EXCEPTION 'Only the Owner can end an exception.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.rbac_conflict_exceptions SET revoked_at = now() WHERE id = p_id AND revoked_at IS NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_conflict_exception(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_conflict_exception(uuid) TO authenticated;

/** The Owner sets what each tier may approve. Tiers must rise; the top tier has no ceiling. */
CREATE OR REPLACE FUNCTION public.set_approval_limit(p_tier integer, p_max_amount numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_top int := (SELECT max(tier) FROM public.approval_limits);
BEGIN
  IF NOT (CASE WHEN public.fn_access_mode() = 'roles'
            THEN public.fn_can(auth.uid(), 'approval_limit', 'configure') ELSE public.is_admin(auth.uid()) END) THEN
    RAISE EXCEPTION 'Only the Owner can change approval limits.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_tier = v_top THEN
    RAISE EXCEPTION 'The top tier has no ceiling. Change the tier below it instead.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_max_amount IS NULL OR p_max_amount <= 0
     OR p_max_amount <= COALESCE((SELECT max_amount FROM public.approval_limits WHERE tier = p_tier - 1), 0)
     OR p_max_amount >= COALESCE((SELECT max_amount FROM public.approval_limits WHERE tier = p_tier + 1), 'infinity'::numeric) THEN
    RAISE EXCEPTION 'Each tier must be higher than the one below and lower than the one above.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.approval_limits
     SET max_amount = p_max_amount, label = 'Up to ₦' || to_char(p_max_amount, 'FM999,999,999,990'),
         updated_by = auth.uid(), updated_at = now()
   WHERE tier = p_tier;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such tier.' USING ERRCODE = 'check_violation'; END IF;
  UPDATE public.approval_limits
     SET label = 'Above ₦' || to_char(p_max_amount, 'FM999,999,999,990'), updated_at = now()
   WHERE tier = p_tier + 1 AND max_amount IS NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.set_approval_limit(integer, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_approval_limit(integer, numeric) TO authenticated;

/** An approver names a stand-in for a date range. The stand-in's approvals are marked as delegated. */
CREATE OR REPLACE FUNCTION public.set_delegation(p_delegate uuid, p_starts_on date, p_ends_on date, p_reason text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_is_approved_user(auth.uid()) THEN
    RAISE EXCEPTION 'Sign in first.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_delegate = auth.uid() OR NOT public.fn_is_approved_user(p_delegate) THEN
    RAISE EXCEPTION 'Choose another person with an active login.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_starts_on IS NULL OR p_ends_on IS NULL OR p_ends_on < p_starts_on OR p_ends_on < current_date
     OR p_ends_on > p_starts_on + 92 THEN
    RAISE EXCEPTION 'Give a start and end date, at most three months apart.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.approval_delegations SET cancelled_at = now()
   WHERE approver = auth.uid() AND cancelled_at IS NULL AND ends_on >= current_date;
  INSERT INTO public.approval_delegations (approver, delegate, starts_on, ends_on, reason)
  VALUES (auth.uid(), p_delegate, p_starts_on, p_ends_on, NULLIF(btrim(p_reason), '')) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.set_delegation(uuid, date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_delegation(uuid, date, date, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_delegation(p_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.approval_delegations SET cancelled_at = now()
   WHERE id = p_id AND cancelled_at IS NULL
     AND (approver = (SELECT auth.uid()) OR public.fn_access_actor_ok('configure'));
$$;
REVOKE ALL ON FUNCTION public.cancel_delegation(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_delegation(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_department_head(p_department uuid, p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_access_actor_ok('configure') THEN
    RAISE EXCEPTION 'Only a System Administrator can set a department head.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_user IS NOT NULL AND NOT public.fn_is_approved_user(p_user) THEN
    RAISE EXCEPTION 'That login is not active.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.departments SET head_user_id = p_user WHERE id = p_department;
END;
$$;
REVOKE ALL ON FUNCTION public.set_department_head(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_department_head(uuid, uuid) TO authenticated;

/** Mark which login is the old shared one, and which is the sealed emergency one. NULL clears. */
CREATE OR REPLACE FUNCTION public.set_special_accounts(p_shared uuid, p_emergency uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_access_actor_ok('configure') THEN
    RAISE EXCEPTION 'Only a System Administrator can change this.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_shared IS NOT NULL AND p_shared = p_emergency THEN
    RAISE EXCEPTION 'The shared login cannot also be the emergency account.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.access_settings
     SET shared_user_id = p_shared, emergency_user_id = p_emergency, updated_by = auth.uid(), updated_at = now()
   WHERE id = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.set_special_accounts(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_special_accounts(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_public_signup(p_on boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_access_actor_ok('configure') THEN
    RAISE EXCEPTION 'Only a System Administrator can change this.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.access_settings SET public_signup = COALESCE(p_on, false), updated_by = auth.uid(), updated_at = now() WHERE id = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.set_public_signup(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_public_signup(boolean) TO authenticated;

/**
 * Move between legacy, shadow and roles.
 * To roles: needs an active Owner, System Administrator and Finance Manager,
 * no unapproved conflicts, and the caller must hold user.configure in the new
 * model, so the person switching cannot shut themselves out.
 */
CREATE OR REPLACE FUNCTION public.set_access_mode(p_mode text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_now text := public.fn_access_mode(); v_missing text; v_conf int; u record;
BEGIN
  IF p_mode NOT IN ('legacy', 'shadow', 'roles') THEN
    RAISE EXCEPTION 'Mode must be legacy, shadow or roles.' USING ERRCODE = 'check_violation';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT public.fn_access_actor_ok('configure') THEN
    RAISE EXCEPTION 'Only a System Administrator can change how access is decided.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_mode = v_now THEN RETURN v_now; END IF;

  IF p_mode = 'roles' THEN
    SELECT string_agg(r.name, ', ' ORDER BY r.sort_order) INTO v_missing
      FROM public.rbac_roles r
     WHERE r.key IN ('owner', 'sysadmin', 'finance_manager')
       AND NOT EXISTS (SELECT 1 FROM public.rbac_user_roles ur
                         JOIN public.user_roles x ON x.user_id = ur.user_id AND x.role_status = 'approved'
                        WHERE ur.role_key = r.key);
    IF v_missing IS NOT NULL THEN
      RAISE EXCEPTION 'Nobody holds: %. Assign them before switching.', v_missing USING ERRCODE = 'check_violation';
    END IF;
    IF auth.uid() IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.rbac_user_roles ur JOIN public.rbac_role_permissions rp ON rp.role_key = ur.role_key
          WHERE ur.user_id = auth.uid() AND rp.permission_key = 'user.configure') THEN
      RAISE EXCEPTION 'You would lose access to this page. The switch must be made by a System Administrator.'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT count(*) INTO v_conf FROM (
      SELECT ur.user_id FROM public.rbac_user_roles ur GROUP BY ur.user_id
      HAVING cardinality(public.fn_role_conflicts(ur.user_id, array_agg(ur.role_key))) > 0) c;
    IF v_conf > 0 THEN
      RAISE EXCEPTION '% people hold conflicting roles with no exception recorded. Resolve them first.', v_conf
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  UPDATE public.access_settings SET mode = p_mode, updated_by = auth.uid(), updated_at = now() WHERE id = 1;

  IF p_mode = 'roles' THEN
    -- Remember each old role, then bring the old column into step.
    INSERT INTO public.rbac_legacy_role_backup (user_id, role)
    SELECT user_id, role::text FROM public.user_roles
    ON CONFLICT (user_id) DO NOTHING;
    FOR u IN SELECT user_id FROM public.user_roles LOOP PERFORM public.fn_sync_legacy_role(u.user_id); END LOOP;
  ELSIF v_now = 'roles' THEN
    PERFORM set_config('app.rbac_sync', '1', true);
    EXECUTE 'UPDATE public.user_roles ur SET role = b.role::' ||
            (SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a
              WHERE a.attrelid = 'public.user_roles'::regclass AND a.attname = 'role') ||
            ' FROM public.rbac_legacy_role_backup b WHERE b.user_id = ur.user_id AND ur.role::text <> b.role';
    PERFORM set_config('app.rbac_sync', '', true);
    DELETE FROM public.rbac_legacy_role_backup;
  END IF;
  RETURN p_mode;
END;
$$;
REVOKE ALL ON FUNCTION public.set_access_mode(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_access_mode(text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 10. Invitations
-- ─────────────────────────────────────────────────────────────────────────────
/** Invite a person by email. They create their own password; the roles and staff record are attached when they first sign in. */
CREATE OR REPLACE FUNCTION public.invite_user(p_email text, p_roles text[] DEFAULT '{}', p_staff_profile uuid DEFAULT NULL, p_department uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; v_email text := lower(btrim(COALESCE(p_email, ''))); v_roles text[]; v_conf text[];
BEGIN
  IF NOT public.fn_access_actor_ok('configure') THEN
    RAISE EXCEPTION 'Only a System Administrator can invite people.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_email NOT LIKE '%_@_%._%' THEN
    RAISE EXCEPTION 'That does not look like an email address.' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users u WHERE lower(u.email) = v_email) THEN
    RAISE EXCEPTION 'Someone already has a login with that email address.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(array_agg(DISTINCT k ORDER BY k), '{}') INTO v_roles FROM unnest(COALESCE(p_roles, '{}')) k WHERE k <> 'staff';
  IF EXISTS (SELECT 1 FROM unnest(v_roles) k WHERE NOT EXISTS (SELECT 1 FROM public.rbac_roles r WHERE r.key = k)) THEN
    RAISE EXCEPTION 'Unknown role in the list.' USING ERRCODE = 'check_violation';
  END IF;
  v_conf := public.fn_role_conflicts(NULL, v_roles);
  IF cardinality(v_conf) > 0 THEN
    RAISE EXCEPTION 'These roles cannot be held by one person: %', array_to_string(v_conf, '; ') USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.user_invitations SET cancelled_at = now()
   WHERE email = v_email AND accepted_at IS NULL AND cancelled_at IS NULL;
  INSERT INTO public.user_invitations (email, roles, staff_profile_id, department_id, invited_by)
  VALUES (v_email, v_roles, p_staff_profile, p_department, auth.uid()) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.invite_user(text, text[], uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invite_user(text, text[], uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_invitation(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_access_actor_ok('configure') THEN
    RAISE EXCEPTION 'Only a System Administrator can cancel an invitation.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.user_invitations SET cancelled_at = now() WHERE id = p_id AND accepted_at IS NULL AND cancelled_at IS NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_invitation(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_invitation(uuid) TO authenticated;

-- A new account: with public sign-up off, only for an invited address.
CREATE OR REPLACE FUNCTION public.handle_new_user_role()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_email text;
BEGIN
  IF NOT public.fn_public_signup() THEN
    SELECT lower(u.email) INTO v_email FROM auth.users u WHERE u.id = NEW.user_id;
    IF NOT EXISTS (SELECT 1 FROM public.user_invitations i
                    WHERE i.email = v_email AND i.accepted_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > now()) THEN
      RAISE EXCEPTION 'Sign-up is by invitation only.' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  INSERT INTO public.user_roles (user_id, role, department_id, role_status)
  VALUES (NEW.user_id, 'employee', NULL, 'pending');
  RETURN NEW;
END;
$$;

/**
 * Called by the app when a waiting login opens the portal. If the person's
 * verified email matches an open invitation, the login is approved, the roles
 * and department are set and the staff record is linked. Returns true when it did.
 */
CREATE OR REPLACE FUNCTION public.claim_invitation()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid(); v_email text; i public.user_invitations%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN false; END IF;
  SELECT lower(u.email) INTO v_email FROM auth.users u WHERE u.id = v_uid AND u.email_confirmed_at IS NOT NULL;
  IF v_email IS NULL THEN RETURN false; END IF;
  SELECT * INTO i FROM public.user_invitations
   WHERE email = v_email AND accepted_at IS NULL AND cancelled_at IS NULL AND expires_at > now() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = v_uid AND role_status = 'pending') THEN RETURN false; END IF;

  PERFORM set_config('app.rbac_sync', '1', true);
  UPDATE public.user_roles
     SET role_status = 'approved', department_id = COALESCE(i.department_id, department_id),
         assigned_by = i.invited_by, assigned_at = now()
   WHERE user_id = v_uid;
  PERFORM set_config('app.rbac_sync', '', true);

  INSERT INTO public.rbac_user_roles (user_id, role_key, granted_by)
  SELECT v_uid, k, i.invited_by FROM unnest(i.roles) k
   WHERE EXISTS (SELECT 1 FROM public.rbac_roles r WHERE r.key = k)
  ON CONFLICT DO NOTHING;
  IF i.staff_profile_id IS NOT NULL AND to_regclass('public.staff_profiles') IS NOT NULL THEN
    EXECUTE 'UPDATE public.staff_profiles SET linked_user_id = $1 WHERE id = $2 AND linked_user_id IS NULL'
      USING v_uid, i.staff_profile_id;
  END IF;
  UPDATE public.user_invitations SET accepted_by = v_uid, accepted_at = now() WHERE id = i.id;
  IF public.fn_access_mode() = 'roles' THEN PERFORM public.fn_sync_legacy_role(v_uid); END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_invitation() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_invitation() TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 11. What the app reads
-- ─────────────────────────────────────────────────────────────────────────────
/** Everything the app needs to draw the signed-in person's menus and buttons. */
CREATE OR REPLACE FUNCTION public.fn_my_access()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH me AS (SELECT (SELECT auth.uid()) AS uid),
  held AS (SELECT r.key, r.name, r.sort_order, r.approval_tier
             FROM me, public.fn_user_role_keys(me.uid) k JOIN public.rbac_roles r ON r.key = k),
  perms AS (SELECT rp.permission_key AS key,
                   max(CASE rp.scope WHEN 'all' THEN 3 WHEN 'department' THEN 2 ELSE 1 END) AS s
              FROM held h JOIN public.rbac_role_permissions rp ON rp.role_key = h.key GROUP BY 1)
  SELECT jsonb_build_object(
    'mode', public.fn_access_mode(),
    'roles', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', key, 'name', name) ORDER BY sort_order) FROM held), '[]'::jsonb),
    -- Roles given beyond Staff. With none, shadow mode has nothing to compare.
    'assigned', EXISTS (SELECT 1 FROM public.rbac_user_roles ur, me WHERE ur.user_id = me.uid),
    'permissions', COALESCE((SELECT jsonb_object_agg(key, CASE s WHEN 3 THEN 'all' WHEN 2 THEN 'department' ELSE 'own' END) FROM perms), '{}'::jsonb),
    'approval_tier', COALESCE((SELECT max(approval_tier) FROM held), 0),
    'head_of', COALESCE((SELECT jsonb_agg(d.id) FROM public.departments d, me WHERE d.head_user_id = me.uid), '[]'::jsonb),
    -- Holds a role that only counts after the second sign-in step, and has not passed it in this session.
    'needs_second_step', (SELECT COALESCE((SELECT require_admin_mfa FROM public.security_settings WHERE id = 1), false)
                                 AND NOT public.fn_session_has_mfa()
                                 AND EXISTS (SELECT 1 FROM public.rbac_user_roles ur JOIN public.rbac_roles r ON r.key = ur.role_key
                                              WHERE ur.user_id = me.uid AND r.requires_mfa) FROM me),
    'is_shared_account', (SELECT COALESCE(s.shared_user_id = me.uid, false) FROM public.access_settings s, me WHERE s.id = 1),
    'is_emergency_account', (SELECT COALESCE(s.emergency_user_id = me.uid, false) FROM public.access_settings s, me WHERE s.id = 1),
    -- What the old checks answer for this person, by whichever model decides now.
    'legacy', (SELECT jsonb_build_object(
        'admin', public.is_admin(me.uid),
        'hr', public.fn_holds_role(me.uid, ARRAY['hr_officer']),
        'manager', public.fn_holds_role(me.uid, ARRAY['ops_manager', 'procurement_officer']),
        'modules', (SELECT jsonb_object_agg(m, jsonb_build_object(
                       'view',   public.fn_legacy_module_from_roles(me.uid, m, 'view'),
                       'create', public.fn_legacy_module_from_roles(me.uid, m, 'create'),
                       'update', public.fn_legacy_module_from_roles(me.uid, m, 'update'),
                       'delete', public.fn_legacy_module_from_roles(me.uid, m, 'delete')))
                      FROM unnest(ARRAY['inventory', 'production', 'sales', 'invoices', 'budgets', 'finance', 'reports']) m))
       FROM me))
  FROM me;
$$;
REVOKE ALL ON FUNCTION public.fn_my_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_my_access() TO authenticated;

/** Every login with its roles, conflicts and last sign-in. For the Roles tab and the access review. */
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
         COALESCE((SELECT sp.full_name FROM public.staff_profiles sp WHERE sp.linked_user_id = x.user_id LIMIT 1), p.full_name),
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

-- ─────────────────────────────────────────────────────────────────────────────
-- 12. Access review and the emergency account
-- ─────────────────────────────────────────────────────────────────────────────
/** Start a review: a snapshot of every active login, its roles, conflicts and last sign-in. One open review at a time. */
CREATE OR REPLACE FUNCTION public.start_access_review()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT public.fn_access_actor_ok('approve') THEN
    RAISE EXCEPTION 'Only the Owner can run an access review.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id INTO v_id FROM public.access_reviews WHERE completed_at IS NULL ORDER BY started_at DESC LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  INSERT INTO public.access_reviews (started_by) VALUES (auth.uid()) RETURNING id INTO v_id;
  INSERT INTO public.access_review_items (review_id, user_id, person_name, legacy_role, roles, conflicts, last_sign_in)
  SELECT v_id, a.user_id, a.person_name, a.legacy_role, a.roles, a.conflicts, a.last_sign_in
    FROM public.fn_people_access() a WHERE a.role_status = 'approved';
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.start_access_review() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_access_review() TO authenticated;

/** Confirm a person's access, or remove it: their roles are taken away and, with p_disable, the login is disabled. */
CREATE OR REPLACE FUNCTION public.decide_access_review_item(p_review uuid, p_user uuid, p_keep boolean, p_disable boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_access_actor_ok('approve') THEN
    RAISE EXCEPTION 'Only the Owner can decide an access review.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.access_reviews WHERE id = p_review AND completed_at IS NULL) THEN
    RAISE EXCEPTION 'That review is closed.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT p_keep AND p_user = auth.uid() THEN
    RAISE EXCEPTION 'You cannot remove your own access.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.access_review_items
     SET decision = CASE WHEN p_keep THEN 'keep' ELSE 'remove' END, decided_by = auth.uid(), decided_at = now()
   WHERE review_id = p_review AND user_id = p_user;
  IF NOT FOUND THEN RAISE EXCEPTION 'That person is not in this review.' USING ERRCODE = 'check_violation'; END IF;
  IF NOT p_keep THEN
    DELETE FROM public.rbac_user_roles WHERE user_id = p_user;
    IF public.fn_access_mode() = 'roles' THEN PERFORM public.fn_sync_legacy_role(p_user); END IF;
    IF p_disable THEN
      UPDATE public.user_roles
         SET role_status = 'disabled', disabled_at = now(), disabled_by = auth.uid(), disabled_reason = 'Removed in an access review'
       WHERE user_id = p_user AND role_status = 'approved';
      PERFORM public.fn_set_auth_block(p_user, true);
    END IF;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.decide_access_review_item(uuid, uuid, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_access_review_item(uuid, uuid, boolean, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.complete_access_review(p_review uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_access_actor_ok('approve') THEN
    RAISE EXCEPTION 'Only the Owner can complete an access review.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM public.access_review_items WHERE review_id = p_review AND decision IS NULL) THEN
    RAISE EXCEPTION 'Decide every person first.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.access_reviews SET completed_by = auth.uid(), completed_at = now() WHERE id = p_review AND completed_at IS NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_access_review(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_access_review(uuid) TO authenticated;

/** The app calls this once per session for the emergency account: the use is logged and every Owner (or admin) is told. */
CREATE OR REPLACE FUNCTION public.log_emergency_use()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR v_uid IS DISTINCT FROM (SELECT emergency_user_id FROM public.access_settings WHERE id = 1) THEN
    RETURN false;
  END IF;
  INSERT INTO public.audit_log (table_name, action, actor, new_data)
  VALUES ('emergency_access', 'INSERT', v_uid, jsonb_build_object('event', 'The emergency account was used', 'at', now()));
  INSERT INTO public.notifications (user_id, title, message, type)
  SELECT DISTINCT t.user_id, 'Emergency account used',
         'The emergency account signed in on ' || to_char(now() AT TIME ZONE 'Africa/Lagos', 'DD Mon YYYY at HH24:MI')
           || '. Review what it did in Admin, Audit log.', 'security'
    FROM (SELECT ur.user_id FROM public.rbac_user_roles ur WHERE ur.role_key = 'owner'
          UNION SELECT x.user_id FROM public.user_roles x WHERE x.role::text = 'admin' AND x.role_status = 'approved') t
   WHERE t.user_id <> v_uid;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.log_emergency_use() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_emergency_use() TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 13. Row security and audit on the new tables
-- ─────────────────────────────────────────────────────────────────────────────
-- The role catalogue is not secret: every active login may read it. Who holds
-- what, requests, invitations, reviews and the shadow log are for the people
-- who manage access, and each person's own rows. Nothing is written directly:
-- every change goes through the functions above.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['rbac_roles', 'rbac_permissions', 'rbac_role_permissions', 'rbac_role_conflicts',
                           'approval_limits', 'rbac_legacy_map', 'rbac_table_rules'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated
                      USING ((SELECT public.fn_is_approved_user((SELECT auth.uid()))))', t || '_read', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
  END LOOP;

  FOREACH t IN ARRAY ARRAY['rbac_user_roles', 'rbac_conflict_exceptions', 'access_requests', 'user_invitations',
                           'access_reviews', 'access_review_items', 'access_shadow_log', 'approval_delegations'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.fn_manages_access()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin((SELECT auth.uid()))
      OR public.fn_can((SELECT auth.uid()), 'user', 'view')
      OR public.fn_can((SELECT auth.uid()), 'user', 'approve');
$$;
REVOKE ALL ON FUNCTION public.fn_manages_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_manages_access() TO authenticated;

CREATE POLICY rbac_user_roles_read ON public.rbac_user_roles FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT public.fn_manages_access()));
CREATE POLICY rbac_conflict_exceptions_read ON public.rbac_conflict_exceptions FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT public.fn_manages_access()));
CREATE POLICY access_requests_read ON public.access_requests FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR requested_by = (SELECT auth.uid()) OR (SELECT public.fn_manages_access()));
CREATE POLICY user_invitations_read ON public.user_invitations FOR SELECT TO authenticated
  USING ((SELECT public.fn_manages_access()));
CREATE POLICY access_reviews_read ON public.access_reviews FOR SELECT TO authenticated
  USING ((SELECT public.fn_manages_access()));
CREATE POLICY access_review_items_read ON public.access_review_items FOR SELECT TO authenticated
  USING ((SELECT public.fn_manages_access()));
CREATE POLICY access_shadow_log_read ON public.access_shadow_log FOR SELECT TO authenticated
  USING ((SELECT public.fn_manages_access()));
CREATE POLICY approval_delegations_read ON public.approval_delegations FOR SELECT TO authenticated
  USING ((SELECT public.fn_is_approved_user((SELECT auth.uid()))));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['rbac_user_roles', 'rbac_role_permissions', 'rbac_conflict_exceptions', 'approval_limits',
                           'approval_delegations', 'access_requests', 'user_invitations', 'access_settings',
                           'access_reviews', 'access_review_items'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%s ON public.%I', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_audit_%s AFTER INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.fn_audit_row()', t, t);
  END LOOP;
END $$;

-- The audit feed's "Roles & access" filter and who may read it, widened to the new tables and roles.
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
  SELECT s.id, s.occurred_at, s.table_name, s.record_id, s.action,
         s.actor, COALESCE(sa.full_name, pa.full_name), s.subj, COALESCE(ss.full_name, ps.full_name),
         s.old_d, s.new_d
    FROM shaped s
    LEFT JOIN public.profiles pa ON pa.user_id = s.actor
    LEFT JOIN public.profiles ps ON ps.user_id = s.subj
    LEFT JOIN LATERAL (SELECT sp.full_name FROM public.staff_profiles sp WHERE sp.linked_user_id = s.actor LIMIT 1) sa ON true
    LEFT JOIN LATERAL (SELECT sp.full_name FROM public.staff_profiles sp WHERE sp.linked_user_id = s.subj LIMIT 1) ss ON true
   ORDER BY s.id DESC;
END;
$$;

-- Create the roles-mode policies now. They do nothing until the mode is 'roles'.
SELECT public.fn_apply_rbac_policies();

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ── Verify ───────────────────────────────────────────────────────────────────
-- Twelve roles and one add-on, with the number of permissions each holds.
--
--   SELECT r.name, r.is_addon, count(rp.*) FROM public.rbac_roles r
--     LEFT JOIN public.rbac_role_permissions rp ON rp.role_key = r.key GROUP BY 1, 2, r.sort_order ORDER BY r.sort_order;
--
-- The mode. Expect 'legacy' straight after applying.
--
--   SELECT mode, public_signup FROM public.access_settings;
--
-- What one person could do under the new roles (works in any mode).
--
--   SELECT rp.permission_key, rp.scope FROM public.rbac_user_roles ur
--     JOIN public.rbac_role_permissions rp ON rp.role_key = ur.role_key
--    WHERE ur.user_id = '<user id>' ORDER BY 1;
--
-- During the side-by-side run: what the new roles would have decided differently.
--
--   SELECT day, p.full_name, check_key, legacy, roles, hits, detail
--     FROM public.access_shadow_log s LEFT JOIN public.profiles p ON p.user_id = s.user_id
--    ORDER BY last_at DESC LIMIT 200;
--
-- Emergency: roles mode has shut people out. This puts the old model back and
-- restores each person's old role.
--
--   SELECT public.set_access_mode('legacy');
