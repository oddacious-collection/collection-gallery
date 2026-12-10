/**
 * Lighthouse lab audit of the public site (NFR-01, NFR-03; M7 step 8).
 *
 *   node tools/lighthouse/run.ts                      production, as an
 *        anonymous visitor (D-141: the pre-launch service token is retired)
 *   node tools/lighthouse/run.ts --origin http://localhost:4321   a local build
 *
 * Mobile, Lighthouse's default lab setup (a mid-range phone on a slow 4G
 * connection, simulated). Pages: home, a category feed, an item with photos,
 * search, and an item with video when VIDEO_ITEM (a path such as /item/x) is
 * given. Three runs per page, the median kept. Fails if a page misses NFR-01's
 * lab stand-ins: LCP ≤ 2.5 s, CLS < 0.1, Total Blocking Time < 200 ms (INP
 * can't be measured in a lab). Accessibility, best-practice and SEO scores are
 * reported with the ids of failing audits; they don't fail the run (axe in CI
 * is the accessibility gate).
 *
 * Output names page types, never addresses (CI logs are public; a page's
 * address can name an item). Lighthouse's own report is never written.
 */
import * as chromeLauncher from 'chrome-launcher';
import lighthouse from 'lighthouse';
import { readJsonc } from '../../scripts/lib/jsonc.ts';

const RUNS = 3;
const LIMITS = { lcp: 2500, cls: 0.1, tbt: 200 };

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const root = new URL('../../', import.meta.url);
const prodVars =
  (
    readJsonc(new URL('apps/public/wrangler.jsonc', root)) as {
      env: Record<string, { vars?: Record<string, string> }>;
    }
  ).env['production']?.vars ?? {};
const origin = arg('--origin') ?? prodVars['PUBLIC_ORIGIN'] ?? '';
if (!/^https?:\/\//.test(origin)) {
  console.error('lighthouse: no origin');
  process.exit(2);
}
const local = new URL(origin).hostname === 'localhost';

/** A page's HTML; errors name the page type (`label`), never the address. */
async function html(path: string, label: string): Promise<string> {
  const res = await fetch(`${origin}${path}`, { redirect: 'manual' });
  if (res.status !== 200) throw new Error(`${label} answered ${res.status}`);
  return res.text();
}
const firstLink = (page: string, prefix: string) =>
  new RegExp(`href="(${prefix}[a-z0-9-]+)"`).exec(page)?.[1];

// ---- the pages: found from the site itself, so no address is written down
// The category is the first collection on Collections (a top-level category,
// in the owner's order), so every run measures the same page; the home
// feed's first category link changes whenever something new is posted.
// The item is the newest one (the home page is the feed; `/items` is retired).
const home = await html('/', 'home');
const category =
  firstLink(await html('/collections', 'collections'), '/category/') ??
  firstLink(home, '/category/');
const item = firstLink(home, '/item/');
// A search that finds something: a word from that item's title.
const title = item
  ? (/<h1[^>]*>([^<]+)</.exec(await html(item, 'item with photos'))?.[1] ?? '')
  : '';
const word = title.split(/[^A-Za-z]+/).find((w) => w.length >= 4) ?? 'collection';

const pages: Array<[string, string | undefined]> = [
  ['home', '/'],
  ['category feed', category],
  ['item with photos', item],
  ['search', `/search?q=${encodeURIComponent(word.toLowerCase())}`],
];
const video = process.env['VIDEO_ITEM']?.trim();
if (video) pages.push(['item with video', video.startsWith('/') ? video : `/${video}`]);

/** An address as it may be shown: the site's own fixed files by path, anything else by kind. */
function safeUrl(raw: unknown): string {
  try {
    const u = new URL(String(raw));
    // Another site's address is shown by its host: that's what needs naming
    // (an injected script, say), and it says nothing about our content.
    const ours = new Set([new URL(origin).host, 'media.' + new URL(origin).host]);
    if (!ours.has(u.host) && !u.host.startsWith('localhost')) return `[${u.host}]`;
    if (/^\/(favicon\.ico|robots\.txt|sitemap\.xml|_astro\/[\w.-]+)$/.test(u.pathname)) {
      return u.pathname;
    }
    return u.pathname.startsWith('/media/') ? '[a media file]' : '[a page address]';
  } catch {
    return '[not an address]';
  }
}

