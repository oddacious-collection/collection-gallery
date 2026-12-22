/**
 * Visitor statistics (ANL-01, 02, 04 and the owner's feature-use list; M6
 * step 3). Everything here only adds 1 to a daily count: no IP address, no
 * identifier, no cookie, nothing that could tell two visitors apart (INV-3,
 * PRV-03). What is counted:
 *
 * - **view**: an item on screen for a second (item page, feed),
 *   from the first-party beacon; per item, with country and region.
 * - **visit**: a page opened from outside the site, with the referring
 *   site's host only ('' when there was none); with country and region.
 * - **feature use** (Surprise me, filters and sorts used, searches, embeds
 *   shown, "Ask to use this photo" opened, photo requests sent): site-level
 *   counts, read from the request.
 * - **searches that found nothing** (D-106): words visitors typed, in their
 *   own table, capped per day, deleted after 90 days by the admin's daily
 *   job, never exported.
 *
 * Not-found addresses are no longer counted (D-212); the security log has
 * them for 90 days. The owner's own browsers are never counted, except their
 * likes (D-211): the callers ask `isUncounted` (../no-count.ts) first.
 *
 * Hidden items are never counted: a view names an item by its public slug,
 * which is looked up among public items only, and the answer to the visitor
 * is the same whether it was counted or not.
 *
 * Bots: views come only from JavaScript; feature use is counted only for
 * page loads a browser says it navigated to (Sec-Fetch-Mode), plus the
 * Surprise me button's own request, which a browser says came from this site
 * (Sec-Fetch-Site); requests from user agents that name themselves as
 * crawlers, tools or headless browsers are never counted.
 *
 * Batched writes (Train 8, rec. 3): views and visits from the beacon, and the
 * feature counts of finished requests, are merged in this
 * Worker instance's memory and written as one D1 batch a few seconds after
 * the first of them (each count a single upsert statement, a view naming its
 * item by slug inside the statement, so there is no separate look-up). A
 * spike then costs the main database one request per instance every few
 * seconds instead of one or two per view. If Cloudflare recycles an instance
 * before its batch is written, those few seconds of counts are lost: counts
 * only, never content, and only ever an undercount.
 */
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { logEvent } from '../errors.ts';
import { type ANALYTICS_METRICS, analyticsDaily } from '../db/schema.ts';
import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '../slug.ts';
import { publiclyVisible } from './items.ts';
import { SURPRISE_HEADER } from './shuffle.ts';

export type Metric = (typeof ANALYTICS_METRICS)[number];

/** At most this many different referring hosts and search words are kept per day; the rest count as OTHER. */
export const MAX_DISTINCT_PER_DAY = 200;
export const OTHER = '(other)';
/** Searches that found nothing are deleted after this many days (D-106). */
export const VISITOR_TEXT_RETENTION_DAYS = 90;
export const MAX_TERM_LENGTH = 80;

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
 * A view of a public item (ANL-01), written at once. Anything that isn't a
 * public item's slug (hidden, unknown, malformed) counts nothing, silently.
 * The beacon uses {@link queueView} instead (batched).
 */
export async function recordView(
  d1: D1Database,
  slug: string,
  where: Where,
  now: Date = new Date(),
): Promise<void> {
  if (!validSlug(slug)) return;
  await viewStatement(d1, dayOf(now), slug, where, 1).run();
}

const validSlug = (slug: string) => slug.length <= SLUG_MAX_LENGTH && SLUG_PATTERN.test(slug);

/** `publiclyVisible` as SQL text and its values, for the single-statement upserts below. */
const VISIBLE = new SQLiteSyncDialect().sqlToQuery(publiclyVisible);

/** The columns a daily count is unique on (its primary key). */
const COUNT_KEY = 'date, item_id, metric, detail, country, region, referrer_host';

/**
 * One statement: add `n` views to a public item, found by its slug inside the
 * statement (`publiclyVisible`, the one definition of public), so a hidden or
 * unknown slug inserts nothing.
 */
