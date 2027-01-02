// 20270102100000_launch_fixes: the varchar name columns that broke Audit log and
// Roles in production, the one receivables figure, and ledger totals per account.
import fs from 'fs';
import { bootAccess, MIG } from './access_setup.mjs';
const { db, one, as, mkUser, ok, throws, done } = await bootAccess();
await db.exec(fs.readFileSync(MIG + '20261227100000_role_model.sql', 'utf8'));

const admin = await mkUser('admin', 'Ada Admin');
const clerk = await mkUser('employee', 'Chidi Clerk');
await db.exec(`INSERT INTO staff_profiles (full_name, linked_user_id) VALUES ('Ada A. Admin', '${admin}')`);

// Production's shape: both name columns are varchar, not text.
await db.exec(`ALTER TABLE profiles ALTER COLUMN full_name TYPE varchar; ALTER TABLE staff_profiles ALTER COLUMN full_name TYPE varchar`);
await as(admin);
await db.exec(`UPDATE departments SET name = name; INSERT INTO departments (name) VALUES ('Kitchen')`);
await throws('before: Roles list fails as it did in production', `SELECT * FROM fn_people_access()`, /structure of query does not match/);
await throws('before: Audit log fails as it did in production', `SELECT * FROM fn_audit_feed('all')`, /structure of query does not match/);

const file = fs.readFileSync(MIG + '20270102100000_launch_fixes.sql', 'utf8');
for (const n of [1, 2]) {
  try { await db.exec(file); ok(`applies (run ${n})`, true); }
  catch (e) { ok(`applies (run ${n})`, false, e.message + ' @ ' + (e.where || '').slice(0, 300)); process.exit(1); }
}

await as(admin);
const people = (await db.query(`SELECT * FROM fn_people_access()`)).rows;
ok('Roles list loads, with the staff profile name', people.some((p) => p.user_id === admin && p.person_name === 'Ada A. Admin'));
const feed = (await db.query(`SELECT * FROM fn_audit_feed('all')`)).rows;
ok('Audit log loads and names the actor', feed.length > 0 && feed.some((r) => r.actor_name === 'Ada A. Admin'));
await as(clerk);
await throws('Audit log still refuses staff', `SELECT * FROM fn_audit_feed('all')`, /do not have access/);

// Ledger totals per account.
await as(admin);
const acct = async (code) => (await one(`SELECT id FROM chart_of_accounts WHERE code = '${code}'`))?.id;
const cash = await acct('1000'), rev = await acct('4000');
if (cash && rev) {
  const post = async (date, amount, extra = '') => {
    const id = (await one(`INSERT INTO journal_entries (entry_date, memo${extra ? ', source_type' : ''}) VALUES ('${date}', 't'${extra ? `, '${extra}'` : ''}) RETURNING id`)).id;
    await db.exec(`INSERT INTO journal_lines (entry_id, account_id, debit, credit) VALUES ('${id}', '${cash}', ${amount}, 0), ('${id}', '${rev}', 0, ${amount})`);
    return id;
  };
  const before = Number((await one(`SELECT COALESCE(sum(debit), 0) d FROM fn_account_totals(NULL, '2026-12-31') WHERE account_id = '${cash}'`)).d);
  await post('2026-03-10', 100.25);
  await post('2026-04-02', 50);
  await post('2026-04-30', 999, 'year_close');
  const asAt = Number((await one(`SELECT debit d FROM fn_account_totals(NULL, '2026-12-31') WHERE account_id = '${cash}'`)).d);
  ok('as at a date: every line counts, to the kobo', Math.abs(asAt - before - 1149.25) < 0.001, `${asAt} vs ${before}`);
  const april = Number((await one(`SELECT debit d FROM fn_account_totals('2026-04-01', '2026-04-30') WHERE account_id = '${cash}'`)).d);
  ok('a period leaves out other months and the year-end close', Math.abs(april - 50) < 0.001, String(april));
} else {
  ok('ledger totals (skipped: the test chart has no 1000/4000)', true);
}

// fn_startup: one call for what the app reads when it opens.
await db.exec(`ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS position varchar, ADD COLUMN IF NOT EXISTS department_id uuid;
  CREATE TABLE IF NOT EXISTS skus (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name varchar, stock_quantity numeric, reorder_level numeric, is_archived boolean DEFAULT false)`);
const kitchen = (await one(`SELECT id FROM departments WHERE name = 'Kitchen'`)).id;
await db.exec(`UPDATE user_roles SET department_id = '${kitchen}' WHERE user_id = '${clerk}';
  INSERT INTO department_permissions (department_id, module_name, can_view) VALUES ('${kitchen}', 'inventory', true);
  INSERT INTO user_permissions (user_id, module_name, can_view, can_create) VALUES ('${clerk}', 'sales', true, true);
  INSERT INTO staff_profiles (full_name, linked_user_id, position, department_id) VALUES ('Chidi C. Clerk', '${clerk}', 'line_cook', '${kitchen}')`);
const start = fs.readFileSync(MIG + '20270102200000_startup_and_home.sql', 'utf8');
const startupOnly = start.slice(start.indexOf('CREATE OR REPLACE FUNCTION public.fn_startup()'), start.indexOf('-- ── 2. DEV-21'));
for (const n of [1, 2]) {
  try { await db.exec(startupOnly); ok(`fn_startup applies (run ${n})`, true); }
  catch (e) { ok(`fn_startup applies (run ${n})`, false, e.message); process.exit(1); }
}
await as(clerk);
const st = (await one(`SELECT fn_startup() s`)).s;
ok('start-up: own role row and department', st.user_role.user_id === clerk && st.user_role.role === 'employee' && st.department?.name === 'Kitchen', JSON.stringify(st.user_role));
ok('start-up: both permission sets', st.department_permissions.length === 1 && st.department_permissions[0].module_name === 'inventory'
  && st.user_permissions.length === 1 && st.user_permissions[0].can_create === true);
ok('start-up: access is what fn_my_access answers', JSON.stringify(st.access) === JSON.stringify((await one(`SELECT fn_my_access() a`)).a));
ok('start-up: staff profile and the second-step setting', st.staff_profile?.full_name === 'Chidi C. Clerk' && st.staff_profile.department === 'Kitchen' && st.require_admin_mfa === false);
await as(admin);
ok('start-up: each person gets their own', (await one(`SELECT fn_startup() s`)).s.user_role.user_id === admin);
await as(null);
ok('start-up: nothing when signed out', (await one(`SELECT fn_startup() s`)).s === null);

await done();
