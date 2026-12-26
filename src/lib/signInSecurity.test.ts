import { describe, expect, it } from 'vitest';
import { needsSecondStep, passwordProblem, signInErrorMessage } from './signInSecurity';

describe('passwordProblem', () => {
  it('refuses fewer than 12 characters', () => {
    expect(passwordProblem('short-pass1')).toMatch(/at least 12/);
  });
  it('accepts a 12 character passphrase', () => {
    expect(passwordProblem('maize-kettle-42')).toBeNull();
  });
  it('refuses a repeated character and padded common words', () => {
    expect(passwordProblem('aaaaaaaaaaaaaa')).not.toBeNull();
    expect(passwordProblem('password123456')).not.toBeNull();
    expect(passwordProblem('Sizzling@2026!')).not.toBeNull();
  });
  it('refuses a password containing the email name', () => {
    expect(passwordProblem('adaeze.okoro-2026', { email: 'adaeze.okoro@example.com' })).toMatch(/email/);
  });
});

describe('needsSecondStep', () => {
  const base = { role: 'admin', approved: true, required: true, level: 'aal1' as const };
  it('asks an admin when the requirement is on', () => expect(needsSecondStep(base)).toBe(true));
  it('is satisfied by a session that passed it', () => expect(needsSecondStep({ ...base, level: 'aal2' })).toBe(false));
  it('does not ask when the requirement is off', () => expect(needsSecondStep({ ...base, required: false })).toBe(false));
  it('does not ask other roles or unapproved logins', () => {
    expect(needsSecondStep({ ...base, role: 'manager' })).toBe(false);
    expect(needsSecondStep({ ...base, approved: false })).toBe(false);
  });
});

describe('signInErrorMessage', () => {
  it('explains a disabled login', () => expect(signInErrorMessage('User is banned')).toMatch(/disabled/));
});
