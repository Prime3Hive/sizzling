// Stands in front of the portal for an admin who has not yet entered their
// authenticator code this session, once the requirement is switched on. The
// database applies the same rule (is_admin() in migration 20261226600000), so
// getting past this screen without a code gains nothing.

import { ShieldCheck } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useRoles } from '@/hooks/useRoles';
import { useSecondStep } from '@/hooks/useSecondStep';
import { needsSecondStep } from '@/lib/signInSecurity';
import { Button } from '@/components/ui/button';
import PageLoader from '@/components/PageLoader';
import { AuthenticatorChallenge, AuthenticatorSetup } from './AuthenticatorSetup';

export function SecondStepGate({ children }: { children: React.ReactNode }) {
  const { user, signOut } = useAuth();
  const { userRole, access, loading: roleLoading } = useRoles();
  // Only an admin, or someone holding a privileged role (Owner, System
  // Administrator, Finance Manager, Accounts Officer), can be asked, so nobody
  // else waits on this.
  const privileged = access.needs_second_step;
  const isAdminRole = (userRole?.role === 'admin' && userRole.role_status === 'approved') || privileged;
  const step = useSecondStep({ enabled: isAdminRole });

  if (!user) return <>{children}</>;
  if (roleLoading) return <PageLoader />;
  if (!isAdminRole) return <>{children}</>;
  if (step.loading) return <PageLoader />;

  const ask = (privileged && step.level !== 'aal2') || needsSecondStep({
    role: userRole?.role, approved: userRole?.role_status === 'approved',
    required: step.requiredForAdmins, level: step.level,
  });
  if (!ask) return <>{children}</>;
  // Only now is the list of authenticator apps needed: someone who has
  // already entered a code, or is not asked for one, never waits on it.
  if (step.authenticatorsLoading) return <PageLoader />;

  const existing = step.authenticators[0];
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-6">
      <div className="w-full max-w-md space-y-6 rounded-2xl border bg-card p-6 sm:p-8">
        <div className="space-y-2">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <ShieldCheck className="h-5 w-5" aria-hidden />
          </span>
          <h1 className="font-display text-2xl font-bold">{existing ? 'Enter your code' : 'Set up your second sign-in step'}</h1>
          <p className="text-sm text-muted-foreground">
            {existing
              ? 'Your role is confirmed at each sign-in with a code from your authenticator app.'
              : 'Your role must be confirmed at each sign-in with a code from an authenticator app. Set yours up now; it takes a minute.'}
          </p>
        </div>
        {existing
          ? <AuthenticatorChallenge factorId={existing.id} onDone={step.refresh} />
          : <AuthenticatorSetup onDone={step.refresh} />}
        <div className="border-t pt-4 text-sm text-muted-foreground">
          {existing && <p className="mb-3">Lost your phone? Another admin, or whoever looks after the database, can reset this for you.</p>}
          <Button variant="outline" size="sm" onClick={() => void signOut()}>Sign out</Button>
        </div>
      </div>
    </div>
  );
}
