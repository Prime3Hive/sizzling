/**
 * Unified permission gate — use instead of AdminRoute / AdminOrHRRoute / PermissionRoute.
 *
 * As a route guard (with redirect). Someone signed in but not allowed sees a
 * "no access" page in place; `redirect` is only where an unapproved login is
 * sent:
 *   <Can roles={['admin']} redirect="/dashboard">...</Can>
 *   <Can module="inventory" redirect="/dashboard">...</Can>
 *
 * As an inline UI gate (no redirect — renders nothing when denied):
 *   <Can roles={['admin', 'hr']}>...</Can>
 *   <Can module="inventory" action="delete">...</Can>
 *   <Can feature="mark_attendance">...</Can>
 */

import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { useRoles } from '@/hooks/useRoles';
import type { Module, Action, AppRole } from '@/config/modules';
import type { Feature } from '@/config/capabilities';
import NoAccess from '@/components/NoAccess';

const PageLoader = () => (
  <div className="min-h-screen flex items-center justify-center">
    <div className="animate-spin h-8 w-8 border-2 border-primary border-t-transparent rounded-full" />
  </div>
);

interface CanProps {
  children: React.ReactNode;
  /** Role-based check: at least one role must match */
  roles?: AppRole[];
  /** Module permission check (uses action, defaults to 'view') */
  module?: Module;
  action?: Action;
  /** Feature check against the capability matrix */
  feature?: Feature;
  /**
   * The permission this guards, as "resource.action" (several: any one is
   * enough). roles / module / feature above say what the old model answers;
   * that decides until the portal is switched to the new roles.
   */
  permission?: string | string[];
  /** The permission must cover all records, not only the person's own. */
  all?: boolean;
  /** Extra old-model rule, OR-ed with roles / module / feature. */
  legacyAlso?: Module;
  /**
   * When provided, acts as a route guard:
   * - Shows PageLoader while loading
   * - Redirects to /auth if unauthenticated
   * - Sends a login that is not approved to /pending-approval
   * - Shows the "no access" page if access is denied
   */
  redirect?: string;
}

export function Can({
  children,
  roles,
  module,
  action = 'view',
  feature,
  permission,
  all = false,
  legacyAlso,
  redirect,
}: CanProps) {
  const { user, loading: authLoading } = useAuth();
  const {
    isAdmin, isHR, isManager, isEmployee, isPending,
    hasPermission, canFeature, can,
    loading: roleLoading,
  } = useRoles();

  if (authLoading || roleLoading) {
    return redirect ? <PageLoader /> : null;
  }

  if (redirect && !user) {
    return <Navigate to="/auth" replace />;
  }

  let allowed = false;

  if (roles?.length) {
    const map: Record<AppRole, boolean> = {
      admin: isAdmin, hr: isHR, manager: isManager, employee: isEmployee,
    };
    allowed = roles.some(r => map[r]);
  } else if (module) {
    allowed = hasPermission(module, action);
  } else if (feature) {
    allowed = canFeature(feature);
  } else {
    // No restriction specified — just require a user
    allowed = !!user;
  }

  if (legacyAlso) allowed = allowed || hasPermission(legacyAlso, 'view');

  if (permission) {
    const legacy = allowed;
    // Every key is asked, so the side-by-side run sees each one.
    allowed = (Array.isArray(permission) ? permission : [permission])
      .map((p) => { const [r, a] = p.split('.'); return can(r, a, legacy, all); })
      .some(Boolean);
  }

  if (!allowed) {
    if (!redirect) return null;
    if (isPending) return <Navigate to="/pending-approval" replace />;
    return <NoAccess />;
  }

  return <>{children}</>;
}
