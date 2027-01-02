import { describe, expect, it } from 'vitest';
import { canYaji, landingOf, locate, visibleWorkspaces, WORKSPACES, type NavAccess } from './navigation';
import { leaveUsage } from '@/lib/leave';

const as = (role: 'admin' | 'manager' | 'hr' | 'employee', modules: string[] = [], features: string[] = []): NavAccess => ({
  isAdmin: role === 'admin',
  isManager: role === 'manager',
  isHR: role === 'hr',
  isEmployee: role === 'employee',
  isPending: false,
  hasPermission: (m) => role === 'admin' || modules.includes(m),
  canFeature: (f) => role === 'admin' || features.includes(f),
});

const ws = (id: string) => WORKSPACES.find((w) => w.id === id)!;

describe('navigation', () => {
  it('gives an employee only Stock (stock requests) and Me', () => {
    expect(visibleWorkspaces(as('employee')).map((w) => w.id)).toEqual(['operations', 'me']);
  });

  it('never shows Admin to anyone but admins', () => {
    for (const role of ['manager', 'hr', 'employee'] as const) {
      expect(visibleWorkspaces(as(role)).some((w) => w.id === 'admin')).toBe(false);
    }
    expect(visibleWorkspaces(as('admin')).some((w) => w.id === 'admin')).toBe(true);
  });

  it('shows Sales tabs only for the modules a user holds', () => {
    const a = as('employee', ['invoices']);
    expect(landingOf(ws('sales'), a)).toBe('/business/invoices');
    expect(landingOf(ws('sales'), as('employee'))).toBeNull();
    // Holding invoices does not open the books.
    expect(landingOf(ws('finance'), a)).toBeNull();
  });

  it('keeps every workspace to a row of tabs a phone can show', () => {
    for (const id of ['sales', 'buying', 'operations', 'finance']) {
      expect(ws(id).tabs.length).toBeLessThanOrEqual(6);
    }
  });

  it('puts each page in exactly one of the work workspaces', () => {
    const work = WORKSPACES.filter((w) => ['sales', 'buying', 'operations', 'finance'].includes(w.id));
    const paths = work.flatMap((w) => w.tabs.map((t) => t.to));
    expect(new Set(paths).size).toBe(paths.length);
    // Nothing was dropped in the regrouping.
    for (const to of ['/business/invoices', '/business/customers', '/business/payments', '/business/catalogue', '/njc-supplies', '/commission',
      '/procurement', '/business/suppliers', '/expenses', '/budgets', '/staff-reports',
      '/operations', '/business/inventory', '/business/production', '/business/yaji', '/business/inventory-requests', '/business/analytics',
      '/finance/overview', '/business/finance', '/business/bank-reconciliation', '/accounting', '/reports', '/profit-loss']) {
      expect(paths).toContain(to);
    }
  });

  it('shows Yaji to people with Yaji or Production access, and keeps Production from Yaji-only staff', () => {
    const sees = (a: NavAccess, to: string) => ws('operations').tabs.some((t) => t.to === to && t.show(a));
    expect(sees(as('employee', ['yaji']), '/business/yaji')).toBe(true);
    expect(sees(as('employee', ['yaji']), '/business/production')).toBe(false);
    expect(sees(as('employee', ['production']), '/business/yaji')).toBe(true);
    expect(sees(as('employee', ['inventory']), '/business/yaji')).toBe(false);
  });

  it('asks the new roles for yaji.approve when they decide', () => {
    const asked: string[] = [];
    const can = (r: string, x: string) => { asked.push(`${r}.${x}`); return r === 'yaji' && x === 'approve'; };
    expect(canYaji({ can, hasPermission: () => false }, 'update')).toBe(true);
    expect(canYaji({ can, hasPermission: () => true }, 'create')).toBe(false);
    expect(asked).toEqual(['yaji.approve', 'yaji.create', 'production.create']);
  });

  it('files the staff portal leave tab under People for admins and Me for staff', () => {
    // People › Leave is the administration page; a person's own leave is under Me for everyone.
    expect(locate('/leave', '', as('admin'))?.workspace.id).toBe('people');
    expect(locate('/staff-portal', '?tab=leave', as('admin'))?.workspace.id).toBe('me');
    expect(locate('/staff-portal', '?tab=leave', as('employee'))?.workspace.id).toBe('me');
  });

  it('treats the staff portal with no tab as its default leave tab', () => {
    expect(locate('/staff-portal', '', as('employee'))?.tab.label).toBe('Leave');
  });

  it('matches aliases and query tabs exactly', () => {
    const admin = as('admin');
    expect(locate('/business/sku-management', '', admin)?.tab.label).toBe('Inventory');
    expect(locate('/staff-portal', '?tab=documents', admin)?.tab.label).toBe('Documents');
    expect(locate('/nowhere', '', admin)).toBeNull();
  });

  it('does not place a page in a workspace the user cannot see', () => {
    expect(locate('/payroll', '', as('hr'))).toBeNull();
  });
});

describe('leaveUsage', () => {
  it('counts pending and approved casual days, ignoring rejected', () => {
    const u = leaveUsage([
      { leave_type: 'casual', start_date: '2026-03-02', end_date: '2026-03-04', status: 'approved' },
      { leave_type: 'casual', start_date: '2026-05-11', end_date: '2026-05-11', status: 'pending' },
      { leave_type: 'casual', start_date: '2026-06-01', end_date: '2026-06-05', status: 'rejected' },
      { leave_type: 'sick', start_date: '2026-04-01', end_date: '2026-04-02', status: 'approved' },
    ]);
    expect(u.casualDaysUsed).toBe(4);
    expect(u.casualDaysRemaining).toBe(10);
    expect(u.sickUsed).toBe(1);
    expect(u.sickRemaining).toBe(3);
  });
});
