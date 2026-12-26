// Turning an audit_log row into a sentence a person can read.

export interface AuditRow {
  id: number;
  occurred_at: string;
  table_name: string;
  record_id: string | null;
  action: 'INSERT' | 'UPDATE' | 'DELETE' | 'EXPORT';
  actor: string | null;
  actor_name: string | null;
  subject_user: string | null;
  subject_name: string | null;
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
}

export type AuditArea = 'all' | 'access' | 'approvals' | 'voids' | 'exports';

export const AUDIT_AREAS: { value: AuditArea; label: string }[] = [
  { value: 'all', label: 'Everything' },
  { value: 'access', label: 'Roles & access' },
  { value: 'approvals', label: 'Approvals' },
  { value: 'voids', label: 'Cancellations' },
  { value: 'exports', label: 'Exports' },
];

const TABLE_LABEL: Record<string, string> = {
  user_roles: 'Login', user_permissions: 'Personal access', department_permissions: 'Department access',
  departments: 'Department', security_settings: 'Sign-in security', export: 'Export',
  invoices: 'Invoice', invoice_payments: 'Invoice payment', expenses: 'Expense', payroll_records: 'Payroll',
  sales: 'Sale', payments: 'Payment', payables: 'Supplier bill', customers: 'Customer', payees: 'Supplier',
  attendance_weeks: 'Attendance week', attendance_records: 'Attendance', inventory_settings: 'Inventory settings',
  bank_statement_lines: 'Bank statement line', bank_reconciliations: 'Bank reconciliation',
};

const FIELD_LABEL: Record<string, string> = {
  role: 'Role', role_status: 'Status', department_id: 'Department', disabled_reason: 'Reason',
  can_view: 'See', can_create: 'Add', can_update: 'Edit', can_delete: 'Delete',
  require_admin_mfa: 'Second step for admins', module_name: 'Area', status: 'Status',
};

const ROLE_LABEL: Record<string, string> = { employee: 'Staff', hr: 'HR', manager: 'Manager', admin: 'Admin' };
const STATUS_LABEL: Record<string, string> = {
  approved: 'Active', pending: 'Waiting for approval', disabled: 'Disabled', rejected: 'Rejected',
};
// Stamps and ids that say nothing a reader needs beside the change itself.
const NOISE = new Set(['id', 'user_id', 'created_at', 'updated_at', 'assigned_at', 'assigned_by', 'created_by',
  'updated_by', 'disabled_at', 'disabled_by', 'approved_by', 'approved_at']);

export const tableLabel = (t: string) => TABLE_LABEL[t] ?? t.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
export const fieldLabel = (f: string) => FIELD_LABEL[f] ?? f.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export interface AuditContext { departmentName: (id: string) => string | null }

export function showValue(table: string, field: string, value: unknown, ctx?: AuditContext): string {
  if (value === null || value === undefined || value === '') return 'nothing';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (field === 'role' && typeof value === 'string') return ROLE_LABEL[value] ?? value;
  if (table === 'user_roles' && field === 'role_status' && typeof value === 'string') return STATUS_LABEL[value] ?? value;
  if (field === 'department_id' && typeof value === 'string') return ctx?.departmentName(value) ?? 'a department';
  if (typeof value === 'object') return JSON.stringify(value);
  const s = String(value);
  return s.length > 80 ? `${s.slice(0, 77)}…` : s;
}

const flags = (d: Record<string, unknown> | null) =>
  !d ? 'nothing'
    : [d.can_view && 'see', d.can_create && 'add', d.can_update && 'edit', d.can_delete && 'delete'].filter(Boolean).join(', ') || 'no access';

/** One line saying what happened. */
export function describe(row: AuditRow, ctx?: AuditContext): string {
  const { table_name: t, action, old_data: o, new_data: n } = row;
  const about = row.subject_name ? ` for ${row.subject_name}` : '';

  if (action === 'EXPORT') {
    const rows = typeof n?.rows === 'number' ? `, ${n.rows} rows` : '';
    return `Exported “${n?.what ?? 'a table'}” as ${String(n?.format ?? 'a file').toUpperCase()}${rows}`;
  }

  if (t === 'user_permissions' || t === 'department_permissions') {
    const area = String((n ?? o)?.module_name ?? 'an area');
    const whose = t === 'user_permissions'
      ? `personal access${about}`
      : `access for ${ctx?.departmentName(String((n ?? o)?.department_id ?? '')) ?? 'a department'}`;
    if (action === 'DELETE') return `Removed ${whose} to ${area} (was: ${flags(o)})`;
    if (action === 'INSERT') return `Set ${whose} to ${area}: ${flags(n)}`;
    // An update carries only what changed, so say which switches moved.
    const moved = Object.keys(n ?? {}).filter((k) => k.startsWith('can_'))
      .map((k) => `${fieldLabel(k).toLowerCase()} ${n![k] ? 'on' : 'off'}`);
    return `Changed ${whose} to ${area}: ${moved.join(', ') || 'no change to the switches'}`;
  }

  if (t === 'user_roles') {
    if (action === 'INSERT') return `Login created${about} as ${showValue(t, 'role', n?.role)} (${showValue(t, 'role_status', n?.role_status)})`;
    if (action === 'DELETE') return `Login removed${about}`;
    if (n?.role_status === 'disabled') return `Disabled the login${about}${n.disabled_reason ? `: ${n.disabled_reason}` : ''}`;
    if (n?.role_status === 'rejected') return `Rejected the sign-up${about}${n.disabled_reason ? `: ${n.disabled_reason}` : ''}`;
    if (n?.role_status === 'approved' && o?.role_status === 'pending') return `Approved the sign-up${about}`;
    if (n?.role_status === 'approved' && o?.role_status) return `Enabled the login${about}`;
  }

  if (action === 'INSERT') return `${tableLabel(t)} created${about}`;
  if (action === 'DELETE') return `${tableLabel(t)} deleted${about}`;

  const changes = Object.keys(n ?? {}).filter((k) => !NOISE.has(k))
    .map((k) => `${fieldLabel(k)}: ${showValue(t, k, o?.[k], ctx)} → ${showValue(t, k, n?.[k], ctx)}`);
  return `${tableLabel(t)}${about}: ${changes.join('; ') || 'updated'}`;
}
