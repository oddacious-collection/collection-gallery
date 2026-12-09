/**
 * Production checks from outside (M7 step 3; TST-04 on every production host,
 * D-22's "Access first" check, F-6's TLS settings).
 *
 *   npm run smoke:production -- --access   before anything is deployed: every
 *                                          host answers with Access (or the
 *                                          public ones, once launched, at all)
 *                                          and TLS is set as F-6 asks.
 *   npm run smoke:production               after a deploy: all of the above,
 *                                          plus pages, headers and the www
 *                                          redirect on every host.
 *
 * Until launch day the apex, www and media hosts are behind the temporary
 * Access application `cg-prelaunch` (D-113 (5)); the full run then needs an
 * Access service token allowed on that application only (env
 * CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET). From launch day set
 * PRODUCTION_LAUNCHED=true: the public hosts must then answer anonymously and
 * the admin must still refuse.
 *
 * The production hostnames are on the public domain, so nothing here is
 * secret except the service token. Output names hosts and checks only.
 */
import { connect, type ConnectionOptions } from 'node:tls';
import { securityHeaders } from '../packages/core/src/headers.ts';
import { readJsonc } from './lib/jsonc.ts';

interface Vars {
  vars?: Record<string, string>;
}
const root = new URL('..', import.meta.url);
const publicVars =
  (readJsonc(new URL('apps/public/wrangler.jsonc', root)) as { env: Record<string, Vars> }).env[
    'production'
  ]?.vars ?? {};
const adminVars =
  (readJsonc(new URL('apps/admin/wrangler.jsonc', root)) as { env: Record<string, Vars> }).env[
    'production'
  ]?.vars ?? {};

const publicOrigin = publicVars['PUBLIC_ORIGIN'] ?? '';
const mediaOrigin = publicVars['MEDIA_ORIGIN'] ?? '';
const adminOrigin = adminVars['ADMIN_ORIGIN'] ?? '';
const wwwOrigin = publicOrigin.replace('https://', 'https://www.');
if (!publicOrigin.startsWith('https://') || !mediaOrigin || !adminOrigin) {
  console.error('smoke-production: production origins missing from the configs');
  process.exit(2);
}

const accessOnly = process.argv.includes('--access');
const launched = process.env['PRODUCTION_LAUNCHED'] === 'true';

const failures: string[] = [];
function check(ok: boolean, message: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) failures.push(message);
}

function host(origin: string): string {
  return new URL(origin).hostname;
}

async function get(url: string, headers: Record<string, string> = {}, method = 'GET') {
  return fetch(url, { method, headers, redirect: 'manual' });
}

/**
 * Cloudflare's own "Worker threw exception" page (error 1101) instead of our
 * answer: almost always a hostname attached to the wrong Worker (it happened
 * on 2026-12-06). Reported once per host with where to look, instead of a
 * failure for every header that page lacks.
 */
function crashed(label: string, status: number, body: string): boolean {
  if (status < 500 || !/error code:? ?1101|Error 1101|Worker threw exception/i.test(body)) {
    return false;
  }
  check(
    false,
    `${label} answers Cloudflare's "Worker threw exception" page (error 1101): is this ` +
      `hostname attached to the right Worker? DNS → Records must show it as type Worker with ` +
      `content cg-public-production (cg-admin-production for admin); production-setup.md, ` +
      `part D. Its other checks are skipped.`,
  );
  return true;
}

/** Access blocks with a redirect to the team login, or a 401/403. Never a 200. */
function isBlockedByAccess(res: Response): boolean {
  if (res.status === 401 || res.status === 403) return true;
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') ?? '';
    try {
      return new URL(loc, 'https://x').hostname.endsWith('.cloudflareaccess.com');
    } catch {
      return false;
    }
  }
  return false;
}

/** A fetch that reports "does not resolve" instead of throwing. */
async function probe(url: string, headers: Record<string, string> = {}) {
  try {
    return await get(url, headers);
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause?.code ?? 'error';
    return cause;
  }
}

