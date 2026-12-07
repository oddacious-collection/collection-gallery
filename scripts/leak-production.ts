/**
 * Sentinel-free privacy-leak crawl of production, after each production
 * deploy (D-116, D-128). Production never holds test rows (D-56), so:
 *
 *   1. check the public site answers through the token (or anonymously
 *      after launch), and self-check that the crawler notices a leak there;
 *   2. read production's own private facts from D1, read-only (single
 *      SELECTs: tests/leak/production-facts.ts);
 *   3. crawl the public site and its media host, failing on any private
 *      value found, any cookie of the site's own, and any hidden page or
 *      private file that isn't the identical 404.
 *
 * Reports print labels ("hidden item title #3") and counts, never values.
 * To see which value a label stands for, run it on your own computer with
 * `--explain` (refused in CI, whose logs are public).
 *
 * Needs: CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET (the `ci-production`
 * service token on cg-prelaunch; not needed once PRODUCTION_LAUNCHED=true),
 * CLOUDFLARE_ACCOUNT_ID, and in CI CLOUDFLARE_API_TOKEN (locally your own
 * `wrangler login` works). Origins come from the committed configs.
 */
import { crawl, pacingReport, type CrawlOptions } from '../tests/leak/crawl.ts';
import { ADMIN_ONLY_404 } from '../tests/leak/config.ts';
import { readProductionFacts, type ProductionFacts } from '../tests/leak/production-facts.ts';
import { robotsTxt } from '../packages/core/src/public/seo.ts';
import { d1Query } from './lib/d1.ts';
import { readJsonc } from './lib/jsonc.ts';

function env(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`leak-production: missing ${name}.`);
    process.exit(2);
  }
  return v;
}

const explain = process.argv.includes('--explain');
if (explain && process.env['CI']) {
  console.error('leak-production: --explain prints private values; never in CI (public logs).');
  process.exit(2);
}

const vars =
  (
    readJsonc(new URL('../apps/public/wrangler.jsonc', import.meta.url)) as {
      env: Record<string, { vars?: Record<string, string> }>;
    }
  ).env['production']?.vars ?? {};
const base = vars['PUBLIC_ORIGIN'] ?? '';
const mediaBase = vars['MEDIA_ORIGIN'] ?? '';
if (!base.startsWith('https://') || !mediaBase.startsWith('https://')) {
  console.error('leak-production: production origins missing from apps/public/wrangler.jsonc');
  process.exit(2);
}

// Before launch the public hosts are behind cg-prelaunch (D-113 (5)): the
// service token gets through, and Access sets its own CF_Authorization
// cookie, which is not the site's. After launch: an ordinary visitor.
const launched = process.env['PRODUCTION_LAUNCHED'] === 'true';
// Says what it is (D-128): it shows on the Security page next to the
// findings this crawl causes, and analytics skip it (it names itself a crawler).
const userAgent = { 'User-Agent': 'cg-leak-crawl/1 (production privacy check, D-116)' };
const headers: Record<string, string> = launched
  ? userAgent
  : {
      ...userAgent,
      'CF-Access-Client-Id': env('CF_ACCESS_CLIENT_ID'),
      'CF-Access-Client-Secret': env('CF_ACCESS_CLIENT_SECRET'),
    };
const ignoreCookies = launched ? [] : ['CF_Authorization'];
if (process.env['CI']) env('CLOUDFLARE_API_TOKEN');
env('CLOUDFLARE_ACCOUNT_ID');

const common: Pick<CrawlOptions, 'base' | 'mediaBase' | 'headers' | 'ignoreCookies'> = {
  base,
  mediaBase,
  headers,
  ignoreCookies,
};

// ------------------------------------------------------------ 1. Reachable
// A blocked token would make every page a redirect to the Access login,
// which contains nothing private: the crawl would pass while checking
// nothing. So the home page must be the site's own, first.
const home = await fetch(`${base}/`, { headers, redirect: 'manual' });
const homeHtml = await home.text();
if (home.status !== 200 || !homeHtml.includes('class="site-header"')) {
  console.error(
    `leak-production: the home page answered ${home.status}${home.status === 200 ? ' without the site header' : ''}; ` +
      (launched ? 'is the site up?' : 'is the service token still allowed on cg-prelaunch?'),
  );
  process.exit(1);
}

// ------------------------------------------------------------ Self-check
// Production has no planted test item: the home page's own title stands in
// for a leak, and the home page for a page that should be hidden. Both must
// be reported, or the crawler is broken.
async function selfCheck(): Promise<boolean> {
  const title = /<title>([^<]{4,200})<\/title>/.exec(homeHtml)?.[1];
  if (!title) {
    console.log('Self-check: FAILED: the home page has no title to plant.');
    return false;
  }
  const result = await crawl({
    ...common,
    forbidden: [{ label: 'self-check marker', value: title }],
    must404: [{ label: 'self-check page', path: '/' }],
    must200: [],
    searches: [],
    shuffles: false,
    maxRequests: 30,
  });
  const ok =
    result.failures.some((f) => f.includes('contains self-check marker')) &&
    result.failures.some((f) => f.startsWith('self-check page: answered 200'));
  console.log(
    `Self-check: ${ok ? 'the crawler detects planted leaks.' : 'FAILED: a planted leak went unnoticed.'}`,
  );
  return ok;
}

