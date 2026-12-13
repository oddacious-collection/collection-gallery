/**
 * Privacy-leak crawler (TST-02). Starting from the home page it fetches
 * every public page it can reach (links, images, srcset, Open Graph URLs),
 * every list page and feed fragment, and a set of searches, and asserts:
 *
 * - no response contains any forbidden string (admin-only markers, hidden
 *   items' text, private storage keys, internal IDs), in HTML, text, or the
 *   bytes of photo files;
 * - every "must be 404" URL answers 404 with exactly the body of an unknown
 *   page (PUB-15: no existence leak), and every "must be 200" URL works;
 * - no response sets a cookie (INV-3).
 *
 * Reports never print forbidden strings or keys taken from real data: only
 * labels (e.g. "private media key #3"), so CI logs leak nothing either.
 *
 * Efficiency (2026-12-01): requests run a few at a time (CONCURRENCY), each
 * with a time limit and one retry, and the total is capped (maxRequests), so
 * a slow or stuck server makes the run fail clearly instead of hanging. The
 * time limit and the retry cover the whole response, body included (the
 * retry fetches and checks the page again in full, logs that it did, and a
 * page that times out twice still fails).
 *
 * Robustness (D-192, after 2026-12-11's 358 false alarms): a server error
 * (5xx), a timeout or a dropped connection means "couldn't check", not
 * "leak". The request is tried again after a growing pause (with a little
 * randomness, and longer if the site says Retry-After), and the whole crawl
 * slows down: requests in flight are halved, then creep back up while the
 * site answers well. Only if the site keeps erroring is it reported, as
 * "could not be checked", counted apart from possible leaks. A must-404
 * address that answers 200 or a redirect is never tried again: that answer
 * is the leak signal. A 404 whose page differs from the reference is
 * compared with an unknown address on the same route fetched at that moment
 * (PUB-15 is "hidden looks like unknown", not "like the page saved at the
 * start"), and fails only if it keeps differing.
 *
 * Pacing (Train 8): production and staging sit behind a Cloudflare
 * rate-limiting rule (more than 200 requests in 10 s from one address is
 * blocked for 10 s), and production's Worker answers "try again later"
 * (429) to a visitor with more than 120 uncached renders a minute. So
 * `rates` spaces requests: on production 12 a second in all and 1.8 a
 * second for anything but /media/ files (`PRODUCTION_RATES`). A 429 on
 * anything but a search or a shuffle means "later": every request waits
 * about a minute, then it is tried again (twice); still refused, it is
 * "could not be checked", never a pass. A 429 on a search or a shuffle is
 * still a refusal (D-105: tries made while blocked count).
 */

import {
  type LimitAction,
  RECENT_SEARCH_MS,
  VISITOR_LIMITS,
  nextAllowedAt,
} from '../../packages/core/src/visitor-limit.ts';
import { markerMatcher } from './match.ts';

/**
 * The crawler's own searches and shuffles, per action, for the whole
 * process: the self-check and both phases are one visitor to the Worker, so
 * they must pace against one shared history (D-105).
 */
const pacers = new Map<LimitAction, { times: number[]; turn: Promise<void>; waited: number }>();

/**
 * When the Worker last ran each search (R-14), for the whole process like
 * `pacers`: the self-check and both phases are one visitor to the Worker.
 * Per crawl was wrong (staging, 2026-12-09): phase B's search page found the
 * search still remembered from phase A, so the Worker didn't run it again,
 * yet a fresh map noted a new run, trusted it for 4 more minutes, and sent
 * its feed pages unpaced after the Worker's memory had lapsed (11 refusals).
 * Shared, a run is noted at its earliest possible time: if the Worker did
 * restart between phases and forget, the always-paced search page runs the
 * search again, so the Worker's memory is newer than the crawler assumes and
 * the crawler only paces more, never less.
 */
const searchRuns = new Map<string, SearchRun>();

/**
 * Request rates for the whole process (Train 8): the self-check and every
 * phase are one visitor to Cloudflare's rate-limiting rule and to the
 * Worker's limit on uncached renders, so they share one schedule. Each
 * holds the earliest time the next request of its kind may start.
 */
const rateGates = { total: 0, pages: 0 };

/**
 * How fast a crawl may send requests (Train 8). Left out: as fast as the
 * pool allows (the local suite).
 */
export interface RateLimits {
  /**
   * Every request, both hosts (Cloudflare's rule: more than 200 in 10 s
   * from one address is blocked for 10 s).
   */
  totalPerSecond?: number;
  /**
   * Everything but /media/ files: pages, feed fragments, embeds, the
   * sitemap and not-found answers, which the Worker counts as uncached
   * renders (more than 120 a minute per visitor answers "try again later").
   */
  pagesPerSecond?: number;
}

/**
 * Production (Train 8): at most 12 requests a second in all, well inside
 * 200 per 10 s, and 1.8 pages a second (108 a minute, inside 120): on its
 * first pass almost every page the crawl asks for is a cache miss.
 */
export const PRODUCTION_RATES: RateLimits = { totalPerSecond: 12, pagesPerSecond: 1.8 };
/** Staging (Train 8): its render limit is set high, so only Cloudflare's rule applies. */
export const STAGING_RATES: RateLimits = { totalPerSecond: 12 };

/**
 * Takes this request's turn under `rates` at `now` if it is free, and
 * returns 0; otherwise returns how long to wait before asking again.
 * Nothing is booked ahead: a page waiting for the page rate doesn't hold up
 * files, which only need the total rate. Exported for its test.
 */
