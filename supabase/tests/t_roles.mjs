// 20261227100000_role_model: seed, fn_can, conflicts, modes and the bridge, invitations, review.
import fs from 'fs';
import { bootAccess, MIG } from './access_setup.mjs';
const { db, one, as, mkUser, ok, throws, done } = await bootAccess();
const dept = (await one(`INSERT INTO departments (name) VALUES ('Sales') RETURNING id`)).id;
await db.exec(`INSERT INTO department_permissions (department_id, module_name, can_view, can_create) VALUES ('${dept}', 'invoices', true, true)`);
const shared = await mkUser('admin', 'Sizzling Spices');
const ada = await mkUser('employee', 'Ada Owner');
const sys = await mkUser('employee', 'Sam Sysadmin');
const fin = await mkUser('employee', 'Fola Finance');
const acc = await mkUser('employee', 'Aisha Accounts');
const store = await mkUser('manager', 'Stan Store');
const hr = await mkUser('hr', 'Hauwa HR');
const clerk = await mkUser('employee', 'Chidi Clerk', 'approved', dept);

const file = fs.readFileSync(MIG + '20261227100000_role_model.sql', 'utf8');
for (const n of [1, 2]) {
  try { await db.exec(file); ok(`applies (run ${n})`, true); }
  catch (e) { ok(`applies (run ${n})`, false, e.message + ' @ ' + (e.where || '').slice(0, 300)); process.exit(1); }
}
const can = async (u, r, a) => (await one(`SELECT fn_can('${u}', '${r}', '${a}') v`)).v;

ok('twelve roles and one add-on', Number((await one(`SELECT count(*) c FROM rbac_roles WHERE NOT is_addon`)).c) === 12 && Number((await one(`SELECT count(*) c FROM rbac_roles WHERE is_addon`)).c) === 1);
ok('applying changes nothing: mode is legacy', (await one(`SELECT fn_access_mode() m`)).m === 'legacy');
ok('everyone approved is Staff: can claim an expense, cannot approve one', await can(clerk, 'expense', 'create') && !(await can(clerk, 'expense', 'approve')));
ok('Staff holds expense for own records only', (await one(`SELECT fn_can_scope('${clerk}', 'expense', 'create') s`)).s === 'own');

// Bootstrap by today's admin.
await as(clerk);
await throws('staff cannot set roles', `SELECT set_user_roles('${ada}', ARRAY['owner'])`, /System Administrator/);
await as(shared);
await db.exec(`SELECT set_user_roles('${ada}', ARRAY['owner']); SELECT set_user_roles('${sys}', ARRAY['sysadmin']);
  SELECT set_user_roles('${fin}', ARRAY['finance_manager']); SELECT set_user_roles('${acc}', ARRAY['accounts_officer']);
  SELECT set_user_roles('${store}', ARRAY['storekeeper']); SELECT set_user_roles('${hr}', ARRAY['hr_officer'])`);
ok('Finance Manager approves journals but cannot configure users', await can(fin, 'journal', 'approve') && !(await can(fin, 'user', 'configure')));
ok('System Administrator configures users but has no finance', await can(sys, 'user', 'configure') && !(await can(sys, 'journal', 'view')) && !(await can(sys, 'expense', 'approve')));
ok('Accounts Officer prepares, does not approve', await can(acc, 'journal', 'create') && !(await can(acc, 'journal', 'approve')));
ok('Owner sees everything and approves payroll, enters nothing', await can(ada, 'journal', 'view') && await can(ada, 'payroll', 'approve') && !(await can(ada, 'invoice', 'create')));
ok('old checks are untouched in legacy mode', (await one(`SELECT is_admin('${shared}') a, is_admin('${ada}') b, has_department_permission('${clerk}', 'invoices', 'create') c`)).a === true
  && (await one(`SELECT is_admin('${ada}') b`)).b === false && (await one(`SELECT has_department_permission('${clerk}', 'invoices', 'create') c`)).c === true);

