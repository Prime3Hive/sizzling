// 20261227200000_approval_engine: the approval rule, the holes closed in every mode, and each workflow.
import fs from 'fs';
import { bootAccess, MIG } from './access_setup.mjs';
const { db, one, as, mkUser, ok, throws, done } = await bootAccess();
await db.exec(`
  ALTER TABLE expenses ADD COLUMN created_by uuid, ADD COLUMN submitted_by uuid;
  DROP TRIGGER trg_auto_post_expense ON expenses;  -- posting is not what this file tests
  ALTER TABLE payables ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN created_by uuid, ADD COLUMN description text;
  ALTER TABLE inventory_movements ADD COLUMN movement_type text, ADD COLUMN note text, ADD COLUMN created_by uuid;
  CREATE TABLE staff_leave_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, status varchar DEFAULT 'pending', responded_by uuid, responded_at timestamptz);
  CREATE TABLE attendance_weeks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text DEFAULT 'draft', prepared_by uuid, submitted_by uuid, reviewed_by uuid);
  CREATE TABLE inventory_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, status varchar DEFAULT 'pending', approved_by uuid, approved_at timestamptz);
  CREATE TABLE production_runs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text DEFAULT 'submitted', recorded_by uuid, decided_by uuid);
  CREATE TABLE lpos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), lpo_number text, supplier_name text, payee_id uuid, status text DEFAULT 'draft', total_amount numeric(14,2), created_by uuid, created_at timestamptz DEFAULT now());
  CREATE TABLE lpo_receipts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), lpo_id uuid REFERENCES lpos(id), received_by uuid);
  ALTER TABLE lpos ENABLE ROW LEVEL SECURITY; ALTER TABLE lpo_receipts ENABLE ROW LEVEL SECURITY;
  CREATE POLICY lpos_all ON lpos FOR ALL TO authenticated USING (true) WITH CHECK (true);
  CREATE TABLE credit_notes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), amount numeric(14,2), created_by uuid);
  CREATE FUNCTION public.record_stock_movements(p_lines jsonb, p_movement_type text, p_note text DEFAULT NULL, p_occurred_on date DEFAULT current_date,
      p_transaction_type text DEFAULT NULL, p_reference_type text DEFAULT 'manual', p_reference_id uuid DEFAULT NULL) RETURNS integer LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO public.inventory_movements (movement_type, reference_type, note, created_by) SELECT p_movement_type, p_reference_type, p_note, auth.uid() FROM jsonb_array_elements(p_lines); RETURN jsonb_array_length(p_lines); END $$;
`);
await db.exec(fs.readFileSync(MIG + '20261227100000_role_model.sql', 'utf8'));
const dept = (await one(`INSERT INTO departments (name) VALUES ('Kitchen') RETURNING id`)).id;
const shared = await mkUser('admin', 'Sizzling Spices');
const owner = await mkUser('employee', 'Ada Owner');
const sys = await mkUser('employee', 'Sam Sysadmin');
const fin = await mkUser('employee', 'Fola Finance');
const acc = await mkUser('employee', 'Aisha Accounts');
const ops = await mkUser('manager', 'Obi Ops');
const store = await mkUser('employee', 'Stan Store');
const proc = await mkUser('employee', 'Peju Procurement');
const hr = await mkUser('hr', 'Hauwa HR');
const head = await mkUser('employee', 'Halima Head', 'approved', dept);
const cook = await mkUser('employee', 'Chidi Cook', 'approved', dept);
await as(shared);
for (const [u, r] of [[owner, 'owner'], [sys, 'sysadmin'], [fin, 'finance_manager'], [acc, 'accounts_officer'], [ops, 'ops_manager'], [store, 'storekeeper'], [proc, 'procurement_officer'], [hr, 'hr_officer']])
  await db.exec(`SELECT set_user_roles('${u}', ARRAY['${r}'])`);
await db.exec(`SELECT set_department_head('${dept}', '${head}')`);

const file = fs.readFileSync(MIG + '20261227200000_approval_engine.sql', 'utf8');
for (const n of [1, 2]) {
  try { await db.exec(file); ok(`applies (run ${n})`, true); }
  catch (e) { ok(`applies (run ${n})`, false, e.message + ' @ ' + (e.where || '').slice(0, 300)); process.exit(1); }
}
const may = async (u, res, amt, prep) => (await one(`SELECT fn_may_approve('${u}', '${res}', ${amt ?? 'NULL'}, ${prep ? `'${prep}'` : 'NULL'}) v`)).v;

