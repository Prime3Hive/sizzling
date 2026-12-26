import { describe, expect, it } from 'vitest';
import { isTurnstileTestKey, resolveTurnstileSiteKey, TURNSTILE_DEV_TEST_KEY } from './turnstile';

describe('resolveTurnstileSiteKey', () => {
  it('uses the configured key in production', () => {
    expect(resolveTurnstileSiteKey({ VITE_TURNSTILE_SITE_KEY: '0x4AAAAAAAreal', DEV: false })).toBe('0x4AAAAAAAreal');
  });

  it('turns the check off in production when the key is missing', () => {
    expect(resolveTurnstileSiteKey({ DEV: false })).toBeNull();
    expect(resolveTurnstileSiteKey({ VITE_TURNSTILE_SITE_KEY: '   ', DEV: false })).toBeNull();
  });

  it('treats Cloudflare test keys as no key in production', () => {
    expect(resolveTurnstileSiteKey({ VITE_TURNSTILE_SITE_KEY: TURNSTILE_DEV_TEST_KEY, DEV: false })).toBeNull();
    expect(resolveTurnstileSiteKey({ VITE_TURNSTILE_SITE_KEY: '2x00000000000000000000AB', DEV: false })).toBeNull();
    expect(resolveTurnstileSiteKey({ VITE_TURNSTILE_SITE_KEY: '3x00000000000000000000FF', DEV: false })).toBeNull();
  });

  it('falls back to the test key only in dev', () => {
    expect(resolveTurnstileSiteKey({ DEV: true })).toBe(TURNSTILE_DEV_TEST_KEY);
    expect(resolveTurnstileSiteKey({ VITE_TURNSTILE_SITE_KEY: 'abc', DEV: true })).toBe('abc');
  });

  it('recognises test keys', () => {
    expect(isTurnstileTestKey('1x00000000000000000000AA')).toBe(true);
    expect(isTurnstileTestKey('1x00000000000000000000BB')).toBe(true);
    expect(isTurnstileTestKey('0x4AAAAAAAAAAAAAAAAAAAAA')).toBe(false);
  });
});
