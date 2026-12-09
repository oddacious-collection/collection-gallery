/**
 * Embeds (PUB-13) and hotlink protection (MED-11): only /embed/ pages may be
 * framed by other sites; other sites can't show our files on their pages.
 */
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, securityHeaders } from '../src/headers.ts';
import { hotlinkAllowed } from '../src/public/hotlink.ts';

const OWN = 'https://gallery.example';
const req = (headers: Record<string, string>) =>
  new Request(`${OWN}/media/abc`, { headers: new Headers(headers) });

describe('hotlink protection (MED-11)', () => {
  it('allows no referrer, our own pages, and link-preview or search crawlers', () => {
    expect(hotlinkAllowed(req({}), [OWN])).toBe(true);
    expect(hotlinkAllowed(req({ referer: `${OWN}/item/x` }), [OWN])).toBe(true);
    expect(
      hotlinkAllowed(
        req({ referer: 'https://elsewhere.example/', 'user-agent': 'facebookexternalhit/1.1' }),
        [OWN],
      ),
    ).toBe(true);
    expect(
      hotlinkAllowed(req({ referer: 'https://x.example/', 'user-agent': 'Googlebot-Image/1.0' }), [
        OWN,
      ]),
    ).toBe(true);
  });

  it('refuses other websites, look-alike hosts and broken referrers', () => {
    const browser = { 'user-agent': 'Mozilla/5.0 Firefox/150.0' };
    expect(hotlinkAllowed(req({ ...browser, referer: 'https://elsewhere.example/' }), [OWN])).toBe(
      false,
    );
    expect(
      hotlinkAllowed(req({ ...browser, referer: 'https://gallery.example.evil.test/' }), [OWN]),
    ).toBe(false);
    expect(hotlinkAllowed(req({ ...browser, referer: 'not a url' }), [OWN])).toBe(false);
  });
});

describe('framing (PUB-13)', () => {
  it('only public embed responses may be framed', () => {
    const normal = securityHeaders({ host: 'public', environment: 'production' });
    expect(normal['X-Frame-Options']).toBe('DENY');
    expect(normal['Content-Security-Policy']).toContain("frame-ancestors 'none'");

    const embed = securityHeaders({ host: 'public', environment: 'production', embeddable: true });
    expect(embed['X-Frame-Options']).toBeUndefined();
    expect(embed['Content-Security-Policy']).toContain('frame-ancestors *');
    // Nothing else is loosened.
    expect(embed['Content-Security-Policy']).toContain("script-src 'self'");
    expect(embed['Cross-Origin-Opener-Policy']).toBe('same-origin');

    // The admin can never be framed, whatever is asked.
    const admin = securityHeaders({ host: 'admin', environment: 'production', embeddable: true });
    expect(admin['X-Frame-Options']).toBe('DENY');
    expect(
      contentSecurityPolicy({ host: 'admin', environment: 'production', embeddable: true }),
    ).toContain("frame-ancestors 'none'");
  });
});

describe('Turnstile only on the contact page (CON-07)', () => {
  it('adds exactly its origin to script-src and frame-src, for the public site only', () => {
    const contact = contentSecurityPolicy({
      host: 'public',
      environment: 'production',
      turnstile: true,
    });
    expect(contact).toContain(
      "script-src 'self' https://challenges.cloudflare.com https://static.cloudflareinsights.com;",
    );
    expect(contact).toContain('frame-src https://challenges.cloudflare.com');
    expect(contact).toContain("frame-ancestors 'none'");
    const normal = contentSecurityPolicy({ host: 'public', environment: 'production' });
    expect(normal).not.toContain('challenges.cloudflare.com');
    const admin = contentSecurityPolicy({
      host: 'admin',
      environment: 'production',
      turnstile: true,
    });
    expect(admin).not.toContain('challenges.cloudflare.com');
  });
});
