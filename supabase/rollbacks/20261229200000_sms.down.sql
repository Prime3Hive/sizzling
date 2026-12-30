-- Undoes 20261229200000_sms.sql. Saved lists, templates, reminder rules and the
-- record of every message sent are dropped with it; export them first if they
-- are wanted. Remove the timer too (see DEPLOYMENT.md, "SMS"):
--   SELECT cron.unschedule('sms-every-10-minutes');
BEGIN;

DROP VIEW IF EXISTS public.sms_campaign_stats;
DROP FUNCTION IF EXISTS public.sms_reminders_due_today();
DROP FUNCTION IF EXISTS public.sms_queue_reminders();
DROP FUNCTION IF EXISTS public.sms_delivery(text, text, numeric);
DROP FUNCTION IF EXISTS public.sms_remaining(uuid);
DROP FUNCTION IF EXISTS public.sms_finish(jsonb);
DROP FUNCTION IF EXISTS public.sms_claim(uuid, integer);
DROP FUNCTION IF EXISTS public.sms_retry_failed(uuid);
DROP FUNCTION IF EXISTS public.sms_cancel_campaign(uuid);
DROP FUNCTION IF EXISTS public.fn_sms_close_finished();
DROP FUNCTION IF EXISTS public.sms_mark_whatsapp(uuid, boolean);
DROP FUNCTION IF EXISTS public.sms_create_campaign(text, text, jsonb, timestamptz, text);
DROP FUNCTION IF EXISTS public.sms_create_campaign(text, text, jsonb, timestamptz);
DROP FUNCTION IF EXISTS public.sms_my_access();
DROP FUNCTION IF EXISTS public.sms_audience_summary(jsonb, text);
DROP FUNCTION IF EXISTS public.fn_sms_audience(jsonb);
DROP FUNCTION IF EXISTS public.fn_sms_audience_raw(jsonb);

DROP TABLE IF EXISTS public.sms_messages;
DROP TABLE IF EXISTS public.sms_campaigns;
DROP TABLE IF EXISTS public.sms_reminder_rules;
DROP TABLE IF EXISTS public.sms_templates;
DROP TABLE IF EXISTS public.sms_opt_outs;
DROP TABLE IF EXISTS public.sms_contacts;
DROP TABLE IF EXISTS public.sms_lists;
DROP TABLE IF EXISTS public.sms_settings;

DROP FUNCTION IF EXISTS public.fn_sms_clean_phone();
DROP FUNCTION IF EXISTS public.fn_sms_render(text, text, text, numeric, date, text, date);
DROP FUNCTION IF EXISTS public.fn_sms_segments(text);
DROP FUNCTION IF EXISTS public.fn_sms_phone(text);
DROP FUNCTION IF EXISTS public.fn_sms_can(uuid, text);

DO $$
BEGIN
  IF to_regclass('public.rbac_permissions') IS NOT NULL THEN
    DELETE FROM public.rbac_legacy_map WHERE module = 'sms';
    DELETE FROM public.rbac_permissions WHERE resource = 'sms';   -- role grants go with them
  END IF;
  IF to_regclass('public.department_permissions') IS NOT NULL THEN
    DELETE FROM public.department_permissions WHERE module_name = 'sms';
  END IF;
  IF to_regclass('public.user_permissions') IS NOT NULL THEN
    DELETE FROM public.user_permissions WHERE module_name = 'sms';
  END IF;
END $$;

COMMIT;
