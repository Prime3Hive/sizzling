// 20261229100000_invoice_edit_rules: an issued invoice can be edited until it
// is paid; a paid one needs an admin; a cancelled one stays locked.
import fs from 'fs';
import { boot, bal, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const throws = async (name, sql, re) => { try { await db.exec(sql); ok(name, false, 'no error'); } catch (e) { ok(name, re.test(e.message), e.message.slice(0, 200)); } };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const uid = async (u) => db.exec(`SELECT set_config('test.uid', '${u ?? ''}', false)`);
// The receivables check is for Finance: ask as an admin, then go back to who was signed in.
const agrees = async (back) => { await uid(admin); const d = Number((await one(`SELECT difference d FROM fn_receivables_check()`)).d); await uid(back); return d === 0; };

// Columns production has that the stub leaves out.
await db.exec(`
  ALTER TABLE public.invoices
    ADD COLUMN user_id uuid, ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(), ADD COLUMN created_by uuid,
    ADD COLUMN customer_email text, ADD COLUMN customer_phone text, ADD COLUMN customer_address text,
    ADD COLUMN terms text, ADD COLUMN bank_name text, ADD COLUMN account_number text, ADD COLUMN account_name text;
  ALTER TABLE public.invoice_items
    ADD COLUMN item_details text, ADD COLUMN unit text DEFAULT 'pcs', ADD COLUMN total_price numeric(12,2) DEFAULT 0,
    ADD COLUMN sort_order int DEFAULT 0, ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN product_id uuid;
`);

const admin = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
const admin2 = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
const sales = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
const outsider = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
await db.exec(`INSERT INTO user_roles (user_id, role) VALUES ('${admin}','admin'), ('${admin2}','admin'), ('${sales}','staff'), ('${outsider}','staff');`);

const mk = async (q) => (await one(
  `INSERT INTO invoices (quotation_number, customer_name, issue_date, subtotal, tax_amount, total_amount, invoice_type, user_id)
   VALUES ('${q}','Obi Foods','2026-06-09', 100000, 7500, 107500, 'daily', '${sales}') RETURNING id`)).id;
const issue = async (id, n) => db.exec(`
  INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total_price) VALUES ('${id}','Platter', 2, 50000, 100000);
  UPDATE invoices SET status = 'invoice', invoice_number = '${n}', converted_at = '2026-06-09T10:00:00Z' WHERE id = '${id}';`);
const pay = (id, amt) => db.exec(`INSERT INTO invoice_payments (invoice_id, amount, payment_date, payment_method) VALUES ('${id}', ${amt}, '2026-06-20', 'bank_transfer')`);

const unpaid = await mk('QUO-1'); await issue(unpaid, 'DSI-1');
const part = await mk('QUO-2'); await issue(part, 'DSI-2'); await pay(part, 40000);
const paid = await mk('QUO-3'); await issue(paid, 'DSI-3'); await pay(paid, 107500);
const paid2 = await mk('QUO-4'); await issue(paid2, 'DSI-4'); await pay(paid2, 107500);
const cancelled = await mk('QUO-5'); await db.exec(`UPDATE invoices SET status = 'cancelled' WHERE id = '${cancelled}'`);
const quote = await mk('QUO-6');

const books = fs.readFileSync(MIG + '20261226100000_books_reconcile.sql', 'utf8');
const mine = fs.readFileSync(MIG + '20261229100000_invoice_edit_rules.sql', 'utf8');
const down = fs.readFileSync(MIG + '../rollbacks/20261229100000_invoice_edit_rules.down.sql', 'utf8');
await db.exec(books); ok('books_reconcile applies', true);
const jBefore = (await one(`SELECT count(*) c FROM journal_entries`)).c;
try { await db.exec(mine); ok('migration applies', true); } catch (e) { ok('migration applies', false, e.message + ' @ ' + (e.where || '').slice(0, 300)); process.exit(1); }
try { await db.exec(mine); ok('migration applies a second time', true); } catch (e) { ok('migration applies a second time', false, e.message); }
ok('the migration posts nothing to the ledger', (await one(`SELECT count(*) c FROM journal_entries`)).c === jBefore);

const header = (over = {}) => JSON.stringify({
  customer_name: 'Obi Foods Ltd', subtotal: 200000, tax_amount: 15000, total_amount: 215000, notes: 'Second platter added',
  // Not editable: must be ignored, not applied.
  invoice_number: 'HACK-1', status: 'quotation', invoice_type: 'event', amount_paid: 999999, ...over,
});
const items = (n = 2) => JSON.stringify(Array.from({ length: n }, (_, i) => (
  { description: `Platter ${i + 1}`, quantity: 2, unit_price: 50000, total_price: 100000, sort_order: i, unit: 'lot' })));
const edit = (id, h = header(), it = items(), reason = null) =>
  `SELECT edit_issued_invoice('${id}', '${h}'::jsonb, '${it}'::jsonb, ${reason ? `'${reason}'` : 'NULL'})`;

// ── Writing to the tables directly is refused as before ─────────────────────
await uid(sales);
await throws('a direct update of an issued invoice is still refused', `UPDATE invoices SET total_amount = 1 WHERE id = '${unpaid}'`, /cannot be changed this way/);
await throws('a direct change to its lines is still refused', `DELETE FROM invoice_items WHERE invoice_id = '${unpaid}'`, /cannot be changed this way/);

// ── Issued and unpaid: editable ─────────────────────────────────────────────
const ar0 = await bal(db, '1100');
await db.exec(edit(unpaid));
let r = await one(`SELECT customer_name, total_amount::float t, tax_amount::float v, invoice_number n, status s, invoice_type ty, amount_paid::float p, payment_status ps, notes FROM invoices WHERE id = '${unpaid}'`);
ok('unpaid: the editable fields change', r.customer_name === 'Obi Foods Ltd' && r.t === 215000 && r.v === 15000 && r.notes === 'Second platter added', JSON.stringify(r));
ok('unpaid: number, status, type and payments are left alone', r.n === 'DSI-1' && r.s === 'invoice' && r.ty === 'daily' && r.p === 0 && r.ps === 'unpaid', JSON.stringify(r));
const lines = (await db.query(`SELECT description, sort_order, unit FROM invoice_items WHERE invoice_id = '${unpaid}' ORDER BY sort_order`)).rows;
ok('unpaid: the lines are replaced', lines.length === 2 && lines[0].description === 'Platter 1' && lines[1].unit === 'lot', JSON.stringify(lines));
ok('unpaid: receivables follow the new total', (await bal(db, '1100')) - ar0 === 107500, `moved ${(await bal(db, '1100')) - ar0}`);
const live = await one(`SELECT count(*)::int c FROM journal_entries WHERE source_type = 'invoice' AND source_id = '${unpaid}' AND NOT is_reversed AND reversal_of_id IS NULL`);
ok('unpaid: one live ledger entry, the old one reversed not deleted', live.c === 1);
ok('unpaid: the ledger still agrees with the documents', await agrees(sales));

// The guard is open only inside the edit.
await throws('after an edit, a direct update is refused again', `UPDATE invoices SET total_amount = 1 WHERE id = '${unpaid}'`, /cannot be changed this way/);
await throws('after an edit, a direct line change is refused again', `UPDATE invoice_items SET quantity = 9 WHERE invoice_id = '${unpaid}'`, /cannot be changed this way/);

// An edit that leaves the amounts alone posts nothing.
const jn = (await one(`SELECT count(*) c FROM journal_entries`)).c;
await db.exec(edit(unpaid, JSON.stringify({ notes: 'Deliver to the back gate' })));
ok('a wording-only edit posts nothing to the ledger', (await one(`SELECT count(*) c FROM journal_entries`)).c === jn);

await throws('an edit must leave at least one line', edit(unpaid, header(), '[]'), /at least one line/);
await throws('the total cannot be zero', edit(unpaid, header({ total_amount: 0, tax_amount: 0, subtotal: 0 })), /more than zero/);

await uid(outsider);
await throws('someone with no access to the invoice cannot edit it', edit(unpaid), /don't have access/);
await uid(null);
await throws('nobody signed in cannot edit', edit(unpaid), /Sign in/);

// ── Part paid: editable, but not below what has been received ───────────────
await uid(sales);
await throws('part paid: the total cannot go below what was paid', edit(part, header({ total_amount: 30000, tax_amount: 0, subtotal: 30000 })), /less than what has already been paid/);
r = await one(`SELECT total_amount::float t FROM invoices WHERE id = '${part}'`);
ok('part paid: a refused edit changes nothing', r.t === 107500 && (await one(`SELECT count(*)::int c FROM invoice_items WHERE invoice_id = '${part}'`)).c === 1);
await db.exec(edit(part, header({ total_amount: 40000, tax_amount: 0, subtotal: 40000 }), items(1)));
r = await one(`SELECT total_amount::float t, payment_status ps FROM invoices WHERE id = '${part}'`);
ok('part paid: edited down to what was paid, it becomes paid', r.t === 40000 && r.ps === 'paid', JSON.stringify(r));

// ── Paid: locked until an admin approves ────────────────────────────────────
await throws('paid: staff cannot edit', edit(paid), /paid and is locked/);
await throws('a request needs a reason', `SELECT request_invoice_edit('${paid}', 'typo')`, /at least 10 characters/);
await throws('an unpaid invoice needs no request', `SELECT request_invoice_edit('${unpaid}', 'Customer name was misspelt')`, /does not need approval/);
const req = (await one(`SELECT request_invoice_edit('${paid}', 'Customer name was misspelt') id`)).id;
await throws('one open request at a time', `SELECT request_invoice_edit('${paid}', 'Asking a second time over')`, /already an edit request/);
await throws('a pending request does not unlock the invoice', edit(paid), /paid and is locked/);
await throws('staff cannot approve', `SELECT decide_invoice_edit('${req}', true)`, /Only an admin/);
await uid(admin);
await throws('refusing needs a reason', `SELECT decide_invoice_edit('${req}', false)`, /why the request is refused/);
await db.exec(`SELECT decide_invoice_edit('${req}', true, 'Go ahead')`);
await throws('a request is decided once', `SELECT decide_invoice_edit('${req}', false, 'Changed my mind')`, /already been approved/);
await uid(outsider);
await throws('an approval is for the person who asked', edit(paid), /don't have access|paid and is locked/);
await uid(sales);
await db.exec(edit(paid, header({ total_amount: 215000, tax_amount: 15000, subtotal: 200000 })));
r = await one(`SELECT customer_name c, total_amount::float t, amount_paid::float p, payment_status ps FROM invoices WHERE id = '${paid}'`);
ok('paid: the approved edit is made, and it is part paid against the new total', r.c === 'Obi Foods Ltd' && r.t === 215000 && r.p === 107500 && r.ps === 'partial', JSON.stringify(r));
ok('paid: the approval is used up', (await one(`SELECT status s, used_at IS NOT NULL u FROM invoice_edit_requests WHERE id = '${req}'`)).s === 'used');

// A refused request stays locked.
const req2 = (await one(`SELECT request_invoice_edit('${paid2}', 'Wrong delivery address on it') id`)).id;
await uid(admin);
await db.exec(`SELECT decide_invoice_edit('${req2}', false, 'Raise a credit note instead')`);
await uid(sales);
await throws('paid: a refused request does not unlock', edit(paid2), /paid and is locked/);

// An admin edits a paid invoice directly, with a reason that is kept.
await uid(admin2);
await throws('paid: an admin must say why', edit(paid2), /Say why it is being edited/);
await db.exec(edit(paid2, JSON.stringify({ customer_address: '4 Ogbu Close, Kado' }), items(1), 'Address corrected for the customer'));
r = await one(`SELECT reason, status, requested_by rb, decided_by db FROM invoice_edit_requests WHERE invoice_id = '${paid2}' AND status = 'used'`);
ok('paid: the admin edit and its reason are recorded', r && r.reason === 'Address corrected for the customer' && r.rb === admin2 && r.db === admin2, JSON.stringify(r));
ok('paid: still paid after a wording edit', (await one(`SELECT payment_status ps FROM invoices WHERE id = '${paid2}'`)).ps === 'paid');
await throws('an admin cannot decide their own request', `
  INSERT INTO invoice_edit_requests (id, invoice_id, requested_by, reason) VALUES ('00000000-0000-0000-0000-0000000000aa', '${paid2}', '${admin2}', 'My own request to edit');
  SELECT decide_invoice_edit('00000000-0000-0000-0000-0000000000aa', true);`, /your own request/);
await db.exec(`DELETE FROM invoice_edit_requests WHERE id = '00000000-0000-0000-0000-0000000000aa'`);

// ── Cancelled and quotation ─────────────────────────────────────────────────
await uid(admin);
await throws('cancelled: cannot be edited, even by an admin', edit(cancelled, header(), items(), 'Trying to edit a cancelled one'), /cancelled and cannot be edited/);
await throws('cancelled: cannot be brought back', `UPDATE invoices SET status = 'invoice' WHERE id = '${cancelled}'`, /cannot be brought back/);
await throws('a quotation is not edited through here', edit(quote), /is a quotation/);
await db.exec(`UPDATE invoices SET customer_name = 'Still a quotation' WHERE id = '${quote}'`);
ok('a quotation is still edited directly', (await one(`SELECT customer_name c FROM invoices WHERE id = '${quote}'`)).c === 'Still a quotation');

// A closed month stays closed.
await db.exec(`INSERT INTO period_locks (locked_through, locked_by) VALUES ('2026-06-30', '${admin}')`);
await throws('an invoice in a closed period cannot be edited', edit(unpaid, JSON.stringify({ notes: 'After the close' })), /period that has been closed/);
await db.exec(`DELETE FROM period_locks`);

ok('the books still agree at the end', await agrees(admin));

// ── Rollback ────────────────────────────────────────────────────────────────
try { await db.exec(down); ok('rollback applies', true); } catch (e) { ok('rollback applies', false, e.message); }
await throws('after rollback: an issued invoice is fully locked again', `UPDATE invoices SET notes = 'x' WHERE id = '${unpaid}'`, /cannot be edited/);
await throws('after rollback: the edit function is gone', edit(unpaid), /does not exist/);
try { await db.exec(mine); ok('migration applies again after rollback', true); } catch (e) { ok('migration applies again after rollback', false, e.message); }

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