// The detections will report this crawl as one busy visitor (scanning,
// hidden items, heavy use) in the next daily email. Print the address it
// comes from, so those findings can be matched to this job (D-128). It is
// the CI machine's address (GitHub's), not anyone's personal one.
try {
  const trace = await (
    await fetch('https://cloudflare.com/cdn-cgi/trace', { signal: AbortSignal.timeout(10_000) })
  ).text();
  const ip = /^ip=(.+)$/m.exec(trace)?.[1] ?? 'unknown';
  console.log(
    `This crawl comes from ${ip} (expect security-log findings from it within the hour).`,
  );
} catch {
  console.log("This crawl's own address could not be looked up.");
}

const minutes = (ms: number) => `${(ms / 60_000).toFixed(1)} min`;

let failures = 0;
if (!(await selfCheck())) failures++;

// ------------------------------------------------------------ 2. Private facts
const target = { kind: 'remote', env: 'production' } as const;
const facts: ProductionFacts = await readProductionFacts(async (sql) => d1Query(target, sql));
const t = facts.totals;
console.log(
  `Production holds ${t.items} items (${t.hidden} not public), ${t.media} photos and videos, ${t.categories} categories.`,
);
const checked = facts.counts.filter((c) => c.values > 0);
console.log(
  `Private facts: ${facts.forbidden.length} values to look for, ${facts.must404.length} hidden addresses` +
    (checked.length
      ? ':'
      : ' (nothing private yet: only the fixed admin-only addresses are checked).'),
);
for (const c of checked) {
  console.log(
    `  ${c.kind}: ${c.values} read, ${c.checked} checked` +
      (c.publicText ? `, ${c.publicText} skipped as also public text` : ''),
  );
}

// ------------------------------------------------------------ 3. Crawl
const crawlStarted = Date.now();
const result = await crawl({
  ...common,
  forbidden: facts.forbidden,
  must404: [...ADMIN_ONLY_404, ...facts.must404],
  must200: ['/', '/items', '/collections', '/search', '/about', '/privacy', '/using-photos'],
  searches: ['private', 'draft', 'wishlist', 'hidden', 'notes', 'inbox'],
  secretSearches: facts.searches,
  shuffleScopes: [''],
  // Coincidences, not leaks (2026-12-06, the first crawl on the real data):
  // words in the bundled code and in robots.txt's own comment.
  buildOutput: ['/_astro/'],
  fixedText: { '/robots.txt': robotsTxt(true, new URL('/sitemap.xml', base).href) },
  log: (l) => console.log(`  ${l}`),
});
// The crawl must have seen the site, not a few error pages.
if (result.pages < 5) {
  console.log(`  FAIL the crawl reached only ${result.pages} pages`);
  failures++;
}
failures += result.failures.length;
console.log(
  `Production crawl: ${result.requests} requests (${result.pages} pages, ${result.files} files), ` +
    `${facts.forbidden.length} private values, ${ADMIN_ONLY_404.length + facts.must404.length} must-404 addresses, ` +
    `${facts.searches.length} hidden-title searches: ` +
    (result.failures.length === 0 ? 'no leaks.' : `${result.failures.length} FAILURES.`),
);
// D-138: before the speed-up, 18-22 minutes on the real collection.
console.log(`  ${pacingReport()}; the crawl took ${minutes(Date.now() - crawlStarted)}.`);

if (explain && result.failures.length > 0) {
  // Local only: which private value each failing label stands for.
  const byLabel = new Map<string, string[]>();
  for (const f of facts.forbidden) byLabel.set(f.label, [...(byLabel.get(f.label) ?? []), f.value]);
  for (const s of facts.searches) byLabel.set(s.label, [s.q]);
  for (const m of facts.must404) byLabel.set(m.label, [m.path]);
  // Longest first, so "#12" isn't taken for "#1".
  const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length);
  console.log('\nExplained (local only):');
  for (const f of result.failures) {
    const label = labels.find((l) => f.includes(l));
    console.log(
      `  ${f}\n    = ${label ? JSON.stringify(byLabel.get(label)) : '(no private value)'}`,
    );
  }
}

if (failures > 0) {
  console.error(
    `\nProduction privacy-leak crawl FAILED: ${failures} problem(s). See docs/runbooks/production-leak-crawl.md.`,
  );
  process.exit(1);
}
console.log('\nProduction privacy-leak crawl passed.');
