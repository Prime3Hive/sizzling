-- ═════════════════════════════════════════════════════════════════════════════
-- COMPANY CALENDAR: THE COMPANY'S OWN DATES (2026-12-31)
--
-- The calendar page works out public holidays, fasting periods and trading
-- dates by itself, and reads booked events from invoices and birthdays from
-- staff profiles. This table holds what it cannot know:
--
--   • company dates          a staff meeting, a closure, a promotion, a launch
--   • a declared holiday     an extra day the government announces, or the
--                            confirmed day of an Islamic holiday once the moon
--                            is sighted (it replaces the expected date of the
--                            same name on the page)
--   • a recognised date      anything else worth marking every year
--
-- Read: every approved login. Write: admin, HR and managers.
--
-- Nothing about the retired KPI module is touched here: its tables and what
-- they hold stay as they are.
--
-- Safe to run more than once.
-- Rollback: supabase/rollbacks/20261231100000_company_calendar.down.sql
-- ═════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.calendar_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title          text        NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  starts_on      date        NOT NULL,
  ends_on        date        NOT NULL,
  category       text        NOT NULL DEFAULT 'company'
                             CHECK (category IN ('company', 'holiday', 'observance')),
  repeats_yearly boolean     NOT NULL DEFAULT false,
  note           text        CHECK (note IS NULL OR char_length(note) <= 500),
  created_by     uuid        DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendar_events_dates CHECK (ends_on >= starts_on AND ends_on < starts_on + 366)
);

CREATE INDEX IF NOT EXISTS calendar_events_starts_on_idx ON public.calendar_events (starts_on);

CREATE OR REPLACE FUNCTION public.fn_calendar_events_touch()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS calendar_events_touch ON public.calendar_events;
CREATE TRIGGER calendar_events_touch
  BEFORE UPDATE ON public.calendar_events
  FOR EACH ROW EXECUTE FUNCTION public.fn_calendar_events_touch();

-- Who may add, change and remove dates.
CREATE OR REPLACE FUNCTION public.fn_calendar_can_manage(_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user IS NOT NULL AND (
    public.is_admin(_user)
    OR public.has_role(_user, 'hr'::public.app_role)
    OR public.has_role(_user, 'manager'::public.app_role));
$$;
REVOKE ALL ON FUNCTION public.fn_calendar_can_manage(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_calendar_can_manage(uuid) TO authenticated;

-- Who may read them: a login that has been approved.
CREATE OR REPLACE FUNCTION public.fn_calendar_can_read(_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = _user AND role_status = 'approved');
$$;
REVOKE ALL ON FUNCTION public.fn_calendar_can_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_calendar_can_read(uuid) TO authenticated;

ALTER TABLE public.calendar_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS calendar_events_read ON public.calendar_events;
CREATE POLICY calendar_events_read ON public.calendar_events
  FOR SELECT TO authenticated
  USING ((SELECT public.fn_calendar_can_read((SELECT auth.uid()))));

DROP POLICY IF EXISTS calendar_events_write ON public.calendar_events;
CREATE POLICY calendar_events_write ON public.calendar_events
  FOR ALL TO authenticated
  USING ((SELECT public.fn_calendar_can_manage((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.fn_calendar_can_manage((SELECT auth.uid()))));

REVOKE ALL ON public.calendar_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.calendar_events TO authenticated;
GRANT ALL ON public.calendar_events TO service_role;

COMMIT;
