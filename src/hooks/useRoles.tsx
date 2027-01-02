import { createContext, useCallback, useContext, useEffect, useRef, ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './useAuth';
import { hasFeature, type Feature } from '@/config/capabilities';
import type { AppRole } from '@/config/modules';
import { LEGACY_ACCESS, decide, featureFromRoles, type CanFn, type MyAccess } from '@/lib/access';

interface UserRole {
  id: string;
  user_id: string;
  role: 'admin' | 'manager' | 'employee' | 'hr';
  department_id?: string;
  assigned_by?: string;
  assigned_at: string;
  role_status: 'approved' | 'pending' | 'disabled' | 'rejected';
  disabled_reason?: string | null;
}

interface Department {
  id: string;
  name: string;
  description?: string;
}

interface Permission {
  module_name: string;
  can_view: boolean;
  can_create: boolean;
  can_update: boolean;
  can_delete: boolean;
}

interface RoleData {
  userRole: UserRole | null;
  department: Department | null;
  permissions: Permission[];
  /** Per-user overrides that take precedence over department permissions */
  userPermissions: Permission[];
  /** Roles and permissions from the role tables; null before that migration is applied. */
  access: MyAccess | null;
  /**
   * Must admins pass the second sign-in step? Known only when the one-call
   * start-up function answered; otherwise useSecondStep asks for it itself.
   */
  requireAdminMfa?: boolean;
}

interface RoleContextType {
  userRole: UserRole | null;
  department: Department | null;
  permissions: Permission[];
  isAdmin: boolean;
  isManager: boolean;
  isHR: boolean;
  isEmployee: boolean;
  isPending: boolean;
  /** The login was disabled, or the sign-up was rejected. */
  isDisabled: boolean;
  /** Changes whenever the role, department or any access setting does. For memo dependencies. */
  accessKey: string;
  loading: boolean;
  hasPermission: (module: string, action: 'view' | 'create' | 'update' | 'delete') => boolean;
  canFeature: (feature: Feature) => boolean;
  /**
   * The one permission check. Pass what the old rule answers as `legacy`:
   * that decides until the portal is switched to the new roles.
   *   can('payroll', 'view', isAdmin, true)
   */
  can: CanFn;
  /** Roles, permissions and the mode that decides. */
  access: MyAccess;
  /** Whether admins must pass the second sign-in step; undefined if start-up did not say. */
  requireAdminMfa: boolean | undefined;
  refetchRole: () => Promise<void>;
}

const RoleContext = createContext<RoleContextType | undefined>(undefined);

export const useRoles = () => {
  const context = useContext(RoleContext);
  if (context === undefined) {
    throw new Error('useRoles must be used within a RoleProvider');
  }
  return context;
};

interface RoleProviderProps {
  children: ReactNode;
}

export const RoleProvider = ({ children }: RoleProviderProps) => {
  const { user, signOut } = useAuth();
  const queryClient = useQueryClient();

  // One cached query for all role data, re-read every minute so a change of
  // role or access, or a disabled login, reaches an open session without the
  // person having to reopen the app.
  const { data: roleData, isLoading } = useQuery<RoleData>({
    queryKey: ['user-role-data', user?.id],
    queryFn: async (): Promise<RoleData> => {
      if (!user?.id) return { userRole: null, department: null, permissions: [], userPermissions: [], access: null };

      // One round trip for everything below (migration 20270102200000). It
      // used to take four, one after another, before any page could ask for
      // its own data. PGRST202 means the function is not installed: carry on
      // with the separate requests. Any other failure throws, which keeps the
      // last good answer on screen.
      const startup = await (supabase as any).rpc('fn_startup');
      if (!startup.error && startup.data) {
        const s = startup.data;
        // The shell's name and job title come from the same answer.
        queryClient.setQueryData(['me-staff-profile', user.id], s.staff_profile
          ? { id: s.staff_profile.id, full_name: s.staff_profile.full_name, position: s.staff_profile.position,
              departments: s.staff_profile.department ? { name: s.staff_profile.department } : null }
          : null);
        return {
          userRole: (s.user_role ?? null) as UserRole | null,
          department: (s.department ?? null) as Department | null,
          permissions: (s.department_permissions ?? []) as Permission[],
          userPermissions: (s.user_permissions ?? []) as Permission[],
          access: s.access ? ({ ...LEGACY_ACCESS, ...s.access } as MyAccess) : null,
          requireAdminMfa: !!s.require_admin_mfa,
        };
      }
      if (startup.error && startup.error.code !== 'PGRST202') throw startup.error;

      const { data: roleRow, error: roleError } = await supabase
        .from('user_roles')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      // A failed read (offline, a dropped connection) must not look like "no
      // role": throwing keeps the last good answer on screen.
      if (roleError && roleError.code !== 'PGRST116') throw roleError;

      // Roles and permissions from the role tables. Before migration
      // 20261227100000 the function is missing, and the old model applies.
      const accessPromise = (supabase as any).rpc('fn_my_access')
        .then((r: any) => (r.error || !r.data ? null : ({ ...LEGACY_ACCESS, ...r.data } as MyAccess)));

      // Per-user overrides are fetched regardless of department membership
      const userPermsPromise = (supabase as any)
        .from('user_permissions')
        .select('module_name, can_view, can_create, can_update, can_delete')
        .eq('user_id', user.id);

      if (!roleRow?.department_id) {
        const [userPermsRes, access] = await Promise.all([userPermsPromise, accessPromise]);
        return {
          userRole: roleRow as UserRole | null,
          department: null,
          permissions: [],
          userPermissions: (userPermsRes.data || []) as Permission[],
          access,
        };
      }

      // Fetch department + department permissions + user overrides in parallel
      const [deptRes, permRes, userPermsRes, access] = await Promise.all([
        supabase.from('departments').select('*').eq('id', roleRow.department_id).single(),
        supabase
          .from('department_permissions')
          .select('module_name, can_view, can_create, can_update, can_delete')
          .eq('department_id', roleRow.department_id),
        userPermsPromise,
        accessPromise,
      ]);

      return {
        userRole: roleRow as UserRole,
        department: deptRes.data as Department | null,
        permissions: (permRes.data || []) as Permission[],
        userPermissions: (userPermsRes.data || []) as Permission[],
        access,
      };
    },
    enabled: !!user?.id,
    staleTime: 30_000,
    gcTime:    60 * 60 * 1000,  // 1 hour
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });

  const userRole   = roleData?.userRole   ?? null;
  const department = roleData?.department ?? null;
  const permissions = roleData?.permissions ?? [];
  const userPermissions = roleData?.userPermissions ?? [];

  const readPerm = (p: Permission, action: 'view' | 'create' | 'update' | 'delete') => {
    switch (action) {
      case 'view':   return p.can_view;
      case 'create': return p.can_create;
      case 'update': return p.can_update;
      case 'delete': return p.can_delete;
      default:       return false;
    }
  };

  const access = roleData?.access ?? LEGACY_ACCESS;
  const byRoles = access.mode === 'roles';

  const hasPermission = (module: string, action: 'view' | 'create' | 'update' | 'delete'): boolean => {
    const approved = userRole?.role_status === 'approved';
    if (!approved) return false;
    // New roles decide: the database has already worked out what each old
    // "area + switch" means for this person.
    if (byRoles) return !!access.legacy.modules[module]?.[action];
    // Admin has universal access
    if (userRole?.role === 'admin') return true;

    // 1) Per-user override wins when present (grant OR restrict)
    const override = userPermissions.find(p => p.module_name === module);
    if (override) return readPerm(override, action);

    // 2) Otherwise fall back to the department permission
    const permission = permissions.find(p => p.module_name === module);
    if (!permission) return false;
    return readPerm(permission, action);
  };

  const isApproved = userRole?.role_status === 'approved';
  const isAdmin    = isApproved && (byRoles ? access.legacy.admin : userRole?.role === 'admin');
  const isHR       = isApproved && (byRoles ? access.legacy.hr && !access.legacy.admin : userRole?.role === 'hr');
  const isManager  = isApproved && (byRoles ? access.legacy.manager && !access.legacy.admin && !access.legacy.hr : userRole?.role === 'manager');
  const isEmployee = isApproved && (byRoles ? !access.legacy.admin && !access.legacy.hr && !access.legacy.manager : userRole?.role === 'employee');
  const isDisabled = userRole?.role_status === 'disabled' || userRole?.role_status === 'rejected';
  // Anything that is not approved is kept out of the app; "pending" is the
  // screen they wait on.
  const isPending  = !!userRole && !isApproved;

  // A disabled login is signed out of any session still open. The sign-in
  // page reads the note and says why.
  const disabledStatus = isDisabled ? userRole!.role_status : null;
  useEffect(() => {
    if (!disabledStatus) return;
    try { sessionStorage.setItem('signed-out-reason', disabledStatus); } catch { /* private mode */ }
    void signOut();
  }, [disabledStatus, signOut]);

  const canFeature = (feature: Feature): boolean => {
    if (!isApproved || !userRole) return false;
    if (byRoles) return featureFromRoles(access, feature);
    return hasFeature(userRole.role as AppRole, feature);
  };

  // Differences between the two models, reported once each per session while
  // the portal runs them side by side.
  const reported = useRef(new Set<string>());
  const can: CanFn = useCallback((resource, action, legacy, all = false) => {
    if (!isApproved) return false;
    const d = decide(access, resource, action, legacy, all);
    if (d.differs) {
      const key = `${resource}.${action}${all ? ':all' : ''}`;
      if (!reported.current.has(key)) {
        reported.current.add(key);
        void (supabase as any).rpc('log_access_shadow', { p_check: key, p_legacy: legacy, p_roles: d.fromRoles });
      }
    }
    return d.answer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isApproved, access]);

  const flagsOf = (ps: Permission[]) => ps
    .map((p) => `${p.module_name}:${+p.can_view}${+p.can_create}${+p.can_update}${+p.can_delete}`).sort().join(',');
  const accessKey = [userRole?.role, userRole?.role_status, userRole?.department_id ?? '',
    flagsOf(permissions), flagsOf(userPermissions),
    access.mode, access.roles.map((r) => r.key).join(','), Object.keys(access.permissions).length, access.head_of.length].join('|');

  // A login that is still waiting may have been invited: claiming the
  // invitation approves it and attaches its roles. Tried once per session.
  const waitingId = isPending && !isDisabled ? user?.id : undefined;
  useEffect(() => {
    if (!waitingId) return;
    try {
      if (sessionStorage.getItem('invitation-tried') === waitingId) return;
      sessionStorage.setItem('invitation-tried', waitingId);
    } catch { /* private mode */ }
    (supabase as any).rpc('claim_invitation').then((r: any) => {
      if (!r.error && r.data === true) void queryClient.invalidateQueries({ queryKey: ['user-role-data'] });
    });
  }, [waitingId, queryClient]);

  // Each use of the sealed emergency account is logged and the Owners are told.
  const emergencyId = access.is_emergency_account ? user?.id : undefined;
  useEffect(() => {
    if (!emergencyId) return;
    try {
      if (sessionStorage.getItem('emergency-logged') === emergencyId) return;
      sessionStorage.setItem('emergency-logged', emergencyId);
    } catch { /* private mode */ }
    void (supabase as any).rpc('log_emergency_use');
  }, [emergencyId]);

  const refetchRole = async () => {
    await queryClient.invalidateQueries({ queryKey: ['user-role-data', user?.id] });
  };

  const value: RoleContextType = {
    userRole,
    department,
    permissions,
    isAdmin,
    isManager,
    isHR,
    isEmployee,
    isPending,
    isDisabled,
    accessKey,
    loading: isLoading,
    hasPermission,
    canFeature,
    can,
    access,
    requireAdminMfa: roleData?.requireAdminMfa,
    refetchRole,
  };

  return <RoleContext.Provider value={value}>{children}</RoleContext.Provider>;
};
