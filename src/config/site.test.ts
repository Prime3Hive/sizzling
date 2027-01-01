import { describe, expect, it } from 'vitest';
import { PORTAL_URL, isMarketingHost, portalHref, whatsappLink } from './site';

describe('isMarketingHost', () => {
  it('is true only on the home page address', () => {
    expect(isMarketingHost('sizzlingspicesng.com')).toBe(true);
    expect(isMarketingHost('WWW.SizzlingSpicesNG.com')).toBe(true);
    expect(isMarketingHost('portal.sizzlingspicesng.com')).toBe(false);
    expect(isMarketingHost('localhost')).toBe(false);
    expect(isMarketingHost('sizzling-portal.vercel.app')).toBe(false);
    expect(isMarketingHost('evil-sizzlingspicesng.com')).toBe(false);
  });
});

describe('portalHref', () => {
  it('points at the portal address from the home page, and stays put elsewhere', () => {
    expect(portalHref('/auth', 'sizzlingspicesng.com')).toBe(`${PORTAL_URL}/auth`);
    expect(portalHref('auth', 'www.sizzlingspicesng.com')).toBe(`${PORTAL_URL}/auth`);
    expect(portalHref('/auth', 'localhost')).toBe('/auth');
  });
});

describe('whatsappLink', () => {
  it('carries the message, encoded', () => {
    expect(whatsappLink('A platter, please')).toBe('https://wa.me/2347011000453?text=A%20platter%2C%20please');
  });
});
