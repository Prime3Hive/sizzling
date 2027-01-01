// Switches for parts of the portal that need something outside the code
// before they can be used.

const env = (import.meta.env ?? {}) as Record<string, string | undefined>;

/**
 * SMS to customers (Sales › Customers › Text customers, the ＋ New sheet, and
 * /business/sms). It needs a Termii account and the `sms` Edge Function's
 * secrets (DEPLOYMENT.md, "SMS to customers"). Until those are in place the
 * page can only say it is not connected, so it stays out of the interface:
 * set VITE_SMS_ENABLED=true in Vercel once a test text has been delivered.
 * Always on under the unit tests, which cover the menu entries.
 */
export const SMS_ENABLED = env.VITE_SMS_ENABLED === 'true' || env.MODE === 'test';
