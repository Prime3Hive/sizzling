import { describe as group, expect, it } from 'vitest';
import { describe, type AuditRow } from './auditLog';

const row = (r: Partial<AuditRow>): AuditRow => ({
  id: 1, occurred_at: '2026-12-26T10:00:00Z', table_name: 'user_roles', record_id: null, action: 'UPDATE',
  actor: 'a', actor_name: 'Admin', subject_user: 'u', subject_name: 'Ada Obi', old_data: null, new_data: null, ...r,
});
const ctx = { departmentName: (id: string) => (id === 'd1' ? 'Sales' : null) };

group('describe', () => {
  it('shows a role change with old and new value', () => {
    expect(describe(row({ old_data: { role: 'manager' }, new_data: { role: 'employee' } }), ctx))
      .toBe('Login for Ada Obi: Role: Manager → Staff');
  });
  it('names the department', () => {
    expect(describe(row({ old_data: { department_id: null }, new_data: { department_id: 'd1' } }), ctx))
      .toBe('Login for Ada Obi: Department: nothing → Sales');
  });
  it('says disabled, with the reason', () => {
    expect(describe(row({ old_data: { role_status: 'approved' }, new_data: { role_status: 'disabled', disabled_reason: 'Left' } })))
      .toBe('Disabled the login for Ada Obi: Left');
  });
  it('tells an approval from a re-enable', () => {
    expect(describe(row({ old_data: { role_status: 'pending' }, new_data: { role_status: 'approved' } }))).toMatch(/^Approved the sign-up/);
    expect(describe(row({ old_data: { role_status: 'disabled' }, new_data: { role_status: 'approved' } }))).toMatch(/^Enabled the login/);
  });
  it('spells out access flags', () => {
    expect(describe(row({ table_name: 'user_permissions', action: 'INSERT',
      new_data: { module_name: 'invoices', can_view: true, can_create: true, can_update: false, can_delete: false } })))
      .toBe('Set personal access for Ada Obi to invoices: see, add');
  });
  it('describes an export', () => {
    expect(describe(row({ table_name: 'export', action: 'EXPORT', subject_name: null, new_data: { what: 'Expenses', format: 'csv', rows: 229 } })))
      .toBe('Exported “Expenses” as CSV, 229 rows');
  });
});
