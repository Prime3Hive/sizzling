import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MIN_PASSWORD_LENGTH, passwordProblem, signInErrorMessage } from '@/lib/signInSecurity';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { Turnstile } from '@marsidev/react-turnstile';
import type { TurnstileInstance } from '@marsidev/react-turnstile';
import { TURNSTILE_SITE_KEY } from '@/config/turnstile';
import {
  Eye, EyeOff, Mail, Lock, User, ChevronLeft, CheckCircle2,
} from 'lucide-react';

type AuthMode = 'signin' | 'signup' | 'reset' | 'verify';

const isRateLimit = (msg: string) =>
  /rate.limit|too many|over_email_send_rate_limit|security purposes.*after/i.test(msg);

const rateLimitMessage = (msg: string) => {
  const seconds = msg.match(/after (\d+) second/i)?.[1];
  if (seconds) return `Too many attempts. Please wait ${Math.ceil(Number(seconds) / 60)} minute(s) before trying again.`;
  return 'Too many email requests. Please wait a few minutes before trying again.';
};

// The bot check is on only when a real site key is configured. Without
// VITE_TURNSTILE_SITE_KEY it draws nothing and the forms submit without a
// token. Temporary, until the widget is set up: see DEPLOYMENT.md.
const BOT_CHECK_ON = Boolean(TURNSTILE_SITE_KEY);

const BotCheck = React.forwardRef<TurnstileInstance, { onToken: (token: string) => void }>(
  ({ onToken }, ref) => {
    if (!TURNSTILE_SITE_KEY) return null;
    return (
      <Turnstile
        ref={ref}
        siteKey={TURNSTILE_SITE_KEY}
        onSuccess={onToken}
        onExpire={() => onToken('')}
        onError={() => onToken('')}
        options={{ theme: 'auto', size: 'flexible' }}
      />
    );
  },
);
BotCheck.displayName = 'BotCheck';

