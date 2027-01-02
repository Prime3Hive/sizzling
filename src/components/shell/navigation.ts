// The app's structure in one place. The sidebar, the phone's More screen, the
// section tabs above each page, the breadcrumb and the search palette all read
// from here, so a page cannot be reachable from one of them and missing from
// another.
//
// Every `show` check mirrors the guard on the route in App.tsx. Showing a link
// the route would bounce is the bug this file exists to prevent, so when a
// route's guard changes, change its check here too.

import {
  Home, Inbox, Users, Wallet, Package, UserRound, ShieldCheck, LifeBuoy, ReceiptText, ShoppingCart,
  type LucideIcon,
} from 'lucide-react';
import type { Module } from '@/config/modules';
import type { Feature } from '@/config/capabilities';
import type { CanFn } from '@/lib/access';

export interface NavAccess {
  /** The one permission check (see src/lib/access.ts). Absent only in tests, where the old rule decides. */
  can?: CanFn;
  isAdmin: boolean;
  isManager: boolean;
  isHR: boolean;
  isEmployee: boolean;
  isPending: boolean;
  hasPermission: (module: Module, action: 'view' | 'create' | 'update' | 'delete') => boolean;
  canFeature: (feature: Feature) => boolean;
}

export interface NavTab {
  label: string;
  /** Path, optionally with a query string (`/staff-portal?tab=leave`). */
  to: string;
  /** Extra paths that count as this tab (old aliases, sub-pages). */
  also?: string[];
  /** Words the search palette should also match on. */
  keywords?: string;
  show: (a: NavAccess) => boolean;
}

export type WorkspaceId = 'people' | 'sales' | 'buying' | 'operations' | 'finance' | 'me' | 'admin';

export interface Workspace {
  id: WorkspaceId;
  label: string;
  description: string;
  icon: LucideIcon;
  tabs: NavTab[];
}

/**
 * Ask the permission check, handing it what the old rule answers. Until the
 * portal is switched to the new roles, that old answer is the one returned.
 */
export const can = (a: NavAccess, resource: string, action: string, legacy: boolean, all = false): boolean =>
  a.can ? a.can(resource, action, legacy, all) : legacy;

/** Yaji access, or production access, which covers every line (as fn_yaji_can does in the database). */
export function canYaji(a: Pick<NavAccess, 'can' | 'hasPermission'>, action: 'view' | 'create' | 'update'): boolean {
  const key = action === 'update' ? 'approve' : action;
  return (['yaji', 'production'] as const).some((m) => {
    const legacy = a.hasPermission(m, action);
    return a.can ? a.can(m, key, legacy) : legacy;
  });
}

const approved = (a: NavAccess) => !a.isPending && (a.isAdmin || a.isManager || a.isHR || a.isEmployee);
const hasPeopleSection = (a: NavAccess) => !a.isPending && (a.isAdmin || a.isManager || a.isHR);
const CALENDAR_KEYWORDS =
  'dates events holidays public holiday birthdays ramadan lent fasting sallah eid easter christmas black friday customer service week';

