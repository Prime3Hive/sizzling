// Turns the schema into rows. "worst" values are ones a real user could type
// or a real month could produce; "demo" values are the kind ones screens get
// designed against. Same row number, same table: always the same row.

const NAMES = {
  worst: ['Oluwaseun Adebayo-Ogunlesi Fitzgerald III', 'Jo', 'Chukwuemeka Nnamdi Okonkwo-Eze', 'Đặng Thị Ngọc Hân', "Seán O'Brien-Ó Súilleabháin", 'نور الهدى عبد الرحمن', '🦊 Fox', 'dana', '  Sam   Lee ', 'Aleksandra Wiśniewska-Kowalczyk', 'J', 'Temitope Oluwafunmilayo Akinwande-Balogun'],
  demo: ['Ada Obi', 'Tunde Bello', 'Ngozi Eze', 'Femi Ade', 'Zainab Musa', 'Chidi Okoro'],
};
const COMPANIES = {
  worst: ['National Judicial Council Staff Multipurpose Cooperative Society Limited (Abuja Headquarters Annex)', 'K', 'Benachrichtigungseinstellungen GmbH & Co. KG', "Mama Ngozi's “Best” Pepper & Spice <b>Wholesale</b>", '王秀英 Trading', 'Q3-SUPPLIER_IMPORT_2026_FINAL_revised_v12'],
  demo: ['Fresh Farms', 'NJC', 'Kano Spices', 'Lagos Packaging'],
};
const ITEMS = {
  worst: ['Smoked Cameroon Pepper, Extra Hot, Stone-Ground (Export Grade, Vacuum Packed 25 kg)', 'Egg', 'Groundnut Oil — Cold Pressed & Double Filtered', 'SUYA-SPICE-MIX_NO_SALT_BULK_2026', 'Crème fraîche', '<b>Bay leaf</b> &amp; thyme', 'Ata rodo'],
  demo: ['Curry Powder', 'Thyme', 'Suya Mix', 'Pepper', 'Ginger'],
};
const PROSE = {
  worst: ['Emergency replacement of the walk-in freezer compressor after the third power surge this month, including call-out, parts and a loan unit for the weekend', 'Gas', 'See https://example.com/workspaces/sizzling/receipts/9f8e7d6c5b4a?tab=comments&filter=unresolved', 'Line one\nLine two', '**Urgent** &amp; <script>alert(1)</script>', 'Transport'],
  demo: ['Diesel for generator', 'Market run', 'Cleaning supplies', 'Monthly internet'],
};
const EMAILS = { worst: ['bartholomew.fitzgerald@northwind-industries-holdings.example.com', 'a@b.test', 'first.last+billing-notifications@example.com', null], demo: ['ada@example.com', 'tunde@example.com'] };
const DEPTS = { worst: ['Kitchen Operations, Quality Assurance & Food Safety Compliance', 'HR', 'Benachrichtigungseinstellungen', 'Events'], demo: ['Kitchen', 'HR', 'Finance', 'Events'] };
const CATS = { worst: ['repairs, maintenance and equipment servicing', 'fuel', 'raw_materials', 'packaging & consumables', 'miscellaneous'], demo: ['fuel', 'supplies', 'transport', 'utilities'] };
const MONEY = { worst: [12345678.9, 1, 0, 1284567890.55, 0.3, 45000, 999999.995, 88250000], demo: [45000, 12000, 8500, 96000] };
const QTY = { worst: [1284567.333, 1, 0, 0.125, 1000000, 12.5], demo: [12, 40, 8, 25] };
const PCT = { worst: [142, 0, 100, 33.333333333333336, 1, 59.5], demo: [82, 64, 91, 75] };

