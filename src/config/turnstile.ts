// Cloudflare Turnstile site key for the bot check on the sign-in screens.
//
// The key comes from VITE_TURNSTILE_SITE_KEY and nowhere else. Cloudflare
// publishes test keys that always pass; they are allowed on a developer's
// machine and refused in a production build, where a missing or test key
// returns null and the sign-in screens show a configuration message instead
// of a check that lets everyone through.

/** Cloudflare's "always passes, visible" test key. Dev only. */
export const TURNSTILE_DEV_TEST_KEY = '1x00000000000000000000AA';

/** Every published Cloudflare test site key starts with one of these. */
const TEST_KEY_PATTERN = /^[123]x0{20}[A-F]{2}$/i;

export const isTurnstileTestKey = (key: string): boolean => TEST_KEY_PATTERN.test(key.trim());

export function resolveTurnstileSiteKey(env: {
  VITE_TURNSTILE_SITE_KEY?: string;
  DEV?: boolean;
}): string | null {
  const key = (env.VITE_TURNSTILE_SITE_KEY ?? '').trim();
  if (env.DEV) return key || TURNSTILE_DEV_TEST_KEY;
  if (!key || isTurnstileTestKey(key)) return null;
  return key;
}

export const TURNSTILE_SITE_KEY = resolveTurnstileSiteKey(import.meta.env);