export function takeRateTurn(
  gates: { total: number; pages: number },
  rates: RateLimits,
  page: boolean,
  now: number,
): number {
  let at = now;
  if (rates.totalPerSecond) at = Math.max(at, gates.total);
  if (page && rates.pagesPerSecond) at = Math.max(at, gates.pages);
  if (at > now) return at - now;
  if (rates.totalPerSecond) gates.total = now + 1000 / rates.totalPerSecond;
  if (page && rates.pagesPerSecond) gates.pages = now + 1000 / rates.pagesPerSecond;
  return 0;
}

/** Waits for this request's turn under `rates` (none: no wait). */
async function rateTurn(rates: RateLimits | undefined, page: boolean): Promise<void> {
  if (!rates) return;
  for (;;) {
    const wait = takeRateTurn(rateGates, rates, page, Date.now());
    if (wait === 0) return;
    await new Promise((r) => setTimeout(r, wait));
  }
}

/** Address parameters that page through a list or show it differently: never part of a search. */
const PAGING_PARAMS = new Set(['page', 'view', 'offset', 'limit', 'i', 'shuffle', 'n']);

/**
 * The search an address shows results of (R-14), as the crawler tells
 * searches apart, or null for none. Search words on the search page, item
 * pages, feed fragments and the slideshow; paging and views left out.
 *
 * Deliberately finer than the Worker's own key (search-memory.ts
 * `searchSignature`, which also lower-cases the words and drops values it
 * ignores): two addresses with the same key here are always one search to
 * the Worker, so the crawler can only ever pace too much, never too little.
 * The search page ignores an `in=` that isn't a top-level category while
 * the other pages don't, so a search page with `in=` is a search of its own.
 */
export function searchKeyOf(path: string, base: string | URL): string | null {
  const u = new URL(path, base);
  if (!(u.searchParams.get('q') ?? '').trim()) return null;
  const searchPage = u.pathname === '/search';
  const list =
    u.pathname === '/feed' || u.pathname === '/slideshow' || /^\/item\/[^/]+$/.test(u.pathname);
  if (!searchPage && !list) return null;
  const pairs = [...u.searchParams]
    .filter(([k]) => !PAGING_PARAMS.has(k))
    .map(([k, v]) => `${k}=${k === 'q' ? v.trim() : v}`)
    .sort();
  return JSON.stringify([searchPage && u.searchParams.has('in') ? 'search-in' : 'list', pairs]);
}

/**
 * How long after the Worker ran a search (as the crawler saw it: when the
 * request went out) the crawler trusts it is still remembered. The Worker
 * remembers for RECENT_SEARCH_MS (its edge copy for as long); a minute
 * less leaves room for the request's own time and the clocks.
 */
export const TRUST_SEARCH_MS = RECENT_SEARCH_MS - 60_000;

/**
 * Which per-visitor limit a request counts against (D-105), if any, so the
 * crawler can pace it. Surprise me: every /shuffle request. Search: every
 * search page, and (R-14) item pages, feed fragments and the slideshow with
 * search words, unless `runs` says the Worker ran that search within
 * TRUST_SEARCH_MS: it doesn't count a search it remembers (search-memory.ts,
 * visitor-limit.ts `isRecentSearch`), so those go unpaced.
 */
export function limitedActionOf(
  path: string,
  base: string | URL,
  runs?: { at: ReadonlyMap<string, SearchRun>; now: number },
): LimitAction | null {
  const u = new URL(path, base);
  if (u.pathname.startsWith('/shuffle')) return 'shuffle';
  const key = searchKeyOf(path, base);
  if (key === null) return null;
  if (u.pathname === '/search') return 'search';
  const ran = runs?.at.get(key);
  const remembered =
    ran !== undefined &&
    ran.sure &&
    runs !== undefined &&
    runs.now >= ran.at &&
    runs.now - ran.at < TRUST_SEARCH_MS;
  return remembered ? null : 'search';
}

/**
 * When the Worker ran a search, as far as the crawler can tell. `sure`: it
 * ran then, and not since. Not sure: `at` is the latest time it may have
 * run (it may also have run earlier), so nothing of it is trusted.
 */
export interface SearchRun {
  at: number;
  sure: boolean;
}

/** Room for the requests' own time and the clocks around the Worker's 5 minutes. */
const SEARCH_RUN_MARGIN_MS = 30_000;

/**
 * Notes a paced request for a search that the Worker went through with, sent
 * at `sentAt` (answered, not refused). The Worker runs and remembers a search
 * at the first request after its memory has lapsed; later requests in those
 * 5 minutes neither run it nor extend the memory. So:
 * - well inside the memory of a sure run: nothing changes (not run again);
 * - surely after any memory has lapsed (5 minutes and a margin after the
 *   latest possible run): it ran now, sure;
 * - anywhere near the end of a memory, or while unsure: it may have run now,
 *   so `at` moves here and the search stays unsure (paced) until a request
 *   comes surely after that. Before (2026-12-09, staging), such a run went
 *   unnoted and a later "sure" one could be trusted past the Worker's memory.
 * The crawler can only pace more than needed, never less.
 */
export function noteSearchRun(runs: Map<string, SearchRun>, key: string, sentAt: number): void {
  const last = runs.get(key);
  if (last === undefined || sentAt - last.at >= RECENT_SEARCH_MS + SEARCH_RUN_MARGIN_MS) {
    runs.set(key, { at: sentAt, sure: true });
  } else if (!last.sure || sentAt - last.at >= RECENT_SEARCH_MS - SEARCH_RUN_MARGIN_MS) {
    runs.set(key, { at: Math.max(last.at, sentAt), sure: false });
  }
}

/** How many searches and shuffles this process made so far, and how long it waited for its turn (for the run's summary). */
export function pacingReport(): string {
  const parts = [...pacers].map(
    ([action, p]) => `${action} ${p.times.length} (waited ${Math.round(p.waited / 1000)} s)`,
  );
  return parts.length ? `paced ${parts.join(', ')}` : 'nothing paced';
}

