// Yaji inventory (20261228200000) on top of the real production migration:
// set-up, access, a batch from recording to sale, the ledger and the report.
import fs from 'fs';
import { boot, bal, grab, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const one = async (sql) => (await db.query(sql)).rows[0];
const all = async (sql) => (await db.query(sql)).rows;
const throws = async (name, sql, re) => { try { await db.exec(sql); ok(name, false, 'no error'); } catch (e) { ok(name, re.test(e.message), e.message.slice(0, 200)); } };

await db.exec(`
  DROP TABLE inventory_settings CASCADE;
  CREATE TABLE inventory_settings (singleton boolean PRIMARY KEY DEFAULT true, allow_negative_stock boolean DEFAULT false, notify_on_negative boolean DEFAULT false, perpetual_inventory_ledger boolean NOT NULL DEFAULT true);
  INSERT INTO inventory_settings DEFAULT VALUES;
  DROP FUNCTION has_department_permission(uuid, text, text) CASCADE;
  CREATE TABLE user_permissions (user_id uuid, module_name text, can_view boolean DEFAULT false, can_create boolean DEFAULT false, can_update boolean DEFAULT false, can_delete boolean DEFAULT false, UNIQUE (user_id, module_name));
  CREATE FUNCTION has_department_permission(u uuid, d text, a text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
  CREATE TABLE warehouses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, created_at timestamptz DEFAULT now());
  INSERT INTO warehouses (name) VALUES ('Main');
  CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, created_by uuid, name text NOT NULL, category text NOT NULL, price numeric(10,2) NOT NULL,
    cost_price numeric DEFAULT 0, uom text, item_type text NOT NULL DEFAULT 'sellable', sku_id uuid, created_at timestamptz DEFAULT now());
  CREATE TABLE inventory (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid REFERENCES products(id), warehouse_id uuid, quantity integer NOT NULL DEFAULT 0, reorder_level numeric DEFAULT 0, last_updated timestamptz, updated_at timestamptz);
  DROP TABLE inventory_movements CASCADE;
  CREATE TABLE inventory_movements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid, warehouse_id uuid, movement_type text, quantity_change integer, reference_type text, reference_id uuid,
    occurred_on date DEFAULT current_date, note text, unit_cost numeric, created_by uuid, created_at timestamptz DEFAULT now(), reverses_movement_id uuid);
  CREATE VIEW product_stock_used AS SELECT product_id, 0 AS stock_used FROM inventory_movements;
  CREATE FUNCTION fn_sync_inventory_to_sku() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
  CREATE FUNCTION fn_inventory_negative_alert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
  CREATE FUNCTION fn_product_cost(p uuid) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT cost_price FROM products WHERE id = p $$;
  ALTER TABLE expense_categories ADD COLUMN sort_order int, ADD CONSTRAINT ec_name UNIQUE (name);
  CREATE TABLE notifications (id uuid DEFAULT gen_random_uuid(), user_id uuid, title text, message text, type text, related_id uuid);
  CREATE TABLE transactions (transaction_type text, sku_id uuid, quantity numeric, unit_price numeric, total_amount numeric, notes text, user_id uuid, created_by uuid, reference_id uuid);
  CREATE TABLE lpo_items (id uuid, product_id uuid); CREATE TABLE lpo_receipts (id uuid, received_date date); CREATE TABLE lpo_receipt_items (id uuid, lpo_item_id uuid, receipt_id uuid, quantity_received numeric, unit_price numeric, item_name text);
  ALTER TABLE invoice_items ADD COLUMN product_id uuid, ADD COLUMN total_price numeric DEFAULT 0;
`);
await db.exec(grab('20261016100000_inventory_negative_stock.sql', 'fn_inventory_negative_guard'));
await db.exec(grab('20260819100000_phase1_cogs_on_stock_issue.sql', 'fn_stock_issue_expense_code'));
await db.exec(grab('20261117100000_finance_single_source.sql', 'fn_normalise_unit'));
await db.exec(fs.readFileSync(MIG + '20261027100000_production.sql', 'utf8'));
// As production wires the average cost.
await db.exec(`CREATE TRIGGER trg_mac AFTER INSERT ON inventory_movements FOR EACH ROW EXECUTE FUNCTION fn_update_moving_average_cost();
  ALTER TABLE inventory_movements ENABLE ROW LEVEL SECURITY; CREATE POLICY m ON inventory_movements FOR SELECT TO authenticated USING (true);
  GRANT USAGE ON SCHEMA public, auth TO authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;`);

const mk = async (role, perms = {}) => {
  const id = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
  await db.exec(`INSERT INTO user_roles (user_id, role) VALUES ('${id}', '${role}')`);
  for (const [m, a] of Object.entries(perms)) await db.exec(`INSERT INTO user_permissions (user_id, module_name, can_view, can_create, can_update) VALUES ('${id}', '${m}', true, ${a.includes('c')}, ${a.includes('u')})`);
  return id;
};
const admin = await mk('admin');
const keeper = await mk('employee', { yaji: 'c' });
const approver = await mk('employee', { yaji: 'u' });
const store = await mk('employee', { inventory: 'c' });
const other = await mk('employee');
const as = (id) => db.exec(`SELECT set_config('test.uid', '${id}', false)`);

// An existing product by that name, and one already counted in kg.
await db.exec(`INSERT INTO products (user_id, name, category, price, uom) VALUES ('${admin}', 'beef yaji', 'x', 5000, 'pcs')`);
const kgOne = (await one(`INSERT INTO products (user_id, name, category, price, uom) VALUES ('${admin}', 'Danwake Yaji', 'x', 1, 'kg') RETURNING id`)).id;
await db.exec(`INSERT INTO inventory (product_id, quantity) VALUES ('${kgOne}', 3)`);

const f = '20261228200000_yaji_inventory';
for (let i = 0; i < 2; i++) await db.exec(fs.readFileSync(MIG + f + '.sql', 'utf8'));
ok('applies twice', true);

// ── set-up ──
await as(keeper);
await throws('the keeper cannot set products up', `SELECT * FROM setup_yaji()`, /permission/);
await as(admin);
let r = await all(`SELECT * FROM setup_yaji()`);
ok('creates, adopts, and leaves alone what is stocked in kg', r.map((x) => x.result.split(':')[0]).join('|') === 'existing product added|created|created|not added', JSON.stringify(r));
await db.exec(`DELETE FROM inventory WHERE product_id = '${kgOne}'`);
r = await all(`SELECT * FROM setup_yaji()`);
ok('a second run finishes the job', r.map((x) => x.result).join('|') === 'already set up|already set up|already set up|existing product added', JSON.stringify(r));
const y = await all(`SELECT p.id, p.name, p.uom, p.price, u.factor FROM products p JOIN product_units u ON u.product_id = p.id WHERE product_line = 'yaji' ORDER BY lower(name)`);
ok('four products, in bottles, ₦8,000, 4 to the kilo', y.length === 4 && y.every((x) => x.uom === 'bottle' && Number(x.price) === 8000 && Number(x.factor) === 4), JSON.stringify(y));
const [beef, daddawa] = y;

// ── raw materials ──
const main = (await one(`INSERT INTO products (user_id, name, category, price, cost_price, uom, item_type) VALUES ('${admin}', 'Groundnut', 'x', 0, 2000, 'kg', 'non_sellable') RETURNING id`)).id;
const salt = (await one(`INSERT INTO products (user_id, name, category, price, cost_price, uom, item_type) VALUES ('${admin}', 'Salt', 'x', 0, 100, 'kg', 'non_sellable') RETURNING id`)).id;
const wh = (await one(`SELECT id FROM warehouses`)).id;
await db.exec(`INSERT INTO inventory (product_id, warehouse_id, quantity) VALUES ('${main}', '${wh}', 50), ('${salt}', '${wh}', 5)`);
await as(keeper);
await throws('a duplicate name is refused with a suggestion', `SELECT add_yaji_material('groundnut', 'kg')`, /groundnut \(Yaji\)/);
const nut = (await one(`SELECT add_yaji_material('Groundnut (Yaji)', 'kg') id`)).id;
ok('a raw material is not for sale', (await one(`SELECT item_type FROM products WHERE id = '${nut}'`)).item_type === 'non_sellable');
await throws('the keeper cannot take from the main store', `SELECT move_stock_to_yaji('${main}', '${nut}', 10)`, /inventory access/);
await as(other);
await throws('someone without access cannot add materials', `SELECT add_yaji_material('Pepper', 'kg')`, /permission/);
await as(store);
await throws('cannot move more than there is', `SELECT move_stock_to_yaji('${main}', '${nut}', 60)`, /Only 50 kg/);
const invBefore = await bal(db, '1200');
await db.exec(`SELECT move_stock_to_yaji('${main}', '${nut}', 20)`);
await db.exec(`UPDATE products SET cost_price = 3000 WHERE id = '${main}'; SELECT move_stock_to_yaji('${main}', '${nut}', 20)`);
const qty = async (p) => Number((await one(`SELECT COALESCE(sum(quantity),0) q FROM inventory WHERE product_id = '${p}'`)).q);
const cost = async (p) => Number((await one(`SELECT cost_price c FROM products WHERE id = '${p}'`)).c);
ok('stock moves across at average cost', await qty(main) === 10 && await qty(nut) === 40 && await cost(nut) === 2500, `${await qty(nut)} @ ${await cost(nut)}`);
ok('moving does not touch the ledger', await bal(db, '1200') === invBefore);

// ── batches ──
const run = (p, out, input = nut, used = 10, date = '2026-12-01') => JSON.stringify({ output_product_id: p, production_date: date, output_qty: out, output_unit: 'bottle', inputs: [{ product_id: input, actual_qty: used }], costs: [{ description: 'Gas', amount: 5000 }] });
await as(other);
await throws('someone without access cannot record a batch', `SELECT submit_production_run('${run(beef.id, 40)}')`, /permission/);
await as(keeper);
await throws('the keeper cannot use general stock', `SELECT submit_production_run('${run(beef.id, 40, salt)}')`, /Only Yaji raw materials/);
const snack = (await one(`INSERT INTO products (user_id, name, category, price, uom, item_class) VALUES ('${admin}', 'Samosa', 'x', 1, 'pcs', 'finished_good') RETURNING id`)).id;
await throws('the keeper cannot record other production', `SELECT submit_production_run('${run(snack, 40)}')`, /permission/);
const b1 = (await one(`SELECT submit_production_run('${run(daddawa.id, 36)}') id`)).id;
ok('approvers are told, the recorder is not', JSON.stringify((await all(`SELECT DISTINCT user_id FROM notifications WHERE related_id = '${b1}'`)).map((x) => x.user_id).sort()) === JSON.stringify([admin, approver].sort()));
const lot = async (id) => (await one(`SELECT l.lot_number n, l.product_id p, l.qty_produced q FROM stock_lots l WHERE production_run_id = '${id}'`));
await db.exec(`SELECT update_production_run('${b1}', '${run(beef.id, 40)}')`);
let l = await lot(b1);
ok('a waiting batch can be corrected, lot included', l.p === beef.id && Number(l.q) === 40 && l.n === 'BFY-261201-01'
  && Number((await one(`SELECT count(*) c FROM production_run_inputs WHERE run_id = '${b1}'`)).c) === 1 && Number((await one(`SELECT count(*) c FROM stock_lots`)).c) === 1, JSON.stringify(l));
await db.exec(`SELECT update_production_run('${b1}', '${run(beef.id, 40)}')`);
ok('the lot number is kept when item and date are', (await lot(b1)).n === 'BFY-261201-01');
await throws('the keeper cannot approve', `SELECT approve_production_run('${b1}')`, /permission/);
await as(approver);
await throws('nobody else edits the batch', `SELECT update_production_run('${b1}', '${run(beef.id, 99)}')`, /permission|Only the person/);
await db.exec(`SELECT approve_production_run('${b1}')`);
ok('approval turns materials into bottles', await qty(nut) === 30 && await qty(beef.id) === 40 && await cost(beef.id) === 750, `${await qty(beef.id)} @ ${await cost(beef.id)}`);
ok('and posts it: finished goods up 30,000', await bal(db, '1210') === 30000 && await bal(db, '5050') === -5000);
await as(keeper);
await throws('an approved batch cannot be edited', `SELECT update_production_run('${b1}', '${run(beef.id, 50)}')`, /already approved/);

// ── who sees what ──
const seen = async (id, t) => { await as(id); await db.exec('SET ROLE authenticated'); const c = Number((await one(`SELECT count(*) c FROM ${t}`)).c); await db.exec('RESET ROLE'); return c; };
await as(admin);
await db.exec(`INSERT INTO recipes (name, output_product_id, batch_yield) VALUES ('Beef', '${beef.id}', 40), ('Samosa', '${snack}', 10)`);
ok('Yaji access shows Yaji recipes and batches only', await seen(keeper, 'recipes') === 1 && await seen(approver, 'production_runs') === 1 && await seen(approver, 'production_run_inputs') === 1);
ok('no access shows none', await seen(other, 'recipes') === 0 && await seen(other, 'production_runs') === 0);
await as(keeper); await db.exec('SET ROLE authenticated');
await throws('the keeper cannot write recipes', `INSERT INTO recipes (name, output_product_id, batch_yield) VALUES ('X', '${beef.id}', 1)`, /row-level security/);
await as(approver);
await db.exec(`INSERT INTO recipes (name, output_product_id, batch_yield) VALUES ('Beef 2', '${beef.id}', 1)`);
await throws('an approver writes Yaji recipes only', `INSERT INTO recipes (name, output_product_id, batch_yield) VALUES ('X', '${snack}', 1)`, /row-level security/);
await db.exec('RESET ROLE');

// ── selling ──
await as(admin);
const sell = async (p, q, net, disc = 0) => {
  const id = (await one(`INSERT INTO invoices (quotation_number, issue_date, total_amount, discount_percent) VALUES ('Q', '2026-12-05', ${net}, ${disc}) RETURNING id`)).id;
  await db.exec(`INSERT INTO invoice_items (invoice_id, product_id, quantity, unit_price, total_price) VALUES ('${id}', '${p}', ${q}, 8000, ${q * 8000}); UPDATE invoices SET status = 'invoice' WHERE id = '${id}'`);
  return id;
};
const i1 = await sell(beef.id, 10, 72000, 10);
await db.exec(`SELECT fn_consume_invoice_stock('${i1}')`);
ok('an invoice takes bottles out and posts their cost', await qty(beef.id) === 30 && await bal(db, '1210') === 22500 && await bal(db, '5000') === 7500);
const i2 = await sell(daddawa.id, 1, 8000);
await throws('Yaji never produced cannot be sold', `SELECT fn_consume_invoice_stock('${i2}')`, /Insufficient stock.*Daddawa/);
const i3 = await sell(snack, 1, 8000);
await db.exec(`SELECT fn_consume_invoice_stock('${i3}')`);
ok('other unstocked items behave as before', true);
await db.exec(`DELETE FROM invoice_items WHERE invoice_id = '${i2}'`);
await db.exec(`INSERT INTO inventory_movements (product_id, movement_type, quantity_change, unit_cost, occurred_on) VALUES ('${beef.id}', 'adjustment', -2, 750, '2026-12-06')`);

// ── report ──
const rep = await all(`SELECT * FROM fn_yaji_finance('2026-12-01', '2026-12-31')`);
const m = rep[0] ?? {};
ok('the report matches: 40 made, 10 sold, ₦72,000 in, ₦7,500 cost, ₦1,500 lost', rep.length === 1 && Number(m.produced) === 40 && Number(m.material_cost) === 25000 && Number(m.other_cost) === 5000
  && Number(m.sold) === 10 && Number(m.revenue) === 72000 && Number(m.cost_of_sales) === 7500 && Number(m.losses) === 1500, JSON.stringify(rep));
await as(keeper);
await throws('the keeper does not see finances', `SELECT * FROM fn_yaji_finance('2026-12-01', '2026-12-31')`, /permission/);

// ── reversal ──
const b2 = (await one(`SELECT submit_production_run('${run(daddawa.id, 20, nut, 5)}') id`)).id;
await as(approver);
await db.exec(`SELECT approve_production_run('${b2}'); SELECT reverse_production_run('${b2}', 'Wrong weight')`);
ok('reversing puts the materials back', await qty(daddawa.id) === 0 && await qty(nut) === 30);
await throws('a selling item cannot be a raw material', `SELECT set_yaji_material('${snack}', true)`, /selling list/);
await db.exec(`SELECT set_yaji_material('${salt}', true)`);
ok('an existing item can be put on the Yaji list', (await one(`SELECT product_line l FROM products WHERE id = '${salt}'`)).l === 'yaji');

// 20261228400000: selling items come in from production, never as bought.
const rcv = '20261228400000_receive_from_production';
for (const n of [1, 2]) await db.exec(fs.readFileSync(MIG + rcv + '.sql', 'utf8'));
const move = (pid, type, q, ref) => `INSERT INTO inventory_movements (product_id, warehouse_id, movement_type, quantity_change, reference_type, unit_cost) SELECT '${pid}', id, '${type}', ${q}, '${ref}', 1 FROM warehouses LIMIT 1`;
await throws('a selling item cannot be recorded as bought', move(beef.id, 'purchase', 5, 'manual'), /Receive it from production/);
await throws('nor from a stock request', move(beef.id, 'purchase', 5, 'request'), /Receive it from production/);
await db.exec(move(beef.id, 'purchase', 1, 'lpo_receipt'));
ok('an old purchase order can still be received', true);
await db.exec(move(beef.id, 'adjustment', 1, 'manual'));
ok('a count can still be corrected', true);
await db.exec(move(salt, 'purchase', 5, 'manual'));
ok('raw materials are still received as bought', true);
await as(keeper);
const b9 = (await one(`SELECT submit_production_run('${JSON.stringify({ output_product_id: beef.id, output_qty: 4, inputs: [{ product_id: nut, actual_qty: 1 }], costs: [] })}'::jsonb) id`)).id;
const had = await qty(beef.id);
await as(approver);
await db.exec(`SELECT approve_production_run('${b9}')`);
ok('a batch is received into stock', await qty(beef.id) === had + 4);
await as(null);
await db.exec(fs.readFileSync(MIG + '../rollbacks/' + rcv + '.down.sql', 'utf8'));
await db.exec(move(beef.id, 'purchase', 1, 'manual'));
ok('rollback lifts the rule on received stock', true);

await db.exec(fs.readFileSync(MIG + '../rollbacks/' + f + '.down.sql', 'utf8'));
await as(keeper);
await throws('after rollback only production access records', `SELECT submit_production_run('${run(beef.id, 1)}')`, /permission to record production/);
await as(admin);
ok('and production still works', !!(await one(`SELECT submit_production_run('${run(beef.id, 1)}') id`)).id);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
