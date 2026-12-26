// Setting up, and entering, the second sign-in step: a six-digit code from an
// authenticator app (Google Authenticator, Microsoft Authenticator, Authy).

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { clearUnfinishedAuthenticators } from '@/hooks/useSecondStep';

function CodeField({ id, value, onChange, disabled }: { id: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <Input
      id={id} value={value} disabled={disabled} autoFocus
      inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6}
      placeholder="6-digit code" className="max-w-40 text-center text-lg tracking-[0.3em]"
      onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
    />
  );
}

/** Scan the QR code, type the first code. Calls onDone once the app is confirmed. */
export function AuthenticatorSetup({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [factor, setFactor] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      await clearUnfinishedAuthenticators();
      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: 'totp', friendlyName: `Authenticator ${new Date().toISOString().slice(0, 16)}`,
      });
      if (error || !data) { setError(error?.message ?? 'Could not start the set-up.'); return; }
      setFactor({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    })();
  }, []);

  const confirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factor || code.length !== 6) return;
    setBusy(true); setError(null);
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    setBusy(false);
    if (error) { setError('That code was not accepted. Wait for the next one and try again.'); setCode(''); return; }
    onDone();
  };

  if (!factor) {
    return error
      ? <p role="alert" className="text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Preparing…</p>;
  }

  return (
    <form onSubmit={confirm} className="space-y-4">
      <ol className="list-decimal space-y-3 pl-5 text-sm">
        <li>Open an authenticator app on your phone and choose to add an account.</li>
        <li>
          Scan this code.
          <img src={factor.qr} alt="QR code for your authenticator app" className="mt-2 h-44 w-44 rounded-lg border bg-white p-2" />
          <span className="mt-2 block text-xs text-muted-foreground">
            Can’t scan? Type this key into the app instead: <code className="break-all font-mono text-foreground">{factor.secret}</code>
          </span>
        </li>
        <li>
          <Label htmlFor="setup-code">Type the 6-digit code the app shows</Label>
          <div className="mt-2"><CodeField id="setup-code" value={code} onChange={setCode} disabled={busy} /></div>
        </li>
      </ol>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || code.length !== 6}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}Confirm
        </Button>
        {onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}

/** Ask for a code from an authenticator that is already set up. */
export function AuthenticatorChallenge({ factorId, onDone }: { factorId: string; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) return;
    setBusy(true); setError(null);
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    setBusy(false);
    if (error) { setError('That code was not accepted. Wait for the next one and try again.'); setCode(''); return; }
    onDone();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="challenge-code">Code from your authenticator app</Label>
        <CodeField id="challenge-code" value={code} onChange={setCode} disabled={busy} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={busy || code.length !== 6}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}Continue
      </Button>
    </form>
  );
}
