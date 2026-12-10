/**
 * Visitor statistics (ANL-01, 02, 04 and the owner's feature-use list; M6
 * step 3). Everything here only adds 1 to a daily count: no IP address, no
 * identifier, no cookie, nothing that could tell two visitors apart (INV-3,
 * PRV-03). What is counted:
 *
 * - **view**: an item on screen for a second (item page, feed, slideshow),
 *   from the first-party beacon; per item, with country and region.
 * - **visit**: a page opened from outside the site, with the referring
 *   site's host only ('' when there was none); with country and region.
 * - **feature use** (Surprise me, another surprise, slideshow starts,
 *   filters and sorts used, searches, embeds shown, "Ask to use this photo"
 *   opened, photo requests sent): site-level counts, read from the request.
 * - **searches that found nothing** and **not-found addresses** (D-106):
 *   words and paths visitors typed, in their own tables, capped per day,
 *   deleted after 90 days by the admin's daily job, never exported.
 *
 * Hidden items are never counted: a view names an item by its public slug,
 * which is looked up among public items only, and the answer to the visitor
 * is the same whether it was counted or not.
 *
 * Bots: views come only from JavaScript; feature use is counted only for
 * page loads a browser says it navigated to (Sec-Fetch-Mode), and requests
 * from user agents that name themselves as crawlers, tools or headless
 * browsers are never counted. Not-found addresses are counted for everyone
 * (probes are worth seeing), so they are approximate by nature.
 */
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { type ANALYTICS_METRICS, analyticsDaily, items } from '../db/schema.ts';
import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '../slug.ts';
import { publiclyVisible } from './items.ts';

export type Metric = (typeof ANALYTICS_METRICS)[number];

/** At most this many different referring hosts, search words and not-found paths are kept per day; the rest count as OTHER. */
export const MAX_DISTINCT_PER_DAY = 200;
export const OTHER = '(other)';
/** Searches that found nothing and not-found paths are deleted after this many days (D-106). */
export const VISITOR_TEXT_RETENTION_DAYS = 90;
export const MAX_TERM_LENGTH = 80;
export const MAX_PATH_LENGTH = 200;

/** The day a count belongs to (UTC). */
export const dayOf = (now: Date): string => now.toISOString().slice(0, 10);

/**
 * User agents that say they're crawlers, tools or headless browsers. Real
 * browsers never match; a bot that pretends to be one gets through, which is
 * why the dashboard calls server-side counts approximate.
 */
const BOT_UA =
  /bot\b|bot\/|crawl|spider|slurp|archiver|scrape|fetch|headless|phantom|puppeteer|playwright|selenium|lighthouse|pagespeed|preview|monitor|uptime|curl|wget|httpie|python|java\/|go-http|okhttp|axios|node|undici|libwww|ruby|perl|php|rust|scrapy|feed|rss|^$/i;

export function isLikelyBot(userAgent: string | null): boolean {
  const ua = (userAgent ?? '').trim();
  return ua.length < 10 || BOT_UA.test(ua);
}

export interface Where {
  country: string;
  region: string;
}

/** Country and region from Cloudflare's request data (ANL-02): never city, never coordinates, never the IP. */
export function whereFrom(request: Request): Where {
  const cf = (request as Request & { cf?: { country?: unknown; region?: unknown } }).cf;
  const country =
    typeof cf?.country === 'string' && /^[A-Z0-9]{2}$/.test(cf.country) ? cf.country : '';
  const region = country && typeof cf?.region === 'string' ? plainText(cf.region).slice(0, 60) : '';
  return { country, region };
}

