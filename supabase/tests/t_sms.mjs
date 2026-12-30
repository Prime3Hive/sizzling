// 20261229200000_sms: who a message goes to, what each person reads, the queue
// the Edge Function works through, delivery reports and reminders.
import fs from 'fs';
import { boot, MIG } from './harness.mjs';
const db = await boot();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const throws = async (name, sql, re) => { try { await db.exec(sql); ok(name, false, 'no error'); } catch (e) { ok(name, re.test(e.message), e.message.slice(0, 200)); } };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const all = async (sql, p) => (await db.query(sql, p)).rows;
const uid = (u) => db.exec(`SELECT set_config('test.uid', '${u ?? ''}', false)`);

// What production has that the stub leaves out.
await db.exec(`
  CREATE FUNCTION public.fn_has_module_permission(_user_id uuid, _module text, _action text) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT public.is_admin(_user_id) OR EXISTS (SELECT 1 FROM public.user_roles
      WHERE user_id = _user_id AND ((role = 'sms_view' AND _action = 'view') OR (role = 'sms_send' AND _action IN ('view', 'create')))) $$;
  CREATE TABLE public.customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, phone text, is_active boolean NOT NULL DEFAULT true, merged_into uuid);
  ALTER TABLE public.invoices
    ADD COLUMN customer_phone text, ADD COLUMN customer_id uuid, ADD COLUMN amount_credited numeric DEFAULT 0,
    ADD COLUMN due_date date, ADD COLUMN event_name text, ADD COLUMN event_date date;
  ALTER TABLE public.invoices DISABLE TRIGGER USER;
  GRANT USAGE ON SCHEMA public, auth TO authenticated;
`);

const file = fs.readFileSync(MIG + '20261229200000_sms.sql', 'utf8');
for (const n of [1, 2]) {
  try { await db.exec(file); ok(`applies (run ${n})`, true); }
  catch (e) { ok(`applies (run ${n})`, false, e.message + ' @ ' + (e.where || '').slice(0, 300)); process.exit(1); }
}

// ── Numbers ──────────────────────────────────────────────────────────────────
const ph = async (x) => (await one(`SELECT fn_sms_phone($1) v`, [x])).v;
for (const x of ['0803 123 4567', '+234 803 123 4567', '8031234567', '234(0)8031234567', '2348031234567', '00234-803-123-4567'])
  ok(`reads ${x}`, (await ph(x)) === '2348031234567', await ph(x));
ok('takes the first number from a field that holds more', (await ph('0803 123 4567 (office)')) === '2348031234567' && (await ph('Tel: 08031234567 / 08055550000')) === '2348031234567');
ok('keeps a foreign number that has its +', (await ph('+44 7911 123456')) === '447911123456');
for (const x of ['', 'call me', '12345', '0803123456', '01 234 5678', '+234 1 234 5678', '08031234567890'])
  ok(`refuses "${x}"`, (await ph(x)) === null, await ph(x));

// ── Length ───────────────────────────────────────────────────────────────────
const seg = async (x) => (await one(`SELECT fn_sms_segments($1) v`, [x])).v;
ok('160 plain characters is one page', (await seg('a'.repeat(160))) === 1);
ok('161 is two', (await seg('a'.repeat(161))) === 2);
ok('306 is two, 307 three', (await seg('a'.repeat(306))) === 2 && (await seg('a'.repeat(307))) === 3);
ok('the Naira sign cuts a page to 70', (await seg('₦' + 'a'.repeat(69))) === 1 && (await seg('₦' + 'a'.repeat(70))) === 2);
// As Termii documents it: ; ' [ and the rest of its list are "special", and so is //.
for (const ch of [';', "'", '[', '{', '|', '~', '^', '\\', '€'])
  ok(`${ch} cuts a page to 70`, (await seg(ch + 'a'.repeat(69))) === 1 && (await seg(ch + 'a'.repeat(70))) === 2, String(await seg(ch + 'a'.repeat(70))));