// ---------------------------------------------------------------- 1. Access
// D-22: each hostname answers with Access before (and after) anything is
// deployed to it. A host that doesn't resolve isn't attached yet.
const publicHosts = [
  ['apex', publicOrigin],
  ['www', wwwOrigin],
  ['media', mediaOrigin],
] as const;
const allHosts = [...publicHosts, ['admin', adminOrigin] as const];
const unreachable = new Set<string>();
for (const [label, origin] of allHosts) {
  for (const path of ['/', '/robots.txt']) {
    const res = await probe(`${origin}${path}`);
    if (typeof res === 'string') {
      check(false, `${label} ${host(origin)} does not resolve (${res}); not attached yet?`);
      unreachable.add(label);
      break;
    }
    if (launched && label !== 'admin') {
      check(!isBlockedByAccess(res), `${label} ${path} answers anonymously (got ${res.status})`);
    } else {
      check(
        isBlockedByAccess(res),
        `anonymous ${label} ${path} is blocked by Access (got ${res.status})`,
      );
    }
  }
}

// ---------------------------------------------------------------- 2. TLS (F-6)
// Minimum TLS 1.2 and TLS 1.3 on, per hostname (the zone setting covers all),
// and plain HTTP goes to HTTPS on the same host (HSTS preload asks for it).
function handshake(servername: string, options: ConnectionOptions): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host: servername, port: 443, servername, ...options }, () => {
      const version = socket.getProtocol() ?? 'unknown';
      socket.end();
      resolve(version);
    });
    socket.setTimeout(10_000, () => {
      socket.destroy();
      resolve('ERR_TIMEOUT');
    });
    socket.on('error', (err: NodeJS.ErrnoException) => resolve(`ERR ${err.code ?? err.message}`));
  });
}
for (const [label, origin] of allHosts) {
  if (unreachable.has(label)) continue;
  const name = host(origin);
  const v13 = await handshake(name, { minVersion: 'TLSv1.3' });
  check(v13 === 'TLSv1.3', `${label} offers TLS 1.3 (got ${v13})`);
  // Our side must really offer the old versions, or a refusal proves nothing:
  // OpenSSL 3 disables them below security level 1.
  const old = await handshake(name, {
    minVersion: 'TLSv1',
    maxVersion: 'TLSv1.1',
    ciphers: 'DEFAULT@SECLEVEL=0',
  });
  if (old.includes('NO_PROTOCOLS_AVAILABLE')) {
    check(
      false,
      `${label}: this machine can't offer TLS 1.0/1.1, so the refusal can't be checked (${old})`,
    );
  } else {
    // A refusal is the server's TLS alert (checked against a local TLS 1.2+
    // server: ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION); a reset or timeout
    // proves nothing, so it fails and needs a look.
    check(
      /ALERT_PROTOCOL_VERSION|ALERT_HANDSHAKE_FAILURE|WRONG_VERSION_NUMBER/.test(old),
      `${label} refuses TLS 1.0 and 1.1 (got ${old})`,
    );
  }
  try {
    const plain = await fetch(`http://${name}/`, { redirect: 'manual' });
    const loc = plain.headers.get('location') ?? '';
    check(
      plain.status >= 301 && plain.status <= 308 && loc.startsWith(`https://${name}/`),
      `${label} http:// redirects to https:// on the same host (got ${plain.status})`,
    );
  } catch (err) {
    check(
      false,
      `${label} http:// failed (${(err as { cause?: { code?: string } }).cause?.code ?? 'error'})`,
    );
  }
}

