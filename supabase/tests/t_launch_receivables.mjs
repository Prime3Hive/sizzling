// 20270102100000_launch_fixes: fn_receivables_summary, on the books schema.
import fs from 'fs';
import { boot, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];

const admin = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
const staff = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
await db.exec(`INSERT INTO user_roles (user_id, role) VALUES ('${admin}','admin'), ('${staff}','staff'); INSERT INTO profiles VALUES ('${admin}','Ada Admin');`);
await db.exec(`SELECT set_config('test.uid', '${admin}', false)`);
await db.exec(fs.readFileSync(MIG + '20261226100000_books_reconcile.sql', 'utf8'));
// The columns 20261226300000 adds, which the summary reads.
await db.exec(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS due_date date, ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS amount_credited numeric DEFAULT 0`);
// The migration's other parts need the role tables; only the summary is under test here.
const file = fs.readFileSync(MIG + '20270102100000_launch_fixes.sql', 'utf8');
const start = file.indexOf('CREATE OR REPLACE FUNCTION public.fn_receivables_summary()');
const end = file.indexOf('-- ── 6.');
await db.exec(file.slice(start, end));

const file2 = fs.readFileSync(MIG + '20270102200000_startup_and_home.sql', 'utf8');
const today = (await one(`SELECT (now() AT TIME ZONE 'Africa/Lagos')::date::text d`)).d;
const day = (n) => `('${today}'::date - ${n})`;
await db.exec(`INSERT INTO invoices (invoice_number, status, issue_date, due_date, payment_terms_days, total_amount, amount_paid, payment_status) VALUES
  ('I-1', 'invoice', ${day(100)}, ${day(95)}, 0, 1000, 0, 'unpaid'),      -- 95 days late
  ('I-2', 'invoice', ${day(50)}, ${day(40)}, 0, 500, 100, 'partial'),     -- 40 days late, 400 owed
  ('I-3', 'invoice', ${day(3)}, ${day(1)}, 0, 250.50, 0, 'unpaid'),       -- 1 day late
  ('I-4', 'invoice', ${day(20)}, NULL, 30, 700, 0, 'unpaid'),             -- no due date: issue + 30 days, not yet due
  ('I-5', 'invoice', ${day(0)}, ${day(0)}, 0, 300, 0, 'unpaid'),          -- due today: not overdue
  ('I-6', 'invoice', ${day(80)}, ${day(70)}, 0, 900, 900, 'paid'),        -- paid
  ('Q-1', 'quotation', ${day(80)}, ${day(70)}, 0, 5000, 0, 'unpaid')      -- a quotation owes nothing`);
const s = await one(`SELECT * FROM fn_receivables_summary()`);
const c = await one(`SELECT * FROM fn_receivables_check()`);
ok('total is Books Check\'s figure', Number(s.total) === Number(c.documents_total) && Number(s.invoices_outstanding) === 2650.5, JSON.stringify(s));
ok('five invoices open', s.open_invoices === 5, String(s.open_invoices));
ok('overdue = past the due date with a balance', s.overdue_count === 3 && Number(s.overdue_amount) === 1650.5, `${s.overdue_count} ${s.overdue_amount}`);
ok('over 30 days is its own figure', s.over_30_count === 2 && Number(s.over_30_amount) === 1400, `${s.over_30_count} ${s.over_30_amount}`);
ok('over 90 days', s.over_90_count === 1 && Number(s.over_90_amount) === 1000);
await db.exec(`SELECT set_config('test.uid', '${staff}', false)`);
try { await db.exec(`SELECT * FROM fn_receivables_summary()`); ok('staff are refused', false, 'no error'); }
catch (e) { ok('staff are refused', /do not have access/.test(e.message), e.message); }
// fn_home_summary, built from the same functions.
await db.exec(`SELECT set_config('test.uid', '${admin}', false)`);
await db.exec(`CREATE TABLE IF NOT EXISTS skus (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name varchar, stock_quantity numeric, reorder_level numeric, is_archived boolean DEFAULT false);
  INSERT INTO skus (name, stock_quantity, reorder_level, is_archived) VALUES ('Rice', 2, 5, false), ('Oil', 0, 3, false), ('Salt', 9, 3, false),
    ('Untracked', 0, 0, false), ('Old', 0, 5, true), ('Beans', 5, 5, false), ('Yam', -1, 4, false);
  CREATE TABLE IF NOT EXISTS payroll_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), net_pay numeric, status varchar DEFAULT 'pending');
  ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS cancelled_at timestamptz`);
// The test schema stops before the migration that defines cash collected; a stand-in is enough here.
await db.exec(`CREATE OR REPLACE FUNCTION public.fn_cash_collected(p_from date, p_to date) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$`);
const home = file2.slice(file2.indexOf('CREATE OR REPLACE FUNCTION public.fn_home_summary()'), file2.indexOf('COMMIT;'));
try {
  await db.exec(home); await db.exec(home);
  const h = (await one(`SELECT fn_home_summary() h`)).h;
  ok('home: receivables are the shared figure', Number(h.finance.receivables.total) === Number(s.total) && h.finance.receivables.overdue_count === 3, JSON.stringify(h.finance?.receivables));
  ok('home: six-month series and the two part-months', Array.isArray(h.finance.months) && 'revenue' in h.finance.to_date && 'cost' in h.finance.last_to_date);
  ok('home: low stock counts tracked items only, first three names', h.stock.low_count === 4 && JSON.stringify(h.stock.low_names) === JSON.stringify(['Beans', 'Oil', 'Rice']), JSON.stringify(h.stock));
  ok('home: payroll part present for an admin', h.payroll && Number(h.payroll.pending_count) >= 0);
  await db.exec(`SELECT set_config('test.uid', '${staff}', false)`);
  const hs = (await one(`SELECT fn_home_summary() h`)).h;
  ok('home: staff get no finance, payroll or stock', hs.finance === null && hs.payroll === null && hs.stock === null, JSON.stringify(hs));
} catch (e) { ok('home summary runs', false, e.message); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