// Allowed values the database enforces in code, not in a CHECK we can read.
const KNOWN = {
  'report_assignments.due_time': ['17:30', '09:00', null], 'checklist_assignments.due_time': ['17:30', '09:00', null],
  'attendance_records.corrected_from': ['absent', null, 'late'],
  'budget_summary.type': ['monthly', 'week', 'event', 'activity'], 'inventory_requests.status': ['pending', 'approved', 'rejected', 'fulfilled'],
  'inventory_request_items.kind': ['sku', 'other', 'cash'], 'payroll_records.status': ['pending', 'paid'], 'sales.status': ['completed', 'pending', 'cancelled'],
  'staff_leave_requests.status': ['pending', 'approved', 'rejected'], 'staff_leave_requests.leave_type': ['annual', 'sick', 'casual', 'maternity'],
  'staff_complaints.status': ['open', 'in_review', 'resolved'], 'staff_complaints.priority': ['low', 'medium', 'high'], 'sales.sale_type': ['daily', 'event'],
  'njc_supplies.payment_status': ['pending', 'paid', 'partial'], 'expenses.account_type': ['COGS', 'OpEX'], 'finance_ledger.invoice_type': ['daily_sales', 'event'],
  'journal_entries.source_type': ['manual', 'sale', 'invoice', 'expense', 'payroll'], 'notifications.type': ['leave', 'inventory', 'finance', 'approval', 'kpi'],
  'inventory_movements.reference_type': ['manual', 'invoice', 'lpo', 'production'], 'payroll_records.position': ['managing_director', 'kitchen_manager', 'staff'],
  'checklist_templates.checklist_type': ['daily', 'weekly'], 'stock_takes.status': ['draft', 'completed'], 'invoice_items.discount_type': ['percent', 'amount'],
  'staff_profiles.employment_type': ['full_time', 'contract'], 'staff_profiles.marital_status': ['single', 'married'],
  'sms_settings.reminder_hour': [9], 'sms_settings.sender_id': ['Sizzling'], 'sms_reminder_rules.days': [3, 0, 7, 1], 'sms_messages.segments': [1, 1, 2],
  'sms_messages.phone': ['2348031234567', '2348055550000', '447911123456'], 'sms_contacts.phone': ['2348031234567', '2348055550000', '447911123456'], 'sms_opt_outs.phone': Array.from({ length: 24 }, (_, i) => `23480312345${String(i).padStart(2, '0')}`),
};
const DEFAULT_REFS = { product_id: 'products', sku_id: 'skus', invoice_id: 'invoices', department_id: 'departments', warehouse_id: 'warehouses', payee_id: 'payees', customer_id: 'customers', staff_profile_id: 'staff_profiles', period_id: 'kpi_periods', category_id: 'expense_categories', account_id: 'chart_of_accounts', entry_id: 'journal_entries', budget_id: 'budgets', sale_id: 'sales', lpo_id: 'lpos' };
const SINGLE = new Set(['inventory_settings', 'commission_settings', 'expense_settings', 'security_settings', 'access_settings', 'company_profile', 'sms_settings']);
const FULL = 24;

