import fs from 'fs';
import { boot, bal, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const throws = async (name, sql, re) => { try { await db.exec(sql); ok(name, false, 'no error'); } catch (e) { ok(name, re.test(e.message), e.message.slice(0, 160)); } };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];

// ── State before the migration: the bugs as they stand ─────────────────────
const admin = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
const admin2 = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
const staff = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id;
await db.exec(`INSERT INTO user_roles (user_id, role) VALUES ('${admin}','admin'), ('${admin2}','admin'), ('${staff}','staff');
               INSERT INTO profiles VALUES ('${admin}','Ada Admin');`);
await db.exec(`INSERT INTO sales (sale_number, sale_date, total_amount, vat_amount, sale_type, payment_method) VALUES
  ('S-1','2026-06-01', 107500, 7500, 'event', 'transfer'), ('S-2','2026-06-02', 50000, 0, 'daily', 'cash');`);
ok('before: event sale revenue sits in 4000', (await bal(db, '4000')) === -150000 && (await bal(db, '4010')) === 0);
// A legacy payable with no credit expense behind it, paid.
await db.exec(`INSERT INTO payables (supplier, amount_minor, status, paid_at, payment_method) VALUES ('Market', 82000000, 'paid', '2026-06-10', 'transfer');`);
ok('before: Accounts Payable is negative (debit balance)', (await bal(db, '2000')) === 820000);
// A proper credit purchase, later paid.
const exp = (await one(`INSERT INTO expenses (amount, amount_minor, description, date, payment_method, expense_account_code, receipt_path) VALUES (1000, 100000, 'Rice on credit', '2026-06-03', 'Credit', '5000', 'r/1.jpg') RETURNING id`)).id;
await db.exec(`INSERT INTO payables (supplier, amount_minor, status, paid_at, payment_method, expense_id) VALUES ('Zartech', 100000, 'paid', '2026-06-12', 'cash', '${exp}');`);
// An unpaid bill.
const exp2 = (await one(`INSERT INTO expenses (amount, amount_minor, description, date, payment_method, expense_account_code, receipt_path) VALUES (2500, 250000, 'Oil on credit', '2026-06-04', 'Credit', '5000', 'r/2.jpg') RETURNING id`)).id;
await db.exec(`INSERT INTO payables (supplier, amount_minor, status, expense_id) VALUES ('Zartech', 250000, 'unpaid', '${exp2}');`);
// An issued invoice with items, one part payment.
const inv = (await one(`INSERT INTO invoices (quotation_number, customer_name, issue_date, subtotal, tax_amount, total_amount, invoice_type) VALUES ('QUO-1','NJC','2026-06-05', 100000, 7500, 107500, 'event') RETURNING id`)).id;
await db.exec(`INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, line_total) VALUES ('${inv}','Platter', 2, 50000, 100000);
               UPDATE invoices SET status = 'invoice', invoice_number = 'EVI-1' WHERE id = '${inv}';
               INSERT INTO invoice_payments (invoice_id, amount, payment_date, payment_method) VALUES ('${inv}', 40000, '2026-06-20', 'bank_transfer');`);
// A pending expense with no receipt and no reason, and an NJC supply.
const pend = (await one(`INSERT INTO expenses (amount, amount_minor, description, date, payment_method, status, expense_account_code) VALUES (500, 50000, 'Tomatoes', '2026-06-06', 'Cash', 'pending', '5000') RETURNING id`)).id;
const njc = (await one(`INSERT INTO njc_supplies (supply_date, invoice_title, total_amount, vat_amount, payment_status) VALUES ('2026-06-07','PROVISION OF SNACKS', 215000, 15000, 'pending') RETURNING id`)).id;

// ── Apply the migration, twice ──────────────────────────────────────────────
const sql = fs.readFileSync(MIG + '20261226100000_books_reconcile.sql', 'utf8');
try { await db.exec(sql); ok('migration applies', true); } catch (e) { ok('migration applies', false, e.message + ' @ ' + (e.where || '').slice(0, 300)); process.exit(1); }
const snap = async () => JSON.stringify((await db.query(`SELECT a.code, sum(jl.debit - jl.credit) b FROM journal_lines jl JOIN chart_of_accounts a ON a.id = jl.account_id GROUP BY 1 ORDER BY 1`)).rows);
const s1 = await snap(); const n1 = (await one(`SELECT count(*) c FROM journal_entries`)).c;
try { await db.exec(sql); ok('migration applies a second time', true); } catch (e) { ok('migration applies a second time', false, e.message); }
ok('second run posts nothing new', (await snap()) === s1 && (await one(`SELECT count(*) c FROM journal_entries`)).c === n1);

