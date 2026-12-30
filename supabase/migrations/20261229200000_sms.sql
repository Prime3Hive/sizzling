-- ═════════════════════════════════════════════════════════════════════════════
-- SMS TO CUSTOMERS (2026-12-29)
--
-- Text messages to customers through an SMS provider (Termii for now). The
-- provider is called only by the `sms` Edge Function, which holds the API key;
-- nothing in the database or the browser ever sees it.
--
--   • Who gets a message is worked out here, from any mix of:
--       customers   the customer records that have a phone number
--       invoiced    anyone on an issued invoice (all, owing, or overdue)
--       lists       saved lists of imported numbers
--       numbers     numbers typed or pasted for one message
--     A number appears once, however many sources hold it. Numbers on the
--     "do not text" list are always left out.
--   • sms_create_campaign() writes one row per person with their own text
--     ({name}, {invoice_number}, {balance}, {due_date}, {event_name},
--     {event_date} filled in). The Edge Function sends the queued rows.
--   • Reminders: rules such as "3 days before the due date". Once a day the
--     Edge Function's timer calls sms_queue_reminders(), which queues one
--     message per invoice per rule, never twice. Off until switched on.
--   • WhatsApp, by hand: the same audience and the same filled-in text, but
--     nothing is sent for you. The screen gives an "Open WhatsApp" button for
--     each person, with their message typed in; whoever presses Send in
--     WhatsApp marks it done (sms_mark_whatsapp). The Edge Function never
--     touches these.
--   • Permission area 'sms': view (see), create (send, lists, templates),
--     update (settings and reminder rules). Admins have all three.
--
-- Nothing is sent by running this. Reminders start switched off.
--
-- Safe to run more than once.
-- Rollback: supabase/rollbacks/20261229200000_sms.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Who may see, send and set up
-- ─────────────────────────────────────────────────────────────────────────────
/** _action: 'view', 'send' or 'configure'. */
CREATE OR REPLACE FUNCTION public.fn_sms_can(_user uuid, _action text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user IS NOT NULL AND COALESCE(public.fn_has_module_permission(_user, 'sms',
    CASE _action WHEN 'send' THEN 'create' WHEN 'configure' THEN 'update' ELSE 'view' END), false);
$$;
REVOKE ALL ON FUNCTION public.fn_sms_can(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_sms_can(uuid, text) TO authenticated;

-- The new role model, when it is installed.
DO $$
BEGIN
  IF to_regclass('public.rbac_roles') IS NULL THEN RETURN; END IF;
  INSERT INTO public.rbac_permissions (key, resource, action) VALUES
    ('sms.view', 'sms', 'view'), ('sms.create', 'sms', 'create'), ('sms.configure', 'sms', 'configure')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.rbac_role_permissions (role_key, permission_key, scope)
  SELECT v.r, v.p, 'all'
    FROM (VALUES ('owner', 'sms.view'), ('owner', 'sms.create'), ('owner', 'sms.configure'),
                 ('sysadmin', 'sms.view'), ('sysadmin', 'sms.configure'),
                 ('finance_manager', 'sms.view'), ('finance_manager', 'sms.create'),
                 ('accounts_officer', 'sms.view'), ('accounts_officer', 'sms.create'),
                 ('sales_officer', 'sms.view'), ('sales_officer', 'sms.create'),
                 ('auditor', 'sms.view')) v(r, p)
   WHERE EXISTS (SELECT 1 FROM public.rbac_roles x WHERE x.key = v.r)
  ON CONFLICT DO NOTHING;
  INSERT INTO public.rbac_legacy_map (module, action, permission_key, needs_all) VALUES
    ('sms', 'view', 'sms.view', true), ('sms', 'create', 'sms.create', true), ('sms', 'update', 'sms.configure', true)
  ON CONFLICT DO NOTHING;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Phone numbers, message length, and filling in a message
-- ─────────────────────────────────────────────────────────────────────────────
/**
 * A phone number as the provider wants it: digits only, country code first, no
 * plus sign. Nigerian numbers may be written 0803…, 803…, 234803… or
 * +234 803…; a number from another country needs its + or 00. Where a field
 * holds more than a number ("0803 123 4567 (office)", or two numbers), the
 * first one that reads is used. NULL when there is no number a text can go to.
 */
CREATE OR REPLACE FUNCTION public.fn_sms_phone(p text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  raw text;
  intl boolean;
  d text;
BEGIN
  FOR raw IN SELECT m[1] FROM regexp_matches(COALESCE(p, ''), '((?:\+|00)?\d[\d\s().-]{7,}\d)', 'g') m LOOP
    intl := raw ~ '^(\+|00)';
    d := regexp_replace(raw, '\D', '', 'g');
    IF raw ~ '^00' THEN d := substr(d, 3); END IF;
    IF d ~ '^2340[789][01]\d{8}$' THEN d := '234' || substr(d, 5); END IF;   -- +234 (0)803…
    IF d ~ '^234[789][01]\d{8}$' THEN RETURN d; END IF;
    IF NOT intl AND d ~ '^0[789][01]\d{8}$' THEN RETURN '234' || substr(d, 2); END IF;
    IF NOT intl AND d ~ '^[789][01]\d{8}$' THEN RETURN '234' || d; END IF;
    IF intl AND d !~ '^234' AND d ~ '^[1-9]\d{7,14}$' THEN RETURN d; END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

/**
 * How many pages a message is billed as. Plain text: 160 characters, or 153 a
 * page once it runs over. Termii's documentation says "special characters"
 * cut a page to 70 (67 once it runs over), and names ; ^ { } \ [ ~ ] | € ' and
 * // among them, so those count as special here along with anything outside
 * the basic phone alphabet (₦, emoji, curly quotes). What a message really
 * cost comes back on its delivery report.
 */
CREATE OR REPLACE FUNCTION public.fn_sms_segments(p text)
RETURNS integer LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  t text := COALESCE(p, '');
  n integer := char_length(COALESCE(p, ''));
BEGIN
  IF n = 0 THEN RETURN 0; END IF;
  IF t ~ '^[A-Za-z0-9 \r\n@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&()*+,./:<=>?¡ÄÖÑÜ§¿äöñüà-]*$' AND position('//' IN t) = 0 THEN
    RETURN CASE WHEN n <= 160 THEN 1 ELSE ceil(n / 153.0)::integer END;
  END IF;
  RETURN CASE WHEN n <= 70 THEN 1 ELSE ceil(n / 67.0)::integer END;
END;
$$;

/** The message for one person. A field with nothing to put in it is left out. */
CREATE OR REPLACE FUNCTION public.fn_sms_render(
  p_body text, p_name text, p_invoice_number text, p_balance numeric, p_due_date date, p_event_name text, p_event_date date)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  t text := COALESCE(p_body, '');
  -- A backslash in a value would otherwise be read as part of the pattern.
  put CONSTANT text[] := ARRAY[
    'name',           COALESCE(NULLIF(btrim(p_name), ''), 'Customer'),
    'invoice_number', COALESCE(p_invoice_number, ''),
    -- "NGN", not the Naira sign: the sign more than halves what fits on a page.
    'balance',        COALESCE('NGN ' || to_char(p_balance, 'FM999,999,999,990.00'), ''),
    'due_date',       COALESCE(to_char(p_due_date, 'FMDD Mon YYYY'), ''),
    'event_name',     COALESCE(p_event_name, ''),
    'event_date',     COALESCE(to_char(p_event_date, 'FMDD Mon YYYY'), '')];
  i integer;
BEGIN
  FOR i IN 1 .. array_length(put, 1) BY 2 LOOP
    t := regexp_replace(t, '\{\s*' || put[i] || '\s*\}', replace(put[i + 1], '\', '\\'), 'gi');
  END LOOP;
  RETURN btrim(regexp_replace(t, '[ \t]{2,}', ' ', 'g'));
END;
$$;

REVOKE ALL ON FUNCTION public.fn_sms_phone(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_sms_segments(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_sms_render(text, text, text, numeric, date, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_sms_phone(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_sms_segments(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_sms_render(text, text, text, numeric, date, text, date) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Tables
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.sms_settings (
  id                integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- The name a message arrives from. NULL: the Edge Function's TERMII_SENDER_ID.
  sender_id         text CHECK (sender_id IS NULL OR sender_id ~ '^[A-Za-z0-9 ._-]{3,11}$'),
  -- generic: promotional route. dnd: transactional route, reaches numbers on
  -- Do-Not-Disturb, and has to be switched on by the provider first.
  channel           text NOT NULL DEFAULT 'generic' CHECK (channel IN ('generic', 'dnd')),
  reminders_enabled boolean NOT NULL DEFAULT false,
  -- Hour of the day (Lagos time) from which the day's reminders go out.
  reminder_hour     integer NOT NULL DEFAULT 9 CHECK (reminder_hour BETWEEN 8 AND 19),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid
);
INSERT INTO public.sms_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.sms_lists (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (btrim(name) <> ''),
  description text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sms_lists_name_key ON public.sms_lists (lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.sms_contacts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id    uuid NOT NULL REFERENCES public.sms_lists(id) ON DELETE CASCADE,
  name       text,
  phone      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (list_id, phone)
);

-- Numbers that must never be texted, whichever source they come from.
CREATE TABLE IF NOT EXISTS public.sms_opt_outs (
  phone      text PRIMARY KEY,
  note       text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sms_templates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  body       text NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 918),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sms_reminder_rules (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  -- before_due   days before an unpaid invoice is due (0: on the day)
  -- after_due    days after an unpaid invoice was due
  -- before_event days before the event on an invoice (0: on the day)
  trigger    text NOT NULL CHECK (trigger IN ('before_due', 'after_due', 'before_event')),
  days       integer NOT NULL DEFAULT 0 CHECK (days BETWEEN 0 AND 365),
  body       text NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 918),
  is_active  boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (trigger <> 'after_due' OR days >= 1)
);

CREATE TABLE IF NOT EXISTS public.sms_campaigns (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title        text NOT NULL,
  body         text NOT NULL,
  kind         text NOT NULL DEFAULT 'campaign' CHECK (kind IN ('campaign', 'reminder')),
  -- sms: sent through the provider. whatsapp: opened in WhatsApp and sent by hand.
  channel      text NOT NULL DEFAULT 'sms' CHECK (channel IN ('sms', 'whatsapp')),
  -- What was chosen, so the same message can be set up again.
  audience     jsonb NOT NULL DEFAULT '{}'::jsonb,
  rule_id      uuid REFERENCES public.sms_reminder_rules(id) ON DELETE SET NULL,
  -- scheduled → waiting for its time     sending → being sent
  -- sent      → every message answered   cancelled → stopped; what was queued is not sent
  status       text NOT NULL DEFAULT 'sending' CHECK (status IN ('scheduled', 'sending', 'sent', 'cancelled')),
  scheduled_at timestamptz,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz
);
ALTER TABLE public.sms_campaigns ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'sms' CHECK (channel IN ('sms', 'whatsapp'));
CREATE INDEX IF NOT EXISTS sms_campaigns_created_idx ON public.sms_campaigns (created_at DESC);
CREATE INDEX IF NOT EXISTS sms_campaigns_open_idx ON public.sms_campaigns (status) WHERE status IN ('scheduled', 'sending');

CREATE TABLE IF NOT EXISTS public.sms_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id  uuid NOT NULL REFERENCES public.sms_campaigns(id) ON DELETE CASCADE,
  phone        text NOT NULL,
  name         text,
  body         text NOT NULL,
  segments     integer NOT NULL DEFAULT 1,
  -- queued → sending → sent → delivered, or failed. skipped: cancelled before it went.
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'failed', 'skipped')),
  error        text,
  provider_id  text,
  cost         numeric(12, 2),
  attempts     integer NOT NULL DEFAULT 0,
  customer_id  uuid,
  invoice_id   uuid,
  rule_id      uuid REFERENCES public.sms_reminder_rules(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  claimed_at   timestamptz,
  sent_at      timestamptz,
  delivered_at timestamptz
);
CREATE INDEX IF NOT EXISTS sms_messages_campaign_idx ON public.sms_messages (campaign_id, status);
CREATE INDEX IF NOT EXISTS sms_messages_provider_idx ON public.sms_messages (provider_id) WHERE provider_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sms_messages_open_idx ON public.sms_messages (created_at) WHERE status IN ('queued', 'sending');
-- A rule reminds about an invoice once.
CREATE UNIQUE INDEX IF NOT EXISTS sms_messages_rule_invoice_key ON public.sms_messages (rule_id, invoice_id)
  WHERE rule_id IS NOT NULL AND invoice_id IS NOT NULL;

-- A number is stored the one way, so the same person is not texted twice.
CREATE OR REPLACE FUNCTION public.fn_sms_clean_phone()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v text := public.fn_sms_phone(NEW.phone);
BEGIN
  IF v IS NULL THEN
    RAISE EXCEPTION '"%" is not a phone number a text can be sent to.', COALESCE(NEW.phone, '') USING ERRCODE = 'check_violation';
  END IF;
  NEW.phone := v;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_sms_contacts_phone ON public.sms_contacts;
CREATE TRIGGER trg_sms_contacts_phone BEFORE INSERT OR UPDATE OF phone ON public.sms_contacts
  FOR EACH ROW EXECUTE FUNCTION public.fn_sms_clean_phone();
DROP TRIGGER IF EXISTS trg_sms_opt_outs_phone ON public.sms_opt_outs;
CREATE TRIGGER trg_sms_opt_outs_phone BEFORE INSERT OR UPDATE OF phone ON public.sms_opt_outs
  FOR EACH ROW EXECUTE FUNCTION public.fn_sms_clean_phone();

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Row-level security
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE t text; w text;  -- table, and what writing to it needs
BEGIN
  -- table, and what writing to it needs ('' = written only by the functions below)
  FOR t, w IN SELECT * FROM (VALUES
      ('sms_settings', 'configure'), ('sms_lists', 'send'), ('sms_contacts', 'send'), ('sms_opt_outs', 'send'),
      ('sms_templates', 'send'), ('sms_reminder_rules', 'configure'), ('sms_campaigns', ''), ('sms_messages', '')) v(tbl, needs)
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT public.fn_sms_can((SELECT auth.uid()), ''view'')))', t || '_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_write', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    IF w <> '' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING ((SELECT public.fn_sms_can((SELECT auth.uid()), %L))) WITH CHECK ((SELECT public.fn_sms_can((SELECT auth.uid()), %L)))',
        t || '_write', t, w, w);
      EXECUTE format('GRANT INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    END IF;
  END LOOP;
  -- The one settings row is changed, never added to or removed.
  REVOKE INSERT, DELETE ON public.sms_settings FROM authenticated;
END $$;

-- Each message with its counts. Reads through the caller's own access.
DROP VIEW IF EXISTS public.sms_campaign_stats;
CREATE VIEW public.sms_campaign_stats WITH (security_invoker = true) AS
SELECT c.*,
       COALESCE(m.total, 0)     AS total,
       COALESCE(m.queued, 0)    AS queued,
       COALESCE(m.sent, 0)      AS sent,
       COALESCE(m.delivered, 0) AS delivered,
       COALESCE(m.failed, 0)    AS failed,
       COALESCE(m.skipped, 0)   AS skipped,
       COALESCE(m.pages, 0)     AS pages,
       COALESCE(m.cost, 0)      AS cost
  FROM public.sms_campaigns c
  LEFT JOIN LATERAL (
    SELECT count(*)::integer                                               AS total,
           count(*) FILTER (WHERE status IN ('queued', 'sending'))::integer AS queued,
           count(*) FILTER (WHERE status IN ('sent', 'delivered'))::integer AS sent,
           count(*) FILTER (WHERE status = 'delivered')::integer            AS delivered,
           count(*) FILTER (WHERE status = 'failed')::integer               AS failed,
           count(*) FILTER (WHERE status = 'skipped')::integer              AS skipped,
           COALESCE(sum(segments) FILTER (WHERE status IN ('sent', 'delivered')), 0)::integer AS pages,
           COALESCE(sum(cost), 0)                                           AS cost
      FROM public.sms_messages x WHERE x.campaign_id = c.id) m ON true;
REVOKE ALL ON public.sms_campaign_stats FROM PUBLIC, anon;
GRANT SELECT ON public.sms_campaign_stats TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Who a message goes to
-- ─────────────────────────────────────────────────────────────────────────────
-- p_audience: { "sources": [ … ] }, each one of
--   { "kind": "customers", "ids": [uuid, …] }            ids left out: every customer
--   { "kind": "invoiced", "owing": "any" | "owing" | "overdue", "from": date, "to": date }
--   { "kind": "lists", "ids": [uuid, …] }
--   { "kind": "numbers", "entries": [ { "name": …, "phone": … }, … ] }
--
-- One row per person per source, numbers as they were typed. An invoiced
-- customer with several invoices is one row: what they owe in total, and the
-- invoice due first.
CREATE OR REPLACE FUNCTION public.fn_sms_audience_raw(p_audience jsonb)
RETURNS TABLE (ord integer, name text, raw_phone text, customer_id uuid, invoice_id uuid, invoice_number text,
               balance numeric, due_date date, event_name text, event_date date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s jsonb;
  i integer := 0;
  v_today date := (now() AT TIME ZONE 'Africa/Lagos')::date;
  v_owing text;
BEGIN
  FOR s IN SELECT e.value FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(p_audience -> 'sources') = 'array' THEN p_audience -> 'sources' ELSE '[]'::jsonb END) e
  LOOP
    i := i + 1;
    IF s ->> 'kind' = 'customers' THEN
      RETURN QUERY
      SELECT i, c.name, c.phone, c.id, NULL::uuid, NULL::text, NULL::numeric, NULL::date, NULL::text, NULL::date
        FROM public.customers c
       WHERE c.merged_into IS NULL AND COALESCE(c.is_active, true)
         AND (jsonb_typeof(s -> 'ids') IS DISTINCT FROM 'array'
              OR c.id IN (SELECT x.value::uuid FROM jsonb_array_elements_text(s -> 'ids') x));

    ELSIF s ->> 'kind' = 'invoiced' THEN
      v_owing := COALESCE(s ->> 'owing', 'any');
      RETURN QUERY
      WITH inv AS (
        SELECT COALESCE(NULLIF(btrim(v.customer_phone), ''), c.phone)              AS phone,
               COALESCE(c.name, NULLIF(btrim(v.customer_name), ''), 'Customer')    AS who,
               v.customer_id, v.id, COALESCE(v.invoice_number, v.quotation_number) AS ref,
               GREATEST(COALESCE(v.total_amount, 0) - COALESCE(v.amount_paid, 0) - COALESCE(v.amount_credited, 0), 0) AS bal,
               v.due_date, v.event_name, v.event_date, v.issue_date
          FROM public.invoices v
          LEFT JOIN public.customers c ON c.id = v.customer_id
         WHERE v.status = 'invoice' AND NOT COALESCE(v.archived, false)
           AND (NULLIF(s ->> 'from', '') IS NULL OR v.issue_date >= (s ->> 'from')::date)
           AND (NULLIF(s ->> 'to', '')   IS NULL OR v.issue_date <= (s ->> 'to')::date)
      ), kept AS (
        SELECT x.*, COALESCE(public.fn_sms_phone(x.phone), 'name:' || lower(x.who)) AS k
          FROM inv x
         WHERE v_owing = 'any'
            OR (v_owing = 'owing' AND x.bal > 0)
            OR (v_owing = 'overdue' AND x.bal > 0 AND x.due_date < v_today)
      )
      SELECT i,
             (array_agg(g.who ORDER BY g.issue_date DESC NULLS LAST))[1],
             (array_agg(g.phone ORDER BY (public.fn_sms_phone(g.phone) IS NULL), g.issue_date DESC NULLS LAST))[1],
             (array_agg(g.customer_id ORDER BY g.issue_date DESC NULLS LAST) FILTER (WHERE g.customer_id IS NOT NULL))[1],
             -- The invoice the message is about: one still owing and due first, else the latest.
             (array_agg(g.id  ORDER BY (g.bal <= 0), g.due_date NULLS LAST, g.issue_date DESC NULLS LAST))[1],
             (array_agg(g.ref ORDER BY (g.bal <= 0), g.due_date NULLS LAST, g.issue_date DESC NULLS LAST))[1],
             sum(g.bal),
             min(g.due_date) FILTER (WHERE g.bal > 0),
             (array_agg(g.event_name ORDER BY g.event_date DESC NULLS LAST) FILTER (WHERE g.event_name IS NOT NULL))[1],
             max(g.event_date)
        FROM kept g
       GROUP BY g.k;

    ELSIF s ->> 'kind' = 'lists' THEN
      RETURN QUERY
      SELECT i, c.name, c.phone, NULL::uuid, NULL::uuid, NULL::text, NULL::numeric, NULL::date, NULL::text, NULL::date
        FROM public.sms_contacts c
       WHERE jsonb_typeof(s -> 'ids') = 'array'
         AND c.list_id IN (SELECT x.value::uuid FROM jsonb_array_elements_text(s -> 'ids') x);

    ELSIF s ->> 'kind' = 'numbers' THEN
      RETURN QUERY
      SELECT i, NULLIF(btrim(e.value ->> 'name'), ''), e.value ->> 'phone',
             NULL::uuid, NULL::uuid, NULL::text, NULL::numeric, NULL::date, NULL::text, NULL::date
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s -> 'entries') = 'array' THEN s -> 'entries' ELSE '[]'::jsonb END) e;
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_sms_audience_raw(jsonb) FROM PUBLIC, anon, authenticated;

/** The people who would get it: one row per number, nobody on the "do not text" list. */
CREATE OR REPLACE FUNCTION public.fn_sms_audience(p_audience jsonb)
RETURNS TABLE (name text, phone text, customer_id uuid, invoice_id uuid, invoice_number text,
               balance numeric, due_date date, event_name text, event_date date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT DISTINCT ON (x.ph) x.name, x.ph, x.customer_id, x.invoice_id, x.invoice_number, x.balance, x.due_date, x.event_name, x.event_date
    FROM (SELECT r.*, public.fn_sms_phone(r.raw_phone) AS ph FROM public.fn_sms_audience_raw(p_audience) r) x
   WHERE x.ph IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.sms_opt_outs o WHERE o.phone = x.ph)
   -- A source with an invoice behind it wins, so {balance} has something to say.
   ORDER BY x.ph, (x.invoice_id IS NULL), x.ord, x.name;
$$;
REVOKE ALL ON FUNCTION public.fn_sms_audience(jsonb) FROM PUBLIC, anon, authenticated;

/**
 * For the screen, before anything is sent: how many people, how many pages,
 * who is left out and why, and the first few as they will read.
 */
CREATE OR REPLACE FUNCTION public.sms_audience_summary(p_audience jsonb, p_body text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public.fn_sms_can(auth.uid(), 'view') THEN
    RAISE EXCEPTION 'You don''t have access to SMS.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  WITH raw AS (
    SELECT r.*, public.fn_sms_phone(r.raw_phone) AS ph FROM public.fn_sms_audience_raw(p_audience) r
  ), aud AS (
    SELECT a.*, public.fn_sms_render(COALESCE(p_body, ''), a.name, a.invoice_number, a.balance, a.due_date, a.event_name, a.event_date) AS msg
      FROM public.fn_sms_audience(p_audience) a
  )
  SELECT jsonb_build_object(
    'recipients', (SELECT count(*) FROM aud),
    'pages',      (SELECT COALESCE(sum(public.fn_sms_segments(msg)), 0) FROM aud),
    'longest',    (SELECT COALESCE(max(public.fn_sms_segments(msg)), 0) FROM aud),
    'no_phone',   (SELECT count(*) FROM raw WHERE NULLIF(btrim(COALESCE(raw_phone, '')), '') IS NULL),
    'invalid',    (SELECT count(*) FROM raw WHERE NULLIF(btrim(COALESCE(raw_phone, '')), '') IS NOT NULL AND ph IS NULL),
    'opted_out',  (SELECT count(DISTINCT ph) FROM raw WHERE ph IN (SELECT phone FROM public.sms_opt_outs)),
    'no_invoice', (SELECT count(*) FROM aud WHERE invoice_id IS NULL),
    'sample',     COALESCE((SELECT jsonb_agg(jsonb_build_object('name', s.name, 'phone', s.phone, 'text', s.msg))
                              FROM (SELECT * FROM aud ORDER BY (invoice_id IS NULL), name LIMIT 5) s), '[]'::jsonb))
    INTO v;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.sms_audience_summary(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sms_audience_summary(jsonb, text) TO authenticated;

/** What the signed-in person may do with SMS. */
CREATE OR REPLACE FUNCTION public.sms_my_access()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'view',      public.fn_sms_can(auth.uid(), 'view'),
    'send',      public.fn_sms_can(auth.uid(), 'send'),
    'configure', public.fn_sms_can(auth.uid(), 'configure'));
$$;
REVOKE ALL ON FUNCTION public.sms_my_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sms_my_access() TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Create, cancel and retry a message
-- ─────────────────────────────────────────────────────────────────────────────
/**
 * Queue a message to an audience. With p_scheduled_at in the future it waits
 * for that time; otherwise it is ready to send at once. Returns the campaign.
 */
DROP FUNCTION IF EXISTS public.sms_create_campaign(text, text, jsonb, timestamptz);
CREATE OR REPLACE FUNCTION public.sms_create_campaign(
  p_title text, p_body text, p_audience jsonb, p_scheduled_at timestamptz DEFAULT NULL, p_channel text DEFAULT 'sms')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid();
  v_id uuid;
  v_n integer;
  v_body text := btrim(COALESCE(p_body, ''));
  v_later boolean := p_scheduled_at IS NOT NULL AND p_scheduled_at > now() + interval '1 minute';
  v_channel text := COALESCE(NULLIF(btrim(p_channel), ''), 'sms');
BEGIN
  IF NOT public.fn_sms_can(uid, 'send') THEN
    RAISE EXCEPTION 'You don''t have access to send SMS.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_channel NOT IN ('sms', 'whatsapp') THEN
    RAISE EXCEPTION 'Choose SMS or WhatsApp.' USING ERRCODE = 'check_violation';
  END IF;
  IF v_channel = 'whatsapp' AND v_later THEN
    RAISE EXCEPTION 'A WhatsApp message is sent by hand, so it cannot be scheduled.' USING ERRCODE = 'check_violation';
  END IF;
  IF v_body = '' THEN
    RAISE EXCEPTION 'Write the message first.' USING ERRCODE = 'check_violation';
  END IF;
  IF v_channel = 'sms' AND char_length(v_body) > 918 THEN
    RAISE EXCEPTION 'The message is too long (918 characters at most).' USING ERRCODE = 'check_violation';
  END IF;
  IF char_length(v_body) > 4000 THEN
    RAISE EXCEPTION 'The message is too long (4,000 characters at most).' USING ERRCODE = 'check_violation';
  END IF;
  IF p_scheduled_at > now() + interval '1 year' THEN
    RAISE EXCEPTION 'Choose a time within the next year.' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.sms_campaigns (title, body, channel, audience, status, scheduled_at, created_by, started_at)
  VALUES (COALESCE(NULLIF(btrim(p_title), ''), left(v_body, 60)), v_body, v_channel, COALESCE(p_audience, '{}'::jsonb),
          CASE WHEN v_later THEN 'scheduled' ELSE 'sending' END,
          CASE WHEN v_later THEN p_scheduled_at END, uid,
          CASE WHEN v_later THEN NULL ELSE now() END)
  RETURNING id INTO v_id;

  INSERT INTO public.sms_messages (campaign_id, phone, name, body, segments, customer_id, invoice_id)
  SELECT v_id, a.phone, a.name, t.msg, public.fn_sms_segments(t.msg), a.customer_id, a.invoice_id
    FROM public.fn_sms_audience(p_audience) a
   CROSS JOIN LATERAL (SELECT public.fn_sms_render(v_body, a.name, a.invoice_number, a.balance, a.due_date, a.event_name, a.event_date) AS msg) t
   WHERE t.msg <> '';
  GET DIAGNOSTICS v_n = ROW_COUNT;

  IF v_n = 0 THEN
    RAISE EXCEPTION 'Nobody to send to: none of the people chosen has a number a text can go to.' USING ERRCODE = 'check_violation';
  END IF;
  IF v_n > 10000 THEN
    RAISE EXCEPTION 'That is % people. Send to 10,000 at most in one message.', v_n USING ERRCODE = 'check_violation';
  END IF;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.sms_create_campaign(text, text, jsonb, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sms_create_campaign(text, text, jsonb, timestamptz, text) TO authenticated;

/** Close a campaign once none of its messages is waiting. */
CREATE OR REPLACE FUNCTION public.fn_sms_close_finished()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.sms_campaigns c
     SET status = 'sent', finished_at = now()
   WHERE c.status = 'sending'
     AND NOT EXISTS (SELECT 1 FROM public.sms_messages m WHERE m.campaign_id = c.id AND m.status IN ('queued', 'sending'));
$$;
REVOKE ALL ON FUNCTION public.fn_sms_close_finished() FROM PUBLIC, anon, authenticated;

/** Stop a message that is scheduled or part-way through. What has gone has gone. */
CREATE OR REPLACE FUNCTION public.sms_cancel_campaign(p_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n integer;
BEGIN
  IF NOT public.fn_sms_can(auth.uid(), 'send') THEN
    RAISE EXCEPTION 'You don''t have access to send SMS.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.sms_campaigns SET status = 'cancelled', finished_at = now()
   WHERE id = p_id AND status IN ('scheduled', 'sending');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That message has already finished.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.sms_messages SET status = 'skipped', error = 'Cancelled before it was sent'
   WHERE campaign_id = p_id AND status = 'queued';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.sms_cancel_campaign(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sms_cancel_campaign(uuid) TO authenticated;

/** Queue the failed messages of a campaign again. Returns how many. */
CREATE OR REPLACE FUNCTION public.sms_retry_failed(p_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n integer;
BEGIN
  IF NOT public.fn_sms_can(auth.uid(), 'send') THEN
    RAISE EXCEPTION 'You don''t have access to send SMS.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM public.sms_campaigns WHERE id = p_id AND (status IN ('cancelled', 'scheduled') OR channel <> 'sms')) THEN
    RAISE EXCEPTION 'Only a message that has been sent can be tried again.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.sms_messages m SET status = 'queued', error = NULL, provider_id = NULL
   WHERE m.campaign_id = p_id AND m.status = 'failed'
     AND NOT EXISTS (SELECT 1 FROM public.sms_opt_outs o WHERE o.phone = m.phone);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN
    UPDATE public.sms_campaigns SET status = 'sending', finished_at = NULL WHERE id = p_id;
  END IF;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.sms_retry_failed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sms_retry_failed(uuid) TO authenticated;

/**
 * WhatsApp, by hand: record that this person's message was opened in WhatsApp
 * and sent (or, with p_sent false, that it was not after all).
 */
CREATE OR REPLACE FUNCTION public.sms_mark_whatsapp(p_message uuid, p_sent boolean DEFAULT true)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_campaign uuid;
BEGIN
  IF NOT public.fn_sms_can(auth.uid(), 'send') THEN
    RAISE EXCEPTION 'You don''t have access to send messages.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT c.id INTO v_campaign
    FROM public.sms_messages m JOIN public.sms_campaigns c ON c.id = m.campaign_id
   WHERE m.id = p_message AND c.channel = 'whatsapp' AND c.status IN ('sending', 'sent');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That is not a WhatsApp message that can still be marked.' USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(p_sent, true) THEN
    UPDATE public.sms_messages SET status = 'sent', sent_at = now(), attempts = attempts + 1
     WHERE id = p_message AND status = 'queued';
  ELSE
    UPDATE public.sms_messages SET status = 'queued', sent_at = NULL WHERE id = p_message AND status = 'sent';
    UPDATE public.sms_campaigns SET status = 'sending', finished_at = NULL WHERE id = v_campaign AND status = 'sent';
  END IF;
  PERFORM public.fn_sms_close_finished();
END;
$$;
REVOKE ALL ON FUNCTION public.sms_mark_whatsapp(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sms_mark_whatsapp(uuid, boolean) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. For the Edge Function only (service role)
-- ─────────────────────────────────────────────────────────────────────────────
/**
 * Hand out up to p_limit queued messages and mark them as being sent. Starts
 * any scheduled campaign whose time has come. A message handed out more than
 * 15 minutes ago and never answered is marked failed, not sent again: the
 * provider may have taken it.
 */
CREATE OR REPLACE FUNCTION public.sms_claim(p_campaign uuid DEFAULT NULL, p_limit integer DEFAULT 40)
RETURNS TABLE (id uuid, phone text, body text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.sms_campaigns SET status = 'sending', started_at = now()
   WHERE status = 'scheduled' AND scheduled_at <= now();

  UPDATE public.sms_messages m
     SET status = 'failed', error = 'No answer from the SMS provider. Check with them before sending again.'
   WHERE m.status = 'sending' AND m.claimed_at < now() - interval '15 minutes';

  RETURN QUERY
  WITH picked AS (
    SELECT m.id
      FROM public.sms_messages m
      JOIN public.sms_campaigns c ON c.id = m.campaign_id
     WHERE m.status = 'queued' AND c.status = 'sending' AND c.channel = 'sms'
       AND (p_campaign IS NULL OR m.campaign_id = p_campaign)
     ORDER BY m.created_at, m.id
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 40), 200))
     FOR UPDATE OF m SKIP LOCKED
  )
  UPDATE public.sms_messages m
     SET status = 'sending', claimed_at = now(), attempts = m.attempts + 1
    FROM picked
   WHERE m.id = picked.id
  RETURNING m.id, m.phone, m.body;

  PERFORM public.fn_sms_close_finished();
END;
$$;

/** p_results: [ { "id": uuid, "ok": boolean, "provider_id": text, "error": text }, … ] */
CREATE OR REPLACE FUNCTION public.sms_finish(p_results jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.sms_messages m
     SET status      = CASE WHEN r.ok THEN 'sent' ELSE 'failed' END,
         provider_id = CASE WHEN r.ok THEN r.provider_id END,
         error       = CASE WHEN r.ok THEN NULL ELSE left(COALESCE(r.error, 'The provider refused the message.'), 300) END,
         sent_at     = CASE WHEN r.ok THEN now() END
    FROM jsonb_to_recordset(COALESCE(p_results, '[]'::jsonb)) AS r(id uuid, ok boolean, provider_id text, error text)
   WHERE m.id = r.id AND m.status = 'sending';
  PERFORM public.fn_sms_close_finished();
END;
$$;

/** How many messages are still waiting (for one campaign, or all). */
CREATE OR REPLACE FUNCTION public.sms_remaining(p_campaign uuid DEFAULT NULL)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::integer
    FROM public.sms_messages m JOIN public.sms_campaigns c ON c.id = m.campaign_id
   WHERE m.status = 'queued' AND c.status = 'sending' AND c.channel = 'sms'
     AND (p_campaign IS NULL OR m.campaign_id = p_campaign);
$$;

/** A delivery report from the provider. Returns whether a message matched. */
CREATE OR REPLACE FUNCTION public.sms_delivery(p_provider_id text, p_status text, p_cost numeric DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s text := lower(btrim(COALESCE(p_status, '')));
  v_to text := CASE
    WHEN s LIKE 'delivered%' THEN 'delivered'
    WHEN s LIKE 'dnd%' OR s IN ('message failed', 'failed', 'rejected', 'expired') THEN 'failed'
  END;
BEGIN
  IF COALESCE(p_provider_id, '') = '' THEN RETURN false; END IF;
  UPDATE public.sms_messages
     SET cost = COALESCE(p_cost, cost),
         status = COALESCE(v_to, status),
         delivered_at = CASE WHEN v_to = 'delivered' THEN now() ELSE delivered_at END,
         error = CASE WHEN v_to = 'failed' THEN
                   CASE WHEN s LIKE 'dnd%' OR s = 'rejected' THEN 'This number has Do-Not-Disturb on. It needs the transactional route.'
                        WHEN s = 'expired' THEN 'The phone was off or out of signal for too long.'
                        ELSE 'The network could not deliver it.' END
                 ELSE error END
   WHERE provider_id = p_provider_id AND status IN ('sent', 'delivered', 'failed');
  RETURN FOUND;
END;
$$;

/**
 * Queue today's reminders. Does nothing unless reminders are switched on and
 * it is between the chosen hour and 8pm in Lagos (the promotional route does
 * not deliver to MTN at night). Returns how many messages were queued.
 */
CREATE OR REPLACE FUNCTION public.sms_queue_reminders()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  cfg record;
  r record;
  v_now timestamp := now() AT TIME ZONE 'Africa/Lagos';
  v_today date := (now() AT TIME ZONE 'Africa/Lagos')::date;
  v_campaign uuid;
  v_n integer;
  v_total integer := 0;
BEGIN
  SELECT * INTO cfg FROM public.sms_settings WHERE id = 1;
  IF NOT FOUND OR NOT cfg.reminders_enabled THEN RETURN 0; END IF;
  IF extract(hour FROM v_now) < cfg.reminder_hour OR extract(hour FROM v_now) >= 20 THEN RETURN 0; END IF;

  FOR r IN SELECT * FROM public.sms_reminder_rules WHERE is_active ORDER BY created_at LOOP
    -- One campaign per rule per day, so the day's reminders read as one message.
    SELECT c.id INTO v_campaign FROM public.sms_campaigns c
     WHERE c.rule_id = r.id AND c.kind = 'reminder' AND (c.created_at AT TIME ZONE 'Africa/Lagos')::date = v_today
     LIMIT 1;
    IF NOT FOUND THEN
      INSERT INTO public.sms_campaigns (title, body, kind, rule_id, status, started_at, audience)
      VALUES (r.name || ' · ' || to_char(v_today, 'FMDD Mon'), r.body, 'reminder', r.id, 'sending', now(),
              jsonb_build_object('rule', r.id))
      RETURNING id INTO v_campaign;
    END IF;

    INSERT INTO public.sms_messages (campaign_id, phone, name, body, segments, customer_id, invoice_id, rule_id)
    SELECT v_campaign, q.ph, q.who, q.msg, public.fn_sms_segments(q.msg), q.customer_id, q.id, r.id
      FROM (
        SELECT DISTINCT ON (v.id) v.id, v.customer_id, p.ph, n.who,
               public.fn_sms_render(r.body, n.who, COALESCE(v.invoice_number, v.quotation_number), b.bal,
                                    v.due_date, v.event_name, v.event_date) AS msg
          FROM public.invoices v
          LEFT JOIN public.customers c ON c.id = v.customer_id
         CROSS JOIN LATERAL (SELECT public.fn_sms_phone(COALESCE(NULLIF(btrim(v.customer_phone), ''), c.phone)) AS ph) p
         CROSS JOIN LATERAL (SELECT COALESCE(c.name, NULLIF(btrim(v.customer_name), ''), 'Customer') AS who) n
         CROSS JOIN LATERAL (SELECT GREATEST(COALESCE(v.total_amount, 0) - COALESCE(v.amount_paid, 0) - COALESCE(v.amount_credited, 0), 0) AS bal) b
         WHERE v.status = 'invoice' AND NOT COALESCE(v.archived, false)
           AND p.ph IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM public.sms_opt_outs o WHERE o.phone = p.ph)
           AND CASE r.trigger
                 WHEN 'before_due'   THEN b.bal > 0 AND v.due_date = v_today + r.days
                 WHEN 'after_due'    THEN b.bal > 0 AND v.due_date = v_today - r.days
                 WHEN 'before_event' THEN v.event_date = v_today + r.days
               END
      ) q
     WHERE q.msg <> ''
    ON CONFLICT (rule_id, invoice_id) WHERE rule_id IS NOT NULL AND invoice_id IS NOT NULL DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_total := v_total + v_n;

    -- Nothing due under this rule today: leave no empty campaign behind.
    DELETE FROM public.sms_campaigns c
     WHERE c.id = v_campaign AND NOT EXISTS (SELECT 1 FROM public.sms_messages m WHERE m.campaign_id = c.id);
    -- A campaign already closed today that has just gained a message opens again.
    UPDATE public.sms_campaigns c SET status = 'sending', finished_at = NULL
     WHERE c.id = v_campaign AND c.status = 'sent'
       AND EXISTS (SELECT 1 FROM public.sms_messages m WHERE m.campaign_id = c.id AND m.status = 'queued');
  END LOOP;
  RETURN v_total;
END;
$$;

/** For the Reminders tab: how many invoices each rule would text today. */
CREATE OR REPLACE FUNCTION public.sms_reminders_due_today()
RETURNS TABLE (rule_id uuid, due integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.id, count(v.id)::integer
    FROM public.sms_reminder_rules r
    LEFT JOIN public.invoices v
      ON public.fn_sms_can(auth.uid(), 'view')
     AND v.status = 'invoice' AND NOT COALESCE(v.archived, false)
     AND CASE r.trigger
           WHEN 'before_due'   THEN v.due_date = (now() AT TIME ZONE 'Africa/Lagos')::date + r.days
                                    AND COALESCE(v.total_amount, 0) - COALESCE(v.amount_paid, 0) - COALESCE(v.amount_credited, 0) > 0
           WHEN 'after_due'    THEN v.due_date = (now() AT TIME ZONE 'Africa/Lagos')::date - r.days
                                    AND COALESCE(v.total_amount, 0) - COALESCE(v.amount_paid, 0) - COALESCE(v.amount_credited, 0) > 0
           WHEN 'before_event' THEN v.event_date = (now() AT TIME ZONE 'Africa/Lagos')::date + r.days
         END
   WHERE public.fn_sms_can(auth.uid(), 'view')
   GROUP BY r.id;
$$;
REVOKE ALL ON FUNCTION public.sms_reminders_due_today() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sms_reminders_due_today() TO authenticated;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['sms_claim(uuid, integer)', 'sms_finish(jsonb)', 'sms_remaining(uuid)',
                           'sms_delivery(text, text, numeric)', 'sms_queue_reminders()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Something to start from
-- ─────────────────────────────────────────────────────────────────────────────
INSERT INTO public.sms_templates (name, body)
SELECT v.name, v.body FROM (VALUES
  ('Payment reminder',  'Dear {name}, a reminder that invoice {invoice_number} has {balance} outstanding, due {due_date}. Thank you. Sizzling Spices'),
  ('Thank you',         'Dear {name}, thank you for choosing Sizzling Spices. We look forward to serving you again.'),
  ('Event confirmation','Dear {name}, we are all set for {event_name} on {event_date}. Call us if anything changes. Sizzling Spices'),
  ('Season''s greetings','Dear {name}, warm wishes to you and yours this season, from all of us at Sizzling Spices.')
) v(name, body)
WHERE NOT EXISTS (SELECT 1 FROM public.sms_templates);

-- All switched off: each is turned on from the Reminders tab.
INSERT INTO public.sms_reminder_rules (name, trigger, days, body)
SELECT v.name, v.trigger, v.days, v.body FROM (VALUES
  ('3 days before payment is due', 'before_due', 3, 'Dear {name}, a reminder that {balance} on invoice {invoice_number} is due on {due_date}. Thank you. Sizzling Spices'),
  ('On the due date',              'before_due', 0, 'Dear {name}, {balance} on invoice {invoice_number} is due today. Thank you. Sizzling Spices'),
  ('7 days overdue',               'after_due',  7, 'Dear {name}, {balance} on invoice {invoice_number} was due on {due_date} and is still outstanding. Kindly settle it, or call us. Sizzling Spices'),
  ('The day before an event',      'before_event', 1, 'Dear {name}, we look forward to serving you at {event_name} tomorrow. Sizzling Spices')
) v(name, trigger, days, body)
WHERE NOT EXISTS (SELECT 1 FROM public.sms_reminder_rules);

COMMIT;

-- ─────────────────────────────────────────────────────────────────────────────
-- Verify (run after applying)
-- ─────────────────────────────────────────────────────────────────────────────
-- Numbers are read the one way (each should give 2348031234567):
--   SELECT public.fn_sms_phone(x) FROM unnest(ARRAY['0803 123 4567', '+234 803 123 4567', '8031234567', '234(0)8031234567']) x;
-- Customers and invoices that have a number a text can go to:
--   SELECT count(*) FILTER (WHERE public.fn_sms_phone(phone) IS NOT NULL) AS can_text, count(*) AS customers
--     FROM public.customers WHERE merged_into IS NULL;
-- Nothing is waiting to be sent, and reminders are off:
--   SELECT (SELECT count(*) FROM public.sms_messages WHERE status = 'queued') AS queued, reminders_enabled FROM public.sms_settings;
