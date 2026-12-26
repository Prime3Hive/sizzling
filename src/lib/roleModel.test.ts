import { describe, expect, it } from 'vitest';
import { conflictsIn, describeRole, type RolePermission } from './roleModel';

const perms: RolePermission[] = [
  { role_key: 'sales_officer', permission_key: 'quotation.create', scope: 'own' },
  { role_key: 'sales_officer', permission_key: 'quotation.view', scope: 'own' },
  { role_key: 'sales_officer', permission_key: 'invoice.view', scope: 'own' },
  { role_key: 'owner', permission_key: 'invoice.view', scope: 'all' },
];

describe('describeRole', () => {
  it('groups actions by resource, in order, and states the scope', () => {
    expect(describeRole('sales_officer', perms)).toEqual([
      { resource: 'Quotations', text: 'view, create (own records only)', viewOnly: false },
      { resource: 'Invoices', text: 'view (own records only)', viewOnly: true },
    ]);
  });
  it('says nothing about scope when it covers everything', () => {
    expect(describeRole('owner', perms)[0].text).toBe('view');
  });
});

describe('conflictsIn', () => {
  it('finds a conflicting pair', () => {
    const c = [{ role_a: 'accounts_officer', role_b: 'finance_manager', reason: 'x' }];
    expect(conflictsIn(['finance_manager', 'accounts_officer'], c)).toHaveLength(1);
    expect(conflictsIn(['finance_manager', 'storekeeper'], c)).toHaveLength(0);
  });
});