// ---------------------------------------------------------------- 3. After a deploy
if (!accessOnly) {
  let auth: Record<string, string> = {};
  if (!launched) {
    const id = process.env['CF_ACCESS_CLIENT_ID'];
    const secret = process.env['CF_ACCESS_CLIENT_SECRET'];
    if (!id || !secret) {
      console.error('smoke-production: CF_ACCESS_CLIENT_ID and _SECRET are needed before launch');
      process.exit(2);
    }
    auth = { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret };
  }
  const pageHeaders = securityHeaders({ host: 'public', environment: 'production', mediaOrigin });

  const noKey = `/media/${'0'.repeat(26)}`;

  // The public site. Each host's checks stop at Cloudflare's 1101 page.
  const home = await get(`${publicOrigin}/`, auth);
  const homeHtml = await home.text();
  const apexOk = !crashed('apex', home.status, homeHtml);
  if (apexOk) {
    check(home.status === 200, `apex / → 200 (got ${home.status})`);
    check(
      homeHtml.includes('class="site-header"') && homeHtml.includes('data-surprise'),
      'apex / renders the home page',
    );
    for (const [name, value] of Object.entries(pageHeaders)) {
      check(home.headers.get(name) === value, `apex / header ${name}`);
    }
    check(home.headers.get('x-robots-tag') === null, 'apex / is indexable (no X-Robots-Tag)');
    const appCookies = home.headers
      .getSetCookie()
      .filter((c) => !c.startsWith('CF_Authorization='));
    check(appCookies.length === 0, 'apex / sets no cookies of its own (INV-3)');

    const robots = await (await get(`${publicOrigin}/robots.txt`, auth)).text();
    check(
      robots.includes(`Sitemap: ${publicOrigin}/sitemap.xml`),
      'production robots.txt welcomes search engines and names the sitemap',
    );
    check(
      (await get(`${publicOrigin}/sitemap.xml`, auth)).status === 200,
      'apex /sitemap.xml → 200',
    );

    // Static files carry the same headers from the generated `_headers`.
    const css = /href="(\/_astro\/[^"]+\.css)"/.exec(homeHtml)?.[1];
    check(css !== undefined, 'apex / links a built stylesheet');
    if (css !== undefined) {
      const asset = await get(`${publicOrigin}${css}`, auth);
      check(asset.status === 200, `apex static asset → 200 (got ${asset.status})`);
      for (const [name, value] of Object.entries(
        securityHeaders({ host: 'public', environment: 'production' }),
      )) {
        check(asset.headers.get(name) === value, `apex static asset header ${name}`);
      }
    }
    check((await get(`${publicOrigin}/_headers`, auth)).status === 404, 'apex /_headers → 404');

    // The site icon (2026-12-08): linked from every page, served as a static file.
    check(
      homeHtml.includes('<link rel="icon" href="/favicon.ico"') &&
        homeHtml.includes('<link rel="apple-touch-icon" href="/apple-touch-icon.png"'),
      'apex / links the site icon',
    );
    for (const file of ['/favicon.ico', '/apple-touch-icon.png']) {
      const icon = await get(`${publicOrigin}${file}`, auth);
      check(icon.status === 200, `apex ${file} → 200 (got ${icon.status})`);
      check(
        /^image\/(x-icon|vnd\.microsoft\.icon|png)$/.test(icon.headers.get('content-type') ?? ''),
        `apex ${file} is an image (got ${icon.headers.get('content-type')})`,
      );
    }

    for (const path of ['/items', '/search?q=test', '/feed?offset=0&limit=1']) {
      const res = await get(`${publicOrigin}${path}`, auth);
      check(res.status === 200, `apex ${path} → 200 (got ${res.status})`);
    }
    const missingItem = await get(`${publicOrigin}/item/smoke-no-such-item`, auth);
    const missingPage = await get(`${publicOrigin}/smoke-no-such-page`, auth);
    check(
      missingItem.status === 404 && (await missingItem.text()) === (await missingPage.text()),
      'apex unknown item and unknown page give the identical 404',
    );
    check(
      (await get(`${publicOrigin}${noKey}`, auth)).status === 404,
      'apex serves no media (ABU-03)',
    );
    check((await get(`${publicOrigin}/`, auth, 'POST')).status === 405, 'apex POST / → 405');
  }

  // www: only a redirect, with every security header (TST-04, D-126 (1)).
  const www = await get(`${wwwOrigin}/items?smoke=1`, auth);
  if (www.status < 500 || !crashed('www', www.status, await www.text())) {
    check(www.status === 301, `www → 301 (got ${www.status})`);
    check(
      www.headers.get('location') === `${publicOrigin}/items?smoke=1`,
      'www keeps the path and query and goes to the apex',
    );
    for (const [name, value] of Object.entries(
      securityHeaders({ host: 'public', environment: 'production' }),
    )) {
      check(www.headers.get(name) === value, `www header ${name}`);
    }
    check(www.headers.getSetCookie().length === 0, 'www sets no cookies');
    const wwwPost = await get(`${wwwOrigin}/contact`, auth, 'POST');
    check(
      wwwPost.status === 308 && wwwPost.headers.get('location') === `${publicOrigin}/contact`,
      `www POST → 308 to the apex (got ${wwwPost.status})`,
    );
    // Static files are served before the Worker runs, so on www the icon may
    // come straight back; otherwise it's the usual redirect to the apex's.
    const wwwIcon = await get(`${wwwOrigin}/favicon.ico`, auth);
    check(
      (wwwIcon.status === 200 &&
        /^image\/(x-icon|vnd\.microsoft\.icon)$/.test(wwwIcon.headers.get('content-type') ?? '')) ||
        (wwwIcon.status === 301 &&
          wwwIcon.headers.get('location') === `${publicOrigin}/favicon.ico`),
      `www /favicon.ico gives the icon or a 301 to the apex's (got ${wwwIcon.status})`,
    );
  }

  // The media host: files only, CORS for the site only, never credentials.
  const mediaHeaders = securityHeaders({
    host: 'public',
    environment: 'production',
    corsOrigin: publicOrigin,
  });
  const mediaMissing = await get(`${mediaOrigin}${noKey}`, auth);
  const mediaMissingBody = await mediaMissing.text();
  if (!crashed('media', mediaMissing.status, mediaMissingBody)) {
    check(mediaMissing.status === 404, `media unknown file → 404 (got ${mediaMissing.status})`);
    for (const [name, value] of Object.entries(mediaHeaders)) {
      check(mediaMissing.headers.get(name) === value, `media 404 header ${name}`);
    }
    check(
      mediaMissing.headers.get('access-control-allow-credentials') === null,
      'media never allows credentials',
    );
    const mediaPage = await get(`${mediaOrigin}/items`, auth);
    check(
      mediaPage.status === 404 && (await mediaPage.text()) === mediaMissingBody,
      'media host serves no pages (the media 404)',
    );

    // A real public file, as a page links it (TST-04 for a served file). The
    // item list links the newest public items' photos; with none public yet
    // (a fresh production) there is nothing to fetch and the check says so.
    const list = apexOk ? await (await get(`${publicOrigin}/items`, auth)).text() : '';
    const escaped = mediaOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const file = new RegExp(`${escaped}/media/[A-Za-z0-9._/-]+`).exec(list)?.[0];
    check(file !== undefined, 'the item list links a photo on the media host');
    if (file !== undefined) {
      const res = await get(file, auth);
      check(res.status === 200, `media file → 200 (got ${res.status})`);
      for (const [name, value] of Object.entries(mediaHeaders)) {
        check(res.headers.get(name) === value, `media file header ${name}`);
      }
      check(
        /^(image|video)\//.test(res.headers.get('content-type') ?? ''),
        `media file has an image or video type (got ${res.headers.get('content-type')})`,
      );
      check(res.headers.getSetCookie().length === 0, 'media file sets no cookies (INV-3)');
      check(
        res.headers.get('access-control-allow-credentials') === null,
        'media file never allows credentials',
      );
      await res.body?.cancel();
    }
  }

  // The admin: the service token never opens it; a forged JWT is refused.
  const adminWithToken = await get(`${adminOrigin}/`, auth);
  check(
    adminWithToken.status !== 200,
    `admin with the service token is refused (got ${adminWithToken.status})`,
  );
  const forged = await get(`${adminOrigin}/`, { 'Cf-Access-Jwt-Assertion': 'a.b.c' });
  check(forged.status !== 200, `admin with a forged JWT is refused (got ${forged.status})`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} production check(s) failed.`);
  process.exit(1);
}
console.log(`\nProduction ${accessOnly ? 'Access and TLS' : 'smoke'} checks passed.`);
