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
  /**
   * A page on the public host while media has its own host (D-66 (7), M7
   * step 4): the media origin joins `img-src` and `media-src`, nothing else.
   */
  mediaOrigin?: string;
  /**
   * A response from the media host itself (M7 step 4), given the public
   * site's origin. `Cross-Origin-Resource-Policy: same-site`, because our
   * pages are on the same site (other sites' pages still can't show the
   * files), and CORS for that one origin, never with credentials, so the
   * video player can load caption files (D-66 (7)). A fixed value, not an
   * echo of the request's Origin, so a cached copy is right for everyone.
   */
  corsOrigin?: string;
  /**
   * A public photo that a Google or Bing result page asked for (MED-11,
   * D-218; public/search-hosts.ts): `Cross-Origin-Resource-Policy:
   * cross-origin`, so that page can show it. The pipeline decides this per
   * request, after the edge cache; nothing else in the header set changes.
   */
  searchPhoto?: boolean;
}

/** Turnstile's only origin (CON-07). */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/**
 * Cloudflare Web Analytics' beacon (owner, 2026-12-08; D-162, amends
 * INV-3 and D-16). Cloudflare's edge adds a `<script type="module"
 * src="https://static.cloudflareinsights.com/beacon.min.js/v…" integrity=…
 * crossorigin="anonymous">` to every public HTML page; it sends its counts to
 * the page's own `/cdn-cgi/rum` (already `connect-src 'self'`). Only this
 * origin joins `script-src`, on public pages only: never the admin, and not
 * the media host, which serves no pages. The beacon reads and writes no
 * cookies or browser storage (checked in its code, 2026-12-09).
 */
export const WEB_ANALYTICS_ORIGIN = 'https://static.cloudflareinsights.com';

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
  // autoplay: muted feed video (PUB-06); fullscreen: the browser's own video player.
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
  // Photos and videos may come from the media host (public pages only).
  const media = (directive: string) =>
    opts.mediaOrigin && opts.host === 'public' ? `${directive} ${opts.mediaOrigin}` : directive;
  // Public pages: the Web Analytics beacon (D-162); /contact adds Turnstile.
  const publicScripts = [
    "'self'",
    ...(opts.turnstile ? [TURNSTILE_ORIGIN] : []),
    ...(opts.corsOrigin ? [] : [WEB_ANALYTICS_ORIGIN]),
  ];
  const directives: string[] = [
    "default-src 'none'",
    // Admin compiles the WebP encoder (WebAssembly) in the browser (D-44).
    // 'wasm-unsafe-eval' allows WebAssembly compilation only; JavaScript
    // eval and inline scripts stay blocked. Public never gets it.
    opts.host === 'admin'
      ? "script-src 'self' 'wasm-unsafe-eval'"
      : `script-src ${publicScripts.join(' ')}`,
    "style-src 'self'",
    media("img-src 'self'"),
    "font-src 'self'",
    "connect-src 'self'",
    media("media-src 'self'"),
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
    // The admin is a private application: other sites never learn its
    // address (ASVS 5.0 V3.4.5). `same-origin`, not `no-referrer`, so the
    // admin's own writes still carry the Origin header the CSRF check needs.
    'Referrer-Policy': opts.host === 'admin' ? 'same-origin' : 'strict-origin-when-cross-origin',
    'Permissions-Policy': permissionsPolicy(opts.host),
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Origin-Agent-Cluster': '?1',
  };
  if (opts.embeddable && opts.host === 'public') delete headers['X-Frame-Options'];
  if (opts.corsOrigin && opts.host === 'public') {
    headers['Cross-Origin-Resource-Policy'] = 'same-site';
    headers['Access-Control-Allow-Origin'] = opts.corsOrigin;
  }
  if (opts.searchPhoto && opts.host === 'public') {
    headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
    // A browser that keeps this answer uses it for the same Referer only.
    headers['Vary'] = 'Referer';
  }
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
// `x-cg-edge-*` are the edge cache's notes on its stored copies
// (public/edge-cache.ts), likewise removed before a copy is served.
const STRIPPED_HEADERS = [
  'x-powered-by',
  'server-timing',
  'x-cg-rule',
  'x-cg-edge-stored',
  'x-cg-edge-cc',
  // The media route's note about a search result page (public/search-hosts.ts).
  'x-cg-search-photo',
  // CORS comes only from securityHeaders (the media host), never from the app.
  'access-control-allow-origin',
  'access-control-allow-credentials',
];

/**
 * Returns a copy of `response` with the security headers applied. Every
 * `Set-Cookie` from the app is removed on both hosts (INV-3 / SEC-08): public
 * and media set no cookies at all. On admin there are two: Access's own
 * `CF_Authorization`, which Cloudflare sets at the edge, not via the Worker,
 * and the "don't count me" cookie (D-211), which the admin pipeline adds after
 * this, once Access has verified the sign-in. No app code can set either.
 */
/**
 * The one exception to the admin's `no-store` (D-208): a photo file the admin
 * shows (`/media/<key>`) may stay in the owner's own browser for a day, so a
 * list of 100 thumbnails isn't fetched again on every visit (it tripped the
 * zone's per-address flood rule, 2026-12-17). Keys are never reused (MED-13),
 * so a file never changes; `private`: no shared cache keeps it. The same
 * value as the public site's photos (public/media.ts). An admin answer keeps
 * its Cache-Control only if it is exactly this.
 */
export const ADMIN_PHOTO_CACHE_CONTROL = 'private, max-age=86400, immutable';

export function withSecurityHeaders(response: Response, opts: HeaderOptions): Response {
  // Responses from fetch() / ASSETS have immutable headers; rebuild.
  const keepPhotoCache =
    opts.host === 'admin' &&
    response.status === 200 &&
    response.headers.get('cache-control') === ADMIN_PHOTO_CACHE_CONTROL;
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
  if (keepPhotoCache) out.headers.set('Cache-Control', ADMIN_PHOTO_CACHE_CONTROL);
  return out;
}

/** The site icon's files, served as static assets on both hosts (2026-12-08). */
export const SITE_ICONS = ['/favicon.ico', '/apple-touch-icon.png'] as const;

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
  // The site icon keeps its address, so a day, not forever: a new icon
  // reaches everyone within a day (2026-12-08).
  for (const icon of SITE_ICONS) {
    lines.push('', icon, '  Cache-Control: public, max-age=86400');
  }
  return `${lines.join('\n')}\n`;
}
