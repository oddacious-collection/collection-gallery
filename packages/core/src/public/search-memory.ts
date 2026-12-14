/**
 * Remembered searches (R-14, D-131's open question). A search's result list
 * is kept for a few minutes in Cloudflare's Cache API (the data centre's
 * cache: free, nothing to set up), so paging through results, following them
 * item by item, the feed and the slideshow reuse it instead of searching
 * again. Only a search that isn't remembered counts against the visitor's
 * search limit (D-105); before this, search words in an item, feed or
 * slideshow address ran the search with no limit at all.
 *
 * The Cache API does nothing on workers.dev and behind Access (staging, and
 * production before launch), so "remembered" has a second half that works
 * everywhere: the visitor's own limiter keeps the keys of the searches they
 * ran in the last few minutes and doesn't count those again
 * (visitor-limit.ts). There, each page still runs the search (the database
 * work R-14 also saves), but nothing goes unlimited.
 *
 * What is kept, and where:
 * - the key is a SHA-256 of the normalized search (words as the search
 *   engine sees them, category, filters, sort): the visitor's words are not
 *   stored, and nothing about the visitor is;
 * - the value is the list of matching PUBLIC items' internal IDs, nothing
 *   else. It is never sent to anyone: no route serves these keys (the edge
 *   cache answers only allowlisted page paths and /media/), and every use
 *   rechecks each item is still public (catalog.ts `liveIds`), so an item
 *   hidden a second ago is gone at once;
 * - kept for SEARCH_MEMORY_SECONDS, checked here from a note on the stored
 *   copy too, in case Cloudflare keeps it longer.
 *
 * Where there is no Cache API (or it fails, or does nothing), every page
 * runs its search, and the limiter's half decides what counts.
 */
import { logEvent } from '../errors.ts';
import { searchResultIds, toFtsQuery, type ListContext } from './catalog.ts';
import type { PublicReadDb } from './read-session.ts';

/** How long a search's result list is remembered. */
export const SEARCH_MEMORY_SECONDS = 300;

/** Where remembered lists live: a path no route serves, on the site's own origin. */
const MEMORY_PATH = '/__search-memory/v1/';
const STORED_HEADER = 'x-cg-search-stored';

export interface SearchMemoryDeps {
  /** The data centre's cache, or null where there is none. */
  cache: Cache | null;
  /** The site's origin (e.g. https://example.com), for the cache key. */
  origin: string;
  /**
   * Asks the visitor's search limit about this search (by key: a SHA-256 of
   * the normalized search). The limiter counts it unless this visitor ran it
   * in the last few minutes (visitor-limit.ts `isRecentSearch`): that half
   * works even where the Cache API does nothing (staging, behind Access).
   */
  allowed: (key: string) => Promise<boolean>;
  /** The clock (tests). */
  now?: () => number;
}

export type RememberedSearch =
  | {
      ok: true;
      /** The context, with its result list attached when it is a search. */
      context: ListContext;
      /** This request ran the search (it wasn't remembered at the edge). */
      ran: boolean;
    }
  /** Not remembered, and the visitor is over the search limit. */
  | { ok: false };

/**
 * The normalized search a list stands for, or null when it isn't a search
 * (or has no words). Search words are compared as the engine sees them, so
 * "Iron", "iron " and "IRON!" are one search.
 */
export function searchSignature(ctx: ListContext): string | null {
  if (ctx.kind !== 'search') return null;
  const match = toFtsQuery(ctx.q);
  if (!match) return null;
  const f = ctx.filters ?? {};
  const sorted = (values: string[] | undefined) => [...(values ?? [])].sort();
  return JSON.stringify([
    1,
    match.toLowerCase(),
    ctx.category ?? '',
    sorted(f.categories),
    sorted(f.tags),
    f.from ?? '',
    f.to ?? '',
    [...(f.fields ?? [])]
      .map((x) => [x.key, x.value ?? null, x.min ?? null, x.max ?? null])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ctx.sort ?? 'best',
  ]);
}

/** The search's key: a SHA-256 of its signature, as 64 hex digits. */
export async function searchKey(signature: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function recall(cache: Cache, key: string, now: number): Promise<string[] | null> {
  try {
    const hit = await cache.match(key);
    if (!hit) return null;
    const at = Number(hit.headers.get(STORED_HEADER));
    if (!Number.isFinite(at) || now - at > SEARCH_MEMORY_SECONDS * 1000 || now < at) return null;
    const body = (await hit.json()) as { ids?: unknown };
    if (!Array.isArray(body.ids) || !body.ids.every((id) => typeof id === 'string')) return null;
    return body.ids;
  } catch (err) {
    logEvent('warn', 'search_memory_failed', {
      op: 'match',
      error: err instanceof Error ? err.name : 'error',
    });
    return null;
  }
}

async function remember(cache: Cache, key: string, ids: string[], now: number): Promise<void> {
  try {
    await cache.put(
      key,
      new Response(JSON.stringify({ ids }), {
        headers: {
          'content-type': 'application/json',
          'cache-control': `max-age=${SEARCH_MEMORY_SECONDS}`,
          [STORED_HEADER]: String(now),
        },
      }),
    );
  } catch (err) {
    logEvent('warn', 'search_memory_failed', {
      op: 'put',
      error: err instanceof Error ? err.name : 'error',
    });
  }
}

/**
 * A list context ready to show (R-14). Not a search: unchanged, nothing
 * counted. A remembered search: its list attached, nothing counted. A new
 * search: counted against the visitor's search limit (unless `count` is
 * false: Surprise me, already limited under its own action), run once,
 * remembered and attached; refused when the visitor is over the limit.
 */
export async function rememberSearch(
  d1: PublicReadDb,
  ctx: ListContext,
  deps: SearchMemoryDeps,
  options: { count?: boolean } = {},
): Promise<RememberedSearch> {
  const signature = searchSignature(ctx);
  if (signature === null) return { ok: true, context: ctx, ran: false };
  const now = (deps.now ?? Date.now)();
  const key = await searchKey(signature);
  const url = `${deps.origin}${MEMORY_PATH}${key}`;
  const known = deps.cache ? await recall(deps.cache, url, now) : null;
  if (known) return { ok: true, context: { ...ctx, searchIds: known }, ran: false };
  if (options.count !== false && !(await deps.allowed(key))) return { ok: false };
  const ids = await searchResultIds(d1, ctx);
  if (deps.cache) await remember(deps.cache, url, ids, now);
  return { ok: true, context: { ...ctx, searchIds: ids }, ran: true };
}