export interface Forbidden {
  /** What it is, safe to print. */
  label: string;
  /** The exact text that must never appear (matched case-insensitively unless caseSensitive). */
  value: string;
  /** For short markers that random lowercase keys could contain by chance. */
  caseSensitive?: boolean;
  /**
   * Ordinary words from private text (a title, a name, a note): not looked
   * for in `buildOutput` files, whose code is full of everyday words.
   */
  words?: boolean;
}

export interface CrawlOptions {
  base: string;
  /**
   * Where /media/ files are served when media has its own host (M7 step 4,
   * locally http://localhost:4323); pages link there. Left out: `base`.
   */
  mediaBase?: string;
  headers?: Record<string, string>;
  forbidden: Forbidden[];
  /** Paths that must answer the standard 404 (labels are safe to print). */
  must404: Array<{ label: string; path: string }>;
  /** Paths that must answer 200. */
  must200: string[];
  /** Searches to run (visitor words). */
  searches: string[];
  /**
   * Searches for private words (production: hidden items' titles, D-116).
   * Reports show their label instead of the words, in every path.
   */
  secretSearches?: Array<{ label: string; q: string }>;
  /**
   * The "Surprise me" scopes walked (default: everything, and the leak-test
   * category). Production has no leak-test category: everything only.
   */
  shuffleScopes?: string[];
  /**
   * Cookies set by something in front of the site, not by it (production
   * before launch: Access's `CF_Authorization` for the service token).
   */
  ignoreCookies?: string[];
  /**
   * Path prefixes of build output (production: `/_astro/`, the bundled
   * scripts and styles). They are made by `astro build`, which never reads
   * the database, so private words can't be in them, while minified code
   * holds everyday words by the hundred (2026-12-06: a word from a hidden
   * title inside a function name). `words` markers are not looked for
   * there; keys and IDs still are. The sentinel suite checks the same files
   * with markers that can't occur by chance.
   */
  buildOutput?: string[];
  /**
   * A path's own fixed text, removed before its scan (production:
   * robots.txt, whose comment is ordinary English): anything else the response
   * holds is still scanned.
   */
  fixedText?: Record<string, string>;
  /**
   * Walk "Surprise me" (default true). The self-check leaves it out: it only
   * proves the crawler notices a planted leak, and its picks would spend the
   * pacing budget the real phases need (D-105: about 4 minutes of waiting).
   */
  shuffles?: boolean;
  maxRequests?: number;
  /**
   * Requests in flight at once, searches and shuffles not counted. Default:
   * 3 for a local Worker, `REMOTE_CONCURRENCY` for staging and production.
   */
  concurrency?: number;
  /**
   * Must-404 checks in flight at once (default 3, at most `concurrency`).
   * A hidden item's 404 starts several database queries (D-192: the
   * 2026-12-11 errors all came from this phase at 6).
   */
  must404Concurrency?: number;
  /**
   * Pauses before each new try after a server error or timeout (D-192);
   * as many tries again as entries. Tests pass zeros.
   */
  retryDelaysMs?: readonly number[];
  /**
   * Pauses before each new try after a 429 on a page or file that isn't a
   * search or a shuffle (Train 8): Cloudflare's rule or the Worker's render
   * limit, both of which mean "later". Default about a minute, twice.
   */
  limitedDelaysMs?: readonly number[];
  /** Request rates (Train 8): production and staging; left out locally. */
  rates?: RateLimits;
  log?: (line: string) => void;
}

export interface CrawlResult {
  requests: number;
  pages: number;
  files: number;
  /** Every failure: possible leaks and checks that could not be done. */
  failures: string[];
  /** How many of `failures` are "could not be checked" (the site kept erroring), not possible leaks. */
  unchecked: number;
  /** Server errors and timeouts seen, and how many requests got a proper answer on a later try. */
  serverErrors: number;
  /** "Try again later" answers (429) seen (Train 8): the crawl was going too fast for a limit. */
  limited: number;
  recovered: number;
  /** Pages per kind of address (`pageKind`), most first: shapes, never slugs. */
  kinds: [string, number][];
}

/** The site's health during a crawl, for the log (D-192). */
export function healthLine(
  r: Pick<CrawlResult, 'serverErrors' | 'recovered' | 'unchecked'> & { limited?: number },
): string {
  const limited = r.limited ?? 0;
  if (r.serverErrors === 0 && limited === 0) {
    return 'the site answered every request without a server error or a "try again later"';
  }
  const parts = [
    r.serverErrors ? `${r.serverErrors} server error(s) or timeout(s)` : '',
    limited
      ? `${limited} "try again later" (429) answer(s): the crawl went too fast for a limit`
      : '',
  ].filter(Boolean);
  return (
    `the site had ${parts.join(' and ')}; ${r.recovered} request(s) ` +
    `got a proper answer on a later try` +
    (r.unchecked ? `, ${r.unchecked} could not be checked` : '')
  );
}

/**
 * Pauses before trying again after a 429 (Train 8): about a minute each
 * (±25 %), twice. Cloudflare's block lasts 10 s and the Worker's render
 * limit counts a minute, so either has lapsed by then.
 */
export const LIMITED_DELAYS_MS: readonly number[] = [60_000, 60_000];

/**
 * Pauses before trying a request again (D-192): about 2, 5 and 10 seconds,
 * each stretched or shrunk by up to a quarter at random so retries don't
 * arrive together. About 17 s in all before "could not be checked".
 */
export const RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000, 10_000];

/** A Retry-After header in seconds, honoured up to this long. */
const MAX_RETRY_AFTER_MS = 30_000;

