import fs from 'fs';
import { boot, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const throws = async (name, sql, re) => { try { await db.exec(sql); ok(name, false, 'no error'); } catch (e) { ok(name, re.test(e.message), e.message.slice(0, 160)); } };
const one = async (sql) => (await db.query(sql)).rows[0];
// Extra stubs this migration touches.
await db.exec(`
  ALTER TABLE invoices ADD COLUMN customer_email text, ADD COLUMN customer_phone text, ADD COLUMN customer_address text, ADD COLUMN created_at timestamptz DEFAULT now();
  ALTER TABLE sales ADD COLUMN customer_email text, ADD COLUMN created_at timestamptz DEFAULT now();
  CREATE FUNCTION public.fn_is_approved_user(_user_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT _user_id IS NOT NULL AND EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id AND role_status = 'approved') $$;
  CREATE FUNCTION public.fn_has_module_permission(u uuid, m text, a text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.is_admin(u) $$;
  CREATE TABLE payees (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE, kind text DEFAULT 'supplier', phone text, tin text, notes text, is_active boolean DEFAULT true);
  ALTER TABLE expenses ADD COLUMN payee_id uuid;
  CREATE TABLE lpos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), supplier_name text, payee_id uuid REFERENCES payees(id) ON DELETE SET NULL);
  CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, category text, price numeric NOT NULL DEFAULT 0, item_class text NOT NULL DEFAULT 'raw_material',
    CONSTRAINT products_item_class_check CHECK (item_class IN ('raw_material','finished_good','semi_finished')));
`);
const admin = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
const staff = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
await db.exec(`INSERT INTO user_roles (user_id, role) VALUES ('${admin}','admin'), ('${staff}','staff')`);

for (const f of ['20261226100000_books_reconcile.sql', '20261226500000_master_data.sql', '20261226500000_master_data.sql']) {
  try { await db.exec(fs.readFileSync(MIG + f, 'utf8')); ok('applies ' + f, true); }
  catch (e) { ok('applies ' + f, false, e.message + ' @ ' + (e.where || '').slice(0, 200)); process.exit(1); }
}

// Documents as they are today: free-text customers.
const mk = async (name, date, total, extra = '') => {
  const id = (await one(`INSERT INTO invoices (quotation_number, customer_name, issue_date, total_amount, tax_amount ${extra ? ', customer_phone' : ''}) VALUES ('Q', '${name}', '${date}', ${total}, 0 ${extra ? `, '${extra}'` : ''}) RETURNING id`)).id;
  await db.exec(`UPDATE invoices SET status = 'invoice', invoice_number = 'EVI-' || substr('${id}', 1, 6) WHERE id = '${id}'`);
  return id;
};
const a1 = await mk('National Judicial Council', '2026-03-01', 100000, '08030000000');
const a2 = await mk('national  judicial council', '2026-04-01', 50000);
const b1 = await mk('NJC', '2026-05-01', 30000);
await mk('Walk-in Customer', '2026-05-02', 5000);
await mk('Sales Report — 2026-12-21', '2026-12-21', 266600);
await db.exec(`INSERT INTO sales (sale_number, sale_date, total_amount, customer_name) VALUES ('S1', '2026-05-03', 1000, 'NJC')`);

await throws('staff cannot build the customer list', `SELECT set_config('test.uid', '${staff}', false); SELECT * FROM build_customers_from_documents()`, /Only Finance/);
await db.exec(`SELECT set_config('test.uid', '${admin}', false)`);
let r = await one(`SELECT * FROM build_customers_from_documents()`);
ok('builds real customers only, one per name ignoring case and spacing', r.customers_created === 2 && r.invoices_linked === 3 && r.sales_linked === 1, JSON.stringify(r));
ok('walk-ins and sales reports are not customers', Number((await one(`SELECT count(*) c FROM invoices WHERE customer_id IS NULL`)).c) === 2);
r = await one(`SELECT * FROM build_customers_from_documents()`);
ok('building again creates nothing', r.customers_created === 0 && r.invoices_linked === 0);
ok('linking a customer works on issued (locked) invoices', (await one(`SELECT customer_id FROM invoices WHERE id = '${a1}'`)).customer_id !== null);

const full = (await one(`SELECT id FROM customers WHERE name ILIKE 'national%'`)).id;
const njc = (await one(`SELECT id FROM customers WHERE name = 'NJC'`)).id;
await throws('cannot merge a customer into itself', `SELECT merge_customers('${full}', ARRAY['${full}']::uuid[])`, /cannot also be merged/);
const merged = (await one(`SELECT merge_customers('${full}', ARRAY['${njc}']::uuid[]) n`)).n;
const kept = await one(`SELECT payer_aliases FROM customers WHERE id = '${full}'`);
ok('merge moves documents and keeps the old name as an alias', merged === 1
  && Number((await one(`SELECT count(*) c FROM invoices WHERE customer_id = '${full}'`)).c) === 3
  && Number((await one(`SELECT count(*) c FROM sales WHERE customer_id = '${full}'`)).c) === 1
  && kept.payer_aliases.includes('NJC'), JSON.stringify(kept));
ok('the merged record is retired, not deleted', (await one(`SELECT merged_into, is_active FROM customers WHERE id = '${njc}'`)).merged_into === full);
await mk('NJC', '2026-06-01', 10000);
r = await one(`SELECT * FROM build_customers_from_documents()`);
ok('a later document under the old name links to the surviving customer', r.customers_created === 0 && r.invoices_linked === 1, JSON.stringify(r));

// Statement of account
await db.exec(`INSERT INTO invoice_payments (invoice_id, amount, payment_date, payment_method) VALUES ('${a1}', 100000, '2026-03-15', 'bank_transfer'), ('${a2}', 20000, '2026-04-20', 'bank_transfer');
               SELECT issue_credit_note('${b1}', 5000, 'Five packs short on delivery', '2026-05-10');`);
const st = (await db.query(`SELECT entry_date::text d, kind, debit, credit, balance FROM fn_customer_statement('${full}', '2026-04-01', '2026-12-31')`)).rows;
ok('statement opens with the balance brought forward', st[0].kind === 'brought_forward' && Number(st[0].balance) === 0, JSON.stringify(st[0]));
ok('statement runs in date order with a running balance', st.map(x => x.kind).join(',') === 'brought_forward,invoice,payment,invoice,credit_note,invoice'
  && Number(st[st.length - 1].balance) === 50000 - 20000 + 30000 - 5000 + 10000, JSON.stringify(st.map(x => [x.d, x.kind, x.balance])));
const owed = Number((await one(`SELECT sum(total_amount - amount_paid - amount_credited) v FROM invoices WHERE customer_id = '${full}' AND status = 'invoice'`)).v);
ok('statement closing balance equals what the invoices say is owed', Number(st[st.length - 1].balance) === owed, `${owed}`);
await throws('staff cannot read a statement', `SELECT set_config('test.uid', '${staff}', false); SELECT * FROM fn_customer_statement('${full}', '2026-01-01', '2026-12-31')`, /do not have access/);
await db.exec(`SELECT set_config('test.uid', '${admin}', false)`);

// Suppliers
const m1 = (await one(`INSERT INTO payees (name) VALUES ('Market') RETURNING id`)).id;
const m2 = (await one(`INSERT INTO payees (name) VALUES ('MARKETS') RETURNING id`)).id;
await db.exec(`INSERT INTO lpos (supplier_name, payee_id) VALUES ('x', '${m2}'); UPDATE expenses SET payee_id = '${m2}' WHERE false;`);
await throws('an LPO needs a supplier record', `INSERT INTO lpos (supplier_name) VALUES ('Market, Zartech')`, /Choose the supplier/);
ok('an LPO takes the record spelling', (await one(`SELECT supplier_name s FROM lpos LIMIT 1`)).s === 'MARKETS');
ok('merge suppliers', (await one(`SELECT merge_payees('${m1}', ARRAY['${m2}']::uuid[]) n`)).n === 1
  && (await one(`SELECT supplier_name s, payee_id p FROM lpos LIMIT 1`)).s === 'Market'
  && Number((await one(`SELECT count(*) c FROM payees`)).c) === 1);

// Items, tax codes, bundles
const p = async (name, cls = 'finished_good') => (await one(`INSERT INTO products (name, item_class, price) VALUES ('${name}', '${cls}', 100) RETURNING id, tax_code, price_includes_vat, pack_quantity`));
const samosa = await p('Beef Samosa'); const puffs = await p('Blazing Puffs'); const combo = await p('Combo 1,700'); const platter = await p('Large Platter');
ok('new items default to standard VAT, price including VAT, pack of 1', samosa.tax_code === 'STD' && samosa.price_includes_vat === true && Number(samosa.pack_quantity) === 1);
await p('Foil Paper', 'packaging'); await p('Delivery', 'service'); ok('packaging and service item types are accepted', true);
await throws('an unknown tax code is refused', `UPDATE products SET tax_code = 'VAT20' WHERE id = '${samosa.id}'`, /foreign key/);
await db.exec(`INSERT INTO product_bundle_items VALUES ('${combo.id}', '${samosa.id}', 1), ('${combo.id}', '${puffs.id}', 4)`);
await throws('a bundle cannot contain a bundle', `INSERT INTO product_bundle_items VALUES ('${platter.id}', '${combo.id}', 1)`, /cannot contain another bundle/);
await throws('a component cannot become a bundle', `INSERT INTO product_bundle_items VALUES ('${samosa.id}', '${puffs.id}', 1)`, /part of a bundle/);
try { await db.exec(fs.readFileSync(MIG + '../rollbacks/20261226500000_master_data.down.sql', 'utf8')); ok('down migration applies', true); } catch (e) { ok('down migration applies', false, e.message); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