export const WORKSPACES: Workspace[] = [
  {
    id: 'people',
    label: 'People',
    description: 'Directory, attendance, payroll, leave and the calendar',
    icon: Users,
    tabs: [
      { label: 'Directory', to: '/people', also: ['/staff-profiles'], keywords: 'staff profiles employees',
        show: (a) => can(a, 'staff_record', 'view', a.isAdmin || a.isHR, true) },
      { label: 'Attendance', to: '/attendance', keywords: 'mark week clock',
        show: (a) => can(a, 'attendance', 'create', a.canFeature('mark_attendance')) },
      { label: 'Payroll', to: '/payroll', keywords: 'salary pay run',
        show: (a) => can(a, 'payroll', 'view', a.isAdmin, true) },
      // Everyone's requests, for whoever decides them. A person's own leave is under Me.
      { label: 'Leave', to: '/leave', keywords: 'holiday time off approve leave requests',
        show: (a) => can(a, 'leave', 'edit', a.isAdmin, true) },
      { label: 'Complaints', to: '/staff-portal?tab=complaints',
        show: (a) => can(a, 'complaint', 'edit', a.isAdmin || a.isHR) },
      // The calendar is open to every approved login, as its route is. It sits
      // here for those who have a People section and under Me for everyone
      // else, so staff do not get a People section holding one page.
      { label: 'Calendar', to: '/calendar', also: ['/birthdays'], keywords: CALENDAR_KEYWORDS,
        show: (a) => hasPeopleSection(a) },
    ],
  },
  // The work is grouped by what it is for, not by department. Each of these
  // four holds five or six pages; Finance used to hold thirteen and Operations
  // ten, which on a phone meant a row of tabs three screens wide.
  //
  //   Sales        what we sell, to whom, and what they have paid
  //   Purchasing   what we buy and spend
  //   Stock        what we hold and what we make
  //   Finance      the books
  {
    id: 'sales',
    label: 'Sales',
    description: 'What we sell, who we sell it to, and what they have paid',
    icon: ReceiptText,
    tabs: [
      { label: 'Invoices', to: '/business/invoices', keywords: 'bill customer quotation quote',
        show: (a) => can(a, 'invoice', 'view', a.hasPermission('invoices', 'view')) },
      // SMS (/business/sms) sits with Customers and is opened from that page:
      // Sales already holds the six tabs a phone can show in one row.
      { label: 'Customers', to: '/business/customers', also: ['/business/sms'],
        keywords: 'customer client statement account tin sms text message bulk remind reminder contacts',
        show: (a) => can(a, 'customer', 'view', a.hasPermission('invoices', 'view')) },
      { label: 'Payments', to: '/business/payments', keywords: 'sales receipts collections money received',
        show: (a) => can(a, 'receipt', 'view', a.hasPermission('sales', 'view')) },
      { label: 'Price list', to: '/business/catalogue', keywords: 'catalogue menu products selling price tax vat combo bundle items for sale',
        show: (a) => can(a, 'item', 'view', a.hasPermission('inventory', 'view')) },
      { label: 'NJC Supplies', to: '/njc-supplies', keywords: 'njc',
        show: (a) => can(a, 'invoice', 'view', a.canFeature('njc_supplies'), true) },
      { label: 'Commission', to: '/commission', keywords: 'sales commission target bonus incentive',
        show: (a) => can(a, 'commission', 'view', a.isAdmin, true) },
    ],
  },
  {
    id: 'buying',
    label: 'Purchasing',
    description: 'What we buy and spend: orders, suppliers, expenses and budgets',
    icon: ShoppingCart,
    tabs: [
      { label: 'Purchase orders', to: '/procurement', keywords: 'procurement lpo order buy goods received suppliers',
        show: (a) => can(a, 'purchase_order', 'view', a.isAdmin || a.isManager) },
      { label: 'Suppliers', to: '/business/suppliers', keywords: 'supplier vendor payee bank details merge',
        show: (a) => can(a, 'supplier', 'view', a.isAdmin || a.isManager || a.hasPermission('inventory', 'view')) },
      { label: 'Expenses', to: '/expenses', keywords: 'spend receipts claims',
        show: (a) => can(a, 'expense', 'view', a.hasPermission('budgets', 'view'), true) },
      { label: 'Budgets', to: '/budgets',
        show: (a) => can(a, 'expense', 'view', a.hasPermission('budgets', 'view'), true) },
      { label: 'Staff claims', to: '/staff-reports', keywords: 'staff reports daily reports expense claims',
        show: (a) => can(a, 'expense', 'approve', a.isAdmin) },
    ],
  },
  {
    id: 'operations',
    label: 'Stock',
    description: 'What we hold and what we make: inventory, production and requests',
    icon: Package,
    tabs: [
      { label: 'Overview', to: '/operations', also: ['/business'],
        show: (a) => approved(a) },
      { label: 'Inventory', to: '/business/inventory', also: ['/business/sku-management'], keywords: 'stock sku products items bought raw materials',
        show: (a) => can(a, 'item', 'view', a.hasPermission('inventory', 'view')) },
      { label: 'Production', to: '/business/production', keywords: 'produce batch recipe lot manufacture snacks sauce items made to sell',
        show: (a) => can(a, 'production', 'view', a.hasPermission('production', 'view')) },
      { label: 'Yaji', to: '/business/yaji', keywords: 'yaji beef garlic daddawa danwake spice batch bottle',
        show: (a) => canYaji(a, 'view') },
      { label: 'Stock requests', to: '/business/inventory-requests', keywords: 'request items',
        show: (a) => approved(a) },
      { label: 'Analytics', to: '/business/analytics', keywords: 'stock analytics usage',
        show: (a) => can(a, 'stock_report', 'view', a.hasPermission('inventory', 'view')) },
    ],
  },
  {
    id: 'finance',
    label: 'Finance',
    description: 'The books: cash, ledger, bank, reports and profit',
    icon: Wallet,
    tabs: [
      { label: 'Overview', to: '/finance/overview', keywords: 'dashboard profit cash receivables',
        show: (a) => can(a, 'financial_report', 'view', a.isAdmin, true) },
      // Named for what it holds. It was called Ledger, but the journal is under Accounting.
      { label: 'Cash & receivables', to: '/business/finance', keywords: 'finance ledger money received owed receivables ageing feed',
        show: (a) => can(a, 'journal', 'view', a.hasPermission('finance', 'view')) },
      { label: 'Bank reconciliation', to: '/business/bank-reconciliation', keywords: 'bank statement match reconcile charges', show: (a) => can(a, 'bank_reconciliation', 'view', a.hasPermission('finance', 'view')) },
      { label: 'Accounting', to: '/accounting', keywords: 'journal chart of accounts trial balance',
        show: (a) => can(a, 'journal', 'view', a.isAdmin) },
      { label: 'Reports', to: '/reports', keywords: 'finance report',
        show: (a) => can(a, 'financial_report', 'view', a.hasPermission('reports', 'view'), true) },
      { label: 'Profit & loss', to: '/profit-loss', keywords: 'p&l pnl income statement',
        show: (a) => can(a, 'financial_report', 'view', a.isAdmin, true) },
    ],
  },
  {
    id: 'me',
    label: 'Me',
    description: 'Your profile, pay, time off and requests',
    icon: UserRound,
    tabs: [
      { label: 'Overview', to: '/me',
        show: () => true },
      { label: 'Profile', to: '/my-profile', keywords: 'my details emergency contact',
        show: () => true },
      { label: 'Sign-in security', to: '/security', keywords: 'password change authenticator two factor 2fa mfa second step code',
        show: () => true },
      { label: 'Payslips', to: '/my-payslip', keywords: 'my pay salary',
        show: (a) => approved(a) },
      { label: 'Leave', to: '/staff-portal?tab=leave', keywords: 'request leave time off',
        show: (a) => approved(a) },
      { label: 'Attendance', to: '/staff-portal?tab=attendance', keywords: 'my attendance',
        show: (a) => approved(a) },
      { label: 'Reports', to: '/staff-portal?tab=reports', keywords: 'daily report expense claim',
        show: (a) => approved(a) },
      { label: 'Checklists', to: '/staff-portal?tab=checklists',
        show: (a) => approved(a) },
      { label: 'Calendar', to: '/calendar', also: ['/birthdays'], keywords: CALENDAR_KEYWORDS,
        show: (a) => approved(a) && !hasPeopleSection(a) },
      { label: 'Complaints', to: '/staff-portal?tab=complaints',
        show: (a) => approved(a) },
      { label: 'Messages', to: '/staff-portal?tab=messages',
        show: (a) => approved(a) },
      { label: 'Documents', to: '/staff-portal?tab=documents', keywords: 'my documents contract',
        show: (a) => approved(a) },
    ],
  },
  {
    id: 'admin',
    label: 'Admin',
    description: 'Who can get in, what they can see, and the company’s records',
    icon: ShieldCheck,
    tabs: [
      { label: 'Overview', to: '/admin', show: (a) => can(a, 'user', 'view', a.isAdmin) || can(a, 'audit_log', 'view', a.isAdmin) || can(a, 'bank_account', 'view', a.isAdmin) },
      { label: 'People & access', to: '/users', also: ['/department-permissions'],
        keywords: 'users sign ups roles approve access control permissions departments',
        show: (a) => can(a, 'user', 'view', a.isAdmin) },
      { label: 'Roles', to: '/roles', keywords: 'roles permissions matrix conflicts limits invite review switch stand-in delegate',
        show: (a) => can(a, 'user', 'view', a.isAdmin) },
      { label: 'Audit log', to: '/audit-log', keywords: 'history who changed role access approval export trail',
        show: (a) => can(a, 'audit_log', 'view', a.isAdmin) },
      { label: 'Bank accounts', to: '/bank-accounts', show: (a) => can(a, 'bank_account', 'view', a.isAdmin) },
      { label: 'Company files', to: '/company-files', keywords: 'documents policies',
        show: (a) => can(a, 'company_settings', 'configure', a.isAdmin) || can(a, 'everything', 'view', a.isAdmin) },
      { label: 'Messages', to: '/messages', keywords: 'contact form enquiries customer feedback reviews ratings',
        show: (a) => can(a, 'company_settings', 'configure', a.isAdmin) },
    ],
  },
];