export const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
export const uid = (table, i) => `${hash(table).toString(16).padStart(8, '0')}-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
const indexOf = (id) => parseInt(String(id).slice(-12), 16) || 0;
export const ME = uid('users', 0);
const day = (n) => new Date(Date.now() - n * 86400000);
const ymd = (d) => d.toISOString().slice(0, 10);

export function makeRows(schema, state, as = 'admin') {
  const kind = state === 'demo' ? 'demo' : 'worst';
  const size = (t) => SINGLE.has(t) ? 1 : state === 'empty' ? (t === 'user_roles' || t === 'staff_profiles' || t === 'profiles' ? 1 : 0) : state === 'one' ? 1 : state === 'many' ? 1000 : FULL;
  const refOf = (t, c) => {
    const known = schema[t]?.[c]?.ref ?? DEFAULT_REFS[c];
    if (known) return known;
    return /(^|_)(user_id|by|actor|approver|delegate|recipient_id|sender_id|assigned_to)$/.test(c) ? 'users' : null;
  };

  function value(t, c, info, i) {
    const pick = (set, salt = 0) => { const a = Array.isArray(set) ? set : set[kind]; return a[(i + salt) % a.length]; };
    const type = info?.type ?? 'text';
    const optional = kind === 'worst' && info?.nullable !== false && i % 5 === 3;
    const vals = KNOWN[`${t}.${c}`] ?? info?.values;
    if (c === 'id') return /int|serial/.test(type) || info?.type === 'numeric' ? i + 1 : uid(t, i);
    if (t === 'user_roles' && i === 0) { if (c === 'role') return as === 'staff' ? 'employee' : 'admin'; if (c === 'role_status') return 'approved'; }
    if (t === 'staff_profiles' && c === 'employment_status') return 'active';
    if (t === 'access_settings') { if (c === 'mode') return 'legacy'; if (c === 'escalation_days') return 2; }
    if (vals?.length) return pick(vals);
    const ref = refOf(t, c);
    if (ref) return optional && !/^(user_id|linked_user_id)$/.test(c) ? null : uid(ref, i % (state === 'one' ? 1 : FULL));
    if (/bool/.test(type)) return /^is_active|active$|^can_/.test(c) ? true : /archived|reversed|locked|require/.test(c) ? false : i % 2 === 0;
    if (/\[\]/.test(type)) return pick([['design', 'urgent', 'customer-feedback-from-enterprise-onboarding'], []]);
    // A commission month is only ever booked once it has closed, with its weeks as a list.
    if (t === 'commission_periods') {
      const now = new Date(), first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1 - i, 1));
      if (c === 'period_month') return ymd(first);
      if (c === 'weeks') return [0, 1, 2, 3].map((w) => {
        const at = (n) => ymd(new Date(first.getTime() + (w * 7 + n) * 86400000)), sales = MONEY[kind][w % MONEY[kind].length];
        return { week: w + 1, start: at(0), end: at(6), sales, flat: 0, excess: 0, total: 0 };
      });
    }
    // Stock history restarts at an item's last unit change, so keep that change in the past.
    if (t === 'product_unit_changes' && c === 'changed_at') return day(300 + i).toISOString();
    if (/json/.test(type)) return /items|lines|answers/.test(c) ? [] : {};
    if (/(cancelled|rejected|reversed|revoked|voided|merged|deleted)_at$|^merged_into$/.test(c)) return null;
    if (c === 'work_date' || c === 'week_start' || c === 'week_end') { const base = new Date(); const dow = (base.getUTCDay() + 6) % 7; const n = c === 'work_date' ? dow - (i % 7) : dow + i * 7 - (c === 'week_end' ? 6 : 0); return ymd(day(n)); }
    if (c === 'date_of_birth') return ymd(new Date(Date.UTC(1960 + (i * 3) % 45, (i * 5) % 12, 1 + (i * 7) % 28)));
    if (/period_month/.test(c)) return ymd(day(i * 30)).slice(0, 8) + '01';
    if (/^(end_date|due_date|valid_until|expires?_(at|on)|period_end|ends_on)$/.test(c)) return /timestamp|_at$/.test(type + c) ? day(i * 6 - 9).toISOString() : ymd(day(i * 6 - 9));
    if (/^date$/.test(type) || /(^|_)date$|_on$|^start_date$|^period_start$|locked_through/.test(c)) return ymd(day(c === 'start_date' || c === 'period_start' ? i * 6 : i * 6));
    if (/timestamp/.test(type) || /_at$/.test(c)) return optional && !/created_at|updated_at/.test(c) ? null : day(i * 6).toISOString();
    if (/num|int|dec|double|real|float/.test(type)) {
      const whole = /int|serial/.test(type) || /days|count$/.test(c);
      if (/_minor$/.test(c)) return Math.round(pick(MONEY) * 100);
      if (/percent|percentage|rate|pct/.test(c)) return pick(PCT);
      if (/^(sort_order|tier|entry_no|line_no|position)$/.test(c)) return i + 1;
      if (/year_of_joining/.test(c)) return 2008 + (i % 18);
      if (/factor/.test(c)) return pick([12, 25, 1000]);
      if (/quantity_change/.test(c)) return Math.max(1, pick(QTY)) * (i % 7 ? -1 : 1);
      if (/quantity|qty|stock|level|batches|count|days|yield/.test(c)) return whole ? Math.ceil(pick(QTY)) : pick(QTY);
      if (/score|weight/.test(c)) return pick([5, 10, 0, 7.5]);
      return pick(MONEY);
    }
    // Text, by what the column holds.
    if (optional && !/name|title|number|code|category|unit|uom|description|key/.test(c)) return null;
    if (/email/.test(c)) return pick(EMAILS) ?? (info?.nullable === false ? 'a@b.test' : null);
    if (/phone/.test(c)) return pick(kind === 'worst' ? ['+234 (0) 803 000 0000 ext. 4417 / 0809 000 0000', '0803', '08030000000'] : ['08030000000']);
    if (/receipt_path|passport_path|storage_path|file_path/.test(c)) return pick(['missing/IMG_20250914_183022_HDR_portrait_edited_edited.HEIC', null]);
    if (/file_name/.test(c)) return pick(['Q3 Board Deck — FINAL (revised) v12 [approved by legal].pdf', 'a.pdf']);
    if (/color|colour/.test(c)) return pick(['#3b82f6', '#10b981', '#f59e0b']);
    if (/account_number/.test(c)) return '0123456789';
    if (/_code$|^code$|(^|_)number$|reference|sku_code|tin$/.test(c)) return pick(kind === 'worst' ? ['EVI-2026-000000001284-REVISED-B', '7', 'LPO/2026/12/00001'] : ['INV-0012', 'INV-0013']) + `-${i}`;
    if (/unit|uom/.test(c)) return pick(kind === 'worst' ? ['25 kg vacuum-packed carton', 'g', 'pcs', 'litre'] : ['kg', 'pcs']);
    if (/payment_method/.test(c)) return pick(['bank_transfer', 'cash', 'pos']);
    if (/bank_name|bank$/.test(c)) return pick(kind === 'worst' ? ['Stanbic IBTC Bank Nigeria PLC (Domiciliary)', 'GTB'] : ['GTBank']);
    if (/category|cost_cent/.test(c)) return pick(CATS);
    if (/report_type|grade/.test(c)) return pick(['A', 'B']);
    if (t === 'departments' && c === 'name') return pick(DEPTS);
    if (t === 'warehouses' && c === 'name') return pick(kind === 'worst' ? ['Main cold store, ground floor (behind the loading bay)', 'B'] : ['Main store']);
    if (/^(products|skus|recipes|inventory_request_items|invoice_items|lpo_items|product_bundle_items)$/.test(t) && /name|description/.test(c)) return pick(ITEMS);
    if (/supplier|customer|payee|company|vendor/.test(c) || (/^(customers|payees|company_profile|company_folders)$/.test(t) && c === 'name')) return pick(COMPANIES);
    if (/full_name|person|contact_name|next_of_kin|_name$/.test(c) && !/account|unit|item/.test(c)) return pick(NAMES);
    if (/address/.test(c)) return pick(kind === 'worst' ? ['Flat 12B, Block C, Oluwole Shopping Complex, 1004 Adeola Odeku Street Extension, off Ahmadu Bello Way, Victoria Island, Lagos', 'Jos'] : ['12 Marina, Lagos']);
    if (/^name$|title/.test(c)) return pick(kind === 'worst' ? ['Fourth-quarter consolidated kitchen operations and event logistics', 'Q', 'Benachrichtigungseinstellungen', 'December'] : ['December', 'Kitchen', 'Weekly plan', 'Events']);
    return pick(PROSE);
  }

  function row(t, i) {
    const out = {};
    for (const [c, info] of Object.entries(schema[t] ?? {})) out[c] = value(t, c, info, i);
    return out;
  }
  const table = (t) => Array.from({ length: size(t) }, (_, i) => row(t, i));
  return { row, table, size, refOf, value, indexOf, names: NAMES[kind], depts: DEPTS[kind], prose: PROSE[kind], money: MONEY[kind], pct: PCT[kind] };
}
