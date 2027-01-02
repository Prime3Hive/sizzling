// Me › Sign-in security: change your password, set up the authenticator app,
// and (for admins) make the second step compulsory for every admin.

import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { KeyRound, Loader2, ShieldCheck, Smartphone } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useRoles } from '@/hooks/useRoles';
import { useSecondStep } from '@/hooks/useSecondStep';
import { toast } from '@/hooks/use-toast';
import { MIN_PASSWORD_LENGTH, passwordProblem } from '@/lib/signInSecurity';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PageHeader } from '@/components/shell/ui';
import { formatDate } from '@/lib/dates';
import { AuthenticatorChallenge, AuthenticatorSetup } from '@/components/security/AuthenticatorSetup';

function Section({ icon: Icon, title, children }: { icon: React.ElementType; title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 rounded-2xl border bg-card p-5 sm:p-6">
      <h2 className="flex items-center gap-2.5 text-base font-bold">
        <Icon className="h-5 w-5 text-primary" aria-hidden />{title}
      </h2>
      {children}
    </section>
  );
}

function PasswordSection({ recovering, onChanged }: { recovering: boolean; onChanged: () => void }) {
  const { user } = useAuth();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = passwordProblem(password, { email: user?.email })
      ?? (password !== again ? 'The two passwords are not the same.' : null);
    if (problem) { setError(problem); return; }
    setBusy(true); setError(null);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (error) { setError(error.message); return; }
    setPassword(''); setAgain('');
    toast({ title: 'Password changed', description: 'Use the new password the next time you sign in.' });
    onChanged();
  };

  return (
    <Section icon={KeyRound} title={recovering ? 'Choose a new password' : 'Password'}>
      {recovering && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          You opened a password reset link. Choose a new password now; the old one still works until you do.
        </p>
      )}
      <form onSubmit={save} className="max-w-sm space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="new-password">New password</Label>
          <Input id="new-password" type="password" autoComplete="new-password" value={password}
            aria-describedby="new-password-hint" onChange={(e) => { setPassword(e.target.value); setError(null); }} />
          <p id="new-password-hint" className="text-xs text-muted-foreground">At least {MIN_PASSWORD_LENGTH} characters.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="new-password-again">Type it again</Label>
          <Input id="new-password-again" type="password" autoComplete="new-password" value={again}
            onChange={(e) => { setAgain(e.target.value); setError(null); }} />
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" disabled={busy || !password || !again}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}Change password
        </Button>
      </form>
    </Section>
  );
}

export default function Security() {
  const { userRole } = useRoles();
  const step = useSecondStep();
  const [params, setParams] = useSearchParams();
  const recovering = params.get('reset') === '1';
  const [settingUp, setSettingUp] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [busy, setBusy] = useState(false);

  const isAdminRole = userRole?.role === 'admin' && userRole.role_status === 'approved';
  const hasApp = step.authenticators.length > 0;
  const verified = step.level === 'aal2';

  const remove = async () => {
    const id = removing;
    setRemoving(null);
    if (!id) return;
    const { error } = await supabase.auth.mfa.unenroll({ factorId: id });
    if (error) {
      toast({ title: 'Could not remove it', description: verified ? error.message : 'Enter a code from the app first, then remove it.', variant: 'destructive' });
      return;
    }
    // The session drops back to password-only; pick that up straight away.
    await supabase.auth.refreshSession();
    await step.refresh();
    toast({ title: 'Authenticator removed' });
  };

  const setRequired = async (on: boolean) => {
    setBusy(true);
    const { error } = await (supabase as any).rpc('set_require_admin_mfa', { p_on: on });
    setBusy(false);
    if (error) { toast({ title: 'Could not change it', description: error.message, variant: 'destructive' }); return; }
    await step.refresh();
    toast({ title: on ? 'Admins must now use a second step' : 'Second step is now optional for admins' });
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5">
      <PageHeader title="Sign-in security" description="Your password and the second step that protects your login." />

      <PasswordSection recovering={recovering} onChanged={() => { if (recovering) setParams({}, { replace: true }); }} />

      <Section icon={Smartphone} title="Second sign-in step">
        <p className="text-sm text-muted-foreground">
          After your password, the portal asks for a 6-digit code from an authenticator app on your phone.
          Someone who learns your password still cannot get in without your phone.
        </p>

        {step.loading || step.authenticatorsLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Loading" /> : settingUp ? (
          <AuthenticatorSetup
            onDone={async () => { setSettingUp(false); await step.refresh(); toast({ title: 'Second step is on for your login' }); }}
            onCancel={() => setSettingUp(false)} />
        ) : hasApp ? (
          <>
            <ul className="divide-y rounded-xl border">
              {step.authenticators.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <span>
                    <span className="font-medium">Authenticator app</span>
                    <span className="block text-xs text-muted-foreground">Added {formatDate(a.createdAt)}</span>
                  </span>
                  <Button variant="outline" size="sm" onClick={() => setRemoving(a.id)}>Remove</Button>
                </li>
              ))}
            </ul>
            {!verified && (verifying ? (
              <AuthenticatorChallenge factorId={step.authenticators[0].id}
                onDone={async () => { setVerifying(false); await step.refresh(); }} />
            ) : (
              <p className="text-sm text-muted-foreground">
                This session was opened with the password only.{' '}
                <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setVerifying(true)}>Enter a code</button>
                {' '}to change these settings.
              </p>
            ))}
          </>
        ) : (
          <Button onClick={() => setSettingUp(true)}>Set up an authenticator app</Button>
        )}
      </Section>

      {isAdminRole && (
        <Section icon={ShieldCheck} title="Require it for every admin">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1 text-sm">
              <Label htmlFor="require-admin-mfa" className="font-medium">Admins must use the second step</Label>
              <p className="text-muted-foreground">
                When on, an admin who has not entered a code is asked for one before the portal opens, and the
                database refuses admin actions from a password-only session. Other roles are not affected.
              </p>
              {!step.requiredForAdmins && !(hasApp && verified) && (
                <p className="text-amber-700 dark:text-amber-300">
                  Set up your own authenticator and enter a code first. That way switching this on cannot lock you out.
                </p>
              )}
            </div>
            <Switch id="require-admin-mfa" checked={step.requiredForAdmins}
              disabled={busy || step.loading || step.authenticatorsLoading || !(hasApp && verified)}
              onCheckedChange={setRequired} />
          </div>
        </Section>
      )}

      <ConfirmDialog
        open={!!removing} onOpenChange={(o) => { if (!o) setRemoving(null); }}
        title="Remove the authenticator app?"
        description={step.requiredForAdmins && isAdminRole
          ? 'Admins must use a second step, so you will be asked to set up a new one straight away.'
          : 'Your login will be protected by the password alone.'}
        confirmLabel="Remove" onConfirm={remove}
      />
    </div>
  );
}
