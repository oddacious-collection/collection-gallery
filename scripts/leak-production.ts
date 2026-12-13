/**
 * Sentinel-free privacy-leak crawl of production, after each production
 * deploy (D-116, D-128). Production never holds test rows (D-56), so:
 *
 *   1. check the public site answers anonymously, and self-check that the
 *      crawler notices a leak there;
 *   2. read production's own private facts from D1, read-only (single
 *      SELECTs: tests/leak/production-facts.ts);
 *   3. crawl the public site and its media host, failing on any private
 *      value found, any cookie of the site's own, and any hidden page or
 *      private file that isn't the identical 404.
 *
 * Hidden addresses and private files are sampled (D-192, tests/leak/sample.ts):
 * every kind of hidden thing present, then a random fill, a different sample
 * each run. `--full` checks every one; `--seed N` repeats a run's sample (the
 * log prints its seed). Private text is never sampled.
 *
 * Reports print labels ("hidden item title #3") and counts, never values.
 * To see which value a label stands for, run it on your own computer with
 * `--explain` (refused in CI, whose logs are public).
 *
 * Needs: CLOUDFLARE_ACCOUNT_ID, and in CI CLOUDFLARE_API_TOKEN (locally your own
 * `wrangler login` works). Origins come from the committed configs.
 */
import {
  crawl,
  healthLine,
  kindsLine,
  pacingReport,
  PRODUCTION_RATES,
  type CrawlOptions,
} from '../tests/leak/crawl.ts';
import { ADMIN_ONLY_404 } from '../tests/leak/config.ts';
import { readProductionFacts, type ProductionFacts } from '../tests/leak/production-facts.ts';
import {
  SAMPLE_PLAN,
  sampleArgs,
  sampleLine,
  sampleMust404,
  seededRandom,
} from '../tests/leak/sample.ts';
import { robotsTxt } from '../packages/core/src/public/seo.ts';
import { d1QueryAsync } from './lib/d1.ts';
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

let sampling: ReturnType<typeof sampleArgs>;
try {
  sampling = sampleArgs(process.argv);
} catch (err) {
  console.error(`leak-production: ${err instanceof Error ? err.message : 'bad arguments'}`);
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

// An ordinary visitor: the site is launched (D-141 retired the pre-launch
// mode, which went through cg-prelaunch with a service token).
// Says what it is (D-128): it shows on the Security page next to the
// findings this crawl causes, and analytics skip it (it names itself a crawler).
const userAgent = { 'User-Agent': 'cg-leak-crawl/1 (production privacy check, D-116)' };
const headers: Record<string, string> = userAgent;
const ignoreCookies: string[] = [];
if (process.env['CI']) env('CLOUDFLARE_API_TOKEN');
env('CLOUDFLARE_ACCOUNT_ID');

// Train 8: under Cloudflare's rate-limiting rule and the Worker's limit on
// uncached renders (12 requests a second in all, 1.8 pages a second).
const common: Pick<CrawlOptions, 'base' | 'mediaBase' | 'headers' | 'ignoreCookies' | 'rates'> = {
  base,
  mediaBase,
  headers,
  ignoreCookies,
  rates: PRODUCTION_RATES,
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
      'is the site up?',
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
const factsStarted = Date.now();
const facts: ProductionFacts = await readProductionFacts(async (sql) => d1QueryAsync(target, sql));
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
console.log(`  (read in ${minutes(Date.now() - factsStarted)})`);

// D-192: every kind of hidden thing, then a random fill; text is not sampled.
const { chosen: must404, report } = sampling.full
  ? { chosen: facts.must404, report: [] }
  : sampleMust404(facts.must404, SAMPLE_PLAN, seededRandom(sampling.seed));
console.log(
  sampling.full
    ? `Hidden addresses: checking all ${facts.must404.length} (--full).`
    : `Hidden addresses: checking ${must404.length} of ${facts.must404.length} ` +
        `(sample seed ${sampling.seed}; --seed ${sampling.seed} repeats it, --full checks all): ` +
        sampleLine(report) +
        '. Every private value is still looked for on every page.',
);

// ------------------------------------------------------------ 3. Crawl
const crawlStarted = Date.now();
const result = await crawl({
  ...common,
  forbidden: facts.forbidden,
  must404: [...ADMIN_ONLY_404, ...must404],
  must200: ['/', '/collections', '/search', '/about', '/privacy', '/using-photos', '/rss.xml'],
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
console.log(`  Pages by kind: ${kindsLine(result.kinds)}`);
const possibleLeaks = result.failures.length - result.unchecked;
console.log(
  `Production crawl: ${result.requests} requests (${result.pages} pages, ${result.files} files), ` +
    `${facts.forbidden.length} private values, ${ADMIN_ONLY_404.length + must404.length} must-404 addresses, ` +
    `${facts.searches.length} hidden-title searches: ` +
    (result.failures.length === 0
      ? 'no leaks.'
      : `${result.failures.length} FAILURES (${possibleLeaks} possible leak(s), ` +
        `${result.unchecked} could not be checked because the site kept erroring).`),
);
console.log(`  Site health: ${healthLine(result)}.`);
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
  if (result.unchecked > 0 && result.unchecked === result.failures.length) {
    // D-192: nothing private was found, but some checks couldn't be done.
    console.error(
      '\nEvery failure is a check the site kept erroring on, not a private value found. ' +
        'Run it again later; if the same ones fail, see "When it fails" in the runbook.',
    );
  }
  console.error(
    `\nProduction privacy-leak crawl FAILED: ${failures} problem(s). See docs/runbooks/production-leak-crawl.md.`,
  );
  process.exit(1);
}
console.log('\nProduction privacy-leak crawl passed.');
