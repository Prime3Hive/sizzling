// 20261228200000_yaji_inventory on a database that has the new roles
// (20261227100000): the Yaji keeper role, and what each role may do once the
// new roles decide.
import fs from 'fs';
import { bootAccess, MIG } from './access_setup.mjs';
import { grab } from './harness.mjs';
const { db, one, as, mkUser, ok, throws, done } = await bootAccess();
await db.exec(`
  DROP TABLE inventory_settings CASCADE;
  CREATE TABLE inventory_settings (singleton boolean PRIMARY KEY DEFAULT true, allow_negative_stock boolean DEFAULT false, notify_on_negative boolean DEFAULT false, perpetual_inventory_ledger boolean NOT NULL DEFAULT true);
  INSERT INTO inventory_settings DEFAULT VALUES;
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


const keeper = await mkUser('employee', 'Kemi Keeper');
const ops = await mkUser('employee', 'Obi Ops');
const fin = await mkUser('employee', 'Fola Finance');
const clerk = await mkUser('employee', 'Chidi Clerk');
await db.exec(fs.readFileSync(MIG + '20261227100000_role_model.sql', 'utf8'));
const file = fs.readFileSync(MIG + '20261228200000_yaji_inventory.sql', 'utf8');
for (const n of [1, 2]) {
  try { await db.exec(file); ok(`applies on top of the roles (run ${n})`, true); }
  catch (e) { ok(`applies on top of the roles (run ${n})`, false, e.message + ' @ ' + (e.where || '').slice(0, 300)); process.exit(1); }
}
ok('Yaji keeper is an add-on role', (await one(`SELECT is_addon a FROM rbac_roles WHERE key = 'yaji_keeper'`))?.a === true);
await db.exec(`INSERT INTO rbac_user_roles (user_id, role_key) VALUES ('${keeper}', 'yaji_keeper'), ('${ops}', 'ops_manager'), ('${fin}', 'finance_manager');
  UPDATE access_settings SET mode = 'roles'`);
ok('the new roles decide', (await one(`SELECT fn_access_mode() m`)).m === 'roles');

const yaji = async (u) => (await one(`SELECT concat_ws(',', CASE WHEN fn_yaji_can('${u}', 'view') THEN 'view' END, CASE WHEN fn_yaji_can('${u}', 'create') THEN 'create' END, CASE WHEN fn_yaji_can('${u}', 'update') THEN 'update' END) v`)).v;
ok('the keeper sees and records, and cannot approve', (await yaji(keeper)) === 'view,create', await yaji(keeper));
ok('the operations manager approves', (await yaji(ops)).split(',').includes('update'), await yaji(ops));
ok('the finance manager sees only', (await yaji(fin)) === 'view', await yaji(fin));
ok('other staff have nothing', (await yaji(clerk)) === '', await yaji(clerk));
ok('the keeper has no production access', !(await one(`SELECT fn_has_module_permission('${keeper}', 'production', 'view') v`)).v);

await as(ops);
await db.exec(`SELECT * FROM setup_yaji()`);
const beef = (await one(`SELECT id FROM products WHERE name = 'Beef Yaji'`)).id;
await as(keeper);
const pepper = (await one(`SELECT add_yaji_material('Dry pepper (Yaji)', 'kg') id`)).id;
await as(null);
await db.exec(`INSERT INTO inventory (product_id, warehouse_id, quantity) SELECT '${pepper}', id, 10 FROM warehouses`);
await as(keeper);
const run = (await one(`SELECT submit_production_run('${JSON.stringify({ output_product_id: beef, output_qty: 8, inputs: [{ product_id: pepper, actual_qty: 2 }], costs: [] })}'::jsonb) id`)).id;
await throws('the keeper cannot approve a batch', `SELECT approve_production_run('${run}')`, /permission/);
// Nobody without the permission may read finance: the check has to say no, not NULL.
await throws('the keeper cannot read the finances', `SELECT * FROM fn_yaji_finance(current_date, current_date)`, /finances/);
await as(ops);
await db.exec(`SELECT approve_production_run('${run}')`);
ok('the operations manager approves it into stock', Number((await one(`SELECT sum(quantity) q FROM inventory WHERE product_id = '${beef}'`)).q) === 8);
await as(fin);
ok('the finance manager reads the finances', Number((await one(`SELECT produced FROM fn_yaji_finance(current_date, current_date)`)).produced) === 8);
// 20261228300000: the shared check behind every finance report.
ok('before the fix, "no permission" came back as NULL', (await one(`SELECT fn_can_read_finance('${clerk}') v`)).v === null);
for (const n of [1, 2]) await db.exec(fs.readFileSync(MIG + '20261228300000_no_permission_is_false.sql', 'utf8'));
ok('after it, staff are refused', (await one(`SELECT fn_can_read_finance('${clerk}') v`)).v === false);
ok('and finance still reads', (await one(`SELECT fn_can_read_finance('${fin}') v`)).v === true);
done();