// The rule.
ok('nobody approves what they prepared, the Owner included', !(await may(owner, 'expense', 5000, owner)).ok && /other than the person/.test((await may(owner, 'expense', 5000, owner)).reason));
ok('a department head approves their own team up to tier 1', (await may(head, 'expense', 90000, cook)).ok && !(await may(head, 'expense', 90000, store)).ok);
let v = await may(head, 'expense', 250000, cook);
ok('above tier 1 it needs the Finance Manager', !v.ok && v.tier === 2 && /Finance Manager/.test(v.reason), JSON.stringify(v));
ok('Finance Manager up to a million; the Owner above', (await may(fin, 'expense', 1000000, cook)).ok && !(await may(fin, 'expense', 1000001, cook)).ok && (await may(owner, 'expense', 5000000, cook)).ok);
ok('a purchase order above the Operations Manager\'s limit goes to the Owner, not Finance', (await may(ops, 'purchase_order', 100000, proc)).ok
  && !(await may(ops, 'purchase_order', 400000, proc)).ok && !(await may(fin, 'purchase_order', 400000, proc)).ok && (await may(owner, 'purchase_order', 400000, proc)).ok);
await as(fin);
await db.exec(`SELECT set_delegation('${acc}', current_date, current_date + 7, 'On leave')`);
v = await may(acc, 'expense', 500000, cook);
ok('a stand-in carries the approver\'s authority and is marked', v.ok && v.delegated_from === fin, JSON.stringify(v));
ok('but not for something the approver prepared', !(await may(acc, 'expense', 500000, fin)).ok);
await as(fin); await db.exec(`SELECT cancel_delegation(id) FROM approval_delegations`);
ok('a cancelled stand-in has none', !(await may(acc, 'expense', 500000, cook)).ok);

// Holes closed in every mode (still legacy here).
const exp = async (extra = '') => (await one(`INSERT INTO expenses (date, category, payment_method, amount, amount_minor, description, status, created_by, source, receipt_path ${extra ? ', ' + extra.split('=')[0] : ''})
  VALUES (current_date, 'Utilities', 'cash', 2000, 200000, 'Gas', 'approved', auth.uid(), 'capture', 'r.jpg' ${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING id, status, approved_by`));
await as(cook);
let e = await exp();
ok('legacy: an expense saved as approved by a non-approver is made pending', e.status === 'pending' && e.approved_by === null, JSON.stringify(e));
await as(shared);
e = await exp();
ok('legacy: an admin\'s own entry is still approved, and now stamped', e.status === 'approved' && e.approved_by === shared);
ok('legacy: it is recorded as outside the new rules', (await one(`SELECT within_rules w FROM approval_records WHERE record_id = '${e.id}'`)).w === false);
await as(cook);
r0: {
  const l = (await one(`INSERT INTO staff_leave_requests (user_id, status) VALUES ('${cook}', 'approved') RETURNING status`)).status;
  ok('leave cannot be inserted already approved', l === 'pending');
}
const sr = (await one(`INSERT INTO inventory_requests (user_id) VALUES ('${cook}') RETURNING id`)).id;
await throws('a requester cannot approve their own stock request', `UPDATE inventory_requests SET status = 'approved' WHERE id = '${sr}'`, /permission to decide stock requests/);
await db.exec(`GRANT USAGE ON SCHEMA public, auth TO authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON lpos, lpo_receipts TO authenticated;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated`);
const asRole = async (u, sql) => { await as(u); await db.exec('SET ROLE authenticated'); try { return await db.query(sql); } finally { await db.exec('RESET ROLE'); } };
try { await asRole(cook, `INSERT INTO lpos (lpo_number, total_amount) VALUES ('X', 1)`); ok('plain staff can no longer write purchase orders', false); }
catch (er) { ok('plain staff can no longer write purchase orders', /row-level security/.test(er.message), er.message); }
ok('a manager still can', (await asRole(ops, `INSERT INTO lpos (lpo_number, total_amount) VALUES ('LPO-0', 1) RETURNING created_by`)).rows[0].created_by === ops);

// Shadow: nothing refused, breaches noted.
await as(shared); await db.exec(`SELECT set_access_mode('shadow')`);
const lv = (await one(`INSERT INTO staff_leave_requests (user_id) VALUES ('${shared}') RETURNING id`)).id;
await db.exec(`UPDATE staff_leave_requests SET status = 'approved' WHERE id = '${lv}'`);
ok('shadow: approving your own leave goes through', (await one(`SELECT status s, responded_by r FROM staff_leave_requests WHERE id = '${lv}'`)).r === shared);
ok('shadow: and is noted', (await db.query(`SELECT * FROM access_shadow_log WHERE check_key = 'rule:leave:approve'`)).rows.length === 1);

