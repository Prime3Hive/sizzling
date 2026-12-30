// Answers the Supabase requests the app makes, from generated rows. Reads a
// PostgREST query (select, filters, order, limit) closely enough for a screen
// to render. Writes are accepted and forgotten.
import { ME, makeRows, uid } from './rows.mjs';

const ONE_PER = { staff_profiles: ['linked_user_id'], user_roles: ['user_id'], profiles: ['user_id'], kpi_staff_scores: ['staff_profile_id', 'period_id'], attendance_weeks: ['week_start'], commission_periods: ['period_month'] };

/** "a, b, alias:table!hint(c, d(e))" -> [{ name, alias, sub }] */
function parseSelect(s) {
  const out = []; let depth = 0, cur = '';
  const push = () => {
    const x = cur.trim(); cur = '';
    if (!x) return;
    const m = /^(?:(\w+):)?(\w+)(?:!(\w+))?(?:!(\w+))?\s*(?:\(([\s\S]*)\))?$/.exec(x.replace(/::\w+/g, ''));
    if (m) out.push({ alias: m[1] ?? m[2], name: m[2], sub: m[5] != null ? parseSelect(m[5]) : null }); else out.push({ alias: '*', name: '*', sub: null });
  };
  for (const ch of s) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && !depth) push(); else cur += ch; }
  push();
  return out;
}