/**
 * Where a page's time went, from the last run (numbers and kinds only):
 * the main element's load split into its four parts, the page's own server
 * time, render-blocking files, console errors and browser issues.
 */
function diagnose(lhr: Lhr): string[] {
  const a = lhr.audits;
  const out: string[] = [];
  type Item = Record<string, unknown>;
  const lists =
    (a['lcp-breakdown-insight']?.details as { items?: Item[] } | undefined)?.items ?? [];
  const parts = (lists.find((x) => x['type'] === 'table')?.['items'] as Item[] | undefined) ?? [];
  if (parts.length > 0) {
    const el =
      lists.find((x) => x['type'] === 'node')?.['nodeLabel'] !== undefined ? 'main element' : 'LCP';
    out.push(
      `${el}: ` +
        parts
          .map((x) => `${String(x['label'])} ${Math.round(Number(x['duration']))} ms`)
          .join(', '),
    );
  }
  const srt = a['server-response-time']?.numericValue;
  if (srt !== undefined) out.push(`page server response ${Math.round(srt)} ms`);
  const blocking =
    (a['render-blocking-insight']?.details as { items?: Item[] } | undefined)?.items ?? [];
  if (blocking.length > 0) {
    out.push(
      'render-blocking: ' +
        blocking
          .map((x) => `${safeUrl(x['url'])} ${Math.round(Number(x['wastedMs'] ?? 0))} ms`)
          .join(', '),
    );
  }
  const errors = (a['errors-in-console']?.details as { items?: Item[] } | undefined)?.items ?? [];
  for (const e of errors.slice(0, 5)) {
    const where = safeUrl((e['sourceLocation'] as Item | undefined)?.['url']);
    const text = String(e['description'] ?? '')
      .replace(/https?:\/\/([^/\s'"]+)\S*/g, (m, host: string) =>
        m.includes(new URL(origin).host) ? '[address]' : `[${host}]`,
      )
      .replace(/https?:\/\/\S+/g, '[address]')
      .slice(0, 120);
    out.push(`console (${String(e['source'])}, ${where}): ${text}`);
  }
  const issues = (a['inspector-issues']?.details as { items?: Item[] } | undefined)?.items ?? [];
  if (issues.length > 0)
    out.push(`browser issues: ${issues.map((x) => String(x['issueType'])).join(', ')}`);
  return out;
}

// ---- run
/**
 * Why a run threw, safe for a public log: the error's name, its message with
 * any address taken out, and where in Lighthouse (or Chrome's launcher) it
 * was thrown, by package file and line. Run 48616420342 kept only "TypeError"
 * for the category feed, three times, which said nothing about the cause.
 */
function thrownReason(err: unknown): string {
  if (!(err instanceof Error)) return 'error';
  const message = err.message
    .replace(/https?:\/\/\S+/g, '[address]')
    .replace(/\/(?:item|category|media)\/\S*/g, '[address]')
    .replace(/[\s|]+/g, ' ')
    .trim()
    .slice(0, 160);
  const frame = (err.stack ?? '')
    .split('\n')
    .map((l) => /node_modules[\\/]((?:lighthouse|chrome-launcher)[\\/][^\s:)]+:\d+)/.exec(l)?.[1])
    .find((f) => f !== undefined)
    ?.replace(/\\/g, '/');
  return [err.name, message && `"${message}"`, frame && `at ${frame}`].filter(Boolean).join(' ');
}

/**
 * One Lighthouse run in a fresh browser (a browser reused between pages once
 * lost track of a page load: NO_NAVSTART, 2026-12-07). A run that ends in one
 * of Lighthouse's own errors is tried again, up to three times; the error
 * code (or `thrownReason`) is all that's reported (it never quotes the address).
 */
type Lhr = NonNullable<Awaited<ReturnType<typeof lighthouse>>>['lhr'];
async function audit(url: string): Promise<Lhr | string> {
  let last = 'unknown';
  for (let attempt = 0; attempt < 3; attempt++) {
    const chrome = await chromeLauncher.launch({
      port: Number(process.env['CHROME_PORT'] ?? 9333),
      chromeFlags: ['--headless=new', '--no-sandbox'],
    });
    try {
      const result = await lighthouse(
        url,
        { port: chrome.port, logLevel: 'silent', output: 'json' },
        {
          extends: 'lighthouse:default',
          settings: {
            onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
          },
        },
      );
      const lhr = result?.lhr;
      if (lhr && !lhr.runtimeError) return lhr;
      last = lhr?.runtimeError?.code ?? 'no result';
    } catch (err) {
      last = thrownReason(err);
    } finally {
      chrome.kill();
    }
  }
  return last;
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;
const failures: string[] = [];
const rows: string[] = [];
const notes: string[] = [];
{
  for (const [label, path] of pages) {
    if (!path) {
      failures.push(`${label}: no such page found on the site`);
      continue;
    }
    const runs: Array<Record<string, number>> = [];
    let scores: Record<string, number> = {};
    let failing: string[] = [];
    let why: string[] = [];
    let error = '';
    for (let i = 0; i < RUNS; i++) {
      const lhr = await audit(`${origin}${path}`);
      if (typeof lhr === 'string') {
        error = lhr;
        break;
      }
      const a = lhr.audits;
      const n = (id: string) => a[id]?.numericValue ?? NaN;
      const requests = (
        a['network-requests']?.details as { items?: Array<Record<string, unknown>> }
      )?.items;
      const js = (requests ?? [])
        .filter((r) => r['resourceType'] === 'Script')
        .reduce((sum, r) => sum + Number(r['transferSize'] ?? 0), 0);
      runs.push({
        perf: (lhr.categories['performance']?.score ?? 0) * 100,
        lcp: n('largest-contentful-paint'),
        cls: n('cumulative-layout-shift'),
        tbt: n('total-blocking-time'),
        fcp: n('first-contentful-paint'),
        js,
      });
      // Scores other than performance hardly vary between runs: keep the last.
      scores = Object.fromEntries(
        ['accessibility', 'best-practices', 'seo'].map((c) => [
          c,
          Math.round((lhr.categories[c]?.score ?? 0) * 100),
        ]),
      );
      failing = Object.values(lhr.audits)
        .filter(
          (x) =>
            x.score !== null &&
            x.score < 1 &&
            x.scoreDisplayMode === 'binary' &&
            !['performance'].includes(x.id),
        )
        .map((x) => x.id);
      why = diagnose(lhr);
    }
    if (runs.length === 0) {
      failures.push(`${label}: Lighthouse could not measure it (${error})`);
      rows.push(`| ${label} | n/a | | | | | | | | | error: ${error} |`);
      continue;
    }
    const m = (k: string) => median(runs.map((r) => r[k] ?? NaN));
    const [lcp, cls, tbt] = [m('lcp'), m('cls'), m('tbt')];
    const ok = lcp <= LIMITS.lcp && cls < LIMITS.cls && tbt < LIMITS.tbt;
    if (!ok) failures.push(`${label}: over NFR-01's lab limits`);
    rows.push(
      `| ${label} | ${Math.round(m('perf'))} | ${(lcp / 1000).toFixed(2)} s | ${cls.toFixed(3)} | ` +
        `${Math.round(tbt)} ms | ${(m('fcp') / 1000).toFixed(2)} s | ${(m('js') / 1024).toFixed(1)} KB | ` +
        `${scores['accessibility']} | ${scores['best-practices']} | ${scores['seo']} | ${ok ? 'pass' : 'FAIL'} |`,
    );
    if (failing.length > 0) notes.push(`- ${label}: audits not passed: ${failing.join(', ')}`);
    for (const w of why) notes.push(`  - ${w}`);
  }
}

console.log(
  `Lighthouse ${local ? 'on a local build' : 'on production'} (mobile, simulated slow 4G; median of ${RUNS} runs)\n`,
);
console.log(
  '| Page | Performance | LCP | CLS | TBT | FCP | Script (transfer) | Accessibility | Best practices | SEO | NFR-01 |',
);
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) console.log(r);
console.log(`\nLimits: LCP ≤ 2.5 s, CLS < 0.1, TBT < 200 ms (stand-in for INP).`);
if (notes.length > 0) console.log(`\n${notes.join('\n')}`);
if (!video) console.log('\nNo item with video measured (set VIDEO_ITEM once one is public).');
if (failures.length > 0) {
  console.error(`\n${failures.join('\n')}`);
  process.exit(1);
}