// Roles mode.
await as(null); await db.exec(`SELECT set_access_mode('roles')`);

// Expenses.
await as(fin);
e = await exp();
ok('roles: an approver\'s own entry waits for someone else', e.status === 'pending');
await throws('roles: and they cannot approve it themselves', `UPDATE expenses SET status = 'approved' WHERE id = '${e.id}'`, /other than the person who prepared/);
await as(owner);
await db.exec(`UPDATE expenses SET status = 'approved' WHERE id = '${e.id}'`);
ok('roles: another approver can, and it is recorded with preparer and approver',
  (await one(`SELECT prepared_by p, approved_by a, within_rules w FROM approval_records WHERE record_id = '${e.id}'`)).p === fin
  && (await one(`SELECT approved_by a FROM approval_records WHERE record_id = '${e.id}'`)).a === owner);
await as(acc);
const big = (await one(`INSERT INTO expenses (date, category, payment_method, amount, amount_minor, description, status, created_by, source, receipt_path) VALUES (current_date, 'Utilities', 'cash', 2500000, 250000000, 'Generator', 'pending', auth.uid(), 'capture', 'r.jpg') RETURNING id`)).id;
await as(fin);
await throws('roles: an expense above the Finance Manager\'s limit needs the Owner', `UPDATE expenses SET status = 'approved' WHERE id = '${big}'`, /above your approval limit.*Owner/);
await as(null);
e = await one(`INSERT INTO expenses (date, category, payment_method, amount, amount_minor, description, status, source) VALUES (current_date, 'Utilities', 'cash', 10, 1000, 'GRN', 'approved', 'grn') RETURNING status`);
ok('system expenses (goods received, imports) are untouched', e.status === 'approved');

// Leave, attendance, stock request, production.
await as(cook); const l2 = (await one(`INSERT INTO staff_leave_requests (user_id) VALUES ('${cook}') RETURNING id`)).id;
await as(fin); await throws('roles: Finance cannot approve leave', `UPDATE staff_leave_requests SET status = 'approved' WHERE id = '${l2}'`, /permission to approve/);
await as(head); await db.exec(`UPDATE staff_leave_requests SET status = 'approved' WHERE id = '${l2}'`);
ok('roles: the department head approves their team\'s leave', (await one(`SELECT responded_by r FROM staff_leave_requests WHERE id = '${l2}'`)).r === head);
await as(null); const wk = (await one(`INSERT INTO attendance_weeks (status, prepared_by, submitted_by) VALUES ('submitted', '${head}', '${head}') RETURNING id`)).id;
await as(head); await throws('roles: the person who submitted a week cannot approve it', `UPDATE attendance_weeks SET status = 'approved' WHERE id = '${wk}'`, /other than the person who prepared/);
await as(ops); await db.exec(`UPDATE inventory_requests SET status = 'approved' WHERE id = '${sr}'`);
await throws('roles: the approver of a stock request cannot issue it', `UPDATE inventory_requests SET status = 'fulfilled' WHERE id = '${sr}'`, /cannot also issue/);
await as(store); await db.exec(`UPDATE inventory_requests SET status = 'fulfilled' WHERE id = '${sr}'`);
ok('roles: the storekeeper issues it; all three hands are stored', JSON.stringify(await one(`SELECT user_id u, approved_by a, fulfilled_by f FROM inventory_requests WHERE id = '${sr}'`)) === JSON.stringify({ u: cook, a: ops, f: store }));
await as(null); const run = (await one(`INSERT INTO production_runs (recorded_by) VALUES ('${ops}') RETURNING id`)).id;
await as(ops); await throws('roles: production cannot be approved by its recorder', `UPDATE production_runs SET status = 'approved' WHERE id = '${run}'`, /other than the person who prepared/);

// Purchasing.
await as(proc);
const po = (await one(`INSERT INTO lpos (lpo_number, supplier_name, total_amount, approved_by) VALUES ('LPO-1', 'Market', 80000, auth.uid()) RETURNING id, approved_by`));
ok('an approval stamp sent with a new order is ignored', po.approved_by === null);
await throws('roles: an unapproved order cannot be sent', `UPDATE lpos SET status = 'sent' WHERE id = '${po.id}'`, /has not been approved/);
await db.exec(`UPDATE lpos SET approved_by = '${proc}' WHERE id = '${po.id}'`);
ok('nor can the stamp be written directly', (await one(`SELECT approved_by a FROM lpos WHERE id = '${po.id}'`)).a === null);
await throws('roles: its creator cannot approve it', `SELECT decide_lpo('${po.id}', true)`, /permission to approve purchase orders/);
await as(ops);
ok('the waiting list shows it to the Operations Manager with amount, preparer and tier',
  (await db.query(`SELECT * FROM fn_my_approvals()`)).rows.some((x) => x.kind === 'purchase_order' && x.record_id === po.id && Number(x.amount) === 80000 && x.tier === 1 && x.preparer_name === 'Peju Procurement' && x.can_decide));
