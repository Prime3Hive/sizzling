// A .down.sql run by mistake before its migration must fail cleanly or do
// nothing: never half-apply, and never fail on a table that is not there yet.
import fs from 'fs';
import { boot, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const fns = async () => (await db.query(`SELECT count(*)::int c FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`)).rows[0].c;
for (const f of ['20261226100000_books_reconcile', '20261226500000_master_data', '20261226600000_access_controls']) {
  const before = await fns();
  try { await db.exec(fs.readFileSync(MIG + '../rollbacks/' + f + '.down.sql', 'utf8')); ok(`${f}.down refuses to run before its migration`, false, 'it ran'); }
  catch (e) { try { await db.exec('ROLLBACK'); } catch {} ok(`${f}.down refuses to run before its migration`, /nothing to roll back/.test(e.message) && (await fns()) === before, e.message); }
  // The bare harness has what the books migration needs; master data needs more (see t_master.mjs).
  if (!f.includes('books')) continue;
  try { await db.exec(fs.readFileSync(MIG + f + '.sql', 'utf8')); ok(`${f} then applies`, true); }
  catch (e) { ok(`${f} then applies`, false, e.message); }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
