// 20261226600000_access_controls: disable and reject, self-change and last-admin
// rules, one permission rule, invoice cancel, the admin second step, audit feed.
import fs from 'fs';
import { boot, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const throws = async (name, sql, re) => { try { await db.exec(sql); ok(name, false, 'no error'); } catch (e) { ok(name, re.test(e.message), e.message.slice(0, 160)); } };
const one = async (sql) => (await db.query(sql)).rows[0];
const as = (id, aal = 'aal1') => db.exec(`SELECT set_config('test.uid', '${id ?? ''}', false); SELECT set_config('request.jwt.claims', '${id ? JSON.stringify({ sub: id, aal }) : ''}', false)`);

// The harness has stand-ins for the permission functions and a bare user_roles; give this migration the real shape.
await db.exec(`
  DROP FUNCTION public.is_admin(uuid) CASCADE; DROP FUNCTION public.has_department_permission(uuid, text, text) CASCADE;
  CREATE FUNCTION public.is_admin(_user_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = 'admin' AND role_status = 'approved') $$;
  CREATE FUNCTION public.has_department_permission(_user_id uuid, _module text, _action text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
  ALTER TABLE user_roles ADD COLUMN id uuid DEFAULT gen_random_uuid(), ADD COLUMN department_id uuid, ADD COLUMN assigned_by uuid, ADD COLUMN assigned_at timestamptz;
  ALTER TABLE user_roles ADD CONSTRAINT user_roles_user_key UNIQUE (user_id);
  CREATE TABLE departments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text);
  CREATE TABLE department_permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), department_id uuid, module_name text,
    can_view boolean DEFAULT false, can_create boolean DEFAULT false, can_update boolean DEFAULT false, can_delete boolean DEFAULT false);
  CREATE TABLE user_permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, module_name text,
    can_view boolean DEFAULT false, can_create boolean DEFAULT false, can_update boolean DEFAULT false, can_delete boolean DEFAULT false, UNIQUE (user_id, module_name));
  ALTER TABLE user_permissions ENABLE ROW LEVEL SECURITY;
  CREATE FUNCTION public.fn_is_approved_user(_user_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT _user_id IS NOT NULL AND EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id AND role_status = 'approved') $$;
  CREATE TABLE staff_profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), full_name text, linked_user_id uuid, employment_status text DEFAULT 'active', exit_date date);
  ALTER TABLE auth.users ADD COLUMN banned_until timestamptz;
  CREATE TABLE auth.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
`);
const mkUser = async (role, status = 'approved', dept = null) => {
  const id = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
  await db.exec(`INSERT INTO profiles VALUES ('${id}', '${role} ${id.slice(0, 4)}');
    INSERT INTO user_roles (user_id, role, role_status, department_id) VALUES ('${id}', '${role}', '${status}', ${dept ? `'${dept}'` : 'NULL'});
    INSERT INTO auth.sessions (user_id) VALUES ('${id}')`);
  return id;
};
const dept = (await one(`INSERT INTO departments (name) VALUES ('Sales') RETURNING id`)).id;
await db.exec(`INSERT INTO department_permissions (department_id, module_name, can_view, can_create) VALUES ('${dept}', 'invoices', true, true)`);
const admin = await mkUser('admin');
const clerk = await mkUser('employee', 'approved', dept);      // department: see + add
const blocked = await mkUser('employee', 'approved', dept);    // personal: no access
const granted = await mkUser('employee');                      // no department, personal: full
const signup = await mkUser('employee', 'pending');
await db.exec(`INSERT INTO user_permissions (user_id, module_name) VALUES ('${blocked}', 'invoices');
  INSERT INTO user_permissions (user_id, module_name, can_view, can_create, can_update, can_delete) VALUES ('${granted}', 'invoices', true, true, true, true)`);

const file = fs.readFileSync(MIG + '20261226600000_access_controls.sql', 'utf8');
for (const n of [1, 2]) {
  try { await db.exec(file); ok(`applies (run ${n})`, true); }
  catch (e) { ok(`applies (run ${n})`, false, e.message + ' @ ' + (e.where || '').slice(0, 200)); process.exit(1); }
}
const can = async (u, a) => (await one(`SELECT has_department_permission('${u}', 'invoices', '${a}') v`)).v;

// One permission rule.
ok('department grant applies with no personal setting', await can(clerk, 'create') && !(await can(clerk, 'update')));
ok('a personal "no access" beats the department grant', !(await can(blocked, 'view')));
ok('a personal grant works without a department', await can(granted, 'update'));
ok('a pending login has nothing', !(await can(signup, 'view')));

// Self-change and last admin.
await as(admin);
await throws('an admin cannot change their own role', `UPDATE user_roles SET role = 'employee' WHERE user_id = '${admin}'`, /your own role/);
await throws('nor disable themselves', `SELECT disable_user('${admin}')`, /your own login/);
await as(null);
await throws('the only admin cannot be demoted, even from the SQL editor', `UPDATE user_roles SET role = 'employee' WHERE user_id = '${admin}'`, /only admin/);
await throws('nor deleted', `DELETE FROM user_roles WHERE user_id = '${admin}'`, /only admin/);

// Disable, reject, enable.
await as(clerk);
await throws('staff cannot disable anyone', `SELECT disable_user('${granted}')`, /Only an admin/);
await as(admin);
let r = (await one(`SELECT disable_user('${granted}', '  left the company ') v`)).v;
ok('disable ends sessions and blocks sign-in', r.status === 'disabled' && r.sessions_ended && r.sign_in_updated, JSON.stringify(r));
ok('their sessions are gone and the account is banned',
  Number((await one(`SELECT count(*) c FROM auth.sessions WHERE user_id = '${granted}'`)).c) === 0
  && (await one(`SELECT banned_until FROM auth.users WHERE id = '${granted}'`)).banned_until !== null);
ok('a disabled login has no permissions', !(await can(granted, 'view')));
r = await one(`SELECT role_status, disabled_by, disabled_reason FROM user_roles WHERE user_id = '${granted}'`);
ok('who and why are kept', r.disabled_by === admin && r.disabled_reason === 'left the company', JSON.stringify(r));
r = (await one(`SELECT disable_user('${signup}') v`)).v;
ok('a waiting sign-up is rejected, not disabled', r.status === 'rejected');
await throws('an unknown status is refused', `UPDATE user_roles SET role_status = 'banned' WHERE user_id = '${clerk}'`, /role_status_check/);
r = (await one(`SELECT enable_user('${granted}') v`)).v;
r = await one(`SELECT ur.role_status, ur.disabled_at, u.banned_until FROM user_roles ur JOIN auth.users u ON u.id = ur.user_id WHERE ur.user_id = '${granted}'`);
ok('enable restores access and lifts the ban', r.role_status === 'approved' && r.disabled_at === null && r.banned_until === null && await can(granted, 'view'), JSON.stringify(r));
await throws('enabling someone who is not disabled is refused', `SELECT enable_user('${clerk}')`, /not disabled/);

// Leaver.
const sp = (await one(`INSERT INTO staff_profiles (full_name, linked_user_id) VALUES ('Clerk', '${clerk}') RETURNING id`)).id;
await db.exec(`UPDATE staff_profiles SET employment_status = 'inactive', exit_date = '2026-12-26' WHERE id = '${sp}'`);
r = await one(`SELECT role_status, disabled_reason FROM user_roles WHERE user_id = '${clerk}'`);
ok('marking staff as left disables the login', r.role_status === 'disabled' && /Marked as left on 2026-12-26/.test(r.disabled_reason), JSON.stringify(r));
await db.exec(`UPDATE staff_profiles SET employment_status = 'active' WHERE id = '${sp}'`);
ok('reinstating the staff record does not re-open the login', (await one(`SELECT role_status FROM user_roles WHERE user_id = '${clerk}'`)).role_status === 'disabled');
const spA = (await one(`INSERT INTO staff_profiles (full_name, linked_user_id) VALUES ('Boss', '${admin}') RETURNING id`)).id;
await as(null);
await throws('the only admin cannot be marked as left', `UPDATE staff_profiles SET employment_status = 'inactive' WHERE id = '${spA}'`, /only admin/);

// Invoice cancel.
await as(admin); await db.exec(`SELECT enable_user('${clerk}')`);
const inv = async () => {
  const id = (await one(`INSERT INTO invoices (quotation_number, customer_name, issue_date, total_amount, tax_amount) VALUES ('Q', 'Acme Ltd', '2026-12-01', 1000, 0) RETURNING id`)).id;
  await db.exec(`UPDATE invoices SET status = 'invoice', invoice_number = 'INV-' || substr('${id}', 1, 6) WHERE id = '${id}'`);
  return id;
};
const i1 = await inv(), i2 = await inv();
await as(clerk);
await throws('the Create level cannot cancel an issued invoice', `UPDATE invoices SET status = 'cancelled' WHERE id = '${i1}'`, /Full control/);
const q = (await one(`INSERT INTO invoices (quotation_number, customer_name, issue_date, total_amount) VALUES ('Q2', 'Acme Ltd', '2026-12-01', 10) RETURNING id`)).id;
await db.exec(`UPDATE invoices SET status = 'cancelled' WHERE id = '${q}'`);
ok('a quotation can still be withdrawn', (await one(`SELECT status FROM invoices WHERE id = '${q}'`)).status === 'cancelled');
await as(granted);
await db.exec(`UPDATE invoices SET status = 'cancelled' WHERE id = '${i1}'`);
ok('Full control can cancel', (await one(`SELECT status FROM invoices WHERE id = '${i1}'`)).status === 'cancelled');

// Second sign-in step.
await as(admin);
await throws('the second step cannot be required from a session without it', `SELECT set_require_admin_mfa(true)`, /second sign-in step/);
await as(admin, 'aal2');
await db.exec(`SELECT set_require_admin_mfa(true)`);
ok('with the code, an admin is an admin', (await one(`SELECT is_admin('${admin}') v`)).v);
await as(admin, 'aal1');
ok('without it, they are not', !(await one(`SELECT is_admin('${admin}') v`)).v);
await throws('and admin actions are refused', `SELECT disable_user('${clerk}')`, /Only an admin/);
await as(clerk);
ok('other people still see who the admin is', (await one(`SELECT is_admin('${admin}') v`)).v);
await throws('staff cannot switch it off', `SELECT set_require_admin_mfa(false)`, /Only an admin/);
await as(admin, 'aal2');
await db.exec(`SELECT set_require_admin_mfa(false)`);
await as(admin);
ok('switched off, the password alone is enough again', (await one(`SELECT is_admin('${admin}') v`)).v);

// Audit.
await db.exec(`UPDATE user_roles SET role = 'manager' WHERE user_id = '${clerk}'; SELECT log_export('All expenses', 'csv', 229)`);
r = (await db.query(`SELECT * FROM fn_audit_feed('access')`)).rows;
const roleLine = r.find((x) => x.table_name === 'user_roles' && x.new_data?.role === 'manager');
ok('a role change shows old and new value, who did it and to whom',
  roleLine && roleLine.old_data.role === 'employee' && roleLine.actor === admin && roleLine.subject_user === clerk
  && roleLine.subject_name === 'Clerk' && Object.keys(roleLine.new_data).length === 1, JSON.stringify(roleLine));
ok('the security setting change is logged', r.some((x) => x.table_name === 'security_settings' && x.new_data?.require_admin_mfa === true));
r = (await db.query(`SELECT * FROM fn_audit_feed('exports')`)).rows;
ok('exports are logged', r.length === 1 && r[0].new_data.what === 'All expenses' && r[0].new_data.rows === 229 && r[0].actor === admin, JSON.stringify(r[0]));
r = (await db.query(`SELECT * FROM fn_audit_feed('voids')`)).rows;
ok('a cancelled invoice is listed under voids', r.some((x) => x.table_name === 'invoices' && x.record_id === i1 && x.new_data.status === 'cancelled'));
ok('paging by id works', (await db.query(`SELECT * FROM fn_audit_feed('all', NULL, NULL, NULL, 2)`)).rows.length === 2);
await as(clerk);
await throws('only an admin reads the audit log', `SELECT * FROM fn_audit_feed()`, /audit log/);
await throws('a disabled login cannot log an export', `SELECT set_config('test.uid', '${signup}', false); SELECT log_export('x', 'csv', 1)`, /Sign in/);

// Rollback, then forward again.
await as(null);
const down = fs.readFileSync(MIG + '../rollbacks/20261226600000_access_controls.down.sql', 'utf8');
try { await db.exec(down); ok('rolls back', true); } catch (e) { ok('rolls back', false, e.message); try { await db.exec('ROLLBACK'); } catch {} }
ok('rollback keeps disabled logins disabled', (await one(`SELECT role_status FROM user_roles WHERE user_id = '${signup}'`)).role_status === 'rejected');
ok('rollback restores the department-only check', await can(blocked, 'view'));
try { await db.exec(down); ok('a second rollback refuses', false); } catch (e) { try { await db.exec('ROLLBACK'); } catch {} ok('a second rollback refuses', /nothing to roll back/.test(e.message), e.message); }
try { await db.exec(file); ok('applies again after rollback', true); } catch (e) { ok('applies again after rollback', false, e.message); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
