// Purchase orders refuse items on the selling list (20261228100000), and the
// item check that has to be run first (sql/M-15) sorts items correctly.
import fs from 'fs';
import { boot, grab, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const throws = async (name, sql, re) => { try { await db.exec(sql); ok(name, false, 'no error'); } catch (e) { ok(name, re.test(e.message), e.message.slice(0, 160)); } };
const one = async (sql) => (await db.query(sql)).rows[0];

await db.exec(`
  CREATE TABLE skus (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, is_archived boolean DEFAULT false);
  CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, category text, sku_id uuid REFERENCES skus(id),
    item_type text NOT NULL DEFAULT 'sellable' CHECK (item_type IN ('sellable','non_sellable')), item_class text NOT NULL DEFAULT 'raw_material');
  CREATE TABLE lpo_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), item_name text, sku_id uuid, product_id uuid REFERENCES products(id), quantity numeric DEFAULT 1, quantity_received numeric DEFAULT 0);
  ALTER TABLE inventory_movements ADD COLUMN product_id uuid, ADD COLUMN movement_type text;
  ALTER TABLE invoice_items ADD COLUMN product_id uuid;
  CREATE TABLE recipes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), output_product_id uuid);
  CREATE TABLE recipe_lines (recipe_id uuid, product_id uuid);
  CREATE TABLE production_runs (output_product_id uuid);
`);
await db.exec(grab('20260611140000_receipt_restocks_inventory.sql', 'fn_resolve_lpo_item_product'));
await db.exec(`CREATE TRIGGER trg_resolve_lpo_item_product BEFORE INSERT OR UPDATE OF sku_id, item_name, product_id ON lpo_items FOR EACH ROW EXECUTE FUNCTION fn_resolve_lpo_item_product()`);

const item = async (name, type, cls = 'raw_material') => {
  const sku = (await one(`INSERT INTO skus (name) VALUES ('${name}') RETURNING id`)).id;
  const id = (await one(`INSERT INTO products (name, sku_id, item_type, item_class) VALUES ('${name}', '${sku}', '${type}', '${cls}') RETURNING id`)).id;
  return { id, sku };
};
const yaji = await item('Beef Yaji', 'sellable', 'finished_good');
const nut = await item('Groundnut', 'non_sellable');
const drink = await item('Bottled Water', 'sellable');
const flour = await item('Flour', 'sellable');
const odd = await item('Mystery', 'sellable');
const samosa = await item('Samosa', 'sellable', 'finished_good');
const sold = await item('Sold raw', 'non_sellable');
const inv = (await one(`INSERT INTO invoices (issue_date) VALUES ('2026-12-01') RETURNING id`)).id;
const past = (await one(`INSERT INTO lpo_items (product_id, item_name) VALUES ('${drink.id}', 'Bottled Water') RETURNING id`)).id;
await db.exec(`
  INSERT INTO invoice_items (invoice_id, product_id) VALUES ('${inv}','${drink.id}'), ('${inv}','${samosa.id}'), ('${inv}','${sold.id}');
  INSERT INTO inventory_movements (product_id, movement_type) VALUES ('${flour.id}','purchase'), ('${samosa.id}','purchase');
  INSERT INTO production_runs VALUES ('${samosa.id}');`);

const check = fs.readFileSync(MIG + '../../sql/M-15-item-type-check.sql', 'utf8');
const found = Object.fromEntries((await db.query(check.slice(0, check.indexOf('-- 2. Correct')))).rows.map((r) => [r.name, r.finding[0]]));
ok('the item check sorts items', JSON.stringify(found) === JSON.stringify({ 'Bottled Water': '1', Flour: '2', Mystery: '3', 'Sold raw': '4' }), JSON.stringify(found));

const f = '20261228100000_lpo_not_for_sale';
for (let i = 0; i < 2; i++) await db.exec(fs.readFileSync(MIG + f + '.sql', 'utf8'));
ok('applies twice', true);

const re = /Beef Yaji is on the selling list/;
await throws('refused by item', `INSERT INTO lpo_items (product_id) VALUES ('${yaji.id}')`, re);
await throws('refused by sku', `INSERT INTO lpo_items (sku_id) VALUES ('${yaji.sku}')`, re);
await throws('refused by name', `INSERT INTO lpo_items (item_name) VALUES ('beef yaji')`, re);
const line = (await one(`INSERT INTO lpo_items (sku_id, item_name) VALUES ('${nut.sku}', 'Groundnut') RETURNING id, product_id`));
ok('a raw material is accepted', line.product_id === nut.id);
await db.exec(`INSERT INTO lpo_items (item_name) VALUES ('Gas delivery')`);
ok('free text is accepted', true);
await throws('a line cannot be switched to a selling item', `UPDATE lpo_items SET product_id = '${yaji.id}' WHERE id = '${line.id}'`, re);
await db.exec(`UPDATE lpo_items SET quantity_received = 1, item_name = 'Bottled water 50cl' WHERE id = '${past}'`);
ok('goods can still be received on an old line', Number((await one(`SELECT quantity_received q FROM lpo_items WHERE id = '${past}'`)).q) === 1);
ok('new items start as not for sale', (await one(`INSERT INTO products (name) VALUES ('New') RETURNING item_type`)).item_type === 'non_sellable');

await db.exec(fs.readFileSync(MIG + '../rollbacks/' + f + '.down.sql', 'utf8'));
await db.exec(`INSERT INTO lpo_items (product_id) VALUES ('${yaji.id}')`);
ok('rollback lifts the rule', (await one(`INSERT INTO products (name) VALUES ('New 2') RETURNING item_type`)).item_type === 'sellable');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