// Conflicts.
await throws('conflicting roles are refused', `SELECT set_user_roles('${acc}', ARRAY['accounts_officer', 'finance_manager'])`, /cannot be held by one person.*prepare and approve/);
await throws('an exception needs a reason', `SELECT grant_conflict_exception('${store}', 'storekeeper', 'procurement_officer', 'ok', current_date + 30)`, /reason/);
await throws('and an end date within a year', `SELECT grant_conflict_exception('${store}', 'storekeeper', 'procurement_officer', 'Only two people in stores until March', current_date + 500)`, /twelve months/);
await db.exec(`SELECT grant_conflict_exception('${store}', 'storekeeper', 'procurement_officer', 'Only two people in stores until March', current_date + 30)`);
await db.exec(`SELECT set_user_roles('${store}', ARRAY['storekeeper', 'procurement_officer'])`);
ok('with the exception recorded, the pair is allowed', await can(store, 'purchase_order', 'create') && await can(store, 'goods_received', 'create'));
await throws('the shared login cannot be given roles', `SELECT set_special_accounts('${shared}', NULL); SELECT set_user_roles('${shared}', ARRAY['owner'])`, /shared company login/);

// Limits.
await throws('a tier cannot pass the one above', `SELECT set_approval_limit(1, 2000000)`, /higher than the one below/);
await db.exec(`SELECT set_approval_limit(1, 150000)`);
ok('the Owner can change a limit', Number((await one(`SELECT max_amount m FROM approval_limits WHERE tier = 1`)).m) === 150000);
await db.exec(`SELECT set_approval_limit(1, 100000)`);

// Shadow.
await db.exec(`SELECT set_access_mode('shadow')`);
await as(clerk);
await db.exec(`SELECT log_access_shadow('nav:/business/invoices', true, false); SELECT log_access_shadow('nav:/business/invoices', true, false); SELECT log_access_shadow('nav:/me', true, true)`);
let r = (await db.query(`SELECT * FROM access_shadow_log`)).rows;
ok('shadow mode records only differences, once a day per check', r.length === 1 && r[0].hits === 2 && r[0].check_key === 'screen:nav:/business/invoices', JSON.stringify(r));
ok('in shadow mode the old settings still decide', (await one(`SELECT has_department_permission('${clerk}', 'invoices', 'create') c`)).c === true);

// Switch to roles.
await as(shared);
await throws('today\'s admin without a new role cannot make the switch', `SELECT set_access_mode('roles')`, /lose access/);
await as(sys);
await throws('before roles mode, someone without the old admin role cannot switch', `SELECT set_access_mode('roles')`, /System Administrator/);
await as(null);
await db.exec(`DELETE FROM rbac_user_roles WHERE role_key = 'finance_manager'`);
await throws('the switch needs all three top roles filled', `SELECT set_access_mode('roles')`, /Nobody holds: Finance Manager/);
await db.exec(`INSERT INTO rbac_user_roles (user_id, role_key) VALUES ('${fin}', 'finance_manager'); SELECT set_access_mode('roles')`);
ok('mode is roles', (await one(`SELECT fn_access_mode() m`)).m === 'roles');

r = await one(`SELECT is_admin('${shared}') shared, is_admin('${ada}') owner, is_admin('${sys}') sys, is_admin('${acc}') acc`);
ok('is_admin() now follows the roles: the shared login is no longer admin', r.shared === false && r.owner === true && r.sys === true && r.acc === false, JSON.stringify(r));
r = await one(`SELECT fn_is_finance('${fin}') fin, fn_is_finance('${acc}') acc, fn_is_finance('${sys}') sys, fn_can_read_finance('${store}') store, fn_can_read_finance('${ada}') owner`);
ok('finance functions: Finance and Accounts yes, System Administrator no, a manager no longer reads company money', r.fin && r.acc && !r.sys && !r.store && r.owner, JSON.stringify(r));
r = await one(`SELECT has_department_permission('${clerk}', 'invoices', 'create') clerk, has_department_permission('${acc}', 'invoices', 'create') acc,
  has_department_permission('${clerk}', 'budgets', 'view') claim, has_role('${hr}', 'hr') hr, has_role('${store}', 'manager') mgr, has_role('${clerk}', 'employee') emp`);
ok('area checks follow the roles; a Staff claim does not open Expenses', !r.clerk && r.acc && !r.claim && r.hr && r.mgr && r.emp, JSON.stringify(r));
r = (await db.query(`SELECT user_id, role FROM user_roles`)).rows;
const roleOf = (u) => r.find((x) => x.user_id === u).role;
ok('the old role column is brought into step', roleOf(shared) === 'employee' && roleOf(ada) === 'admin' && roleOf(hr) === 'hr' && roleOf(store) === 'manager' && roleOf(acc) === 'employee', JSON.stringify(r));

