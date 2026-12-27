// The second sign-in step (an authenticator app code), read from Supabase Auth.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './useAuth';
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

/** Pass `enabled: false` where the answer is not needed, to skip the three requests. */
export function useSecondStep({ enabled = true }: { enabled?: boolean } = {}): SecondStep {
  const { user, session } = useAuth();
  const qc = useQueryClient();
  // The access token changes when a code is verified, so key on it.
  const key = ['second-step', user?.id, session?.access_token?.slice(-12)];

  const { data, isLoading } = useQuery({
    queryKey: key,
    enabled: !!user && enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const [aal, factors, setting] = await Promise.all([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        supabase.auth.mfa.listFactors(),
        // Before migration 20261226600000 the table is missing: treat as "not required".
        (supabase as any).from('security_settings').select('require_admin_mfa').eq('id', 1).maybeSingle(),
      ]);
      return {
        level: (aal.data?.currentLevel ?? null) as Aal,
        authenticators: (factors.data?.totp ?? [])
          .filter((f) => f.status === 'verified')
          .map((f) => ({ id: f.id, name: f.friendly_name || 'Authenticator app', createdAt: f.created_at })),
        requiredForAdmins: !setting.error && !!setting.data?.require_admin_mfa,
      };
    },
  });

  return {
    loading: !!user && enabled && isLoading,
    level: data?.level ?? null,
    authenticators: data?.authenticators ?? [],
    requiredForAdmins: data?.requiredForAdmins ?? false,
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