export function makeApi(schema, state, as) {
  const gen = makeRows(schema, state, as);

  function project(t, row, sel) {
    if (!sel) return row;
    const out = {};
    for (const f of sel) {
      if (f.name === '*') Object.assign(out, row);
      else if (!f.sub) out[f.alias] = f.name in row ? row[f.name] : gen.value(t, f.name, undefined, gen.indexOf(row.id ?? 0));
      else {
        let target = f.name;
        let fk = Object.keys(row).find((c) => gen.refOf(t, c) === target);
        if (!fk && f.name in row) { fk = f.name; target = gen.refOf(t, fk) ?? f.name; }
        if (fk) out[f.alias] = row[fk] == null ? null : project(target, gen.row(target, gen.indexOf(row[fk])), f.sub);
        else {
          const back = Object.keys(schema[target] ?? {}).find((c) => gen.refOf(target, c) === t);
          const i = gen.indexOf(row.id ?? 0);
          const n = state === 'empty' ? 0 : state === 'one' ? 1 : (i % 3) + 1;
          // "table(count)": how many, not the rows.
          if (f.sub.length === 1 && f.sub[0].name === 'count') { out[f.alias] = [{ count: state === 'empty' ? 0 : [214, 1, 12840, 37][i % 4] }]; continue; }
          out[f.alias] = Array.from({ length: n }, (_, k) => project(target, { ...gen.row(target, i * 3 + k), ...(back ? { [back]: row.id } : {}) }, f.sub));
        }
      }
    }
    return out;
  }

  function rest(t, q, headers) {
    // A view: each message with its counts.
    if (t === 'sms_campaign_stats') {
      const out = rest('sms_campaigns', q, {});
      out.body = out.body.map((c, i) => { const total = [248, 1, 1284, 12, 3][i % 5], failed = c.status === 'sent' ? [0, 0, 37, 12, 1][i % 5] : 0, sent = c.status === 'sent' ? total - failed : c.status === 'sending' ? Math.floor(total / 3) : 0;
        return { ...c, total, queued: c.status === 'sending' ? total - sent : 0, sent, delivered: Math.floor(sent * [0.94, 1, 0.6, 0, 0.5][i % 5]), failed, skipped: 0, pages: sent, cost: i % 2 ? sent * 4.5 : 0 }; });
      return out;
    }
    if (!schema[t]) return { status: 404, body: { code: 'PGRST205', message: `Could not find the table 'public.${t}'` } };
    const eqs = [];
    let rows = gen.table(t);
    for (const [k, raw] of q) {
      if (['select', 'order', 'limit', 'offset', 'or', 'and', 'on_conflict', 'columns'].includes(k) || k.includes('.')) continue;
      const m = /^(not\.)?(\w+)\.([\s\S]*)$/.exec(raw);
      if (!m) continue;
      const [, not, op, v] = m;
      if (op === 'eq' && !not) {
        eqs.push(k);
        if (k === 'id' && /-0000-4000-8000-/.test(v)) rows = rows.length ? [gen.row(t, gen.indexOf(v))] : [];
        else rows = rows.map((r) => ({ ...r, [k]: v === 'true' ? true : v === 'false' ? false : typeof r[k] === 'number' ? Number(v) : v }));
      } else if (op === 'in' && !not) {
        const vals = v.replace(/^\(|\)$/g, '').split(',').map((x) => x.replace(/^"|"$/g, ''));
        rows = vals[0] === '' ? [] : k === 'id' ? vals.slice(0, rows.length || 0).map((x) => gen.row(t, gen.indexOf(x))) : rows.map((r, i) => ({ ...r, [k]: vals[i % vals.length] }));
      } else if (op === 'is' && v === 'null') rows = rows.map((r) => ({ ...r, [k]: not ? r[k] ?? r.created_at ?? null : null }));
      else if (op === 'neq') rows = rows.filter((r) => String(r[k]) !== v);
      else if (['gt', 'gte', 'lt', 'lte'].includes(op)) {
        const cmp = (a) => { const x = typeof a === 'number' ? a - Number(v) : a < v ? -1 : a > v ? 1 : 0; return op === 'gt' ? x > 0 : op === 'gte' ? x >= 0 : op === 'lt' ? x < 0 : x <= 0; };
        rows = rows.filter((r) => r[k] != null && cmp(r[k]));
      }
    }
    if ((ONE_PER[t] ?? ['-']).every((c) => eqs.includes(c))) rows = rows.slice(0, 1).map((r) => ({ ...r, ...(t === 'staff_profiles' ? { full_name: gen.names[0] } : {}) }));
    for (const part of (q.get('order') ?? '').split(',').filter(Boolean).reverse()) {
      const [c, dir] = part.split('.'); const s = dir === 'desc' ? -1 : 1;
      rows = [...rows].sort((a, b) => (a[c] === b[c] ? 0 : a[c] == null ? 1 : b[c] == null ? -1 : a[c] < b[c] ? -s : s));
    }
    const total = rows.length, offset = Number(q.get('offset') ?? 0), limit = Math.min(1000, Number(q.get('limit') ?? 1000));
    rows = rows.slice(offset, offset + limit);
    const sel = q.get('select') ? parseSelect(q.get('select')) : null;
    const body = rows.map((r) => project(t, r, sel));
    const range = `${rows.length ? `${offset}-${offset + rows.length - 1}` : '*'}/${total}`;
    if (/pgrst\.object/.test(headers.accept ?? '')) return body.length ? { status: 200, body: body[0], range } : { status: 406, body: { code: 'PGRST116', message: 'no rows' } };
    return { status: 200, body, range };
  }

  const people = (f) => gen.table('profiles').map((_, i) => f(i, gen.names[i % gen.names.length]));
  const rpc = {
    fn_profit_and_loss: ({ p_from, p_to }) => {
      const out = []; if (state === 'empty') return out;
      for (let d = new Date(`${p_from.slice(0, 7)}-01T00:00:00Z`), i = 0; d.toISOString().slice(0, 10) <= p_to; d.setUTCMonth(d.getUTCMonth() + 1), i++) {
        if (state === 'one' && i) break;
        const k = state === 'demo' ? 1e6 : 1;
        const rev = state === 'demo' ? (4 + (i % 4)) * k : [1284567890.55, 12345678.9, 0, 45000, 640250000, 910000000][i % 6];
        const cogs = Math.round(rev * (i % 6 === 1 ? 1.6 : 0.42)), opex = Math.round(rev * 0.2) + (state === 'demo' ? 0 : 1250000), payroll = Math.round(rev * 0.1), commission = Math.round(rev * 0.01);
        out.push({ month: d.toISOString().slice(0, 10), revenue: rev, cogs, gross_profit: rev - cogs, opex, payroll, commission, net_profit: rev - cogs - opex - payroll - commission, sales_daily: rev * 0.5, sales_event: rev * 0.2, invoice_daily: rev * 0.2, invoice_event: rev * 0.1, other_revenue: 0 });
      }
      return out;
    },
    fn_cash_collected: () => (state === 'empty' ? 0 : gen.money[0]),
    fn_money_received: () => gen.table('payments').map((r, i) => ({ id: uid('mr', i), kind: ['sale_payment', 'invoice_payment', 'takings'][i % 3], received_on: String(r.payment_date ?? r.created_at).slice(0, 10), amount: gen.money[i % gen.money.length], method: 'bank_transfer', reference: `EVI-2026-000000001284-REVISED-B-${i}`, document: null, customer: gen.names[i % gen.names.length], source_id: uid('sales', i) })),
    fn_receivables_check: () => [{ invoices_outstanding: gen.money[0], sales_outstanding: 1, njc_outstanding: 0, documents_total: gen.money[0] + 1, ledger_balance: 1284567890.55, difference: -1272222210.65 }],
    get_kpi_period_summary: () => [{ my_rank: 3, total_staff: state === 'one' ? 1 : 1284, cnt_excellent: 1, cnt_good: 1200, cnt_satisfactory: 0, cnt_needs_improvement: 80, cnt_poor: 3 }],
    get_birthday_profiles: () => people((i, full_name) => ({ id: uid('staff_profiles', i), full_name, date_of_birth: gen.row('staff_profiles', i).date_of_birth, position: 'kitchen_manager', department_name: gen.depts[i % gen.depts.length], passport_path: i % 3 ? null : 'missing/a.png' })),
    fn_my_approvals: () => gen.table('lpos').slice(0, 8).map((_, i) => ({ kind: ['purchase_order', 'journal', 'stock_adjustment', 'supplier_payment'][i % 4], record_id: uid('lpos', i), title: `Purchase order EVI-2026-000000001284-REVISED-B-${i}`, detail: gen.prose[i % gen.prose.length], amount: gen.money[i % gen.money.length], tier: 1, prepared_by: uid('users', i), preparer_name: gen.names[i % gen.names.length], waiting_since: new Date(Date.now() - i * 9e7).toISOString(), can_decide: i % 3 !== 0, why_not: i % 3 ? null : 'This is above your approval limit. It needs: Owner.' })),
    fn_people_access: () => people((i, person_name) => ({ user_id: uid('users', i), person_name, email: i % 4 ? 'bartholomew.fitzgerald@northwind-industries-holdings.example.com' : 'a@b.test', legacy_role: i ? 'employee' : 'admin', role_status: 'approved', department_id: uid('departments', i % 4), roles: [], conflicts: [], last_sign_in: i % 3 ? new Date().toISOString() : null, is_shared: false, is_emergency: false })),
    fn_audit_feed: () => gen.table('expenses').map((_, i) => ({ id: 5000 - i, occurred_at: new Date(Date.now() - i * 36e5).toISOString(), table_name: ['expenses', 'user_roles', 'invoices'][i % 3], record_id: uid('x', i), action: ['UPDATE', 'INSERT', 'DELETE'][i % 3], actor: i % 5 ? uid('users', i) : null, actor_name: i % 5 ? gen.names[i % gen.names.length] : null, subject_user: null, subject_name: null, old_data: { status: 'pending', description: gen.prose[0] }, new_data: { status: 'approved', description: gen.prose[1] } })),
    sms_my_access: () => ({ view: true, send: as !== 'staff', configure: as !== 'staff' }),
    sms_audience_summary: ({ p_body }) => { const n = state === 'empty' ? 0 : state === 'one' ? 1 : state === 'many' ? 9412 : 248; return { recipients: n, pages: n * 2, longest: 2, no_phone: n ? 14 : 0, invalid: n ? 3 : 0, opted_out: n ? 2 : 0, no_invoice: n ? 31 : 0,
      sample: n ? [{ name: gen.names[0], phone: '2348031234567', text: String(p_body ?? '').replace(/\{\s*name\s*\}/gi, gen.names[0]).replace(/\{\s*balance\s*\}/gi, 'NGN 1,284,567,890.55').replace(/\{\s*invoice_number\s*\}/gi, 'EVI-2026-000000001284-REVISED-B').replace(/\{\s*due_date\s*\}/gi, '9 Jan 2027') }] : [] }; },
    sms_reminders_due_today: () => gen.table('sms_reminder_rules').map((r, i) => ({ rule_id: r.id, due: [0, 4, 1284, 1][i % 4] })),
    sms_create_campaign: () => uid('sms_campaigns', 0),
    sms_cancel_campaign: () => 12, sms_retry_failed: () => 3, sms_mark_whatsapp: () => null,
    get_shared_invoice: () => ({ invoice: { ...gen.row('invoices', 0), status: 'invoice' }, items: gen.table('invoice_items').slice(0, 12), seller: gen.row('company_profile', 0), expires_at: null }),
  };

  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const user = { id: ME, aud: 'authenticated', role: 'authenticated', email: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com', factors: [], app_metadata: {}, user_metadata: { full_name: gen.names[0] }, created_at: '2024-01-01T00:00:00Z' };
  const exp = Math.floor(Date.now() / 1000) + 86400 * 7;
  const session = { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: ME, exp, aal: 'aal1', role: 'authenticated', email: user.email, session_id: 'dev' })}.dev`, refresh_token: 'dev', token_type: 'bearer', expires_in: 86400 * 7, expires_at: exp, user };

  return {
    session,
    handle(method, url, headers, body) {
      const p = url.pathname;
      if (p.startsWith('/auth/v1/user')) return { status: 200, body: user };
      if (p.startsWith('/auth/v1/logout')) return { status: 204 };
      if (p.startsWith('/auth/v1/')) return { status: 200, body: session };
      if (p.startsWith('/functions/v1/sms')) {
        const act = body?.action;
        if (act === 'balance') return { status: 200, body: state === 'empty' ? { connected: false } : { connected: true, balance: state === 'demo' ? 10475.7 : 1284567890.55, currency: 'NGN' } };
        if (act === 'senders') return { status: 200, body: { connected: true, fallback: null, senders: [{ sender_id: 'Sizzling', status: 'active' }, { sender_id: 'SizzlingNG', status: 'pending' }] } };
        if (act === 'status') return { status: 200, body: { asked: 12, checked: 12, updated: 9 } };
        return { status: 200, body: { sent: 248, failed: 0, remaining: 0, stopped: null } };
      }
      if (p.startsWith('/storage/v1/')) return { status: 404, body: { statusCode: '404', error: 'not_found', message: 'Object not found' } };
      const fn = /^\/rest\/v1\/rpc\/(\w+)/.exec(p)?.[1];
      if (fn) return rpc[fn] ? { status: 200, body: rpc[fn](body ?? {}) } : { status: 404, body: { code: 'PGRST202', message: `Could not find the function public.${fn}` } };
      const t = /^\/rest\/v1\/(\w+)/.exec(p)?.[1];
      if (!t) return { status: 404, body: { message: 'not mocked' } };
      if (method !== 'GET' && method !== 'HEAD') {
        const rows = (Array.isArray(body) ? body : [body ?? {}]).map((r, i) => ({ ...gen.row(t, 900 + i), ...r }));
        return { status: 200, body: /pgrst\.object/.test(headers.accept ?? '') ? rows[0] : rows };
      }
      return rest(t, url.searchParams, headers);
    },
  };
}