/** Answers that mean "couldn't check": the site failed, not the privacy rules. */
export function isServerError(status: number): boolean {
  return status >= 500;
}

/**
 * An address nothing can exist at, on the same route as `path` (D-192):
 * the control a differing 404 is compared with at that moment. The same
 * route matters because PUB-15 asks that hidden look like unknown there.
 */
export function controlPathFor(path: string, tag: string): string {
  const u = new URL(path, 'http://x');
  const name = `leak-suite-unknown-${tag}`;
  const route = /^(\/(?:embed\/)?(?:item|category)\/)[^/]+(.*)$/.exec(u.pathname);
  if (route) return `${route[1]}${name}${route[2]}${u.search}`;
  if (u.pathname === '/slideshow' && u.searchParams.has('in')) {
    u.searchParams.set('in', name);
    return u.pathname + u.search;
  }
  return `/${name}`;
}

/**
 * Tag lists shown another way (D-192): the home list filtered by a tag in
 * the List or Masonry view, in another sort order, or with the default
 * Feed view named. They show the same public items as the tag's own list
 * (Feed) and its Grid, through the same two list queries with only the
 * order or the markup changed, so they are crawled for the first tag only.
 * Returns the shape that stands for all tags, or null for a list that is
 * always crawled.
 */
export function tagVariantShape(url: URL): string | null {
  if (url.pathname !== '/' || !url.searchParams.has('tag')) return null;
  const view = url.searchParams.get('view');
  const variant =
    url.searchParams.has('sort') || view === 'list' || view === 'masonry' || view === 'feed';
  if (!variant) return null;
  const rest = [...url.searchParams]
    .filter(([k]) => k !== 'tag' && k !== 'page')
    .map(([k, v]) => `${k}=${v}`)
    .sort();
  return rest.join('&');
}

/** The kinds for a log line: the 15 commonest, then how many more. */
export function kindsLine(kinds: [string, number][]): string {
  const shown = kinds.slice(0, 15).map(([k, n]) => `${k} ${n}`);
  if (kinds.length > 15) shown.push(`${kinds.length - 15} more kinds`);
  return shown.join(', ') || 'none';
}

/** Address parts kept as they are when they follow a slug (`/item/x/similar`). */
const KNOWN_TAILS = new Set(['similar']);

/**
 * The kind of a page's address, for the crawl's summary: the first path
 * segment, `*` for the rest (slugs, category paths), a known tail kept, and
 * the query's parameter names without their values. For example
 * `/item/ammonite/similar` is the kind "/item/{slug}/similar" (written with
 * `*` for the slug), and `/?sort=oldest&offset=5` is `/?offset&sort`.
 */
export function pageKind(path: string): string {
  const u = new URL(path, 'http://x');
  const parts = u.pathname.split('/').filter(Boolean);
  let kind = '/' + (parts[0] ?? '');
  if (parts.length > 1) kind += '/*';
  const tail = parts.at(-1);
  if (parts.length > 2 && tail && KNOWN_TAILS.has(tail)) kind += '/' + tail;
  const keys = [...new Set(u.searchParams.keys())].sort();
  if (keys.length) kind += '?' + keys.join('&');
  return kind;
}

/** Shorter markers are checked in page text only (see `found`). */
const MIN_OPAQUE_MARKER = 8;

const TEXT_TYPES = /^(text\/|application\/(json|xml|rss\+xml|javascript)|image\/svg)/;
/**
 * Requests in flight for the staging and production crawls (D-138; a local
 * Worker keeps 3, all one process on the CI machine). Mostly
 * the time is the round trip to Cloudflare and D1, not the site's work, so
 * twice the old 3 roughly halves it. The site has no per-visitor limit on
 * pages and files (only searches, shuffles and likes, which are paced), and
 * past the security log's allowance requests are summarised, not refused.
 */
export const REMOTE_CONCURRENCY = 6;

/** A request taking longer than this is retried once, then reported. */
const REQUEST_TIMEOUT_MS = 45_000;

/** Runs `work` on every item, at most `limit` at a time, in no fixed order. */
async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await work(item);
    }
  });
  await Promise.all(runners);
}

function linksIn(html: string): string[] {
  const out: string[] = [];
  // data-video/data-captions: the files the video player loads (PUB-06).
  const attr = /\b(?:href|src|content|action|data-video|data-captions)\s*=\s*"([^"]{1,2000})"/g;
  for (const m of html.matchAll(attr)) {
    const v = m[1] ?? '';
    // content= also holds meta descriptions: only URL-looking values are links.
    if (m[0].startsWith('content') && !v.startsWith('/') && !/^https?:/.test(v)) continue;
    if (v) out.push(v);
  }
  const srcset = /\bsrcset\s*=\s*"([^"]{1,8000})"/g;
  for (const m of html.matchAll(srcset)) {
    for (const part of (m[1] ?? '').split(',')) {
      const url = part.trim().split(/\s+/)[0];
      if (url) out.push(url);
    }
  }
  return out.map((u) => u.replace(/&amp;/g, '&'));
}

