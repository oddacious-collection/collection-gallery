/** TST-04 — the header policy itself (SEC-07). */
import { describe, expect, it } from 'vitest';
import {
  HSTS_VALUE,
  SITE_ICONS,
  contentSecurityPolicy,
  securityHeaders,
  staticHeadersFile,
  withSecurityHeaders,
  type HeaderOptions,
} from '../src/headers.ts';

const cases: HeaderOptions[] = [
  { host: 'public', environment: 'production' },
  { host: 'public', environment: 'staging' },
  { host: 'admin', environment: 'production' },
  { host: 'admin', environment: 'staging' },
];

function directives(csp: string): Map<string, string> {
  return new Map(
    csp.split(';').map((d) => {
      const [name = '', ...rest] = d.trim().split(/\s+/);
      return [name, rest.join(' ')];
    }),
  );
}

describe.each(cases)('security headers for $host/$environment', (opts) => {
  const headers = securityHeaders(opts);
  const csp = directives(headers['Content-Security-Policy'] ?? '');

  it('has a strict CSP', () => {
    expect(csp.get('default-src')).toBe("'none'");
    expect(csp.get('script-src')).toBe(
      opts.host === 'admin'
        ? "'self' 'wasm-unsafe-eval'"
        : "'self' https://static.cloudflareinsights.com", // D-NEW-G-1
    );
    expect(csp.get('style-src')).toBe("'self'");
    expect(csp.get('object-src')).toBe("'none'");
    expect(csp.get('base-uri')).toBe("'none'");
    expect(csp.get('form-action')).toBe("'self'");
    expect(csp.get('frame-ancestors')).toBe("'none'");
    expect(csp.has('upgrade-insecure-requests')).toBe(true);
  });

  it('never allows unsafe sources', () => {
    const raw = headers['Content-Security-Policy'] ?? '';
    for (const bad of [
      "'unsafe-inline'",
      "'unsafe-eval'",
      "'unsafe-hashes'",
      'data:',
      'blob:',
      '*',
    ]) {
      expect(raw.split(/[\s;]+/)).not.toContain(bad);
    }
  });

  it('sets the other required headers', () => {
    expect(headers['Strict-Transport-Security']).toBe(HSTS_VALUE);
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe(
      opts.host === 'admin' ? 'same-origin' : 'strict-origin-when-cross-origin',
    );
    expect(headers['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(headers['Cross-Origin-Resource-Policy']).toBe('same-origin');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Permissions-Policy']).toContain('geolocation=()');
    expect(headers['Permissions-Policy']).toContain('microphone=()');
  });
});

describe('host differences', () => {
  it('never tells other sites the admin address (ASVS V3.4.5)', () => {
    expect(securityHeaders({ host: 'admin', environment: 'production' })['Referrer-Policy']).toBe(
      'same-origin',
    );
    expect(securityHeaders({ host: 'public', environment: 'production' })['Referrer-Policy']).toBe(
      'strict-origin-when-cross-origin',
    );
  });

  it('enables Trusted Types on admin only', () => {
    expect(contentSecurityPolicy({ host: 'admin', environment: 'production' })).toContain(
      "require-trusted-types-for 'script'",
    );
    expect(contentSecurityPolicy({ host: 'public', environment: 'production' })).not.toContain(
      'trusted-types',
    );
  });

  it('allows WebAssembly compilation on admin only (D-44), never JavaScript eval', () => {
    const admin = contentSecurityPolicy({ host: 'admin', environment: 'production' });
    expect(admin).toContain("'wasm-unsafe-eval'");
    expect(admin.split(/[\s;]+/)).not.toContain("'unsafe-eval'");
    for (const environment of ['production', 'staging', 'local'] as const) {
      expect(contentSecurityPolicy({ host: 'public', environment })).not.toContain('wasm');
    }
  });

  it('allows the camera on admin only', () => {
    expect(
      securityHeaders({ host: 'admin', environment: 'production' })['Permissions-Policy'],
    ).toContain('camera=(self)');
    expect(
      securityHeaders({ host: 'public', environment: 'production' })['Permissions-Policy'],
    ).toContain('camera=()');
  });

  it('allows keeping the screen awake on admin only (D-63)', () => {
    const admin = securityHeaders({ host: 'admin', environment: 'production' })[
      'Permissions-Policy'
    ];
    const pub = securityHeaders({ host: 'public', environment: 'production' })[
      'Permissions-Policy'
    ];
    expect(admin).toContain('screen-wake-lock=(self)');
    expect(admin).not.toContain('screen-wake-lock=()');
    expect(pub).toContain('screen-wake-lock=()');
    expect(pub).not.toContain('screen-wake-lock=(self)');
  });

  it('never indexes admin, staging or local; indexes public production', () => {
    expect(securityHeaders({ host: 'admin', environment: 'production' })['X-Robots-Tag']).toContain(
      'noindex',
    );
    expect(securityHeaders({ host: 'public', environment: 'staging' })['X-Robots-Tag']).toContain(
      'noindex',
    );
    expect(securityHeaders({ host: 'public', environment: 'local' })['X-Robots-Tag']).toContain(
      'noindex',
    );
    expect(
      securityHeaders({ host: 'public', environment: 'production' })['X-Robots-Tag'],
    ).toBeUndefined();
  });

  it('does not upgrade requests on plain-http local previews', () => {
    expect(contentSecurityPolicy({ host: 'public', environment: 'local' })).not.toContain(
      'upgrade-insecure-requests',
    );
  });

  it('uses Report-Only only for the dev server', () => {
    const dev = securityHeaders({ host: 'public', environment: 'local', devServer: true });
    expect(dev['Content-Security-Policy']).toBeUndefined();
    expect(dev['Content-Security-Policy-Report-Only']).toContain("default-src 'none'");
  });
});