await db.exec(`SELECT decide_lpo('${po.id}', true, 'Go ahead')`);
await as(proc); await db.exec(`UPDATE lpos SET status = 'sent' WHERE id = '${po.id}'`);
await throws('roles: the person who raised the order cannot receive the goods', `INSERT INTO lpo_receipts (lpo_id) VALUES ('${po.id}')`, /other than the person who raised/);
await as(store);
ok('roles: the storekeeper receives, stamped by the database', (await one(`INSERT INTO lpo_receipts (lpo_id, received_by) VALUES ('${po.id}', '${proc}') RETURNING received_by`)).received_by === store);
await as(proc);
const po2 = (await one(`INSERT INTO lpos (lpo_number, total_amount) VALUES ('LPO-2', 400000) RETURNING id`)).id;
await as(ops); await throws('roles: an order above the Operations Manager\'s limit', `SELECT decide_lpo('${po2}', true)`, /above your approval limit/);
await throws('a refusal needs a reason', `SELECT decide_lpo('${po2}', false, '')`, /Say why/);
await as(owner); await db.exec(`SELECT decide_lpo('${po2}', true)`);
await as(proc); await db.exec(`UPDATE lpos SET total_amount = 900000 WHERE id = '${po2}'`);
ok('changing the total after approval takes the approval away', (await one(`SELECT approved_by a FROM lpos WHERE id = '${po2}'`)).a === null);

// Payroll.
await as(hr);
const pr = (await one(`INSERT INTO payroll_records (user_id, net_pay, approved_by) VALUES (auth.uid(), 150000, auth.uid()) RETURNING id, approved_by`));
ok('payroll starts unapproved whatever is sent', pr.approved_by === null);
await as(fin);
await throws('roles: payroll cannot be paid before the Owner approves it', `UPDATE payroll_records SET status = 'paid' WHERE id = '${pr.id}'`, /approved by the Owner/);
await throws('roles: Finance cannot approve payroll', `SELECT approve_payroll(ARRAY['${pr.id}']::uuid[])`, /permission to approve payroll/);
await as(owner);
ok('the Owner approves it', (await one(`SELECT approve_payroll(ARRAY['${pr.id}']::uuid[]) n`)).n === 1);
await throws('roles: the approver cannot also pay', `UPDATE payroll_records SET status = 'paid' WHERE id = '${pr.id}'`, /person who approved it/);
await as(hr);
await throws('roles: the preparer cannot pay', `UPDATE payroll_records SET status = 'paid' WHERE id = '${pr.id}'`, /person who prepared it/);
await as(acc); await db.exec(`UPDATE payroll_records SET status = 'paid' WHERE id = '${pr.id}'`);
ok('roles: prepared, approved and paid by three people', JSON.stringify(await one(`SELECT user_id u, approved_by a, paid_by p FROM payroll_records WHERE id = '${pr.id}'`)) === JSON.stringify({ u: hr, a: owner, p: acc }));

// Supplier payment.
await as(null); const bill = (await one(`INSERT INTO payables (supplier, amount_minor, created_by) VALUES ('Market', 30000000, '${acc}') RETURNING id`)).id;
await as(acc); await throws('roles: a bill is not paid before it is approved', `UPDATE payables SET status = 'paid', payment_method = 'bank' WHERE id = '${bill}'`, /approved before it is paid/);
await throws('roles: its preparer cannot approve it', `SELECT approve_payable('${bill}')`, /permission to approve supplier payments/);
await as(fin); await db.exec(`SELECT approve_payable('${bill}')`);
ok('roles: Finance approves the payment', (await one(`SELECT approved_by a FROM payables WHERE id = '${bill}'`)).a === fin);