ok('so does a link (//)', (await seg('https://x.ng ' + 'a'.repeat(60))) === 2);
ok('a single slash, a comma, a colon and a new line are plain', (await seg('Due 9/1: pay now,\nthank you. ' + 'a'.repeat(120))) === 1);

// ── Filling in ───────────────────────────────────────────────────────────────
const r = (await one(`SELECT fn_sms_render('Dear {name}, { Balance } on {invoice_number} is due {due_date}. {event_name}', 'Obi\\Foods', 'DSI-9', 107500, '2026-06-09', NULL, NULL) v`)).v;
ok('fills in each field', r === 'Dear Obi\\Foods, NGN 107,500.00 on DSI-9 is due 9 Jun 2026.', r);
ok('no name reads as Customer', (await one(`SELECT fn_sms_render('Hi {name}', ' ', NULL, NULL, NULL, NULL, NULL) v`)).v === 'Hi Customer');

// ── People ───────────────────────────────────────────────────────────────────
const mkUser = async (role) => { const id = (await one(`INSERT INTO auth.users DEFAULT VALUES RETURNING id`)).id; await db.exec(`INSERT INTO user_roles (user_id, role) VALUES ('${id}', '${role}')`); return id; };
const admin = await mkUser('admin'), sender = await mkUser('sms_send'), viewer = await mkUser('sms_view'), outsider = await mkUser('staff');

const [obi, ada, noPhone] = (await all(`INSERT INTO customers (name, phone) VALUES ('Obi Foods', '0803 123 4567'), ('Ada Events', '08055550000'), ('No Phone Ltd', NULL) RETURNING id`)).map((x) => x.id);
await db.exec(`INSERT INTO customers (name, phone, is_active) VALUES ('Gone Ltd', '08099990000', false)`);
const inv = async (n, name, phone, cust, total, paid, due, ev = null, evd = null) => (await one(
  `INSERT INTO invoices (invoice_number, status, customer_name, customer_phone, customer_id, issue_date, total_amount, amount_paid, due_date, event_name, event_date)
   VALUES ($1, 'invoice', $2, $3, $4, current_date - 30, $5, $6, $7::date, $8, $9::date) RETURNING id`, [n, name, phone, cust, total, paid, due, ev, evd])).id;
const today = (await one(`SELECT (now() AT TIME ZONE 'Africa/Lagos')::date::text d`)).d;
const day = async (n) => (await one(`SELECT ($1::date + $2::int)::text d`, [today, n])).d;
const i1 = await inv('DSI-1', 'Obi Foods', null, obi, 100000, 40000, await day(-7));          // owing, overdue
const i2 = await inv('DSI-2', 'Obi Foods', '08031234567', obi, 50000, 0, await day(3));       // owing, due in 3 days
await inv('DSI-3', 'Ada Events', null, ada, 80000, 80000, await day(-20), 'Ada at 40', await day(1));   // paid, event tomorrow
const i4 = await inv('DSI-4', 'Walk Up', '0701 000 0001', null, 20000, 0, await day(3));      // not a customer record
await inv('DSI-5', 'Nobody Known', null, null, 5000, 0, await day(-2));                       // no number anywhere
await db.exec(`INSERT INTO invoices (quotation_number, status, customer_name, customer_phone, issue_date, total_amount) VALUES ('QUO-1', 'quotation', 'Only Asked', '08070000002', current_date, 9000)`);

const aud = (sources) => JSON.stringify({ sources });
const sum = async (sources, body = null) => (await one(`SELECT sms_audience_summary($1::jsonb, $2) v`, [aud(sources), body])).v;

await uid(outsider);
await throws('someone without SMS access cannot look', `SELECT sms_audience_summary('{"sources":[{"kind":"customers"}]}'::jsonb)`, /access to SMS/);
await throws('nor send', `SELECT sms_create_campaign('x', 'Hello', '{"sources":[{"kind":"customers"}]}'::jsonb)`, /access to send/);
await uid(viewer);
await throws('someone who may only look cannot send', `SELECT sms_create_campaign('x', 'Hello', '{"sources":[{"kind":"customers"}]}'::jsonb)`, /access to send/);
const mine = (await one(`SELECT sms_my_access() v`)).v;
ok('what they may do', mine.view === true && mine.send === false && mine.configure === false, JSON.stringify(mine));