describe('downloads (ABU-04)', () => {
  it('sandboxes every attachment, and nothing else', () => {
    const opts: HeaderOptions = { host: 'admin', environment: 'production' };
    const download = withSecurityHeaders(
      new Response('x', { headers: { 'content-disposition': 'attachment; filename="a.pdf"' } }),
      opts,
    );
    expect(download.headers.get('content-security-policy')).toMatch(/; sandbox$/);
    expect(download.headers.get('x-content-type-options')).toBe('nosniff');
    const page = withSecurityHeaders(new Response('x'), opts);
    expect(page.headers.get('content-security-policy')).not.toContain('sandbox');
  });
});

describe('static _headers file', () => {
  it('carries the same headers for every path', () => {
    const file = staticHeadersFile({ host: 'public', environment: 'staging' });
    const lines = file.split('\n');
    expect(lines[0]).toBe('/*');
    for (const [name, value] of Object.entries(
      securityHeaders({ host: 'public', environment: 'staging' }),
    )) {
      expect(lines).toContain(`  ${name}: ${value}`);
    }
  });

  it('caches the site icon for a day, not forever (its address never changes)', () => {
    const file = staticHeadersFile({ host: 'public', environment: 'production' });
    for (const icon of SITE_ICONS) {
      expect(file).toContain(`\n${icon}\n  Cache-Control: public, max-age=86400\n`);
    }
    // Only the hashed build files are immutable.
    expect(file.match(/immutable/g)).toHaveLength(1);
  });
});

describe('Cloudflare Web Analytics on public pages only (D-NEW-G-1, amends INV-3)', () => {
  const BEACON = 'https://static.cloudflareinsights.com';
  const tokens = (csp: string) => csp.split(/[\s;]+/);

  it('adds exactly the beacon origin to script-src, on every public page', () => {
    const pages: HeaderOptions[] = [
      { host: 'public', environment: 'production', mediaOrigin: 'https://media.example' },
      { host: 'public', environment: 'staging' },
      { host: 'public', environment: 'local' },
      { host: 'public', environment: 'production', embeddable: true },
    ];
    for (const opts of pages) {
      const csp = directives(contentSecurityPolicy(opts));
      expect(csp.get('script-src')).toBe(`'self' ${BEACON}`);
      // It reports to the page's own /cdn-cgi/rum: connect-src is unchanged.
      expect(csp.get('connect-src')).toBe("'self'");
      // Nowhere else: one mention in the whole policy, no wildcard, no other host.
      expect(contentSecurityPolicy(opts).split(BEACON)).toHaveLength(2);
      expect(tokens(contentSecurityPolicy(opts)).filter((t) => /insights/.test(t))).toEqual([
        BEACON,
      ]);
    }
  });

  it('the contact page keeps Turnstile and the beacon, nothing more', () => {
    const csp = directives(
      contentSecurityPolicy({ host: 'public', environment: 'production', turnstile: true }),
    );
    expect(csp.get('script-src')).toBe(`'self' https://challenges.cloudflare.com ${BEACON}`);
    expect(csp.get('connect-src')).toBe("'self'");
    expect(csp.get('frame-src')).toBe('https://challenges.cloudflare.com');
  });

  it('never on the admin, nor on the media host (no pages there)', () => {
    for (const environment of ['production', 'staging', 'local'] as const) {
      expect(contentSecurityPolicy({ host: 'admin', environment })).not.toContain('insights');
      expect(
        contentSecurityPolicy({ host: 'public', environment, corsOrigin: 'https://site.example' }),
      ).not.toContain('insights');
      expect(staticHeadersFile({ host: 'admin', environment })).not.toContain('insights');
    }
  });

  it('static files on the public host carry the same policy', () => {
    const file = staticHeadersFile({ host: 'public', environment: 'production' });
    expect(file).toContain(`script-src 'self' ${BEACON};`);
  });
});
