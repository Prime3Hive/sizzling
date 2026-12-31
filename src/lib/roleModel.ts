// Reading the role tables for the Roles screen, and saying them in words.

export interface RoleRow { key: string; name: string; purpose: string; sort_order: number; approval_tier: number; requires_mfa: boolean; is_addon: boolean }
export interface RolePermission { role_key: string; permission_key: string; scope: 'own' | 'department' | 'all' }
export interface RoleConflict { role_a: string; role_b: string; reason: string }

const RESOURCE_LABEL: Record<string, string> = {
  customer: 'Customers', quotation: 'Quotations', invoice: 'Invoices', credit_note: 'Credit notes and refunds',
  receipt: 'Receipts from customers', shop_sale: 'Shop sales', cash_up: 'Daily cash-up', expense: 'Expenses',
  supplier_bill: 'Supplier bills', supplier_payment: 'Supplier payments', journal: 'Journal entries',
  bank_reconciliation: 'Bank reconciliation', period: 'Period close', accounts_setup: 'Chart of accounts and tax codes',
  financial_report: 'Financial reports', item: 'Items and recipes', stock_request: 'Stock requests',
  goods_received: 'Goods received', stock_issue: 'Stock issue and usage', stock_count: 'Stock count',
  stock_adjustment: 'Stock adjustments', production: 'Production runs', yaji: 'Yaji inventory', supplier: 'Suppliers',
  purchase_order: 'Purchase orders', stock_report: 'Stock reports', staff_record: 'Staff records',
  salary: 'Salary and bank details', leave: 'Leave', attendance: 'Attendance', payroll: 'Payroll',
  commission: 'Sales commission', complaint: 'Complaints', kpi: 'Performance (retired)', user: 'Users and roles',
  bank_account: 'Company bank accounts', company_settings: 'Company settings and files', audit_log: 'Audit log',
  approval_limit: 'Approval limits', everything: 'Every record',
};
const ACTION_ORDER = ['view', 'create', 'edit', 'approve', 'post', 'void', 'export', 'configure'];
const ACTION_LABEL: Record<string, string> = {
  view: 'view', create: 'create', edit: 'edit', approve: 'approve', post: 'post or pay', void: 'void', export: 'export', configure: 'set up',
};

export const resourceLabel = (r: string) => RESOURCE_LABEL[r] ?? r.replace(/_/g, ' ');

/** One role's permissions as lines: "Invoices: view, create (own records only)". View-only lines last. */
export function describeRole(roleKey: string, perms: RolePermission[]): { resource: string; text: string; viewOnly: boolean }[] {
  const by = new Map<string, { actions: string[]; scopes: Set<string> }>();
  for (const p of perms) {
    if (p.role_key !== roleKey) continue;
    const [resource, action] = p.permission_key.split('.');
    const e = by.get(resource) ?? { actions: [], scopes: new Set<string>() };
    e.actions.push(action); e.scopes.add(p.scope);
    by.set(resource, e);
  }
  return [...by.entries()].map(([resource, e]) => {
    const actions = e.actions.sort((a, b) => ACTION_ORDER.indexOf(a) - ACTION_ORDER.indexOf(b));
    const scope = e.scopes.has('all') ? '' : e.scopes.has('department') ? ' (own department)' : ' (own records only)';
    return {
      resource: resourceLabel(resource),
      text: actions.map((a) => ACTION_LABEL[a] ?? a).join(', ') + scope,
      viewOnly: actions.every((a) => a === 'view' || a === 'export'),
    };
  }).sort((a, b) => Number(a.viewOnly) - Number(b.viewOnly) || a.resource.localeCompare(b.resource));
}

/** Conflicting pairs inside a set of roles. */
export function conflictsIn(roles: string[], conflicts: RoleConflict[]): RoleConflict[] {
  return conflicts.filter((c) => roles.includes(c.role_a) && roles.includes(c.role_b));
}

/** The old role a person's new roles would show as, for the "today / becomes" column. */
export const LEGACY_ROLE_LABEL: Record<string, string> = { admin: 'Admin', manager: 'Manager', hr: 'HR', employee: 'Staff' };