/** Printable text only, spaces collapsed (no control or format characters). */
function plainText(s: string): string {
  return s
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface Count {
  metric: Metric;
  itemId?: string;
  detail?: string;
  country?: string;
  region?: string;
  referrerHost?: string;
}

/** Adds 1 to one daily count. */
export async function count(d1: D1Database, c: Count, now: Date = new Date()): Promise<void> {
  await countQuery(d1, c, now);
}

function countQuery(d1: D1Database, c: Count, now: Date) {
  return drizzle(d1)
    .insert(analyticsDaily)
    .values({
      date: dayOf(now),
      itemId: c.itemId ?? '',
      metric: c.metric,
      detail: c.detail ?? '',
      country: c.country ?? '',
      region: c.region ?? '',
      referrerHost: c.referrerHost ?? '',
      count: 1,
    })
    .onConflictDoUpdate({
      target: [
        analyticsDaily.date,
        analyticsDaily.itemId,
        analyticsDaily.metric,
        analyticsDaily.detail,
        analyticsDaily.country,
        analyticsDaily.region,
        analyticsDaily.referrerHost,
      ],
      set: { count: sql`${analyticsDaily.count} + 1` },
    });
}

/**
 * A view of a public item (ANL-01). Anything that isn't a public item's slug
 * (hidden, unknown, malformed) counts nothing, silently.
 */
export async function recordView(
  d1: D1Database,
  slug: string,
  where: Where,
  now: Date = new Date(),
): Promise<void> {
  if (slug.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(slug)) return;
  const [item] = await drizzle(d1)
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.slug, slug), publiclyVisible))
    .limit(1);
  if (!item) return;
  await count(d1, { metric: 'view', itemId: item.id, ...where }, now);
}

/** A referring site's host, cleaned; null if it isn't a plausible public host name. */
export function referrerHostOf(raw: string, ownHosts: readonly string[]): string | null {
  const host = raw.trim().toLowerCase().replace(/\.$/, '');
  if (host === '') return '';
  if (host.length > 100 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
  if (ownHosts.includes(host)) return null;
  return host;
}

/**
 * A page opened from outside the site (ANL-04): the referring host only, or
 * '' for none. Past MAX_DISTINCT_PER_DAY different hosts in a day, new ones
 * count as OTHER, so junk referrers can't grow the table without bound.
 */
export async function recordVisit(
  d1: D1Database,
  host: string,
  where: Where,
  now: Date = new Date(),
): Promise<void> {
  const date = dayOf(now);
  const kept = host === '' || (await known(d1, 'visit', date, host));
  await count(d1, { metric: 'visit', referrerHost: kept ? host : OTHER, ...where }, now);
}

/** Whether `host` is already counted today, or there's still room for a new one. */
async function known(d1: D1Database, metric: Metric, date: string, host: string): Promise<boolean> {
  const row = await d1
    .prepare(
      `SELECT
         EXISTS(SELECT 1 FROM analytics_daily WHERE date = ?1 AND metric = ?2 AND referrer_host = ?3) AS seen,
         (SELECT count(DISTINCT referrer_host) FROM analytics_daily WHERE date = ?1 AND metric = ?2) AS n`,
    )
    .bind(date, metric, host)
    .first<{ seen: number; n: number }>();
  return !!row && (row.seen === 1 || row.n < MAX_DISTINCT_PER_DAY);
}

/** Search words as counted: lower case, spaces collapsed, capped. */
export function searchTerm(q: string): string {
  return plainText(q).toLowerCase().slice(0, MAX_TERM_LENGTH);
}

/** A search that found nothing (D-106), capped per day. */
export async function recordSearchMiss(
  d1: D1Database,
  q: string,
  now: Date = new Date(),
): Promise<void> {
  const term = searchTerm(q);
  if (!term) return;
  await countText(d1, 'search_misses', 'term', dayOf(now), term);
}

/** A not-found path as counted: the path only, printable, capped. */
export function notFoundPath(url: URL): string {
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep it encoded.
  }
  return plainText(path).slice(0, MAX_PATH_LENGTH) || '/';
}

/** An address that answered "not found" (D-106), capped per day. Never the query string. */
export async function recordNotFound(
  d1: D1Database,
  url: URL,
  now: Date = new Date(),
): Promise<void> {
  await countText(d1, 'not_found_paths', 'path', dayOf(now), notFoundPath(url));
}