const Auth = () => {
  const [mode, setMode] = useState<AuthMode>('signin');
  const [isLoading, setIsLoading] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  // Turnstile tokens are single-use: Supabase redeems one with Cloudflare per
  // auth call, so every widget is reset after the request that spent its token.
  const [signInToken, setSignInToken] = useState('');
  const [signUpToken, setSignUpToken] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [verifyToken, setVerifyToken] = useState('');
  const signInRef = useRef<TurnstileInstance>(null);
  const signUpRef = useRef<TurnstileInstance>(null);
  const resetRef = useRef<TurnstileInstance>(null);
  const verifyRef = useRef<TurnstileInstance>(null);

  const navigate = useNavigate();
  const { signIn, signUp, user } = useAuth();

  // Can anyone create an account, or only people who were invited? An
  // invitation link (/auth?invite=name@company) opens the form with the
  // address filled in. The database refuses any other address either way.
  const [publicSignup, setPublicSignup] = useState(true);
  const invited = useRef(new URLSearchParams(window.location.search).get('invite')?.trim().toLowerCase() ?? '');
  useEffect(() => {
    (supabase as any).rpc('fn_public_signup').then((r: any) => { if (!r.error && r.data === false) setPublicSignup(false); });
    if (invited.current) { setMode('signup'); setEmail(invited.current); }
  }, []);
  const { toast } = useToast();

  useEffect(() => {
    if (!user) return;
    // Arrived from a "reset password" email: go and choose the new password.
    let recovering = false;
    try {
      recovering = sessionStorage.getItem('password-recovery') === '1';
      sessionStorage.removeItem('password-recovery');
    } catch { /* private mode */ }
    navigate(recovering ? '/security?reset=1' : '/');
  }, [user, navigate]);

  // Signed out because the login was disabled: say so once.
  useEffect(() => {
    let reason: string | null = null;
    try { reason = sessionStorage.getItem('signed-out-reason'); sessionStorage.removeItem('signed-out-reason'); } catch { /* private mode */ }
    if (reason === 'disabled') {
      toast({ title: 'This login has been disabled', description: 'Speak to an administrator if you think that is a mistake.', variant: 'destructive' });
    } else if (reason === 'rejected') {
      toast({ title: 'Your sign-up was not approved', description: 'Speak to an administrator if you think that is a mistake.', variant: 'destructive' });
    }
  }, [toast]);

  const switchMode = (m: AuthMode, keepEmail = false) => {
    setMode(m);
    if (!keepEmail) setEmail('');
    setPassword('');
    setConfirmPassword('');
    setFullName('');
    setResetSent(false);
    setShowPassword(false);
    setShowConfirm(false);
    setSignInToken('');
    setSignUpToken('');
    setResetToken('');
    setVerifyToken('');
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (BOT_CHECK_ON && !signInToken) {
      toast({ title: 'Security check required', description: 'Please complete the verification challenge.', variant: 'destructive' });
      return;
    }
    setIsLoading(true);
    try {
      const { error } = await signIn(email, password, signInToken || undefined);
      if (error) {
        if (error.message?.toLowerCase().includes('email not confirmed')) {
          switchMode('verify', true);
        } else {
          toast({ title: 'Sign in failed', description: signInErrorMessage(error.message), variant: 'destructive' });
          signInRef.current?.reset();
          setSignInToken('');
        }
      }
    } catch {
      toast({ title: 'Authentication error', description: 'An unexpected error occurred.', variant: 'destructive' });
      signInRef.current?.reset();
      setSignInToken('');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (BOT_CHECK_ON && !signUpToken) {
      toast({ title: 'Security check required', description: 'Please complete the verification challenge.', variant: 'destructive' });
      return;
    }
    if (password !== confirmPassword) {
      toast({ title: 'Passwords do not match', description: 'Please ensure both passwords are identical.', variant: 'destructive' });
      return;
    }
    const problem = passwordProblem(password, { email });
    if (problem) {
      toast({ title: 'Choose a stronger password', description: problem, variant: 'destructive' });
      return;
    }
    setIsLoading(true);
    try {
      const { error } = await signUp(email, password, fullName, signUpToken || undefined);
      if (error) {
        const msg = error.message ?? '';
        // With sign-up by invitation, the database refuses an address that was not invited.
        const notInvited = !publicSignup && /database error|invitation/i.test(msg);
        toast({
          title: isRateLimit(msg) ? 'Too many requests' : notInvited ? 'This address has not been invited' : 'Account creation failed',
          description: isRateLimit(msg) ? rateLimitMessage(msg)
            : notInvited ? 'Accounts are created by invitation. Use the exact email address your invitation was sent to, or ask an administrator to invite you.'
            : msg,
          variant: 'destructive',
        });
        signUpRef.current?.reset();
        setSignUpToken('');
      } else {
        switchMode('verify', true);
      }
    } catch {
      toast({ title: 'Registration error', description: 'An unexpected error occurred.', variant: 'destructive' });
      signUpRef.current?.reset();
      setSignUpToken('');
    } finally {
      setIsLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (BOT_CHECK_ON && !resetToken) {
      toast({ title: 'Security check required', description: 'Please complete the verification challenge.', variant: 'destructive' });
      return;
    }
    setIsLoading(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      // /auth is where the recovery session is picked up and sent on to
      // Sign-in security to choose the new password.
      redirectTo: `${window.location.origin}/auth`,
      captchaToken: resetToken || undefined,
    });
    setIsLoading(false);
    resetRef.current?.reset();
    setResetToken('');
    if (error) {
      const msg = error.message ?? '';
      toast({
        title: isRateLimit(msg) ? 'Too many requests' : 'Reset failed',
        description: isRateLimit(msg) ? rateLimitMessage(msg) : msg,
        variant: 'destructive',
      });
    } else {
      setResetSent(true);
    }
  };

  const handleResendVerification = async () => {
    if (BOT_CHECK_ON && !verifyToken) {
      toast({ title: 'Security check required', description: 'Please complete the verification challenge.', variant: 'destructive' });
      return;
    }
    setResendLoading(true);
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email,
      options: { captchaToken: verifyToken || undefined },
    });
    setResendLoading(false);
    verifyRef.current?.reset();
    setVerifyToken('');
    if (error) {
      const msg = error.message ?? '';
      toast({
        title: isRateLimit(msg) ? 'Too many requests' : 'Could not resend',
        description: isRateLimit(msg) ? rateLimitMessage(msg) : msg,
        variant: 'destructive',
      });
    } else {
      toast({ title: 'Email resent', description: 'A new verification link has been sent.' });
    }
  };

  const PasswordToggle = ({ show, onToggle }: { show: boolean; onToggle: () => void }) => (
    <button
      type="button"
      onClick={onToggle}
      aria-label="Show password"
      aria-pressed={show}
      className="absolute right-0 top-1/2 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {show ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
    </button>
  );

  const features = [
    'Real-time business analytics & reporting',
    'Staff payroll and HR management',
    'Inventory, production and a shared company calendar',
  ];

  return (
    <div className="min-h-screen grid lg:grid-cols-[1fr_1fr] bg-background">

      {/* ── Left brand panel (desktop only) ── */}
      <div className="hidden lg:flex flex-col justify-between p-12 bg-[linear-gradient(135deg,hsl(17_88%_40%),hsl(17_88%_30%))] text-white">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-white/20 rounded-xl p-1.5 backdrop-blur-sm shrink-0">
            <img src="/icons/logo-64.png" srcSet="/icons/logo-64.png 1x, /icons/logo-128.png 2x" alt="Sizzling Spices Logo" className="w-full h-full object-contain" />
          </div>
          <span className="text-xl font-bold tracking-tight">Sizzling Spices</span>
        </div>

        <div className="space-y-8">
          <div>
            <h1 className="text-4xl font-bold leading-tight">
              Your Staff Portal,<br />All in One Place.
            </h1>
            <p className="text-white text-lg mt-3 leading-relaxed">
              Manage payroll, expenses, staff records, and business operations from a single unified platform.
            </p>
          </div>
          <ul className="space-y-3">
            {features.map(f => (
              <li key={f} className="flex items-center gap-3 text-white">
                <CheckCircle2 className="h-5 w-5 text-white/80 shrink-0" aria-hidden="true" />
                <span className="text-sm">{f}</span>
              </li>
            ))}
          </ul>
        </div>

        <p className="text-white text-xs">© {new Date().getFullYear()} Sizzling Spices. All rights reserved.</p>
      </div>

      {/* ── Right form panel ── */}
      <main className="flex items-center justify-center px-6 py-12 sm:px-10 bg-background">
        <div className="w-full max-w-sm">

          {/* Mobile logo */}
          <div className="flex items-center gap-3 mb-10 lg:hidden">
            <div className="w-9 h-9 bg-gradient-primary rounded-xl p-1 shrink-0">
              <img src="/icons/logo-64.png" srcSet="/icons/logo-64.png 1x, /icons/logo-128.png 2x" alt="Sizzling Spices Logo" className="w-full h-full object-contain" />
            </div>
            <span className="text-lg font-bold font-display text-foreground">
              Sizzling Spices Portal
            </span>
          </div>

          {/* ── SIGN IN ── */}
          {mode === 'signin' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold text-foreground">Welcome back</h2>
                <p className="text-muted-foreground mt-1 text-sm">Sign in to your staff account</p>
              </div>

              <form onSubmit={handleSignIn} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="signin-email">Email address</Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="signin-email"
                      name="email"
                      autoComplete="username"
                      type="email"
                      placeholder="you@company.com"
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      className="pl-9"
                      required
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="signin-password">Password</Label>
                    <button
                      type="button"
                      onClick={() => switchMode('reset')}
                      className="-my-2.5 inline-flex min-h-10 items-center text-xs text-primary hover:underline"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="signin-password"
                      name="password"
                      autoComplete="current-password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder="Enter your password"
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      className="pl-9 pr-10"
                      required
                    />
                    <PasswordToggle show={showPassword} onToggle={() => setShowPassword(!showPassword)} />
                  </div>
                </div>

                <BotCheck ref={signInRef} onToken={setSignInToken} />

                <Button
                  type="submit"
                  className="w-full h-11 bg-gradient-primary hover:shadow-primary transition-all duration-300 font-medium"
                  disabled={isLoading || (BOT_CHECK_ON && !signInToken)}
                >
                  {isLoading ? 'Signing in…' : 'Sign in'}
                </Button>
              </form>

              {publicSignup ? (
                <p className="text-center text-sm text-muted-foreground">
                  Don't have an account?{' '}
                  <button
                    type="button"
                    onClick={() => switchMode('signup')}
                    className="inline-flex min-h-10 items-center text-primary font-medium hover:underline"
                  >
                    Create one
                  </button>
                </p>
              ) : (
                <p className="text-center text-sm text-muted-foreground">
                  Accounts are created by invitation. Ask an administrator if you need one.
                </p>
              )}
            </div>
          )}

          {/* ── SIGN UP ── */}
          {mode === 'signup' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold text-foreground">Create account</h2>
                <p className="text-muted-foreground mt-1 text-sm">Join the Sizzling Spices staff portal</p>
              </div>

              <form onSubmit={handleSignUp} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="signup-name">Full name</Label>
                  <div className="relative">
                    <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="signup-name"
                      name="name"
                      autoComplete="name"
                      type="text"
                      placeholder="John Doe"
                      value={fullName}
                      onChange={e => setFullName(e.target.value)}
                      className="pl-9"
                      required
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="signup-email">Email address</Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="signup-email"
                      name="email"
                      autoComplete="email"
                      type="email"
                      placeholder="you@company.com"
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      className="pl-9"
                      required
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="signup-password">Password</Label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="signup-password"
                      name="new-password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                      minLength={MIN_PASSWORD_LENGTH}
                      autoComplete="new-password"
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      className="pl-9 pr-10"
                      required
                    />
                    <PasswordToggle show={showPassword} onToggle={() => setShowPassword(!showPassword)} />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="signup-confirm">Confirm password</Label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="signup-confirm"
                      name="confirm-password"
                      autoComplete="new-password"
                      type={showConfirm ? 'text' : 'password'}
                      placeholder="Repeat your password"
                      value={confirmPassword}
                      onChange={e => setConfirmPassword(e.target.value)}
                      className="pl-9 pr-10"
                      required
                    />
                    <PasswordToggle show={showConfirm} onToggle={() => setShowConfirm(!showConfirm)} />
                  </div>
                </div>

                <BotCheck ref={signUpRef} onToken={setSignUpToken} />

                <Button
                  type="submit"
                  className="w-full h-11 bg-gradient-primary hover:shadow-primary transition-all duration-300 font-medium"
                  disabled={isLoading || (BOT_CHECK_ON && !signUpToken)}
                >
                  {isLoading ? 'Creating account…' : 'Create account'}
                </Button>
              </form>

              <p className="text-center text-sm text-muted-foreground">
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('signin')}
                  className="inline-flex min-h-10 items-center text-primary font-medium hover:underline"
                >
                  Sign in
                </button>
              </p>
            </div>
          )}

          {/* ── VERIFY EMAIL ── */}
          {mode === 'verify' && (
            <div className="space-y-6">
              <div className="text-center space-y-5 py-4">
                <div className="mx-auto w-16 h-16 bg-primary/10 rounded-full flex items-center justify-center">
                  <Mail className="h-8 w-8 text-primary" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-foreground">Check your email</h2>
                  <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
                    We sent a verification link to{' '}
                    <span className="font-semibold text-foreground">{email}</span>.
                    Click the link in that email to activate your account.
                  </p>
                </div>

                <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-left text-xs text-amber-800 space-y-1">
                  <p className="font-semibold">Didn't receive it?</p>
                  <p>Check your spam or junk folder. The link expires after 24 hours.</p>
                </div>

                <BotCheck ref={verifyRef} onToken={setVerifyToken} />

                <Button
                  className="w-full h-11"
                  onClick={handleResendVerification}
                  disabled={resendLoading || (BOT_CHECK_ON && !verifyToken)}
                  variant="outline"
                >
                  {resendLoading ? 'Sending…' : 'Resend verification email'}
                </Button>

                <button
                  type="button"
                  onClick={() => switchMode('signin')}
                  className="text-sm text-primary font-medium hover:underline"
                >
                  Back to sign in
                </button>
              </div>
            </div>
          )}

          {/* ── PASSWORD RESET ── */}
          {mode === 'reset' && (
            <div className="space-y-6">
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
              >
                <ChevronLeft className="h-4 w-4" />
                Back to sign in
              </button>

              {resetSent ? (
                <div className="text-center space-y-5 py-4">
                  <div className="mx-auto w-16 h-16 bg-success/10 rounded-full flex items-center justify-center">
                    <CheckCircle2 className="h-8 w-8 text-success" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-foreground">Check your email</h2>
                    <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
                      A password reset link has been sent to{' '}
                      <span className="font-medium text-foreground">{email}</span>.
                      Follow the link to create a new password.
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    className="w-full"
                    onClick={() => switchMode('signin')}
                  >
                    Back to sign in
                  </Button>
                </div>
              ) : (
                <>
                  <div>
                    <h2 className="text-2xl font-bold text-foreground">Reset password</h2>
                    <p className="text-muted-foreground mt-1 text-sm">
                      Enter your email and we'll send you a reset link.
                    </p>
                  </div>

                  <form onSubmit={handleResetPassword} className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="reset-email">Email address</Label>
                      <div className="relative">
                        <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                          id="reset-email"
                          name="email"
                          autoComplete="username"
                          type="email"
                          placeholder="you@company.com"
                          value={email}
                          onChange={e => setEmail(e.target.value)}
                          className="pl-9"
                          required
                        />
                      </div>
                    </div>

                    <BotCheck ref={resetRef} onToken={setResetToken} />

                    <Button
                      type="submit"
                      className="w-full h-11 bg-gradient-primary hover:shadow-primary transition-all duration-300 font-medium"
                      disabled={isLoading || (BOT_CHECK_ON && !resetToken)}
                    >
                      {isLoading ? 'Sending…' : 'Send reset link'}
                    </Button>
                  </form>
                </>
              )}
            </div>
          )}

        </div>
      </main>
    </div>
  );
};

export default Auth;
