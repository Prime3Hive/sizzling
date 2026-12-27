import { describe, expect, it } from 'vitest';
import { LEGACY_ACCESS, decide, featureFromRoles, holds, type MyAccess } from './access';

const withRoles = (mode: MyAccess['mode'], permissions: MyAccess['permissions'], assigned = true): MyAccess =>
  ({ ...LEGACY_ACCESS, mode, permissions, assigned });

describe('decide', () => {
  it('legacy mode returns the old answer and never reports a difference', () => {
    expect(decide(withRoles('legacy', {}), 'payroll', 'view', true)).toMatchObject({ answer: true, differs: false });
  });
  it('shadow mode returns the old answer and reports a difference', () => {
    expect(decide(withRoles('shadow', {}), 'payroll', 'view', true)).toMatchObject({ answer: true, differs: true });
    expect(decide(withRoles('shadow', { 'payroll.view': 'all' }), 'payroll', 'view', true).differs).toBe(false);
  });
  it('shadow mode stays quiet for someone with no roles assigned yet', () => {
    expect(decide(withRoles('shadow', {}, false), 'payroll', 'view', true).differs).toBe(false);
  });
  it('roles mode returns the new answer whatever the old one was', () => {
    expect(decide(withRoles('roles', {}), 'payroll', 'view', true).answer).toBe(false);
    expect(decide(withRoles('roles', { 'payroll.view': 'all' }), 'payroll', 'view', false).answer).toBe(true);
  });
  it('"all" is not satisfied by a permission for own records', () => {
    const a = withRoles('roles', { 'expense.view': 'own' });
    expect(holds(a, 'expense', 'view')).toBe(true);
    expect(holds(a, 'expense', 'view', true)).toBe(false);
  });
});

describe('featureFromRoles', () => {
  it('maps old feature keys to permissions', () => {
    const hr = withRoles('roles', { 'attendance.create': 'all', 'staff_record.view': 'all' });
    expect(featureFromRoles(hr, 'mark_attendance')).toBe(true);
    expect(featureFromRoles(hr, 'view_payroll')).toBe(false);
    expect(featureFromRoles(withRoles('roles', { 'staff_record.view': 'own' }), 'view_all_staff')).toBe(false);
  });
  it('lets a department head approve attendance', () => {
    expect(featureFromRoles({ ...withRoles('roles', {}), head_of: ['d1'] }, 'approve_attendance')).toBe(true);
  });
});