// Row rules as the API roles see them.
await db.exec(`GRANT USAGE ON SCHEMA public, auth TO authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON user_roles, payroll_records, rbac_user_roles TO authenticated;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
  CREATE POLICY legacy_admin_all ON user_roles FOR ALL TO authenticated USING (public.is_admin(auth.uid()));
  CREATE POLICY legacy_admin_all ON payroll_records FOR ALL TO authenticated USING (public.is_admin(auth.uid()))`);
const asRole = async (u, sql) => { await as(u); await db.exec('SET ROLE authenticated'); try { return await db.query(sql); } finally { await db.exec('RESET ROLE'); } };
const count = async (u, sql) => (await asRole(u, sql)).rows.length;
ok('Finance Manager passes is_admin but cannot write the user table', await count(fin, `UPDATE user_roles SET assigned_at = now() WHERE user_id = '${clerk}' RETURNING 1`) === 0);
ok('System Administrator can', await count(sys, `UPDATE user_roles SET assigned_at = now() WHERE user_id = '${clerk}' RETURNING 1`) === 1);
await as(null); await db.exec(`INSERT INTO payroll_records (user_id, net_pay) VALUES ('${hr}', 100000)`);
ok('System Administrator cannot touch payroll', await count(sys, `UPDATE payroll_records SET net_pay = 1 RETURNING 1`) === 0);
ok('HR Officer, who the old rules never knew, can read and prepare payroll', await count(hr, `SELECT 1 FROM payroll_records`) === 1
  && await count(hr, `INSERT INTO payroll_records (user_id, net_pay) VALUES ('${hr}', 5) RETURNING 1`) === 1);
ok('Staff still see no payroll', await count(clerk, `SELECT 1 FROM payroll_records`) === 0);
try { await asRole(clerk, `INSERT INTO rbac_user_roles (user_id, role_key) VALUES ('${clerk}', 'owner')`); ok('role rows cannot be written directly', false); }
catch (e) { ok('role rows cannot be written directly', /permission denied|row-level security/.test(e.message), e.message); }

// Request, approve, set.
await as(sys);
await throws('in roles mode a role needs an approved request', `SELECT set_user_roles('${clerk}', ARRAY['cashier'])`, /request the Owner has approved/);
await throws('and nobody sets their own', `SELECT set_user_roles('${sys}', ARRAY['sysadmin', 'auditor'])`, /your own access/);
await as(hr);
const req = (await one(`SELECT request_access('${clerk}', ARRAY['cashier'], 'Moves to the shop till') id`)).id;
await as(fin);
await throws('only the Owner decides a request', `SELECT decide_access_request('${req}', true)`, /Only the Owner/);
await as(ada);
await db.exec(`SELECT decide_access_request('${req}', true, 'Agreed')`);
await as(sys);
await throws('the roles set must be the roles approved', `SELECT set_user_roles('${clerk}', ARRAY['cashier', 'auditor'], '${req}')`, /exactly the roles approved/);
await db.exec(`SELECT set_user_roles('${clerk}', ARRAY['cashier'], '${req}')`);
ok('request, approve, set: three people, and the role is live', await can(clerk, 'shop_sale', 'create') && (await one(`SELECT status FROM access_requests WHERE id = '${req}'`)).status === 'applied');

// What the app reads.
await as(clerk);
r = (await one(`SELECT fn_my_access() a`)).a;
ok('fn_my_access lists roles, permissions with scope, and the old flags', r.mode === 'roles' && r.roles.map((x) => x.key).join() === 'cashier,staff'
  && r.permissions['shop_sale.create'] === 'own' && r.legacy.admin === false && r.legacy.modules.sales.create === true && r.legacy.modules.invoices.create === false, JSON.stringify(r));

// Second step applies to privileged roles.
await as(null); await db.exec(`UPDATE security_settings SET require_admin_mfa = true`);
await as(fin, 'aal1');
ok('a privileged role does not count without the second step', !(await can(fin, 'journal', 'approve')) && await can(fin, 'leave', 'create'));
await as(fin, 'aal2');
ok('and counts with it', await can(fin, 'journal', 'approve'));
await as(null); await db.exec(`UPDATE security_settings SET require_admin_mfa = false`);

