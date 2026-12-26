-- Down for 20261227200000_approval_engine.
--
-- Removes the approval rules, the new approval steps and the purchasing write
-- rule. KEPT: approval_records (the history of who approved what), the new
-- columns (approved_by, paid_by and so on, which say who did it), and any
-- journal or stock-correction request already made. A request still pending
-- stays pending and is not posted; post it by hand or re-apply the migration.
BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.fn_may_approve(uuid,text,numeric,uuid)') IS NULL THEN
    RAISE EXCEPTION '20261227200000_approval_engine has not been applied, so there is nothing to roll back. To apply the migration, run 20261227200000_approval_engine.sql (the file without ".down").';
  END IF;
END $$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tg.tgname, c.relname FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND NOT tg.tgisinternal
              AND tg.tgname IN ('trg_guard_expense_y_engine', 'trg_engine_leave', 'trg_engine_attendance', 'trg_engine_stock_request',
                                'trg_engine_production', 'trg_zz_engine_lpo', 'trg_engine_lpo_receipt', 'trg_engine_payroll',
                                'trg_a_engine_payable', 'trg_engine_journal_direct', 'trg_engine_adjustment_direct', 'trg_engine_credit_note')
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', r.tgname, r.relname);
  END LOOP;
  FOR r IN SELECT policyname, tablename FROM pg_policies
            WHERE schemaname = 'public' AND policyname ~ '^purchasing_write_(insert|update|delete)$'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.fn_engine_expense();
DROP FUNCTION IF EXISTS public.fn_engine_leave();
DROP FUNCTION IF EXISTS public.fn_engine_attendance();
DROP FUNCTION IF EXISTS public.fn_engine_stock_request();
DROP FUNCTION IF EXISTS public.fn_engine_production();
DROP FUNCTION IF EXISTS public.fn_engine_lpo();
DROP FUNCTION IF EXISTS public.fn_engine_lpo_receipt();
DROP FUNCTION IF EXISTS public.fn_engine_payroll();
DROP FUNCTION IF EXISTS public.fn_engine_payable();
DROP FUNCTION IF EXISTS public.fn_engine_journal_direct();
DROP FUNCTION IF EXISTS public.fn_engine_adjustment_direct();
DROP FUNCTION IF EXISTS public.fn_engine_credit_note();
DROP FUNCTION IF EXISTS public.fn_can_write_purchasing();
DROP FUNCTION IF EXISTS public.escalate_approvals();
DROP FUNCTION IF EXISTS public.fn_my_approvals();
DROP FUNCTION IF EXISTS public.decide_stock_adjustment(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.request_stock_adjustment(jsonb, text, date, text);
DROP FUNCTION IF EXISTS public.withdraw_journal(uuid);
DROP FUNCTION IF EXISTS public.decide_journal(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.submit_journal(date, text, jsonb);
DROP FUNCTION IF EXISTS public.approve_payable(uuid);
DROP FUNCTION IF EXISTS public.approve_payroll(uuid[]);
DROP FUNCTION IF EXISTS public.decide_lpo(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.fn_engine_flag(boolean);
DROP FUNCTION IF EXISTS public.fn_engine_actor_ok(text);
DROP FUNCTION IF EXISTS public.fn_engine_approve(text, uuid, numeric, uuid, text);
DROP FUNCTION IF EXISTS public.fn_own_approval_tier(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.fn_approval_tier(numeric);
-- The marker that this migration is applied (the role-model rollback checks it), dropped last.
DROP FUNCTION IF EXISTS public.fn_may_approve(uuid, text, numeric, uuid);

COMMIT;

NOTIFY pgrst, 'reload schema';