function viewStatement(
  d1: D1Database,
  date: string,
  slug: string,
  where: Where,
  n: number,
): D1PreparedStatement {
  return d1
    .prepare(
      `INSERT INTO analytics_daily (${COUNT_KEY}, count)
       SELECT ?, "items"."id", 'view', '', ?, ?, '', ? FROM "items"
       WHERE "items"."slug" = ? AND ${VISIBLE.sql}
       ON CONFLICT (${COUNT_KEY}) DO UPDATE SET count = analytics_daily.count + excluded.count`,
    )
    .bind(date, where.country, where.region, n, slug, ...VISIBLE.params);
}

/**
 * One statement: add `n` visits from `host`, under its own name if it is
 * already counted today or there is still room for another host
 * (MAX_DISTINCT_PER_DAY), otherwise under OTHER. '' (no referrer) always fits.
 */
function visitStatement(
  d1: D1Database,
  date: string,
  host: string,
  where: Where,
  n: number,
): D1PreparedStatement {
  return d1
    .prepare(
      `INSERT INTO analytics_daily (${COUNT_KEY}, count)
       SELECT ?1, '', 'visit', '', ?5, ?6,
              CASE WHEN ?2 = ''
                     OR EXISTS(SELECT 1 FROM analytics_daily
                               WHERE date = ?1 AND metric = 'visit' AND referrer_host = ?2)
                     OR (SELECT count(DISTINCT referrer_host) FROM analytics_daily
                         WHERE date = ?1 AND metric = 'visit') < ?3
                   THEN ?2 ELSE ?4 END,
              ?7
       ON CONFLICT (${COUNT_KEY}) DO UPDATE SET count = analytics_daily.count + excluded.count`,
    )
    .bind(date, host, MAX_DISTINCT_PER_DAY, OTHER, where.country, where.region, n);
}

