/**
 * Security headers for every host and route type (SEC-07, SEC-08, TST-04).
 *
 * One source of truth: the Workers apply these to dynamic responses, and
 * `scripts/generate-headers.ts` writes the same values into the static-asset
 * `_headers` file. Never loosen a directive here to make something work —
 * find another way or ask the owner (CLAUDE.md invariant 4).
 */
import type { EnvironmentName } from './config.ts';

export type HostKind = 'public' | 'admin';

export interface HeaderOptions {
  host: HostKind;
  environment: EnvironmentName;
  /**
   * Development server only (`astro dev`, which injects inline styles and
   * scripts). The CSP is sent as Report-Only so violations still show in the
   * console. Builds and deployments never set this.
   */
  devServer?: boolean;
  /**
   * An embed page (PUB-13, /embed/ on the public host only): other websites
   * may frame it, so `frame-ancestors *` and no X-Frame-Options. Every other
   * response keeps `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
   */
  embeddable?: boolean;
  /**
   * The contact page (CON-07, public host only): the one page allowed to load
   * Cloudflare Turnstile, so its CSP adds exactly the Turnstile origin to
   * `script-src` and `frame-src`. Nothing else changes.
   */
  turnstile?: boolean;
}

/** Turnstile's only origin (CON-07). */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

export const HSTS_VALUE = 'max-age=63072000; includeSubDomains';

/** Features neither host uses. Only widely recognised feature names are listed. */
const DENIED_FEATURES = [
  'accelerometer',
  'browsing-topics',
  'display-capture',
  'encrypted-media',
  'geolocation',
  'gyroscope',
  'hid',
  'idle-detection',
  'magnetometer',
  'microphone',
  'midi',
  'payment',
  'publickey-credentials-get',
  'serial',
  'usb',
  'xr-spatial-tracking',
] as const;

export function permissionsPolicy(host: HostKind): string {
  // autoplay: muted feed video (PUB-06); fullscreen: slideshow (PUB-11).
  // Admin only: camera (photographing items / barcode scan, ADM-01, ADM-14)
  // and screen-wake-lock (the phone screen stays on while a video is
  // processed on the device, D-63). The public site denies both.
  const ADMIN_ONLY = ['camera', 'screen-wake-lock'];
  const allowSelf =
    host === 'admin'
      ? ['autoplay', ...ADMIN_ONLY, 'fullscreen', 'picture-in-picture']
      : ['autoplay', 'fullscreen', 'picture-in-picture'];
  const denied: readonly string[] =
    host === 'admin' ? DENIED_FEATURES : [...DENIED_FEATURES, ...ADMIN_ONLY];
  return [...denied.map((f) => `${f}=()`), ...allowSelf.map((f) => `${f}=(self)`)].join(', ');
}

export function contentSecurityPolicy(opts: HeaderOptions): string {
  const directives: string[] = [
    "default-src 'none'",
    // Admin compiles the WebP encoder (WebAssembly) in the browser (D-44).
    // 'wasm-unsafe-eval' allows WebAssembly compilation only; JavaScript
    // eval and inline scripts stay blocked. Public never gets it.
    opts.host === 'admin'
      ? "script-src 'self' 'wasm-unsafe-eval'"
      : opts.turnstile
        ? `script-src 'self' ${TURNSTILE_ORIGIN}`
        : "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "media-src 'self'",
    "manifest-src 'none'",
    "form-action 'self'",
    opts.embeddable && opts.host === 'public' ? 'frame-ancestors *' : "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ];
  if (opts.turnstile && opts.host === 'public') directives.push(`frame-src ${TURNSTILE_ORIGIN}`);
  if (opts.host === 'admin') {
    directives.push("require-trusted-types-for 'script'", "trusted-types 'none'");
  }
  if (opts.environment !== 'local') {
    directives.push('upgrade-insecure-requests');
  }
  return directives.join('; ');
}

/** The full header set for a response from the given host. */
export function securityHeaders(opts: HeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    [opts.devServer ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy']:
      contentSecurityPolicy(opts),
    'Strict-Transport-Security': HSTS_VALUE,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': permissionsPolicy(opts.host),
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Origin-Agent-Cluster': '?1',
  };
  if (opts.embeddable && opts.host === 'public') delete headers['X-Frame-Options'];
  // Staging and local must never be indexed; admin never, anywhere.
  if (opts.host === 'admin' || opts.environment !== 'production') {
    headers['X-Robots-Tag'] = 'noindex, nofollow, noarchive';
  }
  if (opts.host === 'admin') {
    headers['Cache-Control'] = 'no-store';
  }
  return headers;
}

/** Headers that must never leave a Worker. */
// `x-cg-rule` is the apps' internal note for the request log (seclog.ts,
// RULE_HEADER): the pipelines take it off first; this is the backstop.
const STRIPPED_HEADERS = ['x-powered-by', 'server-timing', 'x-cg-rule'];

/**
 * Returns a copy of `response` with the security headers applied. Every
 * `Set-Cookie` from the app is removed on both hosts (INV-3 / SEC-08): public
 * sets no cookies at all, and on admin the only cookie is Access's own
 * `CF_Authorization`, which Cloudflare sets at the edge, not via the Worker.
 */
export function withSecurityHeaders(response: Response, opts: HeaderOptions): Response {
  // Responses from fetch() / ASSETS have immutable headers; rebuild.
  const out = new Response(response.body, response);
  for (const name of STRIPPED_HEADERS) out.headers.delete(name);
  out.headers.delete('set-cookie');
  const attachment = /^\s*attachment/i.test(out.headers.get('content-disposition') ?? '');
  for (const [name, value] of Object.entries(securityHeaders(opts))) {
    // A download (ABU-04: documents, originals, exports) is also sandboxed, so
    // even if a browser ever rendered one it could run nothing.
    const sandboxed = attachment && name.startsWith('Content-Security-Policy');
    out.headers.set(name, sandboxed ? `${value}; sandbox` : value);
  }
  return out;
}

/**
 * Contents of a Workers Static Assets `_headers` file carrying the same
 * headers, for files served without invoking the Worker.
 */
export function staticHeadersFile(opts: HeaderOptions): string {
  const lines = ['/*'];
  for (const [name, value] of Object.entries(securityHeaders(opts))) {
    lines.push(`  ${name}: ${value}`);
  }
  // Astro's hashed build assets never change (content-addressed file names).
  lines.push('', '/_astro/*', '  Cache-Control: public, max-age=31536000, immutable');
  return `${lines.join('\n')}\n`;
}
