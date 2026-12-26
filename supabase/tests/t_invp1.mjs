import fs from 'fs';
import { boot, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const throws = async (name, sql, re) => { try { await db.exec(sql); ok(name, false, 'no error'); } catch (e) { ok(name, re.test(e.message), e.message.slice(0, 200)); } };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const uid = async (u) => db.exec(`SELECT set_config('test.uid', '${u ?? ''}', false)`);

// Columns and tables production has that the stub leaves out.
await db.exec(`
  ALTER TABLE public.invoices
    ADD COLUMN user_id uuid, ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(), ADD COLUMN created_by uuid,
    ADD COLUMN customer_email text, ADD COLUMN customer_phone text, ADD COLUMN customer_address text,
    ADD COLUMN terms text, ADD COLUMN bank_name text, ADD COLUMN account_number text, ADD COLUMN account_name text,
    ADD COLUMN recorded_in_finance boolean DEFAULT false;
  ALTER TABLE public.invoice_items
    ADD COLUMN item_details text, ADD COLUMN unit text DEFAULT 'pcs', ADD COLUMN total_price numeric(12,2) DEFAULT 0,
    ADD COLUMN sort_order int DEFAULT 0, ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN product_id uuid;
  CREATE TABLE public.skus (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, stock_quantity numeric DEFAULT 0);
  CREATE TABLE public.products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sku_id uuid, name text);
  CREATE TABLE public.product_unit_changes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid, changed_at timestamptz);
  ALTER TABLE public.inventory_movements
    ADD COLUMN product_id uuid, ADD COLUMN movement_type text, ADD COLUMN quantity_change numeric,
    ADD COLUMN occurred_on date, ADD COLUMN note text, ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN unit_cost numeric;
`);

const admin = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
const fin = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
const staff = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
await db.exec(`INSERT INTO user_roles (user_id, role) VALUES ('${admin}','admin'), ('${fin}','finance'), ('${staff}','staff');`);

// ── Data as it stands before: issued, cancelled, a quotation with a bad validity ──
const mk = async (q, extra = '', vals = '') => (await one(
  `INSERT INTO invoices (quotation_number, customer_name, issue_date, subtotal, tax_amount, total_amount, invoice_type, user_id${extra})
   VALUES ('${q}','Obi Foods','2026-06-09', 100000, 7500, 107500, 'daily', '${admin}'${vals}) RETURNING id`)).id;
const issued = await mk('QUO-1');
await db.exec(`INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total_price) VALUES ('${issued}','Platter', 2, 50000, 100000);
               UPDATE invoices SET status = 'invoice', invoice_number = 'DSI-1', converted_at = '2026-06-09T10:00:00Z' WHERE id = '${issued}';`);
const paid = await mk('QUO-2');
await db.exec(`UPDATE invoices SET status = 'invoice', invoice_number = 'DSI-2' WHERE id = '${paid}';
               INSERT INTO invoice_payments (invoice_id, amount, payment_date, payment_method) VALUES ('${paid}', 40000, '2026-06-20', 'bank_transfer');`);
const cancelled = await mk('QUO-3');
await db.exec(`UPDATE invoices SET status = 'cancelled' WHERE id = '${cancelled}'`);
const badQuote = await mk('QUO-4', ', valid_until', `, '2026-05-16'`);
const other = await mk('QUO-5');
await db.exec(`INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total_price) VALUES ('${other}','SECRET OTHER LINE', 1, 999, 999)`);

// ── Apply books_reconcile (the lock), then this migration twice ─────────────
const books = fs.readFileSync(MIG + '20261226100000_books_reconcile.sql', 'utf8');
const mine = fs.readFileSync(MIG + '20261226300000_invoicing_inventory_p1.sql', 'utf8');
const down = fs.readFileSync(MIG + '../rollbacks/20261226300000_invoicing_inventory_p1.down.sql', 'utf8');
await db.exec(books); ok('books_reconcile applies', true);
const jBefore = (await one(`SELECT count(*) c FROM journal_entries`)).c;
try { await db.exec(mine); ok('migration applies', true); } catch (e) { ok('migration applies', false, e.message + ' @ ' + (e.where || '').slice(0, 300)); process.exit(1); }
try { await db.exec(mine); ok('migration applies a second time', true); } catch (e) { ok('migration applies a second time', false, e.message); }
ok('the migration posts nothing to the ledger', (await one(`SELECT count(*) c FROM journal_entries`)).c === jBefore);

// ── I5: backfill under the lock ─────────────────────────────────────────────
const d = (await db.query(`SELECT status, issue_date::text i, due_date::text d, payment_terms_days t FROM invoices ORDER BY quotation_number`)).rows;
ok('I5: every document has a due date equal to its issue date', d.every(r => r.d === r.i && r.t === 0), JSON.stringify(d));
ok('I5: issued, part-paid and cancelled documents were backfilled', d.filter(r => r.status !== 'quotation').length === 3);
ok('I5: no document has a due date before its issue date', (await one(`SELECT count(*) c FROM invoices WHERE due_date IS NULL OR due_date < issue_date`)).c === 0);
await throws('I5: the due date of an issued invoice is locked once set', `UPDATE invoices SET due_date = '2026-07-01' WHERE id = '${issued}'`, /cannot be edited \(due_date\)/);
await db.exec(`INSERT INTO invoice_payments (invoice_id, amount, payment_date, payment_method) VALUES ('${paid}', 10000, '2026-06-21', 'cash')`);
ok('I5: a payment still lands on an issued invoice', Number((await one(`SELECT amount_paid a FROM invoices WHERE id = '${paid}'`)).a) === 50000);

// ── I5: date order ──────────────────────────────────────────────────────────
await throws('I5: a new quotation cannot be due before it is issued',
  `INSERT INTO invoices (quotation_number, customer_name, issue_date, due_date, user_id) VALUES ('QUO-X','A','2026-06-09','2026-06-08','${admin}')`, /due date .* cannot be before the issue date/);
await throws('I5: a new quotation cannot be valid until a date before it is issued',
  `INSERT INTO invoices (quotation_number, customer_name, issue_date, valid_until, user_id) VALUES ('QUO-X','A','2026-06-09','2026-05-16','${admin}')`, /Valid until .* cannot be before the issue date/);
await throws('I5: negative terms are refused',
  `INSERT INTO invoices (quotation_number, customer_name, issue_date, payment_terms_days, user_id) VALUES ('QUO-X','A','2026-06-09',-1,'${admin}')`, /negative/);
const q30 = (await one(`INSERT INTO invoices (quotation_number, customer_name, issue_date, payment_terms_days, user_id) VALUES ('QUO-6','A','2026-06-09', 30,'${admin}') RETURNING id, due_date::text d`));
ok('I5: the due date defaults to issue date plus terms', q30.d === '2026-07-09', q30.d);
await db.exec(`UPDATE invoices SET issue_date = '2026-06-12' WHERE id = '${q30.id}'`);
ok('I5: moving a quotation\'s issue date moves its due date', (await one(`SELECT due_date::text d FROM invoices WHERE id = '${q30.id}'`)).d === '2026-07-12');
await throws('I5: an edit cannot put the due date before the issue date', `UPDATE invoices SET due_date = '2026-06-01' WHERE id = '${q30.id}'`, /due date/);
// The old quotation with a bad validity: untouched rows are not re-checked.
await db.exec(`UPDATE invoices SET notes = 'called customer' WHERE id = '${badQuote}'`);
ok('I5: an old quotation with a bad valid-until can still be edited elsewhere', true);
await throws('I5: but its dates cannot be changed to another bad value', `UPDATE invoices SET valid_until = '2026-05-20' WHERE id = '${badQuote}'`, /Valid until/);
await db.exec(`UPDATE invoices SET status = 'cancelled' WHERE id = '${badQuote}'`);
ok('I5: and it can be cancelled', true);

// ── I5 / I11: conversion ────────────────────────────────────────────────────
// Written on an earlier day, converted today: due date counted from today.
await db.exec(`UPDATE invoices SET created_at = now() - interval '40 days', payment_terms_days = 14 WHERE id = '${q30.id}'`);
await db.exec(`UPDATE invoices SET status = 'invoice', invoice_number = 'DSI-6', converted_at = now() WHERE id = '${q30.id}'`);
const conv = await one(`SELECT due_date::text d, ((now() AT TIME ZONE 'Africa/Lagos')::date + 14)::text want FROM invoices WHERE id = '${q30.id}'`);
ok('I5: converting an older quotation counts the due date from the invoice date', conv.d === conv.want, JSON.stringify(conv));
// Saved as a quotation and issued in one step (the New invoice flow), back-dated.
const direct = (await one(`INSERT INTO invoices (quotation_number, customer_name, issue_date, payment_terms_days, due_date, subtotal, total_amount, user_id)
  VALUES ('QUO-7','B', '2026-06-01', 7, '2026-06-08', 1000, 1000, '${admin}') RETURNING id`)).id;
await db.exec(`INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total_price, line_type, discount_type, discount_value, discount_amount)
               VALUES ('${direct}','Jollof', 2, 600, 1000, 'item', 'amount', 200, 200), ('${direct}','Delivery', 1, 0, 0, 'delivery', NULL, 0, 0);
               UPDATE invoices SET status = 'invoice', invoice_number = 'DSI-7', converted_at = now() WHERE id = '${direct}';`);
const dr = await one(`SELECT status, due_date::text d FROM invoices WHERE id = '${direct}'`);
ok('I11: an invoice issued in one step keeps its due date and posts once', dr.status === 'invoice' && dr.d === '2026-06-08'
  && (await one(`SELECT count(*) c FROM journal_entries WHERE source_type = 'invoice' AND source_id = '${direct}' AND NOT is_reversed AND reversal_of_id IS NULL`)).c === 1, JSON.stringify(dr));
await throws('I12: lines of an issued invoice stay locked', `UPDATE invoice_items SET discount_value = 5 WHERE invoice_id = '${direct}'`, /cannot be changed once it is issued/);
await throws('I12: an unknown line type is refused', `INSERT INTO invoice_items (invoice_id, description, line_type) VALUES ('${other}','x','bribe')`, /invoice_items_line_type_check/);
await throws('I12: a percentage discount over 100 is refused', `INSERT INTO invoice_items (invoice_id, description, discount_type, discount_value) VALUES ('${other}','x','percent',150)`, /invoice_items_discount_check/);
ok('I12: existing lines are plain items with no discount', (await one(`SELECT count(*) c FROM invoice_items WHERE invoice_id = '${issued}' AND line_type = 'item' AND discount_amount = 0`)).c === 1);

// ── I9: share links ─────────────────────────────────────────────────────────
await uid(staff);
await throws('I9: someone with no access to invoices cannot make a link', `SELECT * FROM create_invoice_share_link('${issued}')`, /don't have access/);
await uid('');
await throws('I9: nor can a caller who is not signed in', `SELECT * FROM create_invoice_share_link('${issued}')`, /don't have access/);
await uid(fin);
const link = await one(`SELECT * FROM create_invoice_share_link('${issued}')`);
ok('I9: the token is 64 hex characters and is not stored', /^[0-9a-f]{64}$/.test(link.token)
  && (await one(`SELECT count(*) c FROM invoice_share_links WHERE token_hash = '${link.token}'`)).c === 0
  && (await one(`SELECT count(*) c FROM invoice_share_links WHERE id = '${link.link_id}' AND length(token_hash) = 64`)).c === 1);
const link2 = await one(`SELECT * FROM create_invoice_share_link('${issued}')`);
ok('I9: each link has its own token', link2.token !== link.token);
await throws('I9: a cancelled document cannot be sent', `SELECT * FROM create_invoice_share_link('${cancelled}')`, /cancelled document/);

await uid('');   // the customer: not signed in
const shared = (await one(`SELECT get_shared_invoice('${link.token}') j`)).j;
ok('I9: the link returns its invoice', shared?.invoice?.invoice_number === 'DSI-1' && shared.items.length === 1 && shared.items[0].description === 'Platter', JSON.stringify(shared).slice(0, 300));
const text = JSON.stringify(shared);
ok('I9: and nothing from any other invoice', !text.includes('SECRET OTHER LINE') && !text.includes('QUO-5') && !text.includes('DSI-2'));
ok('I9: no internal ids or staff fields are sent', !('id' in shared.invoice) && !('user_id' in shared.invoice) && !('updated_by' in shared.invoice)
  && !('recorded_in_finance' in shared.invoice) && !text.includes(issued) && !text.includes(admin) && !('invoice_id' in shared.items[0]));
ok('I9: the customer-facing fields are there', ['total_amount', 'due_date', 'customer_name', 'tax_amount', 'payment_status'].every(k => k in shared.invoice) && shared.seller?.name === 'Sizzling Spices');
ok('I9: the view is counted', (await one(`SELECT view_count v FROM invoice_share_links WHERE id = '${link.link_id}'`)).v === 1);
const nul = async (t) => (await one(`SELECT get_shared_invoice($1) j`, [t])).j;
ok('I9: an unknown token returns nothing', (await nul('0'.repeat(64))) === null);
ok('I9: a malformed token returns nothing', (await nul('abc')) === null && (await nul(null)) === null && (await nul(link.token.toUpperCase())) === null
  && (await nul(`${link.token}' OR '1'='1`)) === null);
ok('I9: the stored hash is not a token', (await nul((await one(`SELECT token_hash h FROM invoice_share_links WHERE id = '${link.link_id}'`)).h)) === null);
await db.exec(`UPDATE invoice_share_links SET expires_at = now() - interval '1 second' WHERE id = '${link.link_id}'`);
ok('I9: an expired token returns nothing', (await nul(link.token)) === null);
ok('I9: the other link still works', (await nul(link2.token))?.invoice?.invoice_number === 'DSI-1');
await uid(staff);
await throws('I9: someone without access cannot revoke', `SELECT revoke_invoice_share_link('${link2.link_id}')`, /don't have access/);
await uid(fin);
ok('I9: revoking reports one link withdrawn', (await one(`SELECT revoke_invoice_share_link('${link2.link_id}') n`)).n === 1);
await uid('');
ok('I9: a revoked token returns nothing', (await nul(link2.token)) === null);
const priv = await one(`SELECT has_function_privilege('anon', 'public.get_shared_invoice(text)', 'EXECUTE') a,
  has_function_privilege('anon', 'public.create_invoice_share_link(uuid, integer)', 'EXECUTE') b,
  has_function_privilege('anon', 'public.revoke_invoice_share_link(uuid, uuid)', 'EXECUTE') c,
  has_function_privilege('anon', 'public.fn_can_share_invoice(uuid, uuid)', 'EXECUTE') d,
  has_function_privilege('authenticated', 'public.fn_can_share_invoice(uuid, uuid)', 'EXECUTE') e,
  has_table_privilege('anon', 'public.invoice_share_links', 'SELECT') f,
  has_table_privilege('anon', 'public.invoice_sends', 'SELECT') g,
  has_table_privilege('anon', 'public.company_profile', 'SELECT') h,
  has_table_privilege('authenticated', 'public.invoice_share_links', 'INSERT') i,
  has_function_privilege('anon', 'public.fn_stock_item_history(uuid, text, date, date, integer, integer)', 'EXECUTE') j`);
ok('I9: anon may call get_shared_invoice and nothing else, and read no table',
  priv.a === true && [priv.b, priv.c, priv.d, priv.e, priv.f, priv.g, priv.h, priv.i, priv.j].every(v => v === false), JSON.stringify(priv));
// As the anon role itself.
await uid(fin);
const link3 = await one(`SELECT * FROM create_invoice_share_link('${paid}')`);
await uid('');
await db.exec(`SET ROLE anon`);
const asAnon = (await one(`SELECT public.get_shared_invoice('${link3.token}') j`)).j;
ok('I9: as the anon role, a live token works', asAnon?.invoice?.invoice_number === 'DSI-2' && Number(asAnon.invoice.amount_paid) === 50000, JSON.stringify(asAnon).slice(0, 200));
await throws('I9: as the anon role, the links table cannot be read', `SELECT * FROM public.invoice_share_links`, /permission denied/);
await throws('I9: as the anon role, invoices cannot be read through the helper', `SELECT public.fn_can_share_invoice('${issued}', '${admin}')`, /permission denied/);
await db.exec(`RESET ROLE`);

// ── S11: stock history ──────────────────────────────────────────────────────
const sku = (await one(`INSERT INTO skus (name, stock_quantity) VALUES ('Rice', 30) RETURNING id`)).id;
const prod = (await one(`INSERT INTO products (sku_id, name) VALUES ('${sku}', 'Rice') RETURNING id`)).id;
await db.exec(`INSERT INTO inventory_movements (product_id, movement_type, quantity_change, occurred_on, created_at) VALUES
  ('${prod}','purchase', 999, '2026-05-01', '2026-05-01T08:00:00Z'),
  ('${prod}','purchase', 50, '2026-06-01', '2026-06-01T08:00:00Z'),
  ('${prod}','usage', -5, '2026-06-02', '2026-06-02T08:00:00Z'),
  ('${prod}','usage', -10, '2026-06-02', '2026-06-02T18:00:00Z'),
  ('${prod}','sale', -5, '2026-06-03', '2026-06-03T08:00:00Z');
  INSERT INTO product_unit_changes (product_id, changed_at) VALUES ('${prod}', '2026-05-15T00:00:00Z');`);
const h = (await one(`SELECT fn_stock_item_history('${sku}') j`)).j;
ok('S11: balances run back from the stock on hand', h.total === 5 && h.rows.map(r => r.balance).join() === '30,35,45,50,' , JSON.stringify(h.rows.map(r => [r.occurred_on, r.balance])));
ok('S11: movements before the unit change are marked and left out', h.rows[4].is_old === true && h.rows[4].balance === null && Number(h.total_in) === 50 && Number(h.total_out) === 20);
const p2 = (await one(`SELECT fn_stock_item_history('${sku}', NULL, NULL, NULL, 2, 2) j`)).j;
ok('S11: page 2 carries the right balances', p2.rows.length === 2 && p2.rows.map(r => r.balance).join() === '45,50' && p2.total === 5, JSON.stringify(p2.rows.map(r => r.balance)));
const fu = (await one(`SELECT fn_stock_item_history('${sku}', 'usage', '2026-06-02', '2026-06-02') j`)).j;
ok('S11: filters apply on the server and keep true balances', fu.total === 2 && fu.all_total === 5 && fu.rows.map(r => r.balance).join() === '35,45' && Number(fu.total_out) === 15);
ok('S11: the chart has one closing balance per day', JSON.stringify(h.chart) === JSON.stringify([{ date: '2026-06-01', balance: 50 }, { date: '2026-06-02', balance: 35 }, { date: '2026-06-03', balance: 30 }]), JSON.stringify(h.chart));

// ── Down ────────────────────────────────────────────────────────────────────
try { await db.exec(down); ok('down applies', true); } catch (e) { ok('down applies', false, e.message); }
try { await db.exec(down); ok('down applies a second time', true); } catch (e) { ok('down applies a second time', false, e.message); }
await throws('down: the customer link function is gone', `SELECT get_shared_invoice('${link.token}')`, /does not exist/);
ok('down: due dates and line columns are kept', (await one(`SELECT count(*) c FROM invoices WHERE due_date IS NOT NULL`)).c > 0
  && (await one(`SELECT count(*) c FROM invoice_items WHERE discount_type = 'amount'`)).c === 1);
await db.exec(`UPDATE invoices SET due_date = '2020-01-01' WHERE id = '${other}'`);
ok('down: the date rule is off', true);
await db.exec(`UPDATE invoices SET due_date = issue_date WHERE id = '${other}'`);
try { await db.exec(mine); ok('the migration applies again after the down', true); } catch (e) { ok('the migration applies again after the down', false, e.message); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