// ── B3 ──────────────────────────────────────────────────────────────────────
ok('B3: event sale revenue moved to 4010', (await bal(db, '4010')) === -200000 && (await bal(db, '4000')) === -50000,
   `4000=${await bal(db, '4000')} 4010=${await bal(db, '4010')}`);
const pl = await one(`SELECT sum(sales_daily) sd, sum(sales_event) se, sum(invoice_event) ie, sum(invoice_daily) idl, sum(revenue) rev FROM fn_profit_and_loss('2026-01-01','2026-12-31')`);
ok('B3: P&L split equals the account split', Number(pl.sd) === 50000 && Number(pl.se) === 100000 && Number(pl.ie) === 100000 && Number(pl.rev) === 250000, JSON.stringify(pl));

// ── B5 ──────────────────────────────────────────────────────────────────────
const ap = await one(`SELECT * FROM fn_payables_check()`);
ok('B5: Accounts Payable equals the unpaid bills and is not negative', Number(ap.ledger_balance) === 2500 && Number(ap.unpaid_bills) === 2500 && Number(ap.difference) === 0, JSON.stringify(ap));
ok('B5: the unbacked payment sits in 1310', Number(ap.supplier_prepayments) === 820000);
ok('B5: a backed settlement still clears 2000 (cash paid once)', (await bal(db, '1000')) === 50000 - 1000, `cash=${await bal(db, '1000')}`);

// ── B1 ──────────────────────────────────────────────────────────────────────
let r = await one(`SELECT * FROM fn_receivables_check()`);
ok('B1: receivables agree before NJC is posted', Number(r.invoices_outstanding) === 67500 && Number(r.difference) === 0, JSON.stringify(r));
await db.exec(`BEGIN; SELECT set_config('test.uid', '${admin}', true); SELECT * FROM fn_backfill_njc_ledger(); COMMIT;`);
r = await one(`SELECT * FROM fn_receivables_check()`);
ok('B1: NJC supply is owed and in the ledger', Number(r.njc_outstanding) === 215000 && Number(r.documents_total) === 282500 && Number(r.difference) === 0, JSON.stringify(r));
await db.exec(`UPDATE njc_supplies SET payment_status = 'paid', paid_on = '2026-06-25' WHERE id = '${njc}'`);
r = await one(`SELECT * FROM fn_receivables_check()`);
const njcPay = await one(`SELECT entry_date::text d FROM journal_entries WHERE source_type = 'njc_supply_payment' AND NOT is_reversed AND reversal_of_id IS NULL`);
ok('B1: paying an NJC supply clears it, on the paid date', Number(r.njc_outstanding) === 0 && Number(r.difference) === 0 && njcPay.d === '2026-06-25', JSON.stringify(r) + njcPay.d);
await throws('B1: a manual journal to 1100 is refused', `
  BEGIN; WITH e AS (INSERT INTO journal_entries (entry_date, memo, source_type) VALUES ('2026-06-30','fix','manual') RETURNING id)
  INSERT INTO journal_lines (entry_id, account_id, debit) SELECT id, fn_acct('1100'), 100 FROM e; COMMIT;`, /control account/);
await db.exec('ROLLBACK');
await db.exec(`WITH e AS (INSERT INTO journal_entries (entry_date, memo, source_type) VALUES ('2026-06-30','ok','manual') RETURNING id)
  INSERT INTO journal_lines (entry_id, account_id, debit, credit) SELECT id, fn_acct('5400'), 100, 0 FROM e UNION ALL SELECT id, fn_acct('1000'), 0, 100 FROM e;`);
ok('B1: a manual journal elsewhere still posts', true);

