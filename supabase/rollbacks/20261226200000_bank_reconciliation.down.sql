-- Down for 20261226200000_bank_reconciliation.
--
-- Removes the bank reconciliation functions and tables. READ BEFORE RUNNING:
--
--   • The imported statement lines, their links, the rules, the payer names
--     and the completed reconciliations are DELETED with their tables. Export
--     them first if they are needed.
--   • Journal entries posted from statement lines (source_type 'bank_line')
--     stay in the ledger, as do the invoice payments and expenses that were
--     created. The journal is append-only; reverse them one by one with
--     fn_bank_undo_line BEFORE running this if they must go.
--   • journal_lines.reconciled_at keeps what was ticked.
--   • period_locks rows added on completion stay. Remove them in Accounting.
--   • The accounts 1020, 1030, 2400 and 5450 stay (they may hold postings),
--     and so do the three columns on bank_accounts, so no data is lost.
BEGIN;

DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure::text AS sig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname LIKE 'fn\_bank\_%'
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', f.sig);
  END LOOP;
END $$;

DROP TABLE IF EXISTS public.bank_reconciliations;
DROP TABLE IF EXISTS public.bank_line_links;
DROP TABLE IF EXISTS public.bank_statement_lines;
DROP TABLE IF EXISTS public.bank_statement_imports;
DROP TABLE IF EXISTS public.bank_narration_rules;
DROP TABLE IF EXISTS public.bank_payer_aliases;

COMMIT;

NOTIFY pgrst, 'reload schema';
