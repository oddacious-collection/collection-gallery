/**
 * Post-deploy smoke test for staging (OPS-02, TST-03/04 against the real
 * Cloudflare setup). Runs in CI after `deploy:staging`.
 *
 * Required env: STAGING_PUBLIC_URL, STAGING_ADMIN_URL, CF_ACCESS_CLIENT_ID,
 * CF_ACCESS_CLIENT_SECRET (an Access service token allowed on the PUBLIC
 * staging app only), CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (the
 * change-counter trigger check, a read-only query; Train 8).
 */
import { securityHeaders } from '../packages/core/src/headers.ts';
import { isCloudflareManagedRobots } from './lib/managed-robots.ts';
import { checkPublicVersionTriggers } from './lib/public-version-check.ts';

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

const publicUrl = env('STAGING_PUBLIC_URL').replace(/\/$/, '');
const adminUrl = env('STAGING_ADMIN_URL').replace(/\/$/, '');
const serviceToken = {
  'CF-Access-Client-Id': env('CF_ACCESS_CLIENT_ID'),
  'CF-Access-Client-Secret': env('CF_ACCESS_CLIENT_SECRET'),
};

const failures: string[] = [];
function check(ok: boolean, message: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) failures.push(message);
}

async function get(url: string, headers: Record<string, string> = {}, method = 'GET') {
  return fetch(url, { method, headers, redirect: 'manual' });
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

// 1. Nothing on staging is reachable anonymously (OPS-01: staging entirely behind Access).
// One exception, as on production (D-142): if Cloudflare's managed robots.txt
// ever answers the admin's /robots.txt before Access, that file alone is fine.
for (const [label, url] of [
  ['public /', `${publicUrl}/`],
  ['public /robots.txt', `${publicUrl}/robots.txt`],
  ['admin /', `${adminUrl}/`],
  ['admin /robots.txt', `${adminUrl}/robots.txt`],
] as const) {
  const res = await get(url);
  if (label === 'admin /robots.txt' && !isBlockedByAccess(res)) {
    check(
      isCloudflareManagedRobots(res.status, res.headers.get('content-type'), await res.text()),
      `anonymous ${label} is refused by Access or is only Cloudflare's managed file (got ${res.status})`,
    );
  } else {
    check(isBlockedByAccess(res), `anonymous ${label} is blocked by Access (got ${res.status})`);
  }
}

// 2. The CI service token reaches the public staging site, with correct headers.
const home = await get(`${publicUrl}/`, serviceToken);
check(home.status === 200, `public / with service token → 200 (got ${home.status})`);
const homeHtml = await home.text();
// The site name is a setting (ADM-15), so check the page's own structure instead.
check(
  homeHtml.includes('class="site-header"') && homeHtml.includes('data-surprise'),
  'public / renders the home page',
);
check(
  (await get(`${publicUrl}/sitemap.xml`, serviceToken)).status === 200,
  'public /sitemap.xml → 200',
);
// The RSS feed (D-NEW-P-2): served as RSS, and every page links it.
const rss = await get(`${publicUrl}/rss.xml`, serviceToken);
const rssText = await rss.text();
check(
  rss.status === 200 &&
    rss.headers.get('content-type') === 'application/rss+xml; charset=utf-8' &&
    rssText.includes('<rss version="2.0"') &&
    rss.headers.getSetCookie().length === 0,
  `public /rss.xml → 200 RSS, no cookies (got ${rss.status} ${rss.headers.get('content-type')})`,
);
check(
  homeHtml.includes('<link rel="alternate" type="application/rss+xml"'),
  'public / links the RSS feed',
);
for (const [name, value] of Object.entries(
  securityHeaders({ host: 'public', environment: 'staging' }),
)) {
  check(home.headers.get(name) === value, `public / header ${name}`);
}
const appCookies = home.headers.getSetCookie().filter((c) => !c.startsWith('CF_Authorization='));
check(appCookies.length === 0, 'public / sets no cookies of its own (INV-3)');

const robots = await get(`${publicUrl}/robots.txt`, serviceToken);
check((await robots.text()).includes('Disallow: /'), 'staging robots.txt disallows crawling');

// Static files are served without running the Worker, from the generated
// `_headers`: check the deployed staging policy is on them too (TST-04).
// Cloudflare rolls a new version out over some seconds: just after a deploy, a
// page from the new version can be followed by a stylesheet request answered
// by the old one (404; seen in production 2026-12-14). Only a 404 is retried,
// for up to a minute, with the stylesheet a fresh home page links each time;
// the headers are checked on the last answer either way.
let css = /href="(\/_astro\/[^"]+\.css)"/.exec(homeHtml)?.[1];
check(css !== undefined, 'public / links a built stylesheet');
if (css !== undefined) {
  let asset = await get(`${publicUrl}${css}`, serviceToken);
  for (let tries = 1; asset.status === 404 && tries <= 6; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const fresh = await (await get(`${publicUrl}/`, serviceToken)).text();
    css = /href="(\/_astro\/[^"]+\.css)"/.exec(fresh)?.[1] ?? css;
    asset = await get(`${publicUrl}${css}`, serviceToken);
  }
  check(asset.status === 200, `public static asset → 200 (got ${asset.status})`);
  for (const [name, value] of Object.entries(
    securityHeaders({ host: 'public', environment: 'staging' }),
  )) {
    check(asset.headers.get(name) === value, `public static asset header ${name}`);
  }
  check(
    (asset.headers.get('cache-control') ?? '').includes('immutable'),
    'public static asset is cached immutably',
  );
}

