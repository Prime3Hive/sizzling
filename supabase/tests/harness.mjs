import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import { fileURLToPath } from 'url';
export const MIG = fileURLToPath(new URL('../migrations/', import.meta.url));
export const grab = (file, name) => {
  const s = fs.readFileSync(MIG + file, 'utf8').replace(/\r\n/g, '\n');
  const m = new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${name}\\(`).exec(s);
  if (!m) throw new Error('no ' + name + ' in ' + file);
  const end = s.indexOf('\n$$;', m.index);
  return s.slice(m.index, end + 4);
};
export async function boot() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text, email_confirmed_at timestamptz);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
    CREATE TABLE public.profiles (user_id uuid PRIMARY KEY, full_name text);
    CREATE TABLE public.user_roles (user_id uuid, role text, role_status text DEFAULT 'approved');
    CREATE FUNCTION public.is_admin(u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = u AND role = 'admin') $$;
    CREATE FUNCTION public.has_role(u uuid, r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = u AND role = r) $$;
    CREATE FUNCTION public.has_department_permission(u uuid, d text, a text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = u AND role = 'finance') $$;
    CREATE TABLE public.inventory_settings (id int PRIMARY KEY DEFAULT 1, perpetual_inventory_ledger boolean NOT NULL DEFAULT false);
    INSERT INTO public.inventory_settings DEFAULT VALUES;
    CREATE TABLE public.inventory_movements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reference_type text);

    CREATE TABLE public.chart_of_accounts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE, name text NOT NULL,
      type text NOT NULL, normal_balance text NOT NULL, is_active boolean NOT NULL DEFAULT true, sort_order int NOT NULL DEFAULT 0, created_at timestamptz DEFAULT now());
    INSERT INTO public.chart_of_accounts (code, name, type, normal_balance) VALUES
      ('1000','Cash','asset','debit'),('1010','Bank','asset','debit'),('1100','Accounts Receivable','asset','debit'),('1150','WHT Receivable','asset','debit'),
      ('1200','Inventory','asset','debit'),('2000','Accounts Payable','liability','credit'),('2100','VAT Payable','liability','credit'),
      ('3000','Owner''s Equity','equity','credit'),('4000','Sales Revenue','income','credit'),('4010','Event Revenue','income','credit'),
      ('5000','Cost of Goods Sold','expense','debit'),('5400','Operating Expenses','expense','debit'),('5900','Other Expenses','expense','debit');
    CREATE TABLE public.journal_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entry_no bigserial, entry_date date NOT NULL DEFAULT current_date, memo text,
      source_type text NOT NULL DEFAULT 'manual', source_id uuid, created_by uuid, created_at timestamptz DEFAULT now(),
      posted_by uuid, is_reversed boolean NOT NULL DEFAULT false, reversed_at timestamptz, reversal_of_id uuid);
    CREATE TABLE public.journal_lines (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entry_id uuid NOT NULL REFERENCES public.journal_entries(id),
      account_id uuid NOT NULL REFERENCES public.chart_of_accounts(id), debit numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
      credit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0), description text,
      CHECK (NOT (debit > 0 AND credit > 0)), CHECK (debit > 0 OR credit > 0));
    CREATE FUNCTION public.fn_acct(p_code text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.chart_of_accounts WHERE code = p_code $$;

    CREATE TABLE public.sales (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_number text, sale_date date, customer_name text, total_amount numeric,
      vat_amount numeric, status text DEFAULT 'completed', sale_type varchar DEFAULT 'daily', payment_method text);
    CREATE TABLE public.payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, amount numeric, status text, payment_method text, payment_date date);
    CREATE TABLE public.invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_number text, quotation_number text, status text NOT NULL DEFAULT 'quotation',
      invoice_type text DEFAULT 'daily', customer_name text, issue_date date, valid_until date, converted_at timestamptz, subtotal numeric DEFAULT 0, tax_amount numeric DEFAULT 0,
      tax_percent numeric DEFAULT 0, total_amount numeric DEFAULT 0, amount_paid numeric DEFAULT 0, payment_status text DEFAULT 'unpaid', notes text,
      archived boolean DEFAULT false, updated_at timestamptz DEFAULT now(), updated_by uuid, customer_tin text, discount_amount numeric DEFAULT 0, discount_percent numeric DEFAULT 0, service_charge_amount numeric DEFAULT 0, service_charge_percent numeric DEFAULT 0, waiter_total numeric DEFAULT 0);
    CREATE TABLE public.invoice_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id uuid NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
      description text, quantity numeric, unit_price numeric, line_total numeric);
    CREATE TABLE public.invoice_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id uuid NOT NULL REFERENCES public.invoices(id),
      amount numeric NOT NULL, wht_amount numeric NOT NULL DEFAULT 0, payment_date date NOT NULL, payment_method text);
    CREATE TABLE public.njc_supplies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), supply_date date NOT NULL, invoice_title text, payment_status text NOT NULL DEFAULT 'pending',
      subtotal numeric DEFAULT 0, vat_amount numeric DEFAULT 0, total_amount numeric NOT NULL, cancelled_at timestamptz, updated_at timestamptz DEFAULT now());
    CREATE TABLE public.expenses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), amount numeric, amount_minor bigint, description text, category text, category_id uuid,
      date date, status text NOT NULL DEFAULT 'approved', approved_by uuid, approved_at timestamptz, cancelled_at timestamptz, payment_method text,
      receipt_path text, no_receipt_reason text, source text DEFAULT 'capture', expense_account_code text, account_type text, vat_minor bigint, wht_minor bigint,
      payee_name text, created_at timestamptz DEFAULT now());
    CREATE TABLE public.expense_categories (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, account_code text);
    CREATE TABLE public.payables (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), supplier text, amount_minor bigint, status text NOT NULL DEFAULT 'unpaid',
      paid_at timestamptz, payment_method text, expense_id uuid);
    CREATE TABLE public.period_locks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), locked_through date NOT NULL, note text, locked_by uuid, locked_at timestamptz DEFAULT now());
    CREATE TABLE public.audit_log (id bigserial PRIMARY KEY, table_name text NOT NULL, record_id uuid, action text NOT NULL, actor uuid,
      occurred_at timestamptz NOT NULL DEFAULT now(), old_data jsonb, new_data jsonb);
  `);
  const fns = [
    ['20260723102000_period_locks_audit_log.sql', 'fn_books_locked'], ['20260723102000_period_locks_audit_log.sql', 'fn_guard_journal_period'],
    ['20260723102000_period_locks_audit_log.sql', 'fn_audit_row'],
    ['20261117100000_finance_single_source.sql', 'fn_clean_text'], ['20261117100000_finance_single_source.sql', 'fn_is_finance'],
    ['20261117100000_finance_single_source.sql', 'fn_can_read_finance'], ['20261117100000_finance_single_source.sql', 'fn_money_account'],
    ['20261117100000_finance_single_source.sql', 'fn_expense_credit_code'], ['20261117100000_finance_single_source.sql', 'fn_cash_acct'],
    ['20261117100000_finance_single_source.sql', 'fn_inventory_perpetual'], ['20261117100000_finance_single_source.sql', 'fn_is_stock_cost_entry'],
    ['20261123100000_fix_list_nov23.sql', 'fn_reverse_entry'], ['20261117100000_finance_single_source.sql', 'fn_post_entry'],
    ['20260816120000_phase1_append_only_journal.sql', 'fn_unpost'],
    ['20261117100000_finance_single_source.sql', 'fn_post_sale'], ['20261123100000_fix_list_nov23.sql', 'fn_post_invoice'],
    ['20260723110000_phase2_wht_vat_expense_approval.sql', 'fn_post_invoice_payment'], ['20260609120000_auto_post_journals.sql', 'fn_post_payment'],
    ['20260817120000_expense_posting_rules.sql', 'fn_post_expense'], ['20260817120000_expense_posting_rules.sql', 'fn_post_payable_settlement'],
    ['20260723110000_phase2_wht_vat_expense_approval.sql', 'sync_invoice_amount_paid'], ['20260723110000_phase2_wht_vat_expense_approval.sql', 'fn_guard_invoice_payment'],
    ['20260723101000_revenue_payment_integrity.sql', 'fn_guard_invoice_update'], ['20260723110000_phase2_wht_vat_expense_approval.sql', 'fn_guard_expense_approval'],
    ['20261123100000_fix_list_nov23.sql', 'fn_profit_and_loss'],
  ];
  for (const [f, n] of fns) { try { await db.exec(grab(f, n)); } catch (e) { throw new Error(`prereq ${n}: ${e.message}`); } }
  // Triggers as production wires them.
  await db.exec(`
    CREATE TRIGGER trg_guard_journal_period BEFORE INSERT OR UPDATE OR DELETE ON public.journal_entries FOR EACH ROW EXECUTE FUNCTION public.fn_guard_journal_period();
    CREATE FUNCTION public.t_sale() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM public.fn_post_sale(NEW.id); RETURN NEW; END $$;
    CREATE TRIGGER trg_auto_post_sale AFTER INSERT OR UPDATE ON public.sales FOR EACH ROW EXECUTE FUNCTION public.t_sale();
    CREATE FUNCTION public.t_pay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM public.fn_post_payment(NEW.id); PERFORM public.fn_post_sale(NEW.sale_id); RETURN NEW; END $$;
    CREATE TRIGGER trg_auto_post_payment AFTER INSERT OR UPDATE ON public.payments FOR EACH ROW EXECUTE FUNCTION public.t_pay();
    CREATE FUNCTION public.t_inv() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM public.fn_post_invoice(NEW.id); RETURN NEW; END $$;
    CREATE TRIGGER trg_auto_post_invoice AFTER INSERT OR UPDATE OF status, total_amount, tax_amount, issue_date, invoice_type ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.t_inv();
    CREATE FUNCTION public.t_ip() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM public.fn_post_invoice_payment(COALESCE(NEW.id, OLD.id)); RETURN COALESCE(NEW, OLD); END $$;
    CREATE TRIGGER trg_auto_post_invoice_payment AFTER INSERT OR UPDATE ON public.invoice_payments FOR EACH ROW EXECUTE FUNCTION public.t_ip();
    CREATE TRIGGER trg_sync_invoice_paid AFTER INSERT OR UPDATE OR DELETE ON public.invoice_payments FOR EACH ROW EXECUTE FUNCTION public.sync_invoice_amount_paid();
    CREATE TRIGGER trg_guard_invoice_payment BEFORE INSERT OR UPDATE ON public.invoice_payments FOR EACH ROW EXECUTE FUNCTION public.fn_guard_invoice_payment();
    CREATE TRIGGER trg_guard_invoice_update BEFORE UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.fn_guard_invoice_update();
    CREATE FUNCTION public.t_exp() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM public.fn_post_expense(NEW.id); RETURN NEW; END $$;
    CREATE TRIGGER trg_auto_post_expense AFTER INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.t_exp();
    CREATE TRIGGER trg_guard_expense_approval BEFORE UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.fn_guard_expense_approval();
    CREATE FUNCTION public.t_payable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM public.fn_post_payable_settlement(NEW.id); RETURN NEW; END $$;
    CREATE TRIGGER trg_auto_post_payable_settlement AFTER INSERT OR UPDATE ON public.payables FOR EACH ROW EXECUTE FUNCTION public.t_payable();
    CREATE TRIGGER trg_audit_invoices AFTER INSERT OR UPDATE OR DELETE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.fn_audit_row();
  `);
  return db;
}
export const bal = async (db, code) => Number((await db.query(`SELECT COALESCE(sum(jl.debit - jl.credit),0) b FROM journal_lines jl JOIN chart_of_accounts a ON a.id = jl.account_id WHERE a.code = $1`, [code])).rows[0].b);