export const HOME = { label: 'Home', to: '/dashboard', icon: Home };
export const INBOX = { label: 'Inbox', to: '/inbox', icon: Inbox };
export const HELP = { label: 'Help & guide', to: '/help', icon: LifeBuoy };

export function visibleTabs(ws: Workspace, a: NavAccess): NavTab[] {
  return ws.tabs.filter((t) => t.show(a));
}

export function visibleWorkspaces(a: NavAccess): Workspace[] {
  return WORKSPACES.filter((ws) => visibleTabs(ws, a).length > 0);
}

/** Where a workspace's sidebar link goes: its first tab this user can open. */
export function landingOf(ws: Workspace, a: NavAccess): string | null {
  return visibleTabs(ws, a)[0]?.to ?? null;
}

function splitTo(to: string): { path: string; tab: string | null } {
  const [path, query] = to.split('?');
  return { path, tab: query ? new URLSearchParams(query).get('tab') : null };
}

/** Does this tab own the current location? Query tabs must match exactly. */
export function tabMatches(tab: NavTab, pathname: string, search: string): boolean {
  const here = new URLSearchParams(search).get('tab');
  const candidates = [tab.to, ...(tab.also ?? [])];
  return candidates.some((c) => {
    const { path, tab: wantTab } = splitTo(c);
    if (pathname !== path) return false;
    if (wantTab) return here === wantTab;
    return true;
  });
}

/**
 * Which workspace and tab the current location belongs to, among the ones this
 * user can see. `/staff-portal?tab=leave` is People for an admin (the team's
 * leave) and Me for everyone else (their own), so order matters: People is
 * checked before Me.
 */
export function locate(pathname: string, search: string, a: NavAccess): { workspace: Workspace; tab: NavTab } | null {
  // The staff portal opens on "leave" when no tab is given.
  const effectiveSearch = pathname === '/staff-portal' && !new URLSearchParams(search).get('tab')
    ? '?tab=leave'
    : search;
  for (const ws of WORKSPACES) {
    for (const tab of visibleTabs(ws, a)) {
      if (tabMatches(tab, pathname, effectiveSearch)) return { workspace: ws, tab };
    }
  }
  return null;
}