// Journals.
const lines = `'[{"code":"5400","debit":5000,"credit":0,"desc":"x"},{"code":"1000","debit":0,"credit":5000,"desc":"x"}]'::jsonb`;
await as(acc);
await throws('roles: a journal typed straight into the ledger is refused', `INSERT INTO journal_entries (memo, source_type, created_by) VALUES ('direct', 'manual', auth.uid())`, /prepared, then posted/);
await throws('a journal must balance', `SELECT submit_journal(current_date, 'Bad', '[{"code":"5400","debit":5,"credit":0},{"code":"1000","debit":0,"credit":4}]'::jsonb)`, /does not balance/);
const jr = (await one(`SELECT submit_journal(current_date, 'Reclass stationery', ${lines}) id`)).id;
ok('preparing a journal posts nothing', Number((await one(`SELECT count(*) c FROM journal_entries WHERE source_id = '${jr}'`)).c) === 0);
await throws('roles: the Accounts Officer cannot approve journals', `SELECT decide_journal('${jr}', true)`, /permission to approve journals/);
await as(sys); await throws('roles: nor can the System Administrator', `SELECT decide_journal('${jr}', true)`, /permission to approve journals/);
await as(fin); await db.exec(`SELECT decide_journal('${jr}', true)`);
ok('roles: approval by the Finance Manager posts it', Number((await one(`SELECT count(*) c FROM journal_entries WHERE source_id = '${jr}' AND source_type = 'manual'`)).c) === 1
  && (await one(`SELECT status s FROM journal_requests WHERE id = '${jr}'`)).s === 'posted');
const jr2 = (await one(`SELECT submit_journal(current_date, 'My own', ${lines}) id`)).id;
await throws('roles: the Finance Manager cannot approve a journal they prepared', `SELECT decide_journal('${jr2}', true)`, /other than the person who prepared/);

// Stock corrections.
await as(store);
await throws('roles: a correction posted directly is refused', `SELECT record_stock_movements('[{"sku":"a","qty":-3}]'::jsonb, 'adjustment', 'Spoilt in the cold room')`, /requested, then posted/);
await throws('a correction needs a reason', `SELECT request_stock_adjustment('[{"sku":"a","qty":-3}]'::jsonb, 'bad')`, /at least 10 characters/);
const adj = (await one(`SELECT request_stock_adjustment('[{"sku":"a","qty":-3}]'::jsonb, 'Spoilt in the cold room', current_date, '3 kg beef written off') id`)).id;
await throws('roles: the storekeeper cannot approve corrections', `SELECT decide_stock_adjustment('${adj}', true)`, /permission to approve stock corrections/);
await as(ops); await db.exec(`SELECT decide_stock_adjustment('${adj}', true)`);
ok('roles: approval by the Operations Manager posts it to stock', Number((await one(`SELECT count(*) c FROM inventory_movements WHERE movement_type = 'adjustment'`)).c) === 1);
await db.exec(`SELECT record_stock_movements('[{"sku":"a","qty":5}]'::jsonb, 'usage')`);
ok('ordinary stock movements are not affected', Number((await one(`SELECT count(*) c FROM inventory_movements WHERE movement_type = 'usage'`)).c) === 1);

// Credit notes.
await as(acc); await throws('roles: an Accounts Officer cannot issue a credit note', `INSERT INTO credit_notes (amount) VALUES (20000)`, /permission to approve/);
await as(fin); await db.exec(`INSERT INTO credit_notes (amount) VALUES (20000)`);
await throws('roles: a large credit note needs the Owner', `INSERT INTO credit_notes (amount) VALUES (3000000)`, /above your approval limit/);

// Escalation.
await as(null);
await db.exec(`UPDATE expenses SET created_at = now() - interval '5 days' WHERE id = '${big}'`);
ok('an expense waiting past the limit escalates once', (await one(`SELECT escalate_approvals() n`)).n >= 1 && (await one(`SELECT escalate_approvals() n`)).n === 0);
ok('the next tier and the preparer are told', Number((await one(`SELECT count(*) c FROM notifications WHERE related_id = '${big}' AND user_id IN ('${owner}', '${acc}')`)).c) === 2);

// Rollback, then forward.
const down = fs.readFileSync(MIG + '../rollbacks/20261227200000_approval_engine.down.sql', 'utf8');
try { await db.exec(down); ok('rolls back', true); } catch (er) { ok('rolls back', false, er.message); try { await db.exec('ROLLBACK'); } catch {} }
ok('the approval history is kept', Number((await one(`SELECT count(*) c FROM approval_records`)).c) > 5);
try { await db.exec(down); ok('a second rollback refuses', false); } catch (er) { try { await db.exec('ROLLBACK'); } catch {} ok('a second rollback refuses', /nothing to roll back/.test(er.message), er.message); }
try { await db.exec(file); ok('applies again after rollback', true); } catch (er) { ok('applies again after rollback', false, er.message); }
done();
