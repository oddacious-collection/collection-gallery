/**
 * When each public page last changed, and telling search engines about it
 * (Train 18, D-219, D-220).
 *
 * Once an hour (the admin Worker's hourly job) `recordPublicChanges` looks at
 * what every public page shows and compares it with what it showed at the last
 * look. A page whose visible content differs gets the current time as its date
 * (the sitemap's `<lastmod>`), and an item's address is marked to be told to
 * search engines. `tellSearchEngines` then sends the marked addresses, all in
 * one request, to IndexNow (Bing, and the engines it shares them with).
 *
 * Why a comparison once an hour rather than a note at every save:
 * - it sees what a visitor sees, whatever changed it (an edit, a bulk job, an
 *   import, a renamed category), and an admin-only edit changes nothing in it,
 *   so it can't move a date;
 * - an edit undone within the hour, or saved with nothing new, isn't a change;
 * - nothing here runs during a save, so a slow or failed answer from a search
 *   engine can't slow or stop one;
 * - each address is sent once an hour at most, however often it was edited.
 *
 * INV-1: every row and every address comes from the public layer's own
 * queries, which select publicly visible items only. An item that was never
 * public never gets a row, so it can't be sent. A row whose page is no longer
 * public is kept, address only, until search engines are told to look again
 * (they find the ordinary 404), then deleted. Only addresses are sent: no
 * title, no reason, nothing about the item.
 *
 * Only production sends anything. Staging, local runs and tests record dates
 * but never call out (checked here, where the request is made).
 *
 * Only the admin Worker may import this module.
 */
import { drizzle } from 'drizzle-orm/d1';
import type { EnvironmentName } from '../config.ts';
import { logEvent } from '../errors.ts';
import { INDEXNOW_KEY } from '../indexnow-key.ts';
import {
  allPublicItemDetails,
  categoryTrail,
  listPublicCategories,
  listSitemap,
  sitemapPaths,
  type PublicItemDetail,
} from '../public/catalog.ts';
import { renderMarkdown } from '../public/markdown.ts';
import { audit, run } from './db-util.ts';
import { DomainError } from './domain-error.ts';

export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';
/** IndexNow takes at most this many addresses in one request. */
const MAX_URLS = 10_000;
const TIMEOUT_MS = 10_000;
/** "Every page" can be sent again after this long (repeats count as spam there). */
const ALL_AGAIN_MS = 24 * 3_600_000;

/**
 * The version of what a fingerprint covers. Raise it when the code below
 * changes what goes in: pages are then looked at afresh, without a new date
 * and without telling anyone, because the pages themselves didn't change.
 */
const FINGERPRINT_VERSION = '1';

