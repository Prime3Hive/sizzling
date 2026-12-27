// Rules for signing in, in one place: the password rule the forms apply, and
// which logins must pass a second step.

export const MIN_PASSWORD_LENGTH = 12;

/** Why a new password is not acceptable, or null when it is. */
export function passwordProblem(password: string, opts: { email?: string | null; name?: string | null } = {}): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters. A few unrelated words are easy to remember and hard to guess.`;
  }
  if (/^(.)\1+$/.test(password)) return 'That is one character repeated. Choose something harder to guess.';
  const lower = password.toLowerCase();
  // What is left once the words everyone tries first are taken out.
  const rest = ['password', '123456', 'qwerty', 'sizzling', 'spices']
    .reduce((t, w) => t.split(w).join(''), lower.replace(/[^a-z0-9]/g, ''));
  if (rest.length < 6) return 'That password is too easy to guess.';
  const mailName = opts.email?.split('@')[0]?.toLowerCase();
  if (mailName && mailName.length >= 4 && lower.includes(mailName)) return 'Don’t use your email address in your password.';
  return null;
}

export type Aal = 'aal1' | 'aal2' | null;

/**
 * Must this person enter an authenticator code before using the portal?
 * Only admins, and only once an admin has switched the requirement on.
 */
export function needsSecondStep(input: { role: string | null | undefined; approved: boolean; required: boolean; level: Aal }): boolean {
  return input.approved && input.role === 'admin' && input.required && input.level !== 'aal2';
}

/** Messages Supabase Auth returns that deserve plainer words. */
export function signInErrorMessage(message: string | undefined): string {
  const m = (message ?? '').toLowerCase();
  if (m.includes('banned')) return 'This login has been disabled. Speak to an administrator if you think that is a mistake.';
  if (m.includes('invalid login credentials')) return 'The email or password is not right.';
  return message || 'Could not sign in.';
}