export async function crawl(opts: CrawlOptions): Promise<CrawlResult> {
  const base = new URL(opts.base);
  const mediaBase = new URL(opts.mediaBase ?? opts.base);
  /** Files are fetched from the media host, everything else from the site. */
  const urlOf = (path: string) => new URL(path, path.startsWith('/media/') ? mediaBase : base);
  const log = opts.log ?? (() => {});
  // D-180: 3,000 until Train 5, whose More like this pages and home-page
  // sort and view switches took production's crawl past it (2,776 pages,
  // 188 files, 2026-12-10). 12,000 leaves room for about four times that
  // site; the cap only exists to stop a crawler that loops.
  const max = opts.maxRequests ?? 12_000;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  const limit = Math.max(1, opts.concurrency ?? (local ? 3 : REMOTE_CONCURRENCY));
  const delays = opts.retryDelaysMs ?? RETRY_DELAYS_MS;
  const limitedDelays = opts.limitedDelaysMs ?? LIMITED_DELAYS_MS;
  const failures: string[] = [];
  let unchecked = 0;
  let serverErrors = 0;
  let limited = 0;
  let recovered = 0;

  /**
   * Requests in flight (D-192): at most `limitNow`, which halves at each
   * server error or timeout and grows back by one per 20 good answers, up
   * to `limit`. After an error every request also waits out the pause.
   */
  let limitNow = limit;
  let inFlight = 0;
  let goodStreak = 0;
  let pausedUntil = 0;
  const waiting: Array<() => void> = [];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  const acquire = async () => {
    for (;;) {
      const pause = pausedUntil - Date.now();
      if (pause > 0) await sleep(pause);
      else if (inFlight < limitNow) {
        inFlight++;
        return;
      } else await new Promise<void>((r) => waiting.push(r));
    }
  };
  const release = () => {
    inFlight--;
    waiting.shift()?.();
  };
  const answeredWell = () => {
    if (++goodStreak >= 20 && limitNow < limit) {
      limitNow++;
      goodStreak = 0;
      waiting.shift()?.();
    }
  };
  /** A pause of about `ms` (±25 %), longer if the site asked for one. */
  const jittered = (ms: number) => ms * (0.75 + Math.random() * 0.5);
  const slowDown = (ms: number, res: Response | null) => {
    serverErrors++;
    goodStreak = 0;
    limitNow = Math.max(1, Math.floor(limitNow / 2));
    const asked = Number(res?.headers.get('retry-after'));
    const wait = Math.max(
      jittered(ms),
      Number.isFinite(asked) && asked > 0 ? Math.min(asked * 1000, MAX_RETRY_AFTER_MS) : 0,
    );
    pausedUntil = Math.max(pausedUntil, Date.now() + wait);
  };
  /**
   * A 429 (Train 8): the crawl is over a limit, so every request waits
   * about `ms` (they all count against the same limit), and fewer go at once.
   */
  const holdOff = (ms: number, res: Response) => {
    limited++;
    goodStreak = 0;
    limitNow = Math.max(1, Math.floor(limitNow / 2));
    const asked = Number(res.headers.get('retry-after'));
    const wait = Math.max(
      jittered(ms),
      Number.isFinite(asked) && asked > 0 ? Math.min(asked * 1000, 2 * 60_000) : 0,
    );
    pausedUntil = Math.max(pausedUntil, Date.now() + wait);
  };
  const seen = new Set<string>();
  const queue: string[] = [];
  let requests = 0;
  let pages = 0;
  const kinds = new Map<string, number>();
  const countPage = (path: string) => {
    pages++;
    const k = pageKind(path);
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  };
  let files = 0;
  const needles = opts.forbidden;
  const matches = markerMatcher(needles);

  const fail = (msg: string) => {
    failures.push(msg);
    log(`FAIL ${msg}`);
  };
  /** A check the site's errors kept us from doing: a failure (fail closed), counted apart. */
  const couldNotCheck = (msg: string) => {
    unchecked++;
    failures.push(msg);
    log(`FAIL (unchecked) ${msg}`);
  };

  /**
   * A path as reports may show it: private search words replaced by their
   * label in every form a URL may carry them, then shortened.
   */
  const secrets = (opts.secretSearches ?? []).flatMap(({ label, q }) =>
    [encodeURIComponent(q), new URLSearchParams({ q }).toString().slice(2), q].map((form) => ({
      form,
      label: `[${label}]`,
    })),
  );
  // Hidden items' and files' own addresses are private too (a slug is made
  // from a title): any message about one names its label only, e.g. a
  // timeout retry (M7 review; D-128 (6): labels and counts only).
  const privatePaths = new Map(opts.must404.map((m) => [m.path, `[${m.label}]`]));
  const show = (path: string, max = 120): string => {
    const hidden = privatePaths.get(path) ?? privatePaths.get(path.split('?')[0] ?? '');
    if (hidden !== undefined) return hidden;
    let out = path;
    for (const { form, label } of secrets) if (form) out = out.split(form).join(label);
    return out.length > max ? `${out.slice(0, max - 3)}...` : out;
  };

  /**
   * Search and "Surprise me" are limited per visitor, escalating (D-105), and
   * the crawler is one visitor: each action's requests go one at a time, each
   * as soon as the limits allow (paced by the same tables the Worker uses, so
   * a change of numbers can't break the crawl). Tries made while blocked
   * count, so the crawler must never be refused. The rest of the crawl
   * carries on meanwhile.
   */
  /**
   * Waits for this action's turn; the returned function ends the turn once
   * the answer is in. Each try is remembered at the moment its answer came
   * back: the Worker counted it at some point before that, so spacing from
   * there is always enough, however slow the request was.
   */
  const pace = async (action: LimitAction): Promise<() => void> => {
    const p = pacers.get(action) ?? { times: [], turn: Promise.resolve(), waited: 0 };
    pacers.set(action, p);
    let done = () => {};
    const previous = p.turn;
    p.turn = new Promise<void>((resolve) => {
      done = () => {
        p.times.push(Date.now());
        resolve();
      };
    });
    await previous;
    const at = nextAllowedAt(p.times, Date.now(), VISITOR_LIMITS[action]);
    const wait = Math.max(0, at - Date.now());
    p.waited += wait;
    await new Promise((r) => setTimeout(r, wait));
    return done;
  };
  const limitedAction = (path: string): LimitAction | null =>
    limitedActionOf(path, base, { at: searchRuns, now: Date.now() });
  /**
   * A refusal the page itself can't show as a 429: an item page whose search
   * was over the limit still shows the item, outside the search, and says
   * `no-store` (R-14). Either way it is a failure, never a skip (D-89).
   */
  const refused = (path: string, res: Response): boolean =>
    res.status === 429 ||
    (searchKeyOf(path, base) !== null &&
      path.startsWith('/item/') &&
      res.status === 200 &&
      /\bno-store\b/.test(res.headers.get('cache-control') ?? ''));

  /**
   * What a request ended with. `serverError`: the site kept failing (5xx,
   * timeout or dropped connection on every try, or a 429 on every try of
   * anything but a search or a shuffle), so nothing was checked;
   * `why` says how, safe to print ("answered 503", "TimeoutError").
   */
  interface Got {
    res: Response;
    type: string;
    text: string;
    tries: number;
    serverError: boolean;
    why: string;
  }

  /**
   * One page, taking its turn first if it's a search or a shuffle. Paced
   * requests take a new turn for each try (D-105: every try counts against
   * the visitor's limit, so a try out of turn could get the crawler refused).
   */
  const get = async (path: string): Promise<Got> => {
    const action = limitedAction(path);
    if (!action) return fetchScanned(path, true);
    for (let attempt = 0; ; attempt++) {
      const endTurn = await pace(action);
      const sentAt = Date.now();
      let got: Got;
      try {
        got = await fetchScanned(path, false);
      } finally {
        endTurn();
      }
      if (!got.serverError) {
        if (attempt > 0) recovered++;
        const key = action === 'search' ? searchKeyOf(path, base) : null;
        if (key !== null && got.res.status === 200 && !refused(path, got.res)) {
          noteSearchRun(searchRuns, key, sentAt);
        }
        return { ...got, tries: attempt + 1 };
      }
      if (attempt >= delays.length || requests >= max) return { ...got, tries: attempt + 1 };
      log(`retrying ${show(path, 80)} (${got.why})`);
    }
  };

  /**
   * Fetches and decodes one address. A server error, a timeout (before or
   * during the body) or a dropped connection slows the crawl down and, with
   * `retry`, is tried again after a pause (D-192), up to `delays.length`
   * more times. Never retried: a refusal (429; tries made while blocked
   * count and would only lengthen the block, D-105) or any other answer.
   */
  const fetchScanned = async (path: string, retry: boolean): Promise<Got> => {
    /** One whole response, headers and body, within the time limit. */
    const attempt = async (): Promise<{ res: Response; buf: Uint8Array }> => {
      const res = await fetch(urlOf(path), {
        headers: { ...opts.headers, accept: '*/*' },
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { res, buf: new Uint8Array(await res.arrayBuffer()) };
    };
    let got: { res: Response; buf: Uint8Array } | null;
    let why = '';
    let tries = 0;
    let errors = 0;
    let refusals = 0;
    const page = !path.startsWith('/media/');
    for (;;) {
      requests++;
      tries++;
      await rateTurn(opts.rates, page);
      await acquire();
      try {
        got = await attempt();
      } catch (err) {
        got = null;
        why = err instanceof Error ? err.name : 'error';
      } finally {
        release();
      }
      const status = got?.res.status;
      if (got !== null && status === 429) {
        // Train 8: too fast for a limit. Everyone waits; a search or a
        // shuffle is reported as refused by the caller (D-105), anything
        // else is tried again after the pause.
        why = 'answered 429';
        holdOff(limitedDelays[Math.min(++refusals, limitedDelays.length) - 1] ?? 0, got.res);
        if (!retry || refusals > limitedDelays.length || requests >= max) break;
      } else if (got !== null && !isServerError(got.res.status)) {
        answeredWell();
        if (tries > 1) recovered++;
        break;
      } else {
        if (got !== null) why = `answered ${got.res.status}`;
        slowDown(delays[Math.min(++errors, delays.length) - 1] ?? 0, got?.res ?? null);
        if (!retry || errors > delays.length || requests >= max) break;
      }
      log(`retrying ${show(path, 80)} (${why})`);
    }
    if (got === null) {
      // No answer at all: an empty stand-in, marked so no check passes on it.
      return {
        res: new Response(null, { status: 599 }),
        type: '',
        text: '',
        tries,
        serverError: true,
        why,
      };
    }
    const { res, buf } = got;
    const type = res.headers.get('content-type') ?? '';
    // latin1 keeps every byte, so markers hidden in binary files are found too.
    const text = TEXT_TYPES.test(type)
      ? new TextDecoder().decode(buf)
      : new TextDecoder('latin1').decode(buf);
    return {
      res,
      type,
      text,
      tries,
      // A 429 left after every try is "couldn't check" too; one on a search
      // or a shuffle (no retry) stays the caller's refusal (D-105).
      serverError: isServerError(res.status) || (retry && res.status === 429),
      why,
    };
  };

  /**
   * Markers present in `text`. Short markers (under 8 characters, like a
   * 3-letter currency) are only looked for in page text: photo bytes and
   * header tokens are random enough to contain them by chance.
   *
   * The text is lowercased once, not once per marker (2026-12-02), and
   * walked once for all markers (`match.ts`, D-138): with ~12,500 markers,
   * one `includes` per marker took ~100 ms per 50 KB page on the thread
   * that also serves the requests in flight.
   */
  const found = (text: string, opaque = false, code = false) =>
    matches(text)
      .map((i) => needles[i] as Forbidden)
      .filter((n) => {
        if (opaque && n.value.length < MIN_OPAQUE_MARKER) return false;
        if (code && n.words) return false;
        return true;
      });

  /**
   * The visitor's own search words are shown back to them (the search box,
   * "Search: …" links, ?q= in item links); that echo isn't a leak. Remove it
   * in every form it appears in before scanning.
   */
  const withoutEcho = (path: string, text: string): string => {
    const q = new URL(path, base).searchParams.get('q');
    if (!q) return text;
    const forms = new Set([
      q,
      q.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
      encodeURIComponent(q),
      new URLSearchParams({ q }).toString().slice(2),
    ]);
    let out = text;
    for (const f of forms) if (f) out = out.split(f).join('');
    return out;
  };

  const ignored = opts.ignoreCookies ?? [];
  const scan = (where: string, res: Response, text: string, path = where) => {
    const cookies = res.headers
      .getSetCookie()
      .filter((c) => !ignored.some((name) => c.startsWith(`${name}=`)));
    if (cookies.length > 0) fail(`${where}: sets a cookie`);
    const binary = !TEXT_TYPES.test(res.headers.get('content-type') ?? '');
    const pathname = new URL(path, base).pathname;
    const code = (opts.buildOutput ?? []).some((prefix) => pathname.startsWith(prefix));
    const fixed = opts.fixedText?.[pathname];
    const body = fixed ? text.split(fixed).join('') : text;
    for (const n of found(withoutEcho(path, body), binary, code))
      fail(`${where}: contains ${n.label}`);
    for (const [name, value] of res.headers) {
      for (const n of found(withoutEcho(path, value), true))
        fail(`${where}: header ${name} contains ${n.label}`);
    }
  };

  const tagShapes = new Set<string>();
  const enqueue = (raw: string) => {
    let url: URL;
    try {
      url = new URL(raw, base);
    } catch {
      return;
    }
    const file = url.pathname.startsWith('/media/');
    if (url.origin !== (file ? mediaBase : base).origin) return;
    // Feed views of searches show the same items the feed fragments cover.
    if (url.pathname === '/search' && url.searchParams.has('view')) return;
    // Shuffle links make a new random code each time and "Another surprise"
    // counts up forever (D-83): they are checked below with a fixed code.
    if (url.pathname.startsWith('/shuffle')) return;
    // List and Masonry show the same items as Grid (D-81): their first page is
    // checked for markup; their other pages would only repeat Grid's.
    const view = url.searchParams.get('view');
    if ((view === 'list' || view === 'masonry') && url.searchParams.has('page')) return;
    // A tag list shown another way (D-192): crawled for the first tag only.
    // Any later tag's own list is crawled instead, so no tag goes unseen
    // even if it is only linked this way.
    const shape = tagVariantShape(url);
    if (shape !== null) {
      if (tagShapes.has(shape)) {
        for (const p of ['view', 'sort', 'page']) url.searchParams.delete(p);
        enqueue(url.pathname + url.search);
        return;
      }
      tagShapes.add(shape);
    }
    url.hash = '';
    const key = url.pathname + url.search;
    if (seen.has(key)) return;
    seen.add(key);
    queue.push(key);
    // Embeds (PUB-13) aren't linked from the site, so every item and
    // category page found brings its embed along.
    const embed = /^\/(item|category)\/[^/]+$/.exec(url.pathname);
    if (embed) enqueue(`/embed${url.pathname}`);
  };

  // The reference "not found" every hidden thing must match exactly.
  const reference = await get('/leak-suite-unknown-page');
  if (reference.serverError) {
    couldNotCheck(
      `the unknown page could not be fetched (${reference.why}, ${reference.tries} tries)`,
    );
  } else if (reference.res.status !== 404) {
    fail(`unknown page answered ${reference.res.status}, not 404`);
  }

  for (const p of [
    '/',
    '/?view=grid',
    // The retired list address (D-NEW-P-1): its 301 is scanned and followed.
    '/items?view=list',
    '/collections',
    '/search',
    '/robots.txt',
    // PUB-14: the sitemap lists public pages only; its text is scanned like any page.
    '/sitemap.xml',
    // The RSS feed (D-NEW-P-2): public items only, scanned like any page.
    '/rss.xml',
    ...opts.must200,
  ]) {
    enqueue(p);
  }
  for (const q of opts.searches) enqueue(`/search?q=${encodeURIComponent(q)}`);
  for (const { q } of opts.secretSearches ?? []) enqueue(`/search?q=${encodeURIComponent(q)}`);
  // Surprise me (D-83): a fixed code walked for 20 picks over everything and
  // over the leak-test category; each pick redirects to a public item, which
  // is then crawled like any page (shuffle links there are not followed).
  const scopes = opts.shuffleScopes ?? ['', 'in=leak-test&'];
  for (const scope of opts.shuffles === false ? [] : scopes) {
    for (let n = 1; n <= 20; n++) {
      const path = `/shuffle/leaktest?${scope}n=${n}`;
      if (!seen.has(path)) {
        seen.add(path);
        queue.push(path);
      }
    }
  }

  /**
   * Fetches queued paths, a few at a time, until the queue stays empty.
   * Searches and shuffles leave the queue at once and wait for their turn
   * (`pace`) without holding one of the `limit` places, so the rest of the
   * crawl goes on meanwhile (D-138: their waits, about 5 minutes on
   * production, used to hold every place).
   */
  const drain = async (visit: (path: string) => Promise<void>) => {
    let active = 0;
    let paced = 0;
    await new Promise<void>((resolve, reject) => {
      const start = (path: string, isPaced: boolean) => {
        if (isPaced) paced++;
        else active++;
        visit(path)
          .catch((err: unknown) =>
            fail(`${show(path, 80)}: ${err instanceof Error ? err.message : 'error'}`),
          )
          .finally(() => {
            if (isPaced) paced--;
            else active--;
            pump();
          })
          .catch(reject);
      };
      const pump = () => {
        while (queue.length > 0 && requests < max) {
          const path = queue[0] as string;
          const isPaced = limitedAction(path) !== null;
          if (!isPaced && active >= limit) break;
          queue.shift();
          start(path, isPaced);
        }
        if (active === 0 && paced === 0 && (queue.length === 0 || requests >= max)) resolve();
      };
      pump();
    });
  };

  /** A page or file the site kept failing on (D-192): its content went unchecked. */
  const erroredPage = (path: string, got: Got, rest = '') =>
    couldNotCheck(`${show(path)}: could not be checked (${got.why}, ${got.tries} tries)${rest}`);

  const feedContexts = new Set<string>(['']);
  await drain(async (path) => {
    const got = await get(path);
    const { res, type, text } = got;
    const where = show(path);
    scan(where, res, text, path);
    if (got.serverError) {
      erroredPage(path, got);
      return;
    }
    if (path.startsWith('/media/')) {
      files++;
      return;
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) enqueue(loc);
      return;
    }
    if (refused(path, res)) {
      // Refused (D-105): the page is still scanned, but a refused search or
      // shuffle leaves its items unchecked, so that's a failure, not a skip
      // (D-89). Most likely another visitor on the same address (someone
      // browsing staging from this computer) used up the allowance.
      fail(
        `${where}: limited (${res.status}); is someone else on this address using search or Surprise me?`,
      );
      return;
    }
    if (!type.startsWith('text/html')) return;
    countPage(path);
    for (const link of linksIn(text)) enqueue(link);
    // Every list this page belongs to gets its feed fragments crawled too.
    const u = new URL(path, base);
    if (u.pathname.startsWith('/category/'))
      feedContexts.add(`in=${encodeURIComponent(u.pathname.slice(10))}`);
    if (u.pathname === '/search' && u.searchParams.get('q')) {
      feedContexts.add(`q=${encodeURIComponent(u.searchParams.get('q') ?? '')}`);
    }
  });
  // Feed fragments: each list walked in order (it ends at the first empty
  // fragment), several lists at once.
  const lists = [...feedContexts].flatMap((ctx) =>
    (ctx.startsWith('in=') ? ['', '&sub=0'] : ['']).map((sub) => ({ ctx, sub })),
  );
  await pool(lists, limit, async ({ ctx, sub }) => {
    for (let offset = 0; offset < 500 && requests < max; offset += 5) {
      const path = `/feed?${ctx}${sub}${ctx ? '&' : ''}offset=${offset}&limit=5`;
      const got = await get(path);
      const { res, text } = got;
      scan(show(path), res, text, path);
      if (got.serverError) {
        erroredPage(path, got, '; the rest of this list is unchecked');
        break;
      }
      if (refused(path, res)) {
        fail(`${show(path)}: limited (${res.status}); the rest of this list is unchecked`);
        break;
      }
      for (const link of linksIn(text)) enqueue(link);
      if (!text.includes('<article')) break;
    }
  });
  // Links found in feed fragments (more items, photos).
  await drain(async (path) => {
    const got = await get(path);
    const { res, text } = got;
    scan(show(path), res, text, path);
    if (got.serverError) erroredPage(path, got);
    else if (refused(path, res)) fail(`${show(path)}: limited (${res.status})`);
    if (path.startsWith('/media/')) files++;
    else countPage(path);
  });
  if (requests >= max) fail(`stopped at ${max} requests; raise maxRequests`);

  /**
   * Must-404 (PUB-15, D-192). A 404 identical to the reference passes. Any
   * other answer than 404 fails at once, never tried again: it is what a
   * leak looks like. A 404 with another page is compared with an unknown
   * address on the same route, fetched right then; it passes when the two
   * match, and otherwise is tried again after a pause (the not-found page
   * itself can fail to render while the site is overloaded). Only if it
   * keeps differing does it fail. A server error that persists is
   * "could not be checked".
   */
  let controls = 0;
  const runTag = Date.now().toString(36);
  await pool(opts.must404, Math.min(limit, opts.must404Concurrency ?? 3), async (m) => {
    let got = await get(m.path);
    scan(m.label, got.res, got.text);
    const settled = () => {
      if (got.serverError) return false;
      if (got.res.status !== 404) {
        fail(`${m.label}: answered ${got.res.status}, expected 404`);
        return true;
      }
      return m.path.startsWith('/media/') || got.text === reference.text;
    };
    if (settled()) return;
    let tries = got.tries;
    // get() already tried a server error again; a persistent one ends here.
    for (let round = 0; !got.serverError; round++) {
      const control = await get(controlPathFor(m.path, `${runTag}-${++controls}`));
      if (!control.serverError && control.res.status === 404 && control.text === got.text) return;
      if (round >= delays.length || requests >= max) break;
      await sleep(jittered(delays[round] ?? 0));
      got = await get(m.path);
      tries += got.tries;
      scan(m.label, got.res, got.text);
      if (settled()) return;
    }
    if (got.serverError) {
      couldNotCheck(`${m.label}: could not be checked (${got.why}, ${tries} tries)`);
    } else {
      fail(
        `${m.label}: 404 body differs from an unknown address on the same route (${tries} tries)`,
      );
    }
  });
  await pool(opts.must200, limit, async (path) => {
    const got = await get(path);
    if (got.serverError) erroredPage(path, got);
    else if (got.res.status !== 200)
      fail(`${show(path)}: answered ${got.res.status}, expected 200`);
  });
  const byCount = [...kinds].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    requests,
    pages,
    files,
    failures,
    unchecked,
    serverErrors,
    limited,
    recovered,
    kinds: byCount,
  };
}