// The site icon (2026-12-08): a static file with the same policy, cached a day.
const icon = await get(`${publicUrl}/favicon.ico`, serviceToken);
check(icon.status === 200, `public /favicon.ico → 200 (got ${icon.status})`);
check(
  /^image\/(x-icon|vnd\.microsoft\.icon)$/.test(icon.headers.get('content-type') ?? ''),
  `public /favicon.ico is an icon (got ${icon.headers.get('content-type')})`,
);
check(
  icon.headers.get('content-security-policy') ===
    securityHeaders({ host: 'public', environment: 'staging' })['Content-Security-Policy'],
  'public /favicon.ico carries the static CSP',
);
check(
  icon.headers.get('cache-control') === 'public, max-age=86400',
  `public /favicon.ico is cached for a day (got ${icon.headers.get('cache-control')})`,
);
check(
  homeHtml.includes('<link rel="icon" href="/favicon.ico"') &&
    homeHtml.includes('<link rel="apple-touch-icon" href="/apple-touch-icon.png"'),
  'public / links the site icon',
);

// The headers file configures the platform; it must not be served as a file.
const headersFile = await get(`${publicUrl}/_headers`, serviceToken);
check(headersFile.status === 404, `public /_headers is not served (got ${headersFile.status})`);

// M1 public pages answer, and unknown things share one 404 (PUB-15).
for (const path of ['/search', '/search?q=test', '/feed?offset=0&limit=1']) {
  const res = await get(`${publicUrl}${path}`, serviceToken);
  check(res.status === 200, `public ${path} → 200 (got ${res.status})`);
}
// The retired list address answers a permanent redirect to / with its query (D-NEW-P-1).
const oldList = await get(`${publicUrl}/items?smoke=1`, serviceToken);
check(
  oldList.status === 301 && oldList.headers.get('location') === '/?smoke=1',
  `public /items?smoke=1 → 301 to /?smoke=1 (got ${oldList.status} ${oldList.headers.get('location')})`,
);
const missingItem = await get(`${publicUrl}/item/smoke-no-such-item`, serviceToken);
const missingPage = await get(`${publicUrl}/smoke-no-such-page`, serviceToken);
check(
  missingItem.status === 404 && (await missingItem.text()) === (await missingPage.text()),
  'public unknown item and unknown page give the identical 404',
);
const missingMedia = await get(`${publicUrl}/media/${'0'.repeat(26)}`, serviceToken);
check(missingMedia.status === 404, `public unknown media → 404 (got ${missingMedia.status})`);

// The pipeline itself answers 405 (a 403 would mean something else refused it).
const post = await get(`${publicUrl}/`, serviceToken, 'POST');
check(post.status === 405, `public POST → 405 (got ${post.status})`);

// 3. The service token must NOT open admin (policy is the owner's email only).
const adminWithToken = await get(`${adminUrl}/`, serviceToken);
check(
  adminWithToken.status !== 200,
  `admin / with service token is refused (got ${adminWithToken.status})`,
);

// 4. A forged JWT header is refused (SEC-03). Access itself blocks first; if it
//    ever stopped doing so, the Worker's own validation must still refuse.
const forged = await get(`${adminUrl}/`, { 'Cf-Access-Jwt-Assertion': 'a.b.c' });
check(forged.status !== 200, `admin / with forged JWT is refused (got ${forged.status})`);

// Train 8: the public change counter and its triggers exist (migration
// 0026); without them cached copies would outlive a hide (INV-1).
checkPublicVersionTriggers('staging', check);

if (failures.length > 0) {
  console.error(`\n${failures.length} smoke check(s) failed.`);
  process.exit(1);
}
console.log('\nStaging smoke test passed.');
