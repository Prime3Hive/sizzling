// The one permission check on the client: can(resource, action).
//
// access_settings.mode says who is asked (see migration 20261227100000):
//   legacy  the old role / department / personal settings decide
//   shadow  the old settings decide; a difference from the new roles is reported
//   roles   the new roles decide
// Every call site passes what the old rule answers, so legacy mode behaves
// exactly as before and the two can be compared during the side-by-side run.

import type { Feature } from '@/config/capabilities';

export type AccessMode = 'legacy' | 'shadow' | 'roles';
export type Scope = 'own' | 'department' | 'all';
type ModuleFlags = { view: boolean; create: boolean; update: boolean; delete: boolean };

export interface MyAccess {
  mode: AccessMode;
  roles: { key: string; name: string }[];
  /** Holds at least one role beyond Staff. */
  assigned: boolean;
  permissions: Record<string, Scope>;
  approval_tier: number;
  head_of: string[];
  needs_second_step: boolean;
  is_shared_account: boolean;
  is_emergency_account: boolean;
  /** What the old checks answer under the model that decides now (used in roles mode). */
  legacy: { admin: boolean; hr: boolean; manager: boolean; modules: Record<string, ModuleFlags> };
}

/** Before the role tables exist, or while they load: the old model, nothing assigned. */
export const LEGACY_ACCESS: MyAccess = {
  mode: 'legacy', roles: [], assigned: false, permissions: {}, approval_tier: 0, head_of: [],
  needs_second_step: false, is_shared_account: false, is_emergency_account: false,
  legacy: { admin: false, hr: false, manager: false, modules: {} },
};

export function holds(access: MyAccess, resource: string, action: string, all = false): boolean {
  const scope = access.permissions[`${resource}.${action}`];
  return !!scope && (!all || scope === 'all');
}

/**
 * The answer, and whether the two models disagree (shadow mode, and only for
 * someone who has been given roles: with none assigned everything would differ).
 */
export function decide(access: MyAccess, resource: string, action: string, legacy: boolean, all = false):
  { answer: boolean; differs: boolean; fromRoles: boolean } {
  const fromRoles = holds(access, resource, action, all);
  if (access.mode === 'roles') return { answer: fromRoles, differs: false, fromRoles };
  return { answer: legacy, differs: access.mode === 'shadow' && access.assigned && fromRoles !== legacy, fromRoles };
}

export type CanFn = (resource: string, action: string, legacy: boolean, all?: boolean) => boolean;

/** What each old feature key means in the new model: any one of these permissions. */
const FEATURE_PERMISSIONS: Record<Feature, [string, string, boolean?][] | 'everyone'> = {
  approve_roles: [['user', 'approve'], ['user', 'configure']],
  manage_departments: [['user', 'configure']],
  company_files: [['company_settings', 'configure']],
  profit_loss: [['financial_report', 'view', true]],
  njc_supplies: [['invoice', 'view', true]],
  approve_attendance: [['attendance', 'approve']],
  view_all_staff: [['staff_record', 'view', true]],
  manage_leave: [['leave', 'edit'], ['leave', 'approve']],
  manage_complaints: [['complaint', 'edit']],
  view_payroll: [['payroll', 'view', true]],
  mark_attendance: [['attendance', 'create']],
  manage_kpi: [['kpi', 'edit']],
  view_kpi: 'everyone', submit_requests: 'everyone', view_own_payslip: 'everyone', view_own_attendance: 'everyone',
};

export function featureFromRoles(access: MyAccess, feature: Feature): boolean {
  const rule = FEATURE_PERMISSIONS[feature];
  if (rule === 'everyone') return true;
  return rule.some(([r, a, all]) => holds(access, r, a, !!all))
    // A department head approves their own team's attendance.
    || (feature === 'approve_attendance' && access.head_of.length > 0);
}