// ── B7 ──────────────────────────────────────────────────────────────────────
await throws('B7: customer name on an issued invoice cannot change', `UPDATE invoices SET customer_name = 'Someone else' WHERE id = '${inv}'`, /cannot be edited \(customer_name\)/);
await throws('B7: notes on an issued invoice cannot change', `UPDATE invoices SET notes = 'x' WHERE id = '${inv}'`, /cannot be edited/);
await throws('B7: a line cannot be edited', `UPDATE invoice_items SET quantity = 3 WHERE invoice_id = '${inv}'`, /cannot be changed once it is issued/);
await throws('B7: a line cannot be added', `INSERT INTO invoice_items (invoice_id, description) VALUES ('${inv}', 'extra')`, /cannot be changed once it is issued/);
await throws('B7: a line cannot be removed', `DELETE FROM invoice_items WHERE invoice_id = '${inv}'`, /cannot be changed once it is issued/);
await throws('B7: a part-paid invoice cannot be cancelled', `UPDATE invoices SET status = 'cancelled' WHERE id = '${inv}'`, /cannot be cancelled/);
await db.exec(`UPDATE invoices SET archived = true, updated_by = '${admin}' WHERE id = '${inv}'`); ok('B7: archiving is still allowed', true);
await db.exec(`UPDATE invoices SET customer_tin = '12345678-0001' WHERE id = '${inv}'`); ok('B7: an empty TIN can be filled in once', true);
await throws('B7: a TIN, once set, is locked', `UPDATE invoices SET customer_tin = '999' WHERE id = '${inv}'`, /cannot be edited \(customer_tin\)/);
const q = (await one(`INSERT INTO invoices (quotation_number, customer_name, issue_date, total_amount) VALUES ('QUO-2','Walk-in','2026-06-08', 1000) RETURNING id`)).id;
await db.exec(`INSERT INTO invoice_items (invoice_id, description) VALUES ('${q}', 'a'); UPDATE invoice_items SET description = 'b' WHERE invoice_id = '${q}'; UPDATE invoices SET customer_name = 'Mr A' WHERE id = '${q}';`);
ok('B7: a quotation and its lines stay editable', true);

// Credit notes
await db.exec(`SELECT set_config('test.uid', '${staff}', false)`);
await throws('B7: staff cannot raise a credit note', `SELECT issue_credit_note('${inv}', 1000, 'Two packs returned by customer')`, /Only Finance/);
await db.exec(`SELECT set_config('test.uid', '${admin}', false)`);
await throws('B7: a credit note needs a reason', `SELECT issue_credit_note('${inv}', 1000, 'oops')`, /at least 10 characters/);
await throws('B7: a credit cannot exceed the invoice', `SELECT issue_credit_note('${inv}', 200000, 'Whole order cancelled by customer')`, /more than is left to credit/);
await db.exec(`SELECT issue_credit_note('${inv}', 21500, 'Two packs returned by customer', '2026-06-22')`);
let i = await one(`SELECT amount_paid, amount_credited, payment_status FROM invoices WHERE id = '${inv}'`);
ok('B7: credit note reduces what is owed', Number(i.amount_credited) === 21500 && Number(i.amount_paid) === 40000 && i.payment_status === 'partial', JSON.stringify(i));
const cn = await one(`SELECT credit_number, tax_amount FROM credit_notes`);
ok('B7: VAT on the credit follows the invoice proportion', Number(cn.tax_amount) === 1500 && /^CN-2026-\d{4}$/.test(cn.credit_number), JSON.stringify(cn));
r = await one(`SELECT * FROM fn_receivables_check()`);
ok('B7: receivables still agree after a credit note', Number(r.invoices_outstanding) === 46000 && Number(r.difference) === 0, JSON.stringify(r));
await throws('B7: a payment cannot exceed what is left after credit', `INSERT INTO invoice_payments (invoice_id, amount, payment_date, payment_method) VALUES ('${inv}', 46001, '2026-06-23', 'cash')`, /exceed the balance due/);
await db.exec(`INSERT INTO invoice_payments (invoice_id, amount, payment_date, payment_method) VALUES ('${inv}', 46000, '2026-06-23', 'cash')`);
i = await one(`SELECT payment_status FROM invoices WHERE id = '${inv}'`);
ok('B7: paid in full once payments and credit cover the total', i.payment_status === 'paid');
await throws('B7: a refund cannot exceed the overpayment', `SELECT issue_credit_note('${inv}', 10000, 'Late delivery discount agreed', '2026-06-24', 20000, 'cash')`, /more than the customer has overpaid/);
const bankBefore = await bal(db, '1010');
await db.exec(`SELECT issue_credit_note('${inv}', 10000, 'Late delivery discount agreed', '2026-06-24', 10000, 'bank_transfer')`);
r = await one(`SELECT * FROM fn_receivables_check()`);
ok('B7: credit on a paid invoice is refunded, and receivables still agree', (await bal(db, '1010')) === bankBefore - 10000 && Number(r.invoices_outstanding) === 0 && Number(r.difference) === 0, JSON.stringify(r));
const hist = (await db.query(`SELECT field, old_value, new_value, actor_name FROM fn_record_history('invoices', '${inv}') WHERE field = 'customer_tin'`)).rows;
ok('B7: history shows who, field, old and new value', hist.length === 1 && hist[0].old_value === null && hist[0].new_value === '12345678-0001', JSON.stringify(hist));