// Invitations.
await as(sys);
await db.exec(`SELECT set_public_signup(false)`);
await db.exec(`CREATE TRIGGER t_new AFTER INSERT ON profiles FOR EACH ROW EXECUTE FUNCTION handle_new_user_role()`);
const signUp = async (email) => { const id = (await one(`INSERT INTO auth.users (email, email_confirmed_at) VALUES ('${email}', now()) RETURNING id`)).id; await db.exec(`INSERT INTO profiles VALUES ('${id}', 'New Person')`); return id; };
await as(null);
try { await signUp('stranger@example.com'); ok('with public sign-up off, an uninvited address is refused', false); }
catch (e) { ok('with public sign-up off, an uninvited address is refused', /invitation only/.test(e.message), e.message); }
await as(sys);
await throws('an invitation cannot carry conflicting roles', `SELECT invite_user('new@example.com', ARRAY['storekeeper', 'ops_manager'])`, /cannot be held/);
const sp = (await one(`INSERT INTO staff_profiles (full_name) VALUES ('Ngozi New') RETURNING id`)).id;
await db.exec(`SELECT invite_user(' New@Example.com ', ARRAY['storekeeper'], '${sp}', '${dept}')`);
await as(null);
const nu = await signUp('new@example.com');
ok('the invited person starts as waiting', (await one(`SELECT role_status s FROM user_roles WHERE user_id = '${nu}'`)).s === 'pending');
await as(nu);
ok('claiming the invitation approves them with the invited roles, department and staff record',
  (await one(`SELECT claim_invitation() v`)).v === true && await can(nu, 'goods_received', 'create')
  && (await one(`SELECT role_status s, department_id d, role FROM user_roles WHERE user_id = '${nu}'`)).d === dept
  && (await one(`SELECT linked_user_id l FROM staff_profiles WHERE id = '${sp}'`)).l === nu);
ok('an invitation is used once', (await one(`SELECT claim_invitation() v`)).v === false);

// Review and emergency.
await as(ada);
const rv = (await one(`SELECT start_access_review() id`)).id;
ok('a review snapshots every active login', Number((await one(`SELECT count(*) c FROM access_review_items WHERE review_id = '${rv}'`)).c) === 9);
await throws('a review cannot be closed with people undecided', `SELECT complete_access_review('${rv}')`, /every person/);
await db.exec(`SELECT decide_access_review_item('${rv}', '${clerk}', false)`);
ok('removing in a review takes the roles away', !(await can(clerk, 'shop_sale', 'create')));
await db.exec(`SELECT decide_access_review_item('${rv}', user_id, true) FROM access_review_items WHERE review_id = '${rv}' AND decision IS NULL; SELECT complete_access_review('${rv}')`);
ok('the review is complete', (await one(`SELECT completed_at c FROM access_reviews WHERE id = '${rv}'`)).c !== null);
await as(sys); await db.exec(`SELECT set_special_accounts('${shared}', '${nu}')`);
await as(nu);
ok('using the emergency account is logged and the Owner is told', (await one(`SELECT log_emergency_use() v`)).v === true
  && Number((await one(`SELECT count(*) c FROM notifications WHERE user_id = '${ada}' AND title = 'Emergency account used'`)).c) === 1);
await as(ada);
ok('role changes are in the audit feed, read by the Owner', (await db.query(`SELECT * FROM fn_audit_feed('access')`)).rows.some((x) => x.table_name === 'rbac_user_roles' && x.subject_name === 'Chidi Clerk'));

// Back to legacy, and rollback.
await as(null);
await db.exec(`SELECT set_access_mode('legacy')`);
r = (await db.query(`SELECT user_id, role FROM user_roles`)).rows;
ok('leaving roles mode restores each old role', r.find((x) => x.user_id === shared).role === 'admin' && r.find((x) => x.user_id === ada).role === 'employee' && (await one(`SELECT is_admin('${shared}') v`)).v === true);
await db.exec(`SELECT set_access_mode('roles')`);
const down = fs.readFileSync(MIG + '../rollbacks/20261227100000_role_model.down.sql', 'utf8');
try { await db.exec(down); ok('rolls back from roles mode', true); } catch (e) { ok('rolls back from roles mode', false, e.message); try { await db.exec('ROLLBACK'); } catch {} }
ok('after rollback the old admin is admin again and assignments are kept', (await one(`SELECT is_admin('${shared}') v`)).v === true && Number((await one(`SELECT count(*) c FROM rbac_user_roles`)).c) > 0);
try { await db.exec(file); ok('applies again after rollback', true); } catch (e) { ok('applies again after rollback', false, e.message); }
done();