async function fingerprint(shown: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(shown));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${FINGERPRINT_VERSION}:${hex}`;
}

/**
 * What a visitor sees on an item's page that is the item's own: not the
 * "More like this" row, the previous/next links or the site's name, which
 * change with other items and settings.
 */
function shownOnItem(item: PublicItemDetail): unknown {
  return [
    item.title,
    renderMarkdown(item.description, { headingBase: 3 }),
    item.postedAt,
    item.creditYear,
    item.media.map((m) => [
      m.alt,
      // A photo made again has a new address, which search engines must fetch.
      m.sources.at(-1)?.key ?? '',
      m.video ? [m.video.key, m.video.captions] : null,
    ]),
    item.fields.map((f) => [f.label, f.type, f.values]),
    item.categories.map((c) => c.trail.map((s) => [s.slug, s.name])),
    item.tagLinks.map((t) => [t.slug, t.name]),
    [item.license.label, item.license.url],
  ];
}

/** Every public page this module dates, with its fingerprint, by path. */
async function currentPages(d1: D1Database): Promise<Map<string, string>> {
  const [items, categories] = await Promise.all([
    allPublicItemDetails(d1),
    listPublicCategories(d1),
  ]);
  const pages: Array<[string, unknown]> = [];
  // An item is listed in each of its categories and in every one above them.
  const listedIn = new Map<string, Array<[string, string]>>();
  for (const item of items) {
    pages.push([`/item/${item.slug}`, shownOnItem(item)]);
    const slugs = new Set(item.categories.flatMap((c) => c.trail.map((s) => s.slug)));
    for (const slug of slugs) {
      const list = listedIn.get(slug) ?? [];
      list.push([item.slug, item.title]);
      listedIn.set(slug, list);
    }
  }
  for (const c of categories) {
    pages.push([
      `/category/${c.slug}`,
      [
        c.name,
        renderMarkdown(c.description),
        categoryTrail(categories, c.slug),
        categories.filter((s) => s.parentSlug === c.slug).map((s) => [s.slug, s.name, s.itemCount]),
        listedIn.get(c.slug) ?? [],
      ],
    ]);
  }
  pages.push(['/', items.map((i) => [i.slug, i.title])]);
  pages.push(['/collections', categories.map((c) => [c.slug, c.name, c.parentSlug, c.itemCount])]);
  return new Map(
    await Promise.all(
      pages.map(async ([path, shown]) => [path, await fingerprint(shown)] as const),
    ),
  );
}

const isItem = (path: string) => /^\/item\/[a-z0-9-]+$/.test(path);

interface PageRow {
  path: string;
  fingerprint: string;
  changed_at: string | null;
  pending: number;
  gone: number;
}

export interface ChangesRecorded {
  /** False when nothing public changed since the last look (one small read). */
  looked: boolean;
  /** Pages with a new date. */
  changed: number;
  /** Pages that are no longer public. */
  gone: number;
}

/**
 * Compares every public page with the last look and records what changed.
 * `tell`: mark changed items to be told to search engines (production).
 *
 * The first look ever only notes how things are: no dates (nobody knows when
 * those pages last changed, and the sitemap must not guess) and nobody told.
 */
export async function recordPublicChanges(
  d1: D1Database,
  opts: { tell: boolean; now?: Date },
): Promise<ChangesRecorded> {
  const [state, counter] = await d1.batch<{ v: string | null }>([
    d1.prepare('SELECT seen_version AS v FROM search_engine_state WHERE id = 1'),
    d1.prepare('SELECT CAST(version AS TEXT) AS v FROM public_version WHERE id = 1'),
  ]);
  const seen = state?.results[0]?.v ?? null;
  const version = counter?.results[0]?.v ?? null;
  if (version === null) throw new Error('public_version row missing');
  if (seen === version) return { looked: false, changed: 0, gone: 0 };

  const at = (opts.now ?? new Date()).toISOString();
  const first = seen === null;
  const pages = await currentPages(d1);
  const { results: rows } = await d1
    .prepare('SELECT path, fingerprint, changed_at, pending, gone FROM public_pages')
    .all<PageRow>();
  const before = new Map(rows.map((r) => [r.path, r]));

  const write: PageRow[] = [];
  let changed = 0;
  for (const [path, now] of pages) {
    const old = before.get(path);
    if (old && !old.gone) {
      if (old.fingerprint === now) continue;
      if (old.fingerprint.split(':')[0] !== FINGERPRINT_VERSION) {
        write.push({ ...old, fingerprint: now });
        continue;
      }
    }
    const isChange = !first;
    if (isChange) changed++;
    write.push({
      path,
      fingerprint: now,
      changed_at: isChange ? at : null,
      pending: isChange && opts.tell && isItem(path) ? 1 : 0,
      gone: 0,
    });
  }
  const remove: string[] = [];
  let gone = 0;
  for (const old of rows) {
    if (pages.has(old.path) || old.gone) continue;
    gone++;
    if (opts.tell && isItem(old.path)) write.push({ ...old, pending: 1, gone: 1 });
    else remove.push(old.path);
  }

  // One bound value (a JSON array) however many pages there are; all of it,
  // with the new state, in one transaction.
  await d1.batch([
    d1
      .prepare(
        `INSERT INTO public_pages (path, fingerprint, changed_at, pending, gone)
         SELECT j.value ->> 'path', j.value ->> 'fingerprint', j.value ->> 'changed_at',
                j.value ->> 'pending', j.value ->> 'gone'
         FROM json_each(?) AS j WHERE true
         ON CONFLICT (path) DO UPDATE SET fingerprint = excluded.fingerprint,
           changed_at = excluded.changed_at, pending = excluded.pending, gone = excluded.gone`,
      )
      .bind(JSON.stringify(write)),
    d1
      .prepare('DELETE FROM public_pages WHERE path IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(remove)),
    d1
      .prepare(
        `INSERT INTO search_engine_state (id, seen_version) VALUES (1, ?)
         ON CONFLICT (id) DO UPDATE SET seen_version = excluded.seen_version`,
      )
      .bind(version),
  ]);
  return { looked: true, changed, gone };
}

export interface IndexNowConfig {
  ENVIRONMENT: EnvironmentName;
  PUBLIC_ORIGIN: string;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * One request to IndexNow. Returns `ok`, or why it failed; never throws. The
 * only place that calls out, and only from production.
 */
async function send(config: IndexNowConfig, paths: string[], doFetch: Fetch): Promise<string> {
  if (config.ENVIRONMENT !== 'production') return 'not_production';
  try {
    const res = await doFetch(INDEXNOW_ENDPOINT, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host: new URL(config.PUBLIC_ORIGIN).host,
        key: INDEXNOW_KEY,
        urlList: paths.map((p) => `${config.PUBLIC_ORIGIN}${p}`),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    // 202: received, the key is still being checked (the first time).
    return res.status === 200 || res.status === 202 ? 'ok' : `http_${res.status}`;
  } catch (err) {
    return err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'unreachable';
  }
}

/** Notes what was sent; on success, those addresses are no longer waiting. */
async function noteTold(
  d1: D1Database,
  result: string,
  told: Array<Pick<PageRow, 'path' | 'fingerprint'>>,
  count: number,
  now: Date,
): Promise<void> {
  const ok = result === 'ok';
  const sent = JSON.stringify(told.map((r) => `${r.path} ${r.fingerprint}`));
  await d1.batch([
    d1
      .prepare(
        `INSERT INTO search_engine_state (id, last_result, told_at, told_count)
         VALUES (1, ?1, ?2, ?3)
         ON CONFLICT (id) DO UPDATE SET last_result = excluded.last_result,
           told_at = coalesce(excluded.told_at, search_engine_state.told_at),
           told_count = coalesce(excluded.told_count, search_engine_state.told_count)`,
      )
      .bind(result, ok ? now.toISOString() : null, ok ? count : null),
    // Only as it was when sent: a page that changed meanwhile still waits.
    ...(ok
      ? [
          d1
            .prepare(
              `DELETE FROM public_pages WHERE gone = 1
                 AND path || ' ' || fingerprint IN (SELECT value FROM json_each(?))`,
            )
            .bind(sent),
          d1
            .prepare(
              `UPDATE public_pages SET pending = 0 WHERE pending = 1 AND gone = 0
                 AND path || ' ' || fingerprint IN (SELECT value FROM json_each(?))`,
            )
            .bind(sent),
        ]
      : []),
  ]);
}

/**
 * Tells search engines about the items waiting, in one request. A failure is
 * noted and logged; the addresses wait for the next hour.
 */
export async function tellSearchEngines(
  d1: D1Database,
  config: IndexNowConfig,
  opts: { fetch?: Fetch; now?: Date } = {},
): Promise<{ sent: number; result: string }> {
  if (config.ENVIRONMENT !== 'production') return { sent: 0, result: 'not_production' };
  const { results } = await d1
    .prepare('SELECT path, fingerprint FROM public_pages WHERE pending = 1 ORDER BY path LIMIT ?')
    .bind(MAX_URLS)
    .all<Pick<PageRow, 'path' | 'fingerprint'>>();
  const rows = results.filter((r) => isItem(r.path));
  if (rows.length === 0) return { sent: 0, result: 'nothing' };
  const paths = rows.map((r) => r.path);
  const result = await send(config, paths, opts.fetch ?? ((u, i) => fetch(u, i)));
  await noteTold(d1, result, rows, rows.length, opts.now ?? new Date());
  if (result !== 'ok') logEvent('warn', 'indexnow_failed', { result, waiting: rows.length });
  return { sent: result === 'ok' ? rows.length : 0, result };
}

/** The hourly job: look, then tell. */
export async function searchEnginesHourly(
  d1: D1Database,
  config: IndexNowConfig,
  opts: { fetch?: Fetch; now?: Date } = {},
): Promise<void> {
  await recordPublicChanges(d1, {
    tell: config.ENVIRONMENT === 'production',
    ...(opts.now ? { now: opts.now } : {}),
  });
  await tellSearchEngines(d1, config, opts);
}

/**
 * Sends every address in the sitemap at once: for the first time, or after a
 * change to every page. The owner presses the button (Settings); never automatic.
 */
export async function tellAboutEveryPage(
  d1: D1Database,
  config: IndexNowConfig,
  actor: string,
  opts: { fetch?: Fetch; now?: Date } = {},
): Promise<{ sent: number }> {
  if (config.ENVIRONMENT !== 'production') {
    throw new DomainError('conflict', { reason: 'search_engines_live_only' });
  }
  const now = opts.now ?? new Date();
  const status = await searchEngineStatus(d1);
  if (status.allToldAt && now.getTime() - Date.parse(status.allToldAt) < ALL_AGAIN_MS) {
    throw new DomainError('conflict', { reason: 'search_engines_told_today' });
  }
  const [data, waiting] = await Promise.all([
    listSitemap(d1),
    d1
      .prepare('SELECT path, fingerprint FROM public_pages WHERE pending = 1 AND gone = 0')
      .all<Pick<PageRow, 'path' | 'fingerprint'>>(),
  ]);
  const paths = sitemapPaths(data)
    .map((p) => p.path)
    .slice(0, MAX_URLS);
  const result = await send(config, paths, opts.fetch ?? ((u, i) => fetch(u, i)));
  const sent = new Set(paths);
  await noteTold(
    d1,
    result,
    waiting.results.filter((r) => sent.has(r.path)),
    paths.length,
    now,
  );
  if (result !== 'ok') {
    logEvent('warn', 'indexnow_failed', { result, waiting: paths.length });
    throw new DomainError('conflict', { reason: 'search_engines_refused' });
  }
  const db = drizzle(d1);
  const at = now.toISOString();
  await d1.prepare('UPDATE search_engine_state SET all_told_at = ? WHERE id = 1').bind(at).run();
  await run(db, [
    audit(db, 'settings', actor, 'search_engines.all', 'site', { addresses: paths.length }, at),
  ]);
  return { sent: paths.length };
}

export interface SearchEngineStatus {
  /** When search engines last took addresses, and how many. */
  toldAt: string | null;
  toldCount: number;
  allToldAt: string | null;
  /** The last attempt failed (its addresses still wait). */
  failed: boolean;
  waiting: number;
}

/** For the Settings page. */
export async function searchEngineStatus(d1: D1Database): Promise<SearchEngineStatus> {
  const row = await d1
    .prepare(
      `SELECT s.told_at AS toldAt, s.told_count AS toldCount, s.all_told_at AS allToldAt,
              s.last_result AS lastResult,
              (SELECT count(*) FROM public_pages WHERE pending = 1) AS waiting
       FROM (SELECT 1 AS id) one LEFT JOIN search_engine_state s ON s.id = one.id`,
    )
    .first<{
      toldAt: string | null;
      toldCount: number | null;
      allToldAt: string | null;
      lastResult: string | null;
      waiting: number;
    }>();
  return {
    toldAt: row?.toldAt ?? null,
    toldCount: row?.toldCount ?? 0,
    allToldAt: row?.allToldAt ?? null,
    failed: (row?.lastResult ?? 'ok') !== 'ok',
    waiting: row?.waiting ?? 0,
  };
}
