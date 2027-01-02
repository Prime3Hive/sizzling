// The second sign-in step (an authenticator app code), read from Supabase Auth.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './useAuth';
import { useRoles } from './useRoles';
import type { Aal } from '@/lib/signInSecurity';

export interface Authenticator { id: string; name: string; createdAt: string }

export interface SecondStep {
  loading: boolean;
  /** aal2 once a code has been entered in this session. */
  level: Aal;
  /** Verified authenticator apps on this account. */
  authenticators: Authenticator[];
  /** Has an admin made the second step compulsory for admins? */
  requiredForAdmins: boolean;
  refresh: () => Promise<void>;
}

/** Pass `enabled: false` where the answer is not needed, to skip the requests. */
export function useSecondStep({ enabled = true }: { enabled?: boolean } = {}): SecondStep & {
  /** The authenticator list is a network call; the gate only waits for it when it has to ask. */
  authenticatorsLoading: boolean;
} {
  const { user, session } = useAuth();
  const { requireAdminMfa } = useRoles();
  const qc = useQueryClient();
  const on = !!user && enabled;
  // The access token changes when a code is verified, so key on it.
  const token = session?.access_token?.slice(-12);

  // The level is read from the session already in memory: no request. The
  // setting comes with the start-up answer when the database has fn_startup;
  // before that (or before migration 20261226600000, when the table is
  // missing and it counts as "not required") it is asked for here.
  const gate = useQuery({
    queryKey: ['second-step', 'level', user?.id, token, requireAdminMfa ?? 'ask'],
    enabled: on,
    staleTime: 60_000,
    queryFn: async () => {
      const [aal, setting] = await Promise.all([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        requireAdminMfa !== undefined
          ? Promise.resolve({ error: null, data: { require_admin_mfa: requireAdminMfa } })
          : (supabase as any).from('security_settings').select('require_admin_mfa').eq('id', 1).maybeSingle(),
      ]);
      return {
        level: (aal.data?.currentLevel ?? null) as Aal,
        requiredForAdmins: !setting.error && !!setting.data?.require_admin_mfa,
      };
    },
  });

  // Verified authenticator apps. This one does go to the server.
  const factors = useQuery({
    queryKey: ['second-step', 'factors', user?.id, token],
    enabled: on,
    staleTime: 60_000,
    queryFn: async () => {
      const { data } = await supabase.auth.mfa.listFactors();
      return (data?.totp ?? [])
        .filter((f) => f.status === 'verified')
        .map((f) => ({ id: f.id, name: f.friendly_name || 'Authenticator app', createdAt: f.created_at }));
    },
  });

  return {
    loading: on && gate.isLoading,
    authenticatorsLoading: on && factors.isLoading,
    level: gate.data?.level ?? null,
    authenticators: factors.data ?? [],
    requiredForAdmins: gate.data?.requiredForAdmins ?? false,
    refresh: () => qc.invalidateQueries({ queryKey: ['second-step'] }),
  };
}

/** Remove half-finished set-ups, which would otherwise block starting a new one. */
export async function clearUnfinishedAuthenticators() {
  const { data } = await supabase.auth.mfa.listFactors();
  for (const f of data?.all ?? []) {
    if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
}
