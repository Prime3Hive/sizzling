import fs from 'fs';
import { boot, bal, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const throws = async (name, sql, re) => { try { await db.query(sql); ok(name, false, 'no error'); } catch (e) { ok(name, re.test(e.message), e.message.slice(0, 200)); } };
const as = (u) => db.exec(`SELECT set_config('test.uid', '${u ?? ''}', false)`);

// Stubs the shared harness does not carry.
await db.exec(`
  CREATE TABLE public.bank_accounts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bank_name text NOT NULL, account_number text NOT NULL,
    account_name text NOT NULL, is_active boolean NOT NULL DEFAULT true, sort_order int NOT NULL DEFAULT 0, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
  ALTER TABLE public.journal_lines ADD COLUMN reconciled_at timestamptz, ADD COLUMN reconciled_by uuid;
  ALTER TABLE public.invoice_payments ADD COLUMN reference text, ADD COLUMN notes text, ADD COLUMN recorded_by uuid;
  ALTER TABLE public.expenses ADD COLUMN bank_account_id uuid, ADD COLUMN reference text, ADD COLUMN created_by uuid, ADD COLUMN submitted_by uuid;
  CREATE TABLE public.payroll_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), staff_name text);
`);
const mk = async () => (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
const admin = await mk(), fin = await mk(), staff = await mk();
await db.exec(`INSERT INTO user_roles (user_id, role) VALUES ('${admin}','admin'), ('${fin}','finance'), ('${staff}','staff');`);
const zen = (await one(`INSERT INTO bank_accounts (bank_name, account_number, account_name) VALUES ('Zenith Bank','1015041015','Sizzling Spices') RETURNING id`)).id;
const jaiz = (await one(`INSERT INTO bank_accounts (bank_name, account_number, account_name, sort_order) VALUES ('Jaiz Bank','0001','Sizzling Spices',1) RETURNING id`)).id;

for (const f of ['20261226100000_books_reconcile.sql']) {
  try { await db.exec(fs.readFileSync(MIG + f, 'utf8')); ok(f + ' applies', true); } catch (e) { ok(f + ' applies', false, e.message); process.exit(1); }
}
const sql = fs.readFileSync(MIG + '20261226200000_bank_reconciliation.sql', 'utf8');
try { await db.exec(sql); ok('bank rec migration applies', true); } catch (e) { ok('bank rec migration applies', false, e.message + ' @ ' + (e.where || '').slice(0, 300)); process.exit(1); }
try { await db.exec(sql); ok('bank rec migration applies a second time', true); } catch (e) { ok('applies a second time', false, e.message); process.exit(1); }
ok('seed rules not duplicated', Number((await one(`SELECT count(*) c FROM bank_narration_rules`)).c) === 7);
ok('accounts added', Number((await one(`SELECT count(*) c FROM chart_of_accounts WHERE code IN ('1020','1030','2400','5450')`)).c) === 4);

// Grants
const priv = async (role, fn) => (await one(`SELECT bool_or(has_function_privilege($1, p.oid, 'EXECUTE')) b FROM pg_proc p WHERE p.proname = $2`, [role, fn])).b;
ok('authenticated may call fn_bank_mark_charge', await priv('authenticated', 'fn_bank_mark_charge'));
ok('authenticated may not call fn_bank__post', !(await priv('authenticated', 'fn_bank__post')));
ok('anon may call nothing', Number((await one(`SELECT count(*) c FROM pg_proc p WHERE p.proname LIKE 'fn\\_bank\\_%' AND has_function_privilege('anon', p.oid, 'EXECUTE')`)).c) === 0);
ok('RLS on, read policy only, for statement lines', (await one(`SELECT relrowsecurity r FROM pg_class WHERE relname='bank_statement_lines'`)).r
  && Number((await one(`SELECT count(*) c FROM pg_policies WHERE tablename='bank_statement_lines' AND cmd <> 'SELECT'`)).c) === 0);

// Books before: an invoice paid by staff, two open invoices, a sale banked.
await as(admin);
const mkInv = async (no, cust, total, d = '2026-06-02') => {
  const id = (await one(`INSERT INTO invoices (quotation_number, customer_name, issue_date, subtotal, total_amount) VALUES ($1,$2,$3,$4,$4) RETURNING id`, ['Q' + no, cust, d, total])).id;
  await db.exec(`UPDATE invoices SET status='invoice', invoice_number='INV-${no}' WHERE id='${id}'`);
  return id;
};
const invA = await mkInv(1, 'Ada Obi', 25000);
await db.exec(`INSERT INTO invoice_payments (invoice_id, amount, payment_date, payment_method) VALUES ('${invA}', 25000, '2026-06-09', 'transfer')`);
const invB = await mkInv(2, 'Lagos Tech Hub', 40000), invC = await mkInv(3, 'Lagos Tech Hub', 55000), invD = await mkInv(4, 'Jaiz Customer', 10000);
await db.exec(`INSERT INTO sales (sale_number, sale_date, total_amount, vat_amount, payment_method) VALUES ('S-1','2026-06-10', 10000, 0, 'transfer')`);

const L = (n, date, debit, credit, narration, extra = {}) => ({ line_no: n, date, narration, debit_minor: debit, credit_minor: credit, dedupe_key: extra.key ?? `k${n}`, ...extra });
const file = [
  L(1, '2026-06-10', 5375, 0, 'NIP CHARGE'),
  L(2, '2026-06-10', 5000, 0, 'STAMP DUTY'),
  L(3, '2026-06-10', 0, 2500000, 'TRF FRM ADA OBI'),
  L(4, '2026-06-11', 0, 9500000, 'TRF FRM NGOZI OKAFOR'),
  L(5, '2026-06-11', 1200000, 0, 'POS PURCHASE GAS'),
  L(6, '2026-06-12', 5000000, 0, 'TRF TO JOHN DIRECTOR'),
  L(7, '2026-06-12', 300000, 0, 'NIP TRF TO X'),
  L(8, '2026-06-13', 0, 300000, 'RVSL NIP TRF TO X'),
  L(9, '2026-06-10', 0, 400000, 'TRF A'),
  L(10, '2026-06-10', 0, 600000, 'TRF B'),
  L(11, '2026-06-14', 700000, 0, 'MIXED PAYMENT'),
  L(12, '2026-06-15', 100, 0, 'ODD LINE'),
  L(13, '2026-06-16', 403, 0, 'VAT ON NIP CHARGE', { payment_id: 'PID1', key: 'p:PID1:-403:0' }),
];

// Non-finance refused
await as(staff);
await throws('staff cannot import', `SELECT fn_bank_import_lines('${zen}', 'a.csv', '${JSON.stringify(file)}'::jsonb)`, /Only Finance/);
await throws('staff cannot read the statement', `SELECT fn_bank_rec_statement('${zen}', '2026-06-01')`, /do not have access/);

await as(fin);
let r = (await one(`SELECT fn_bank_import_lines($1, 'june.csv', $2::jsonb) j`, [zen, JSON.stringify(file)])).j;
ok('import: 13 new', r.imported === 13 && r.duplicates === 0, JSON.stringify(r));
r = (await one(`SELECT fn_bank_import_lines($1, 'june.csv', $2::jsonb) j`, [zen, JSON.stringify(file)])).j;
ok('import: same file again adds nothing', r.imported === 0 && r.duplicates === 13, JSON.stringify(r));
r = (await one(`SELECT fn_bank_import_lines($1, 'x.csv', $2::jsonb) j`, [zen, JSON.stringify([L(99, '2026-06-20', 1, 0, 'other narration', { payment_id: 'PID1', key: 'p:PID1:-403:0' })])])).j;
ok('import: a stored payment ID is refused', r.imported === 0 && r.duplicates === 1, JSON.stringify(r));
await throws('import: a line with both sides is refused', `SELECT fn_bank_import_lines('${zen}', 'b.csv', '[{"line_no":1,"date":"2026-06-01","debit_minor":5,"credit_minor":5,"dedupe_key":"z"}]'::jsonb)`, /Nothing was imported/);
const id = async (n, acct = zen) => (await one(`SELECT id FROM bank_statement_lines WHERE bank_account_id=$1 AND line_no=$2 AND parent_line_id IS NULL`, [acct, n])).id;
const st = async (lid) => (await one(`SELECT status, treatment FROM bank_statement_lines WHERE id=$1`, [lid]));
const nje = async () => Number((await one(`SELECT count(*) c FROM journal_entries`)).c);
const balanced = async () => Number((await one(`SELECT count(*) c FROM (SELECT entry_id FROM journal_lines GROUP BY 1 HAVING sum(debit) <> sum(credit)) x`)).c) === 0;

// Charge
const b1010 = await bal(db, '1010');
await db.query(`SELECT fn_bank_mark_charge($1)`, [await id(1)]);
ok('charge: Dr 5450 / Cr 1010', (await bal(db, '5450')) === 53.75 && (await bal(db, '1010')) === b1010 - 53.75);
ok('charge: line is posted and the ledger line is reconciled', (await st(await id(1))).status === 'posted'
  && Number((await one(`SELECT count(*) c FROM bank_line_links k JOIN journal_lines jl ON jl.id=k.journal_line_id WHERE k.line_id=$1 AND jl.reconciled_at IS NOT NULL AND k.amount_minor=-5375`, [await id(1)])).c) === 1);
const n0 = await nje();
await throws('charge: a second run is refused', `SELECT fn_bank_mark_charge('${await id(1)}')`, /already been dealt with/);
ok('charge: second run posted nothing', (await nje()) === n0);
// The poster itself is idempotent (same source, same lines).
await as(''); await db.query(`UPDATE bank_statement_lines SET status='unmatched' WHERE id=$1`, [await id(1)]);
await db.query(`SELECT fn_bank__post($1, '5450', 'charge', 'Bank charge: NIP CHARGE')`, [await id(1)]);
ok('poster: re-running the same posting writes no new entry', (await nje()) === n0 && (await st(await id(1))).status === 'posted');
ok('poster: one link, not two', Number((await one(`SELECT count(*) c FROM bank_line_links WHERE line_id=$1`, [await id(1)])).c) === 1);
await as(fin);

// Match to a recorded invoice payment
const jlA = (await one(`SELECT jl.id FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id WHERE je.source_type='invoice_payment' AND jl.account_id=fn_acct('1010')`)).id;
let cand = (await one(`SELECT fn_bank_match_candidates($1,'2026-06-01','2026-06-30') j`, [zen])).j;
ok('candidates: recorded payment listed with the customer', cand.ledger.some((c) => c.id === jlA && c.kind === 'invoice_payment' && c.party === 'Ada Obi' && Number(c.amount_minor) === 2500000), JSON.stringify(cand.ledger).slice(0, 300));
ok('candidates: open invoices with balances', cand.invoices.length === 3 && cand.invoices.some((i) => i.number === 'INV-2' && Number(i.balance_minor) === 4000000), JSON.stringify(cand.invoices));
ok('candidates: the posted charge is not offered', !cand.ledger.some((c) => Number(c.amount_minor) === -5375));
await throws('match: amounts must agree', `SELECT fn_bank_confirm_match(ARRAY['${await id(9)}']::uuid[], ARRAY['${jlA}']::uuid[])`, /do not agree/);
const before = await nje();
await db.query(`SELECT fn_bank_confirm_match(ARRAY[$1]::uuid[], ARRAY[$2]::uuid[])`, [await id(3), jlA]);
ok('match: links, ticks the ledger line, posts nothing', (await st(await id(3))).status === 'matched' && (await nje()) === before
  && (await one(`SELECT reconciled_at FROM journal_lines WHERE id=$1`, [jlA])).reconciled_at !== null);
await throws('match: a ledger line cannot be used twice', `SELECT fn_bank_confirm_match(ARRAY['${await id(9)}']::uuid[], ARRAY['${jlA}']::uuid[])`, /no longer free/);

// Many statement lines to one ledger line (the banked sale of 10,000)
const jlS = (await one(`SELECT jl.id FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id WHERE je.source_type='sale' AND jl.account_id=fn_acct('1010') AND jl.debit=10000`)).id;
r = (await one(`SELECT fn_bank_confirm_matches($1::jsonb) j`, [JSON.stringify([{ line_ids: [await id(9), await id(10)], journal_line_ids: [jlS] }, { line_ids: [await id(12)], journal_line_ids: [jlS] }])])).j;
ok("bulk confirm: a day's takings matched, the bad one reported", r.confirmed === 1 && r.failed_count === 1 && (await st(await id(10))).status === 'matched', JSON.stringify(r));

// Receive against two invoices (bulk payment), remembering the payer
const ar = await bal(db, '1100'); const bank = await bal(db, '1010');
await throws('receive: allocations must add up', `SELECT fn_bank_receive_invoice('${await id(4)}', '[{"invoice_id":"${invB}","amount_minor":4000000}]'::jsonb)`, /add up to/);
await db.query(`SELECT fn_bank_receive_invoice($1, $2::jsonb, NULL, 'NGOZI OKAFOR')`, [await id(4), JSON.stringify([{ invoice_id: invB, amount_minor: 4000000 }, { invoice_id: invC, amount_minor: 5500000 }])]);
ok('receive: Dr 1010 / Cr 1100 through invoice_payments', (await bal(db, '1100')) === ar - 95000 && (await bal(db, '1010')) === bank + 95000);
ok('receive: both invoices paid', Number((await one(`SELECT count(*) c FROM invoices WHERE id IN ($1,$2) AND payment_status='paid'`, [invB, invC])).c) === 2);
ok('receive: entries are invoice_payment, none is bank_line', Number((await one(`SELECT count(*) c FROM journal_entries WHERE source_type='bank_line' AND source_id=$1`, [await id(4)])).c) === 0
  && Number((await one(`SELECT count(*) c FROM bank_line_links WHERE line_id=$1 AND kind='invoice_payment' AND journal_line_id IS NOT NULL`, [await id(4)])).c) === 2);
ok('receive: payer remembered', (await one(`SELECT customer_name FROM bank_payer_aliases WHERE alias='NGOZI OKAFOR'`))?.customer_name === 'Lagos Tech Hub');
await throws('receive: cannot run twice', `SELECT fn_bank_receive_invoice('${await id(4)}', '[{"invoice_id":"${invB}","amount_minor":9500000}]'::jsonb)`, /already been dealt with/);

// Expense
const e0 = await bal(db, '5000');
await db.exec(`INSERT INTO expense_categories (name, account_code) VALUES ('Cooking Fuel','5000')`);
const exp = (await one(`SELECT fn_bank_create_expense($1, 'Cooking Fuel', 'Gas refill', 'Gas Depot') e`, [await id(5)])).e;
r = await one(`SELECT amount_minor, date::text d, status, source, payment_method, payee_name, bank_account_id, no_receipt_reason FROM expenses WHERE id=$1`, [exp]);
ok('expense: created, approved, dated on the line', Number(r.amount_minor) === 1200000 && r.d === '2026-06-11' && r.status === 'approved' && r.source === 'import' && r.bank_account_id === zen && /bank statement/.test(r.no_receipt_reason), JSON.stringify(r));
ok('expense: posted and linked', (await st(await id(5))).treatment === 'expense' && Number((await one(`SELECT count(*) c FROM bank_line_links WHERE line_id=$1 AND journal_line_id IS NOT NULL`, [await id(5)])).c) === 1);
await throws('expense: money in cannot be an expense', `SELECT fn_bank_create_expense('${await id(8)}', 'Cooking Fuel', 'x', 'y')`, /Only money out/);

// Transfer to the director
await throws('transfer: an expense account is refused', `SELECT fn_bank_record_transfer('${await id(6)}', '5400')`, /not one/);
await throws('transfer: receivables are refused', `SELECT fn_bank_record_transfer('${await id(6)}', '1100')`, /not one/);
await db.query(`SELECT fn_bank_record_transfer($1, '2400')`, [await id(6)]);
ok("transfer: Dr 2400 Director's current account / Cr 1010", (await bal(db, '2400')) === 50000);

// Reversal pair
r = (await one(`SELECT fn_bank_pair_reversals($1::jsonb) n`, [JSON.stringify([{ a: await id(7), b: await id(8) }, { a: await id(11), b: await id(12) }])])).n;
ok('reversals: the equal pair is paired, the unequal one is not', r === 1 && (await st(await id(7))).status === 'paired' && (await st(await id(11))).status === 'unmatched');

// Split
await throws('split: parts must add up', `SELECT fn_bank_split_line('${await id(11)}', '[{"amount_minor":1},{"amount_minor":2}]'::jsonb)`, /add up to/);
await db.query(`SELECT fn_bank_split_line($1, '[{"amount_minor":500000,"note":"fees"},{"amount_minor":200000}]'::jsonb)`, [await id(11)]);
const kids = (await db.query(`SELECT id, debit_minor FROM bank_statement_lines WHERE parent_line_id=$1 ORDER BY debit_minor DESC`, [await id(11)])).rows;
ok('split: two parts in the queue, the parent marked split', kids.length === 2 && Number(kids[0].debit_minor) === 500000 && (await st(await id(11))).status === 'split');
await db.query(`SELECT fn_bank_mark_charge($1)`, [kids[0].id]);
await db.query(`SELECT fn_bank_ignore_line($1, 'Bank error, refunded next month')`, [kids[1].id]);
await throws('ignore: needs a reason', `SELECT fn_bank_ignore_line('${await id(12)}', 'x')`, /Say why/);
await throws('split: cannot undo while a part is done', `SELECT fn_bank_undo_line('${await id(11)}')`, /Undo the parts/);

// Rules
const rule = (await one(`SELECT id FROM bank_narration_rules WHERE pattern='STAMP DUTY'`)).id;
const vat = (await one(`SELECT id FROM bank_narration_rules WHERE pattern='\\bVAT\\b'`)).id;
r = (await one(`SELECT fn_bank_apply_rules($1::jsonb) j`, [JSON.stringify([{ line_id: await id(2), rule_id: rule }, { line_id: await id(13), rule_id: vat }, { line_id: await id(4), rule_id: rule }])])).j;
ok('rules: two charges posted, the handled line reported', r.applied === 2 && r.failed_count === 1 && (await st(await id(2))).treatment === 'charge', JSON.stringify(r));
await db.exec(`UPDATE bank_narration_rules SET max_amount_minor = 50 WHERE id='${rule}'`);
r = (await one(`SELECT fn_bank_apply_rules($1::jsonb) j`, [JSON.stringify([{ line_id: await id(12), rule_id: rule }])])).j;
ok('rules: the amount limit is rechecked by the database', r.applied === 0 && /limit/.test(r.failed[0].error), JSON.stringify(r));
ok('every entry balances', await balanced());

// Undo
const c0 = await bal(db, '5450');
await db.query(`SELECT fn_bank_undo_line($1)`, [await id(2)]);
ok('undo: the charge is reversed and the line is back in the queue', (await bal(db, '5450')) === c0 - 50 && (await st(await id(2))).status === 'unmatched'
  && Number((await one(`SELECT count(*) c FROM bank_line_links WHERE line_id=$1`, [await id(2)])).c) === 0);
await db.query(`SELECT fn_bank_mark_charge($1)`, [await id(2)]);
ok('undo then redo: one live entry for the line', Number((await one(`SELECT count(*) c FROM journal_entries WHERE source_type='bank_line' AND source_id=$1 AND NOT is_reversed AND reversal_of_id IS NULL`, [await id(2)])).c) === 1 && (await bal(db, '5450')) === c0);
await db.query(`SELECT fn_bank_undo_line($1)`, [await id(3)]);
ok('undo: a match unticks the ledger line', (await one(`SELECT reconciled_at FROM journal_lines WHERE id=$1`, [jlA])).reconciled_at === null);
await db.query(`SELECT fn_bank_confirm_match(ARRAY[$1]::uuid[], ARRAY[$2]::uuid[])`, [await id(3), jlA]);

// Second bank account on its own ledger account
await throws('ledger account: admin only', `SELECT fn_bank_set_ledger_account('${jaiz}', '1020')`, /Only an admin/);
await as(admin); await db.query(`SELECT fn_bank_set_ledger_account($1, '1020')`, [jaiz]); await as(fin);
await db.query(`SELECT fn_bank_import_lines($1, 'jaiz.csv', $2::jsonb)`, [jaiz, JSON.stringify([
  L(1, '2026-06-18', 0, 1000000, 'TRF FRM JAIZ CUSTOMER'), L(2, '2026-06-19', 1000000, 0, 'TRF TO ZENITH'), L(3, '2026-06-20', 250000, 0, 'DIESEL')])]);
const z0 = await bal(db, '1010');
await db.query(`SELECT fn_bank_receive_invoice($1, $2::jsonb)`, [await id(1, jaiz), JSON.stringify([{ invoice_id: invD, amount_minor: 1000000 }])]);
ok('other bank: receipt lands in 1020, 1010 nets to nil', (await bal(db, '1020')) === 10000 && (await bal(db, '1010')) === z0);
await db.query(`SELECT fn_bank_record_transfer($1, '1010')`, [await id(2, jaiz)]);
ok('other bank: transfer to Zenith is Dr 1010 / Cr 1020, not income', (await bal(db, '1020')) === 0 && (await bal(db, '1010')) === z0 + 10000);
await db.query(`SELECT fn_bank_create_expense($1, 'Cooking Fuel', 'Diesel', 'Station')`, [await id(3, jaiz)]);
ok('other bank: expense paid from 1020', (await bal(db, '1020')) === -2500 && (await bal(db, '1010')) === z0 + 10000);
cand = (await one(`SELECT fn_bank_match_candidates($1,'2026-06-01','2026-06-30') j`, [zen])).j;
ok('other bank: Zenith sees only the transfer in as unreconciled', cand.ledger.length === 1 && Number(cand.ledger[0].amount_minor) === 1000000, JSON.stringify(cand.ledger));
await db.query(`SELECT fn_bank_undo_line($1)`, [await id(3, jaiz)]);
ok('other bank: undo of an expense unlinks it and reverses only the move', (await bal(db, '1020')) === 0 && (await bal(db, '1010')) === z0 + 10000 - 2500
  && Number((await one(`SELECT count(*) c FROM expenses WHERE description='Diesel' AND cancelled_at IS NULL`)).c) === 1);
ok('every entry still balances', await balanced());

// Statement
await throws('complete: needs an opening balance', `SELECT fn_bank_complete_rec('${zen}', '2026-06-01')`, /opening statement balance/);
await db.query(`SELECT fn_bank_set_opening($1, '2026-06-01', 0)`, [zen]);
let s = (await one(`SELECT fn_bank_rec_statement($1, '2026-06-01') j`, [zen])).j;
const sumIn = file.reduce((t, l) => t + l.credit_minor, 0), sumOut = file.reduce((t, l) => t + l.debit_minor, 0);
ok('statement: cleared in, out and closing', Number(s.cleared_in_minor) === sumIn && Number(s.cleared_out_minor) === sumOut && Number(s.closing_minor) === sumIn - sumOut, JSON.stringify({ i: s.cleared_in_minor, o: s.cleared_out_minor }));
ok('statement: ledger balance is the 1010 balance', Number(s.ledger_balance_minor) === Math.round((await bal(db, '1010')) * 100));
ok('statement: one line still in the queue', Number(s.unmatched_count) === 1, String(s.unmatched_count));
await throws('complete: refuses while the queue is not empty', `SELECT fn_bank_complete_rec('${zen}', '2026-06-01')`, /still in the queue/);
await db.query(`SELECT fn_bank_ignore_line($1, 'Test line, not a real movement')`, [await id(12)]);
s = (await one(`SELECT fn_bank_rec_statement($1, '2026-06-01') j`, [zen])).j;
// Outstanding: ledger has the Jaiz transfer in (10,000) and the unlinked diesel expense (-2,500), neither on Zenith's statement; statement has ignored 2,000 + 1 and the reversal pair.
ok('statement: outstanding items explain the gap', Number(s.ledger_outstanding_minor) === 1000000 - 250000 && Number(s.statement_outstanding_minor) === -200000 - 100, JSON.stringify({ lo: s.ledger_outstanding_minor, so: s.statement_outstanding_minor, d: s.difference_minor, od: s.opening_difference_minor }));
ok('statement: difference is the opening gap only', Number(s.difference_minor) === Number(s.opening_difference_minor), JSON.stringify({ d: s.difference_minor, od: s.opening_difference_minor }));
// The ledger had a balance at the opening date? No entries before June, so the difference must be nil.
ok('statement: agrees', Number(s.difference_minor) === 0, String(s.difference_minor));
r = (await one(`SELECT fn_bank_complete_rec($1, '2026-06-01') j`, [zen])).j;
ok('complete: stored; books not locked while Jaiz has June lines open', r.period_locked === false && /Jaiz/.test(r.waiting_for) && Number((await one(`SELECT count(*) c FROM period_locks`)).c) === 0, JSON.stringify(r));
await throws('after completion: lines of that month cannot be undone', `SELECT fn_bank_undo_line('${await id(1)}')`, /is complete/);
r = (await one(`SELECT fn_bank_import_lines($1, 'late.csv', $2::jsonb) j`, [zen, JSON.stringify([L(50, '2026-06-30', 1, 0, 'LATE', { key: 'late' })])])).j;
ok('after completion: a line dated in that month is not imported', r.imported === 0 && r.closed_period === 1, JSON.stringify(r));
await db.query(`SELECT fn_bank_set_opening($1, '2026-06-01', 5000)`, [jaiz]);
await db.query(`SELECT fn_bank_ignore_line($1, 'Left for the test')`, [await id(3, jaiz)]);
await throws('complete: finance cannot accept a difference', `SELECT fn_bank_complete_rec('${jaiz}', '2026-06-01', 'no reason at all')`, /Only an admin/);
await as(admin);
await throws('complete: an admin must say why', `SELECT fn_bank_complete_rec('${jaiz}', '2026-06-01')`, /Write why/);
r = (await one(`SELECT fn_bank_complete_rec($1, '2026-06-01', 'Opening ledger balance for Jaiz not yet posted') j`, [jaiz])).j;
ok('complete: last account done, books closed through the month end', r.period_locked === true && (await one(`SELECT max(locked_through)::text d FROM period_locks`)).d === '2026-06-30', JSON.stringify(r));
ok('complete: snapshot kept', Number((await one(`SELECT count(*) c FROM bank_reconciliations WHERE snapshot ? 'ledger_outstanding' AND period_locked`)).c) === 2);

// Closed period
await as(fin);
await db.query(`SELECT fn_bank_import_lines($1, 'july.csv', $2::jsonb)`, [zen, JSON.stringify([L(60, '2026-07-02', 5375, 0, 'NIP CHARGE', { key: 'j1' }), L(61, '2026-07-03', 0, 100000, 'TRF', { key: 'j2' })])]);
await db.exec(`INSERT INTO period_locks (locked_through) VALUES ('2026-07-31')`);
const n1 = await nje();
await throws('closed period: a charge is refused', `SELECT fn_bank_mark_charge('${await id(60)}')`, /books are closed/);
await throws('closed period: a transfer is refused', `SELECT fn_bank_record_transfer('${await id(61)}', '2400')`, /books are closed/);
r = (await one(`SELECT fn_bank_apply_rules($1::jsonb) j`, [JSON.stringify([{ line_id: await id(60), rule_id: (await one(`SELECT id FROM bank_narration_rules WHERE pattern='NIP CHARGE'`)).id }])])).j;
ok('closed period: rules report it and post nothing', r.applied === 0 && /closed/.test(r.failed[0].error) && (await nje()) === n1 && (await st(await id(60))).status === 'unmatched', JSON.stringify(r));
await throws('reopen: admin only', `SELECT fn_bank_reopen_rec((SELECT id FROM bank_reconciliations LIMIT 1), 'need to change a line')`, /Only an admin/);

await as(staff);
for (const [n, q] of [
  ['charge', `SELECT fn_bank_mark_charge('${await id(60)}')`], ['transfer', `SELECT fn_bank_record_transfer('${await id(60)}', '2400')`],
  ['ignore', `SELECT fn_bank_ignore_line('${await id(60)}', 'because')`], ['split', `SELECT fn_bank_split_line('${await id(60)}', '[]'::jsonb)`],
  ['expense', `SELECT fn_bank_create_expense('${await id(60)}', 'a', 'b', 'c')`], ['receive', `SELECT fn_bank_receive_invoice('${await id(61)}', '[]'::jsonb)`],
  ['match', `SELECT fn_bank_confirm_match(ARRAY['${await id(60)}']::uuid[], ARRAY['${jlA}']::uuid[])`], ['undo', `SELECT fn_bank_undo_line('${await id(1)}')`],
  ['rules', `SELECT fn_bank_apply_rules('[]'::jsonb)`], ['pair', `SELECT fn_bank_pair_reversals('[]'::jsonb)`],
  ['opening', `SELECT fn_bank_set_opening('${zen}', '2026-01-01', 0)`], ['complete', `SELECT fn_bank_complete_rec('${zen}', '2026-07-01')`],
]) await throws(`staff refused: ${n}`, q, /Only Finance/);

// Overview and counts
await as(fin);
r = (await one(`SELECT fn_bank_overview() j`)).j;
ok('overview: accounts with their ledger codes', r.bank_accounts.length === 2 && r.bank_accounts[1].ledger_account_code === '1020' && r.can_write === true && r.is_admin === false, JSON.stringify(r.bank_accounts));
r = (await one(`SELECT fn_bank_line_counts($1, '2026-06-01', '2026-06-30') j`, [zen])).j;
ok('counts: by state', Number(r.unmatched) === 0 && Number(r.paired) === 2 && Number(r.ignored) === 2 && Number(r.total) === 14, JSON.stringify(r));

// Down
await as('');
try { await db.exec(fs.readFileSync(MIG + '../rollbacks/20261226200000_bank_reconciliation.down.sql', 'utf8')); ok('down applies', true); } catch (e) { ok('down applies', false, e.message); }
ok('down: tables and functions gone, accounts kept', Number((await one(`SELECT count(*) c FROM pg_proc WHERE proname LIKE 'fn\\_bank\\_%'`)).c) === 0
  && (await one(`SELECT to_regclass('public.bank_statement_lines') t`)).t === null
  && Number((await one(`SELECT count(*) c FROM chart_of_accounts WHERE code IN ('1020','1030','2400','5450')`)).c) === 4);
try { await db.exec(sql); ok('up applies again after down', true); } catch (e) { ok('up applies again after down', false, e.message); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
