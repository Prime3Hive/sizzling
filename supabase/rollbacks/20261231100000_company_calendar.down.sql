-- Undoes 20261231100000_company_calendar.sql. The company's own dates are
-- dropped with the table; export them first if they are wanted. The calendar
-- page keeps working without it (holidays, recognised dates, events and
-- birthdays do not come from this table).
BEGIN;

DROP TABLE IF EXISTS public.calendar_events;
DROP FUNCTION IF EXISTS public.fn_calendar_events_touch();
DROP FUNCTION IF EXISTS public.fn_calendar_can_manage(uuid);
DROP FUNCTION IF EXISTS public.fn_calendar_can_read(uuid);

COMMIT;
