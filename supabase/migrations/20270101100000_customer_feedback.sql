-- ═════════════════════════════════════════════════════════════════════════════
-- CUSTOMER FEEDBACK (2027-01-01)
--
-- /feedback is a public page: anyone holding the link can rate their order
-- without signing in. What they send lands here.
--
--   • Anyone (anon) may INSERT. Nobody but an admin may read, change or delete,
--     so a visitor cannot list what other customers wrote.
--   • The payload is cleaned and capped by a trigger, and the shared public-form
--     rate limiter counts it, because the client is not trusted: anyone can
--     skip the page and POST to the API with the publishable key.
--   • Each new response puts a notification in every admin's bell. It opens
--     Admin › Messages › Feedback.
--
-- Limits: 20 per IP / 10 min, 120 overall / 10 min. The per-IP figure is looser
-- than the contact form's 3 because customers on one mobile network, or on the
-- shop's Wi-Fi, share an address.
--
-- Safe to run more than once.
-- Rollback: supabase/rollbacks/20270101100000_customer_feedback.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 1. The table ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.customer_feedback (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  rating      smallint    NOT NULL CHECK (rating BETWEEN 1 AND 5),
  -- What stood out: the labels of the choices tapped on the page.
  aspects     text[]      NOT NULL DEFAULT '{}'
                          CHECK (cardinality(aspects) <= 8
                                 AND char_length(array_to_string(aspects, '')) <= 320),
  recommend   text        CHECK (recommend IS NULL OR recommend IN ('yes', 'not_sure', 'no')),
  comment     text        CHECK (comment IS NULL OR char_length(comment) <= 500),
  -- An email or phone number, only if the customer wants a reply.
  contact     text        CHECK (contact IS NULL OR char_length(contact) <= 120),
  source      text        NOT NULL DEFAULT 'link',
  status      text        NOT NULL DEFAULT 'new'
                          CHECK (status IN ('new', 'read', 'archived')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_customer_feedback_created ON public.customer_feedback (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_feedback_status  ON public.customer_feedback (status);

-- ── 2. Clean what arrives ────────────────────────────────────────────────────
-- SECURITY DEFINER because fn_clean_text / fn_clean_body are not executable by
-- anon. Nothing is read beyond NEW. `status`, `id` and the timestamps are set
-- here, not taken from the visitor: a response claiming to be archived, or
-- dated last year, would otherwise be stored that way.

CREATE OR REPLACE FUNCTION public.fn_clean_customer_feedback()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.aspects := COALESCE(
    (SELECT array_agg(c ORDER BY o)
       FROM (SELECT DISTINCT ON (public.fn_clean_text(a, 40))
                    public.fn_clean_text(a, 40) AS c, o
               FROM unnest(COALESCE(NEW.aspects, '{}'::text[])) WITH ORDINALITY AS t(a, o)
              WHERE public.fn_clean_text(a, 40) IS NOT NULL
              ORDER BY public.fn_clean_text(a, 40), o) d),
    '{}'::text[]);
  NEW.recommend  := lower(public.fn_clean_text(NEW.recommend, 20));
  NEW.comment    := public.fn_clean_body(NEW.comment, 500);
  NEW.contact    := public.fn_clean_text(NEW.contact, 120);
  NEW.source     := COALESCE(public.fn_clean_text(NEW.source, 40), 'link');
  NEW.status     := 'new';
  NEW.id         := gen_random_uuid();
  NEW.created_at := now();
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_customer_feedback_touch()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- ── 3. The shared limiter learns about this form ─────────────────────────────
-- Same function as 20260922110000_public_form_rate_limit.sql with one more
-- branch. The other two forms keep their figures.

CREATE OR REPLACE FUNCTION public.fn_rate_limit_public_form()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_form        text := TG_TABLE_NAME;
  v_ip          text := public.fn_request_ip();
  v_window      interval;
  v_per_ip      integer;
  v_overall     integer;
  v_since       timestamptz;
  v_ip_count    integer;
  v_all_count   integer;
BEGIN
  -- An admin adding a subscriber by hand, or importing a list, is not the
  -- traffic this guards against.
  IF public.is_admin(auth.uid()) THEN
    RETURN NEW;
  END IF;

  IF v_form = 'contact_messages' THEN
    v_window := interval '10 minutes'; v_per_ip := 3; v_overall := 60;
  ELSIF v_form = 'customer_feedback' THEN
    v_window := interval '10 minutes'; v_per_ip := 20; v_overall := 120;
  ELSE
    v_window := interval '60 minutes'; v_per_ip := 3; v_overall := 100;
  END IF;

  v_since := now() - v_window;

  IF v_ip IS NOT NULL THEN
    SELECT count(*) INTO v_ip_count
      FROM public.public_form_hits
     WHERE form = v_form AND client_ip = v_ip AND occurred_at >= v_since;

    IF v_ip_count >= v_per_ip THEN
      RAISE EXCEPTION USING
        errcode = 'PT429',
        message = 'Too many submissions from this device. Please wait a few minutes and try again.';
    END IF;
  END IF;

  SELECT count(*) INTO v_all_count
    FROM public.public_form_hits
   WHERE form = v_form AND occurred_at >= v_since;

  IF v_all_count >= v_overall THEN
    RAISE EXCEPTION USING
      errcode = 'PT429',
      message = 'We are receiving an unusual number of submissions right now. Please try again shortly.';
  END IF;

  INSERT INTO public.public_form_hits (form, client_ip)
  VALUES (v_form, COALESCE(v_ip, 'unknown'));

  -- Housekeeping, roughly once every 200 inserts. Counters older than a day
  -- are past every window above.
  IF random() < 0.005 THEN
    DELETE FROM public.public_form_hits WHERE occurred_at < now() - interval '1 day';
  END IF;

  RETURN NEW;
END;
$$;

-- ── 4. Tell the admins ───────────────────────────────────────────────────────
-- One bell notification per admin (and per owner under the role model). A
-- failure here must never lose the customer's feedback, so it is swallowed.

CREATE OR REPLACE FUNCTION public.fn_notify_customer_feedback()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_message text;
BEGIN
  v_message := NEW.rating || ' out of 5'
    || COALESCE(': ' || left(regexp_replace(NEW.comment, '[[:space:]]+', ' ', 'g'), 140), '.');

  BEGIN
    INSERT INTO public.notifications (user_id, title, message, type, related_id)
    SELECT DISTINCT ur.user_id, 'New customer feedback', v_message, 'feedback', NEW.id
      FROM public.user_roles ur
     WHERE ur.role::text = 'admin' AND ur.role_status = 'approved';

    IF to_regclass('public.rbac_user_roles') IS NOT NULL THEN
      EXECUTE $q$
        INSERT INTO public.notifications (user_id, title, message, type, related_id)
        SELECT DISTINCT o.user_id, 'New customer feedback', $1, 'feedback', $2
          FROM public.rbac_user_roles o
         WHERE o.role_key = 'owner'
           AND NOT EXISTS (SELECT 1 FROM public.user_roles x
                            WHERE x.user_id = o.user_id AND x.role::text = 'admin'
                              AND x.role_status = 'approved')
      $q$ USING v_message, NEW.id;
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'customer feedback notification failed: %', SQLERRM;
  END;

  RETURN NEW;
END;
$$;

-- ── 5. Triggers ──────────────────────────────────────────────────────────────
-- BEFORE triggers fire in name order: clean (10_) then limit (20_).

DROP TRIGGER IF EXISTS trg_10_clean_customer_feedback ON public.customer_feedback;
CREATE TRIGGER trg_10_clean_customer_feedback
  BEFORE INSERT ON public.customer_feedback
  FOR EACH ROW EXECUTE FUNCTION public.fn_clean_customer_feedback();

DROP TRIGGER IF EXISTS trg_20_rate_limit_customer_feedback ON public.customer_feedback;
CREATE TRIGGER trg_20_rate_limit_customer_feedback
  BEFORE INSERT ON public.customer_feedback
  FOR EACH ROW EXECUTE FUNCTION public.fn_rate_limit_public_form();

DROP TRIGGER IF EXISTS trg_customer_feedback_notify ON public.customer_feedback;
CREATE TRIGGER trg_customer_feedback_notify
  AFTER INSERT ON public.customer_feedback
  FOR EACH ROW EXECUTE FUNCTION public.fn_notify_customer_feedback();

DROP TRIGGER IF EXISTS trg_customer_feedback_touch ON public.customer_feedback;
CREATE TRIGGER trg_customer_feedback_touch
  BEFORE UPDATE ON public.customer_feedback
  FOR EACH ROW EXECUTE FUNCTION public.fn_customer_feedback_touch();

-- ── 6. Who may do what ───────────────────────────────────────────────────────

ALTER TABLE public.customer_feedback ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS customer_feedback_submit ON public.customer_feedback;
CREATE POLICY customer_feedback_submit ON public.customer_feedback
  FOR INSERT TO anon, authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS customer_feedback_admin ON public.customer_feedback;
CREATE POLICY customer_feedback_admin ON public.customer_feedback
  FOR ALL TO authenticated
  USING ((SELECT public.is_admin((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_admin((SELECT auth.uid()))));

REVOKE ALL ON public.customer_feedback FROM PUBLIC, anon, authenticated;
-- INSERT only for anon: no SELECT, so the list cannot be read back.
GRANT INSERT ON public.customer_feedback TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_feedback TO authenticated;
GRANT ALL ON public.customer_feedback TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
