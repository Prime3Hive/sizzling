// One build serves two addresses:
//
//   sizzlingspicesng.com          the public home page (menu, about, ordering)
//   portal.sizzlingspicesng.com   everything staff use: sign-in and the portal
//
// Which one is shown is decided from the address the page was opened on. Any
// other address (localhost, a Vercel preview) is treated as the portal, where
// the home page can still be previewed at /home.

export const SITE_DOMAIN = 'sizzlingspicesng.com';
export const SITE_URL = `https://${SITE_DOMAIN}`;

const envPortal = (import.meta.env?.VITE_PORTAL_URL as string | undefined)?.trim();
export const PORTAL_URL = (envPortal || `https://portal.${SITE_DOMAIN}`).replace(/\/+$/, '');

/** True on the public home page's address (with or without www). */
export function isMarketingHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, '');
  return h === SITE_DOMAIN || h === `www.${SITE_DOMAIN}`;
}

/**
 * Where a portal page lives, seen from `hostname`. On the home page's address
 * that is the portal's own address; anywhere else the portal is this same
 * site, so the path is enough.
 */
export function portalHref(path: string, hostname: string): string {
  const p = path.startsWith('/') ? path : `/${path}`;
  return isMarketingHost(hostname) ? `${PORTAL_URL}${p}` : p;
}

// The number behind the "wa.me" link on the Instagram profile.
export const WHATSAPP_NUMBER = '2347011000453';
export const INSTAGRAM_HANDLE = 'sizzling_spices';
export const INSTAGRAM_URL = `https://www.instagram.com/${INSTAGRAM_HANDLE}/`;

/** Opens a WhatsApp chat with the shop, with `text` already typed. */
export function whatsappLink(text = 'Hello Sizzling Spices, I would like to order'): string {
  return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(text)}`;
}