// ── B8 ──────────────────────────────────────────────────────────────────────
await throws('B8: approval without a receipt or reason is refused', `UPDATE expenses SET status = 'approved' WHERE id = '${pend}'`, /no receipt/);
await throws('B8: a token reason is refused', `UPDATE expenses SET status = 'approved', no_receipt_reason = 'n/a' WHERE id = '${pend}'`, /no receipt/);
await db.exec(`UPDATE expenses SET status = 'approved', no_receipt_reason = 'Roadside seller, no receipt book' WHERE id = '${pend}'`);
const e = await one(`SELECT status, approved_by FROM expenses WHERE id = '${pend}'`);
ok('B8: approval with a reason goes through and is stamped', e.status === 'approved' && e.approved_by === admin);
await throws('B8: a new approved expense needs one of the two', `INSERT INTO expenses (amount, amount_minor, description, date, payment_method) VALUES (10, 1000, 'Salt', '2026-06-09', 'Cash')`, /no receipt/);
await db.exec(`INSERT INTO expenses (amount, amount_minor, description, date, payment_method, source) VALUES (10, 1000, 'From report', '2026-06-09', 'Cash', 'report')`);
ok('B8: an expense from an approved report carries its support', (await one(`SELECT no_receipt_reason r FROM expenses WHERE description = 'From report'`)).r.includes('staff report'));
await db.exec(`SELECT set_config('test.uid', '${staff}', false)`);
await throws('B8: a non-admin still cannot approve', `UPDATE expenses SET status = 'rejected' WHERE id = '${pend}'`, /Only an admin/);

// ── B6 ──────────────────────────────────────────────────────────────────────
await throws('B6: staff cannot record a deposit', `SELECT record_cash_transfer('2026-06-26', '1000', '1010', 1000)`, /Only Finance/);
await db.exec(`SELECT set_config('test.uid', '${admin}', false)`);
const cashB = await bal(db, '1000'), bankB = await bal(db, '1010');
const plBefore = Number((await one(`SELECT sum(revenue) - sum(cogs) - sum(opex) v FROM fn_profit_and_loss('2026-01-01','2026-12-31')`)).v);
await db.exec(`SELECT record_cash_transfer('2026-06-26', '1000', '1010', 30000, 'Teller 5521')`);
ok('B6: a deposit moves cash to bank', (await bal(db, '1000')) === cashB - 30000 && (await bal(db, '1010')) === bankB + 30000);
ok('B6: a deposit is not income or expense', Number((await one(`SELECT sum(revenue) - sum(cogs) - sum(opex) v FROM fn_profit_and_loss('2026-01-01','2026-12-31')`)).v) === plBefore);
await throws('B6: a transfer to a non-money account is refused', `SELECT record_cash_transfer('2026-06-26', '1000', '4000', 1000)`, /cash or bank accounts/);
const books = await bal(db, '1000');
const cc = (await one(`SELECT record_cash_count('2026-06-30', ${books - 700}, NULL) id`)).id;
await throws('B6: a difference needs a note before approval', `SELECT set_config('test.uid', '${admin2}', false); SELECT approve_cash_count('${cc}')`, /Add a note/);
await db.exec(`SELECT set_config('test.uid', '${admin}', false); SELECT record_cash_count('2026-06-30', ${books - 700}, 'Till short, recount agreed with cashier')`);
await throws('B6: the counter cannot approve their own count', `SELECT approve_cash_count('${cc}')`, /someone other than/);
await db.exec(`SELECT set_config('test.uid', '${admin2}', false); SELECT approve_cash_count('${cc}')`);
ok('B6: after approval Cash equals the cash counted', (await bal(db, '1000')) === books - 700 && (await bal(db, '5460')) === 700, `cash=${await bal(db, '1000')}`);
await throws('B6: an approved count cannot be changed', `SELECT record_cash_count('2026-06-30', 1, 'trying to change it now')`, /approved and cannot be changed/);

// ── Closed period ───────────────────────────────────────────────────────────
await db.exec(`INSERT INTO period_locks (locked_through) VALUES ('2026-06-30')`);
await throws('lock: a credit note in a closed period is refused', `SELECT set_config('test.uid', '${admin}', false); SELECT issue_credit_note('${inv}', 100, 'Small correction after close', '2026-06-29')`, /Books are closed/);
const tb = await one(`SELECT sum(debit) d, sum(credit) c FROM journal_lines`);
ok('ledger still balances', Number(tb.d) === Number(tb.c), JSON.stringify(tb));

// ── Down ────────────────────────────────────────────────────────────────────
try { await db.exec(fs.readFileSync(MIG + '../rollbacks/20261226100000_books_reconcile.down.sql', 'utf8')); ok('down migration applies', true); } catch (e2) { ok('down migration applies', false, e2.message); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