await uid(sender);
let s = await sum([{ kind: 'customers' }]);
ok('customers: the two with a number, one without, the inactive one left out', s.recipients === 2 && s.no_phone === 1, JSON.stringify(s));
s = await sum([{ kind: 'customers', ids: [ada] }]);
ok('chosen customers only', s.recipients === 1 && s.sample[0].name === 'Ada Events', JSON.stringify(s));
s = await sum([{ kind: 'invoiced' }]);
ok('invoiced: three numbers, the quotation is not an invoice', s.recipients === 3 && s.no_phone === 1, JSON.stringify(s));
s = await sum([{ kind: 'invoiced', owing: 'owing' }], '{name} owes {balance} ({invoice_number}, due {due_date})');
const obiRow = s.sample.find((x) => x.name === 'Obi Foods');
ok('owing: two people; one customer is one text for the total, about the invoice due first',
  s.recipients === 2 && /^Obi Foods owes NGN 110,000\.00 \(DSI-1, due /.test(obiRow?.text ?? ''), JSON.stringify(s));
s = await sum([{ kind: 'invoiced', owing: 'overdue' }]);
ok('overdue: only the one with a number', s.recipients === 1 && s.no_phone === 1, JSON.stringify(s));
s = await sum([{ kind: 'customers' }, { kind: 'invoiced', owing: 'owing' }], 'You owe {balance}');
ok('a number in two sources is texted once, with what is known about it',
  s.recipients === 3 && s.sample.some((x) => x.text === 'You owe NGN 110,000.00') && s.no_invoice === 1, JSON.stringify(s));
s = await sum([{ kind: 'numbers', entries: [{ name: 'Tunde', phone: '0809 111 2222' }, { phone: 'nonsense' }, { phone: '+2348091112222' }] }]);
ok('typed numbers: one good, one bad, the repeat dropped', s.recipients === 1 && s.invalid === 1, JSON.stringify(s));

// ── Lists and "do not text" ──────────────────────────────────────────────────
const list = (await one(`INSERT INTO sms_lists (name, created_by) VALUES ('Wedding fair', '${sender}') RETURNING id`)).id;
await db.exec(`INSERT INTO sms_contacts (list_id, name, phone) VALUES ('${list}', 'Bola', '0802 000 1111'), ('${list}', 'Obi again', '08031234567')`);
ok('a saved number is stored the one way', (await one(`SELECT phone FROM sms_contacts WHERE name = 'Bola'`)).phone === '2348020001111');
await throws('the same number twice in a list is refused', `INSERT INTO sms_contacts (list_id, phone) VALUES ('${list}', '+234 802 000 1111')`, /duplicate|unique/i);
await throws('a list will not take something that is not a number', `INSERT INTO sms_contacts (list_id, phone) VALUES ('${list}', 'abc')`, /not a phone number/);
await db.exec(`INSERT INTO sms_opt_outs (phone, note) VALUES ('0802 000 1111', 'Asked to stop')`);
s = await sum([{ kind: 'lists', ids: [list] }]);
ok('someone who asked to stop is left out', s.recipients === 1 && s.opted_out === 1, JSON.stringify(s));

// ── Sending ──────────────────────────────────────────────────────────────────
await throws('an empty message is refused', `SELECT sms_create_campaign('x', '  ', '{"sources":[{"kind":"customers"}]}'::jsonb)`, /Write the message/);
await throws('nobody to send to is refused', `SELECT sms_create_campaign('x', 'Hi', '{"sources":[{"kind":"lists","ids":[]}]}'::jsonb)`, /Nobody to send to/);
const c1 = (await one(`SELECT sms_create_campaign(NULL, 'Dear {name}, thank you.', $1::jsonb) v`, [aud([{ kind: 'customers' }, { kind: 'lists', ids: [list] }])])).v;
let st = await one(`SELECT * FROM sms_campaign_stats WHERE id = '${c1}'`);
ok('two people queued, ready to go, named after its text', st.total === 2 && st.queued === 2 && st.status === 'sending' && st.title === 'Dear {name}, thank you.', JSON.stringify(st));
ok('each reads their own name', (await all(`SELECT body FROM sms_messages WHERE campaign_id = '${c1}' ORDER BY body`)).map((x) => x.body).join('|') === 'Dear Ada Events, thank you.|Dear Obi Foods, thank you.');

await throws('the queue is not for people to call', `SET ROLE authenticated; SELECT * FROM sms_claim()`, /permission denied/);
await db.exec(`RESET ROLE`);
await uid('');
let claimed = await all(`SELECT * FROM sms_claim('${c1}', 40)`);
ok('the function is handed both', claimed.length === 2);
ok('and not handed them twice', (await all(`SELECT * FROM sms_claim('${c1}', 40)`)).length === 0);
await db.query(`SELECT sms_finish($1::jsonb)`, [JSON.stringify([{ id: claimed[0].id, ok: true, provider_id: 'T-1' }, { id: claimed[1].id, ok: false, error: 'Insufficient balance' }])]);
st = await one(`SELECT * FROM sms_campaign_stats WHERE id = '${c1}'`);
ok('one sent, one failed, and the campaign is closed', st.sent === 1 && st.failed === 1 && st.status === 'sent' && st.finished_at !== null, JSON.stringify(st));

ok('a delivery report marks it delivered, with what it cost', (await one(`SELECT sms_delivery('T-1', 'DELIVERED', 4.5) v`)).v === true
  && (await one(`SELECT status, cost FROM sms_messages WHERE provider_id = 'T-1'`)).status === 'delivered');
ok('a report for a message that is not ours changes nothing', (await one(`SELECT sms_delivery('T-nope', 'Delivered') v`)).v === false);
await db.exec(`SELECT sms_delivery('T-1', 'DND Active on Phone Number')`);
const dnd = await one(`SELECT status, error FROM sms_messages WHERE provider_id = 'T-1'`);
ok('a Do-Not-Disturb report marks it failed and says why', dnd.status === 'failed' && /Do-Not-Disturb/.test(dnd.error), JSON.stringify(dnd));

await uid(sender);
ok('the failed ones are queued again', (await one(`SELECT sms_retry_failed('${c1}') v`)).v === 2
  && (await one(`SELECT status FROM sms_campaigns WHERE id = '${c1}'`)).status === 'sending');
ok('cancelling skips what has not gone', (await one(`SELECT sms_cancel_campaign('${c1}') v`)).v === 2
  && (await one(`SELECT count(*)::int n FROM sms_messages WHERE campaign_id = '${c1}' AND status = 'skipped'`)).n === 2);
await throws('a finished message cannot be cancelled again', `SELECT sms_cancel_campaign('${c1}')`, /already finished/);

// WhatsApp, by hand
await uid(sender);
await throws('a WhatsApp message cannot be scheduled', `SELECT sms_create_campaign('x', 'Hi', '{"sources":[{"kind":"customers"}]}'::jsonb, now() + interval '2 hours', 'whatsapp')`, /cannot be scheduled/);
await throws('only SMS or WhatsApp', `SELECT sms_create_campaign('x', 'Hi', '{"sources":[{"kind":"customers"}]}'::jsonb, NULL, 'pigeon')`, /SMS or WhatsApp/);
const wa = (await one(`SELECT sms_create_campaign('Price list', $2, $1::jsonb, NULL, 'whatsapp') v`, [aud([{ kind: 'customers' }]), 'Hello {name} ' + 'x'.repeat(1500)])).v;
const waMsgs = await all(`SELECT id, status FROM sms_messages WHERE campaign_id = '${wa}' ORDER BY name`);
ok('a WhatsApp message may be long, and waits for a person', waMsgs.length === 2 && waMsgs.every((m) => m.status === 'queued'));
await uid('');
ok('the SMS queue never hands out a WhatsApp message', (await all(`SELECT * FROM sms_claim()`)).length === 0 && (await all(`SELECT * FROM sms_claim('${wa}', 40)`)).length === 0
  && (await one(`SELECT sms_remaining() n`)).n === 0 && (await one(`SELECT status FROM sms_campaigns WHERE id = '${wa}'`)).status === 'sending');
await uid(viewer);
await throws('someone who may only look cannot mark one sent', `SELECT sms_mark_whatsapp('${waMsgs[0].id}')`, /access to send/);
await uid(sender);
await db.exec(`SELECT sms_mark_whatsapp('${waMsgs[0].id}')`);
ok('marking one leaves the rest to do', (await one(`SELECT sent, queued, status FROM sms_campaign_stats WHERE id = '${wa}'`)).status === 'sending');
await db.exec(`SELECT sms_mark_whatsapp('${waMsgs[1].id}')`);
ok('marking the last closes it', (await one(`SELECT sent, queued, status, channel FROM sms_campaign_stats WHERE id = '${wa}'`)).status === 'sent');
await db.exec(`SELECT sms_mark_whatsapp('${waMsgs[1].id}', false)`);
const undone = await one(`SELECT sent, queued, status FROM sms_campaign_stats WHERE id = '${wa}'`);
ok('and it can be unmarked', undone.status === 'sending' && undone.sent === 1 && undone.queued === 1, JSON.stringify(undone));
await throws('an SMS cannot be marked by hand', `SELECT sms_mark_whatsapp((SELECT id FROM sms_messages WHERE campaign_id = '${c1}' LIMIT 1))`, /not a WhatsApp message/);
await throws('and a WhatsApp message has nothing to retry', `SELECT sms_retry_failed('${wa}')`, /Only a message that has been sent/);
await db.exec(`SELECT sms_cancel_campaign('${wa}')`);

// Scheduled
const c2 = (await one(`SELECT sms_create_campaign('Later', 'See you soon', $1::jsonb, now() + interval '2 hours') v`, [aud([{ kind: 'customers', ids: [ada] }])])).v;
ok('a later time waits', (await one(`SELECT status FROM sms_campaigns WHERE id = '${c2}'`)).status === 'scheduled');
await uid('');
ok('and is not handed out early', (await all(`SELECT * FROM sms_claim()`)).length === 0);
await db.exec(`UPDATE sms_campaigns SET scheduled_at = now() - interval '1 minute' WHERE id = '${c2}'`);
claimed = await all(`SELECT * FROM sms_claim()`);
ok('when its time comes it goes', claimed.length === 1 && claimed[0].phone === '2348055550000');
await db.exec(`UPDATE sms_messages SET claimed_at = now() - interval '20 minutes' WHERE id = '${claimed[0].id}'`);
await db.exec(`SELECT * FROM sms_claim()`);
const stuck = await one(`SELECT m.status, c.status cs FROM sms_messages m JOIN sms_campaigns c ON c.id = m.campaign_id WHERE m.id = '${claimed[0].id}'`);
ok('one never answered is marked failed, not sent twice', stuck.status === 'failed' && stuck.cs === 'sent', JSON.stringify(stuck));

// ── Reminders ────────────────────────────────────────────────────────────────
await db.exec(`UPDATE sms_settings SET reminder_hour = 8`);
const hour = Number((await one(`SELECT extract(hour FROM now() AT TIME ZONE 'Africa/Lagos')::int h`)).h);
const open = hour >= 8 && hour < 20;
ok('four rules to start from, all off', (await one(`SELECT count(*)::int n, bool_or(is_active) a FROM sms_reminder_rules`)).n === 4);
await db.exec(`UPDATE sms_reminder_rules SET is_active = true`);
ok('nothing goes while reminders are switched off', (await one(`SELECT sms_queue_reminders() v`)).v === 0);
await db.exec(`UPDATE sms_settings SET reminders_enabled = true`);
const queued = (await one(`SELECT sms_queue_reminders() v`)).v;
if (open) {
  // Due in 3 days: DSI-2 and DSI-4. Overdue by 7: DSI-1. Event tomorrow: DSI-3.
  ok('each rule texts the invoices it is about', queued === 4, String(queued));
  const rows = await all(`SELECT m.body, m.invoice_id, r.trigger FROM sms_messages m JOIN sms_reminder_rules r ON r.id = m.rule_id ORDER BY r.trigger, m.body`);
  ok('the overdue one names the invoice and what is left on it', rows.some((x) => x.invoice_id === i1 && /NGN 60,000\.00 on invoice DSI-1/.test(x.body)), JSON.stringify(rows));
  ok('an invoice with no customer record is reminded on its own number', rows.some((x) => x.invoice_id === i4));
  ok('the event reminder goes even though the invoice is paid', rows.some((x) => x.trigger === 'before_event' && /Ada at 40 tomorrow/.test(x.body)));
  ok('running it again sends nothing twice', (await one(`SELECT sms_queue_reminders() v`)).v === 0);
  ok('one campaign per rule, none left empty', (await one(`SELECT count(*)::int n FROM sms_campaign_stats WHERE kind = 'reminder' AND total > 0`)).n === 3
    && (await one(`SELECT count(*)::int n FROM sms_campaign_stats WHERE kind = 'reminder' AND total = 0`)).n === 0);
  await db.exec(`UPDATE invoices SET amount_paid = total_amount WHERE id = '${i2}'; DELETE FROM sms_messages WHERE invoice_id = '${i2}'`);
  ok('a paid invoice is not chased', (await one(`SELECT sms_queue_reminders() v`)).v === 0);
} else {
  ok('nothing goes at night', queued === 0, String(queued));
}
await uid(viewer);
ok('the screen can ask what is due today', (await all(`SELECT * FROM sms_reminders_due_today()`)).length === 4);

// ── Row-level security ───────────────────────────────────────────────────────
const asUser = async (u, sql) => { await uid(u); await db.exec(`SET ROLE authenticated`); try { return await all(sql); } finally { await db.exec(`RESET ROLE`); } };
ok('someone without access sees no messages', (await asUser(outsider, `SELECT id FROM sms_messages`)).length === 0);
ok('someone with access sees them', (await asUser(viewer, `SELECT id FROM sms_messages`)).length > 0);
ok('a viewer cannot add a template', (await asUser(viewer, `SELECT 1`).then(async () => { await uid(viewer); await db.exec(`SET ROLE authenticated`); try { await db.exec(`INSERT INTO sms_templates (name, body) VALUES ('x', 'y')`); return false; } catch { return true; } finally { await db.exec(`RESET ROLE`); } })));
ok('a sender can', (await asUser(sender, `INSERT INTO sms_templates (name, body) VALUES ('Mine', 'Hello {name}') RETURNING id`)).length === 1);
let blocked = false;
await uid(sender); await db.exec(`SET ROLE authenticated`);
try { const res = await db.query(`UPDATE sms_settings SET reminders_enabled = false RETURNING id`); blocked = res.rows.length === 0; } catch { blocked = true; } finally { await db.exec(`RESET ROLE`); }
ok('a sender cannot change the settings', blocked);
ok('an admin can', (await asUser(admin, `UPDATE sms_settings SET sender_id = 'Sizzling' RETURNING id`)).length === 1);
blocked = false;
await uid(sender); await db.exec(`SET ROLE authenticated`);
try { await db.exec(`INSERT INTO sms_messages (campaign_id, phone, body) VALUES ('${c1}', '2348031234567', 'free text')`); } catch { blocked = true; } finally { await db.exec(`RESET ROLE`); }
ok('nobody writes a message straight into the queue', blocked);

// ── Rollback ─────────────────────────────────────────────────────────────────
await uid('');
const down = fs.readFileSync(MIG + '../rollbacks/20261229200000_sms.down.sql', 'utf8');
try { await db.exec(down); ok('rolls back', (await one(`SELECT to_regclass('public.sms_messages') t, to_regprocedure('public.fn_sms_phone(text)') f`)).t === null); }
catch (e) { ok('rolls back', false, e.message); }
try { await db.exec(file); ok('and applies again', true); } catch (e) { ok('and applies again', false, e.message); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