/** One statement: add `n` to a site-level count (feature use). */
function countStatement(d1: D1Database, date: string, c: Count, n: number): D1PreparedStatement {
  return d1
    .prepare(
      `INSERT INTO analytics_daily (${COUNT_KEY}, count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (${COUNT_KEY}) DO UPDATE SET count = analytics_daily.count + excluded.count`,
    )
    .bind(
      date,
      c.itemId ?? '',
      c.metric,
      c.detail ?? '',
      c.country ?? '',
      c.region ?? '',
      c.referrerHost ?? '',
      n,
    );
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
 * A page opened from outside the site (ANL-04), written at once: the
 * referring host only, or '' for none. Past MAX_DISTINCT_PER_DAY different
 * hosts in a day, new ones count as OTHER, so junk referrers can't grow the
 * table without bound. The beacon uses {@link queueVisit} instead (batched).
 */
export async function recordVisit(
  d1: D1Database,
  host: string,
  where: Where,
  now: Date = new Date(),
): Promise<void> {
  await visitStatement(d1, dayOf(now), host, where, 1).run();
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
  // One statement: count it under its own name if it's already there today
  // or there's room for another, otherwise under OTHER.
  await d1
    .prepare(
      `INSERT INTO search_misses (date, term, count)
       SELECT ?1,
              CASE WHEN EXISTS(SELECT 1 FROM search_misses WHERE date = ?1 AND term = ?2)
                     OR (SELECT count(*) FROM search_misses WHERE date = ?1) < ?3
                   THEN ?2 ELSE ?4 END,
              1
       ON CONFLICT (date, term) DO UPDATE SET count = count + excluded.count`,
    )
    .bind(dayOf(now), term, MAX_DISTINCT_PER_DAY, OTHER)
    .run();
}

const FILTER_KINDS: ReadonlyArray<[string, (p: URLSearchParams) => boolean]> = [
  ['category', (p) => p.has('cat')],
  ['tag', (p) => p.has('tag')],
  ['date', (p) => p.has('from') || p.has('to')],
  ['field', (p) => [...p.keys()].some((k) => k.startsWith('f.'))],
];
const SORTS = new Set(['newest', 'oldest', 'title', 'title-desc', 'category', 'best']);

/** The step of "Surprise me" that picks the item, and the one its limit is on. */
const SURPRISE_PICK = /^\/shuffle\/[^/]+$/;

/**
 * The feature use a request shows, from its address and answer alone: only
 * for GET page loads a browser navigated to (not HEAD, and no fetches but the
 * Surprise me button's), by a user agent that doesn't name itself a bot.
 *
 * Surprise me is counted at /shuffle/{code} only, the step that picks the
 * item: each use passes it exactly once, the first (/shuffle leads there) and
 * every later one, by the button's script (answered 200 with where to go) or
 * without it (a redirect). A refused use answers 429 there and counts nothing.
 */
export function featureUse(request: Request, status: number): Count[] {
  if (request.method !== 'GET') return [];
  if (isLikelyBot(request.headers.get('user-agent'))) return [];
  const url = new URL(request.url);
  const path = url.pathname;
  const navigated = request.headers.get('sec-fetch-mode') === 'navigate';
  if (SURPRISE_PICK.test(path)) {
    const byScript =
      request.headers.get(SURPRISE_HEADER) === '1' &&
      request.headers.get('sec-fetch-site') === 'same-origin';
    return (byScript && status === 200) || (navigated && status === 302)
      ? [{ metric: 'surprise' }]
      : [];
  }
  if (!navigated) return [];
  const p = url.searchParams;
  const ok = status >= 200 && status < 300;
  const out: Count[] = [];

  if (path.startsWith('/embed/item/') && ok) out.push({ metric: 'embed', detail: 'item' });
  else if (path.startsWith('/embed/category/') && ok)
    out.push({ metric: 'embed', detail: 'category' });
  else if (path === '/contact' && ok && p.has('photo')) out.push({ metric: 'ask_photo' });
  else if (
    ok &&
    (path === '/' || path === '/search' || /^\/category\/[^/]+$/.test(path)) &&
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
 * Counts the feature use a finished request shows. Called after the answer is ready (waitUntil), so
 * it never slows a page; failures are the caller's to log. The counts join
 * this instance's batch (see {@link queueCounts}); the promise settles once
 * the batch they joined has been written, so the caller's waitUntil keeps the
 * instance alive until then.
 */
export async function recordRequest(
  d1: D1Database,
  request: Request,
  status: number,
  now: Date = new Date(),
  /**
   * Asked only when there is something to write; false writes nothing. The
   * pipeline passes a per-visitor rate limit, so a flood of made-up page
   * loads can't turn into a flood of database writes (M6 review).
   */
  allowed: () => Promise<boolean> = () => Promise.resolve(true),
): Promise<void> {
  const counts = featureUse(request, status);
  if (counts.length === 0 || !(await allowed())) return;
  await queueCounts(
    d1,
    counts.map((c) => ({ kind: 'count', count: c })),
    now,
  );
}

// ------------------------------------------------------------- the batch

/** The most item views one beacon may carry (scripts/beacon.ts sends at most this many). */
export const BEACON_MAX_VIEWS = 20;

/** One count waiting in this instance's batch. */
export type QueuedCount =
  | { kind: 'view'; slug: string; where: Where }
  | { kind: 'visit'; host: string; where: Where }
  | { kind: 'count'; count: Count };

/**
 * How long the first count waits for others before the batch is written.
 * A few seconds: long enough to merge a spike's views into one D1 request per
 * instance, short enough to stay well inside the 30 seconds Cloudflare keeps
 * an instance alive for work after an answer (`waitUntil`).
 */
export const ANALYTICS_FLUSH_MS = 3_000;
/**
 * Different counts held at once. Past it the batch is written at once; a
 * D1 batch of this many statements stays far below the 1,000 queries one
 * request may make.
 */
export const ANALYTICS_MAX_PENDING = 300;

let flushMs = ANALYTICS_FLUSH_MS;
/** Pending counts by what they count (date and key), with how many. */
let pending = new Map<string, { date: string; count: QueuedCount; n: number }>();
let pendingDb: D1Database | null = null;
/** When the pending batch began (wall clock), and which batch it is. */
let pendingSince = 0;
let batchNumber = 0;

/** Tests: how long the batch waits (0 writes each call's counts at once). */
export function setAnalyticsFlushDelayForTests(ms: number): void {
  flushMs = ms;
}

/** Tests: forget the pending counts and go back to the normal delay. */
export function resetAnalyticsBatchForTests(): void {
  pending = new Map();
  pendingDb = null;
  pendingSince = 0;
  flushMs = ANALYTICS_FLUSH_MS;
}

function keyOf(date: string, c: QueuedCount): string {
  switch (c.kind) {
    case 'view':
      return JSON.stringify([date, 'v', c.slug, c.where.country, c.where.region]);
    case 'visit':
      return JSON.stringify([date, 's', c.host, c.where.country, c.where.region]);
    case 'count': {
      const k = c.count;
      return JSON.stringify([
        date,
        'c',
        k.metric,
        k.itemId ?? '',
        k.detail ?? '',
        k.country ?? '',
        k.region ?? '',
        k.referrerHost ?? '',
      ]);
    }
  }
}

function statementFor(d1: D1Database, date: string, c: QueuedCount, n: number) {
  switch (c.kind) {
    case 'view':
      return viewStatement(d1, date, c.slug, c.where, n);
    case 'visit':
      return visitStatement(d1, date, c.host, c.where, n);
    case 'count':
      return countStatement(d1, date, c.count, n);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Adds counts to this instance's batch. The first count of a batch makes it
 * due {@link ANALYTICS_FLUSH_MS} later; the same count again only adds to its
 * number. Each caller then waits until the batch it joined is due and writes
 * it, unless another caller already has (or it filled up and was written at
 * once). Only the pending counts are shared between requests, never a
 * promise: each request waits on its own timer and does its own I/O, as
 * Cloudflare's runtime expects. The promise settles after that, so a caller
 * that hands it to `waitUntil` keeps the instance alive for the write. A
 * failed write is logged and its counts are lost. Never rejects.
 */
export async function queueCounts(
  d1: D1Database,
  counts: readonly QueuedCount[],
  now: Date = new Date(),
): Promise<void> {
  const date = dayOf(now);
  let added = false;
  for (const c of counts) {
    if (c.kind === 'view' && !validSlug(c.slug)) continue;
    const key = keyOf(date, c);
    if (pending.size === 0) pendingSince = Date.now();
    const known = pending.get(key);
    if (known) known.n++;
    else pending.set(key, { date, count: c, n: 1 });
    added = true;
  }
  if (!added) return;
  pendingDb = d1;
  const mine = batchNumber;
  if (pending.size < ANALYTICS_MAX_PENDING) {
    await sleep(Math.max(0, pendingSince + flushMs - Date.now()));
  }
  if (batchNumber === mine) await writeBatch();
}

/** Writes everything pending as one D1 batch. Never rejects. */
async function writeBatch(): Promise<void> {
  const batch = pending;
  const d1 = pendingDb;
  pending = new Map();
  pendingSince = 0;
  batchNumber++;
  if (!d1 || batch.size === 0) return;
  try {
    await d1.batch([...batch.values()].map((p) => statementFor(d1, p.date, p.count, p.n)));
  } catch (err) {
    logEvent('warn', 'analytics_batch_not_written', {
      counts: batch.size,
      error: err instanceof Error ? err.name : 'error',
    });
  }
}

/** A view of a public item, from the beacon: batched ({@link queueCounts}). */
export function queueView(d1: D1Database, slug: string, where: Where, now?: Date): Promise<void> {
  return queueCounts(d1, [{ kind: 'view', slug, where }], now);
}

/** A visit from another site, from the beacon: batched ({@link queueCounts}). */
export function queueVisit(d1: D1Database, host: string, where: Where, now?: Date): Promise<void> {
  return queueCounts(d1, [{ kind: 'visit', host, where }], now);
}
