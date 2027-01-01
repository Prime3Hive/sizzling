// Registers public/sw.js, which keeps the app shell so the portal opens
// offline and can be installed. Production builds only: in dev a service
// worker would serve stale modules and fight Vite's hot reload.

import { isMarketingHost } from '@/config/site';

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD) return;
  // The public home page is not the installable app: no offline shell there.
  if (typeof window !== 'undefined' && isMarketingHost(window.location.hostname)) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((err) => {
      // Not fatal: the portal works without it, just not offline.
      console.warn('Service worker registration failed', err);
    });
  });
}