async function countText(
  d1: D1Database,
  table: 'search_misses' | 'not_found_paths',
  column: 'term' | 'path',
  date: string,
  value: string,
): Promise<void> {
  // One statement: count it under its own name if it's already there today
  // or there's room for another, otherwise under OTHER.
  await d1
    .prepare(
      `INSERT INTO ${table} (date, ${column}, count)
       SELECT ?1,
              CASE WHEN EXISTS(SELECT 1 FROM ${table} WHERE date = ?1 AND ${column} = ?2)
                     OR (SELECT count(*) FROM ${table} WHERE date = ?1) < ?3
                   THEN ?2 ELSE ?4 END,
              1
       ON CONFLICT (date, ${column}) DO UPDATE SET count = count + 1`,
    )
    .bind(date, value, MAX_DISTINCT_PER_DAY, OTHER)
    .run();
}

const FILTER_KINDS: ReadonlyArray<[string, (p: URLSearchParams) => boolean]> = [
  ['category', (p) => p.has('cat')],
  ['tag', (p) => p.has('tag')],
  ['date', (p) => p.has('from') || p.has('to')],
  ['field', (p) => [...p.keys()].some((k) => k.startsWith('f.'))],
];
const SORTS = new Set(['newest', 'oldest', 'title', 'title-desc', 'category', 'best']);

/**
 * The feature use a request shows, from its address and answer alone: only
 * for GET page loads a browser navigated to (not fetches, not HEAD), by a
 * user agent that doesn't name itself a bot.
 */
export function featureUse(request: Request, status: number): Count[] {
  if (request.method !== 'GET') return [];
  if (request.headers.get('sec-fetch-mode') !== 'navigate') return [];
  if (isLikelyBot(request.headers.get('user-agent'))) return [];
  const url = new URL(request.url);
  const path = url.pathname;
  const p = url.searchParams;
  const ok = status >= 200 && status < 300;
  const out: Count[] = [];

  if (path === '/shuffle' && status === 302) out.push({ metric: 'surprise' });
  else if (/^\/shuffle\/[^/]+$/.test(path) && status === 302 && Number(p.get('n') ?? '1') > 1)
    out.push({ metric: 'another_surprise' });
  else if (path === '/slideshow' && ok) out.push({ metric: 'slideshow' });
  else if (path.startsWith('/embed/item/') && ok) out.push({ metric: 'embed', detail: 'item' });
  else if (path.startsWith('/embed/category/') && ok)
    out.push({ metric: 'embed', detail: 'category' });
  else if (path === '/contact' && ok && p.has('photo')) out.push({ metric: 'ask_photo' });
  else if (
    ok &&
    (path === '/' ||
      path === '/items' ||
      path === '/search' ||
      /^\/category\/[^/]+$/.test(path)) &&
    (p.get('page') ?? '1') === '1'
  ) {
    if (path === '/search' && (p.get('q') ?? '').trim()) out.push({ metric: 'search' });
    for (const [kind, used] of FILTER_KINDS)
      if (used(p)) out.push({ metric: 'filter', detail: kind });
    const sort = p.get('sort') ?? '';
    if (SORTS.has(sort)) out.push({ metric: 'sort', detail: sort });
  }
  return out;
}

/**
 * Counts what a finished request shows: its feature use, or its address if
 * it answered "not found". Called after the answer is ready (waitUntil), so
 * it never slows a page; failures are the caller's to log.
 */
export async function recordRequest(
  d1: D1Database,
  request: Request,
  status: number,
  now: Date = new Date(),
  /**
   * Asked only when there is something to write; false writes nothing. The
   * pipeline passes a per-visitor rate limit, so a flood of made-up page
   * loads or 404s can't turn into a flood of database writes (M6 review).
   */
  allowed: () => Promise<boolean> = () => Promise.resolve(true),
): Promise<void> {
  if (status === 404 && (request.method === 'GET' || request.method === 'HEAD')) {
    if (await allowed()) await recordNotFound(d1, new URL(request.url), now);
    return;
  }
  const counts = featureUse(request, status);
  if (counts.length === 0 || !(await allowed())) return;
  // One round trip for all of a page's counts.
  const [first, ...rest] = counts.map((c) => countQuery(d1, c, now));
  if (first) await drizzle(d1).batch([first, ...rest]);
}
