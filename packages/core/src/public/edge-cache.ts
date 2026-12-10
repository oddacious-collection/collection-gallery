/**
 * Edge caching inside the public Worker (D-45, D-113 (6), M7 step 5).
 *
 * Cloudflare's Cache API, called from our own code, rather than the newer
 * Workers Cache (where a hit never reaches the Worker). So every request
 * still runs the Worker: it is noted in the request log (seclog.ts), and a
 * media file's visibility is checked on every request, cached or not
 * (media.ts). Only the file's bytes come from the cache.
 *
 * Pages are kept for at most `ttl` seconds (≤ 60, EDGE_CACHE_MAX_SECONDS),
 * so hiding an item reaches every page within the AC's 60 s without a purge
 * credential (`cache.delete` would only clear one data centre anyway). The
 * age is checked here too, from a note on the stored copy, so the limit
 * holds even if Cloudflare kept a copy longer than asked.
 *
 * What is stored: only an answer our own code gave to an anonymous GET, with
 * status 200, no cookie, no refusing rule (`x-cg-rule`), and nothing in its
 * Cache-Control that forbids keeping it (pages that must stay live already
 * say `no-store`: search, feed, embeds, slideshow, contact, Surprise me,
 * likes, the sitemap). Pages are also limited to an allowlist of paths. The
 * public site shows the same page to everyone (nothing depends on cookies or
 * on who is asking), so one stored copy per address is right for every
 * visitor. Security headers and CORS are added after the cache, on the way
 * out, so a stored copy never carries stale ones.
 *
 * Any failure of the cache (missing, throwing, full) means the request is
 * served live, as before M7.
 *
 * Staging can't exercise this: the Cache API does nothing on `workers.dev`
 * and behind Access. It is first tested on production, behind or after its
 * temporary Access application (see PROGRESS, M7 step 5).
 */
import { logEvent } from '../errors.ts';

/** On a stored page only: when it was stored (milliseconds since 1970). */
export const EDGE_STORED_HEADER = 'x-cg-edge-stored';
/** On a stored page only: the app's own Cache-Control, given back on the way out. */
export const EDGE_CC_HEADER = 'x-cg-edge-cc';

export interface EdgeCache {
  cache: Cache;
  /** Seconds a copy may be served, 1 to 60. */
  ttl: number;
  /** Stores happen after the answer has gone (ExecutionContext.waitUntil). */
  waitUntil: (promise: Promise<unknown>) => void;
  /** The clock (tests). */
  now?: () => number;
}

/** The data centre's cache, or null where the runtime has none. */
export function defaultCache(): Cache | null {
  try {
    return typeof caches === 'undefined' ? null : caches.default;
  } catch {
    return null;
  }
}

/** An edge cache for this request, or null when caching is off (no ttl, or no Cache API). */
export function edgeCacheFor(
  ttl: number | undefined,
  waitUntil: EdgeCache['waitUntil'],
  cache: Cache | null = defaultCache(),
): EdgeCache | null {
  if (!cache || !ttl || ttl < 1) return null;
  return { cache, ttl, waitUntil };
}

/**
 * Pages that may be kept at the edge. An allowlist, so a new page stays live
 * until someone decides otherwise. Their query strings are part of the key.
 */
const PAGE_PATHS = new Set([
  '/',
  '/collections',
  '/about',
  '/privacy',
  '/using-photos',
  '/robots.txt',
  '/rss.xml',
  '/.well-known/security.txt',
]);
const PAGE_PREFIXES = ['/item/', '/category/'];

export function pageCacheable(path: string): boolean {
  return PAGE_PATHS.has(path) || PAGE_PREFIXES.some((p) => path.startsWith(p));
}

/** May this answer be stored for everyone? (See the module comment.) */
export function storable(response: Response, rule: string): boolean {
  if (rule !== '' || response.status !== 200) return false;
  if (response.headers.has('set-cookie')) return false;
  const cc = (response.headers.get('cache-control') ?? '').toLowerCase();
  return !/\b(no-store|no-cache|private)\b/.test(cc);
}

/**
 * The cache key: the address alone, so a visitor's headers (cookies,
 * conditional or range headers) never pick or shape a stored copy.
 */
function keyFor(url: string, headers?: HeadersInit): Request {
  return new Request(url, headers ? { method: 'GET', headers } : { method: 'GET' });
}

/**
 * A media file's key: host and path only. File addresses never carry a
 * query, so one added by a visitor can't make a fresh copy to fetch and
 * store each time (M7 review: cache-busting large files to exhaust memory).
 */
function fileUrl(url: string): string {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
}

/** Files being stored by this instance now: one store per file at a time. */
const storing = new Set<string>();

function cacheFailed(err: unknown, op: string): null {
  logEvent('warn', 'edge_cache_failed', { op, error: err instanceof Error ? err.name : 'error' });
  return null;
}

/** A stored copy of this page, younger than the ttl, ready to serve; otherwise null. */
export async function cachedPage(edge: EdgeCache, request: Request): Promise<Response | null> {
  if (request.method !== 'GET') return null;
  let hit: Response | undefined;
  try {
    hit = await edge.cache.match(keyFor(request.url));
  } catch (err) {
    return cacheFailed(err, 'match');
  }
  if (!hit) return null;
  const stored = Number(hit.headers.get(EDGE_STORED_HEADER));
  const now = edge.now?.() ?? Date.now();
  // Too old, or no (or a future) note: never trust it; it is replaced below.
  if (
    !Number.isFinite(stored) ||
    stored <= 0 ||
    now - stored > edge.ttl * 1000 ||
    stored > now + 5000
  ) {
    await hit.body?.cancel().catch(() => undefined);
    return null;
  }
  const out = new Response(hit.body, hit);
  const own = out.headers.get(EDGE_CC_HEADER) ?? '';
  out.headers.delete(EDGE_STORED_HEADER);
  out.headers.delete(EDGE_CC_HEADER);
  if (own) out.headers.set('cache-control', own);
  else out.headers.delete('cache-control');
  return out;
}

/**
 * Stores a copy of `response` (the app's answer, before security headers)
 * after the answer has gone, if it may be stored. Returns the response to
 * send, whose body is untouched.
 */
export function storePage(
  edge: EdgeCache,
  request: Request,
  response: Response,
  rule: string,
): Response {
  if (request.method !== 'GET' || !storable(response, rule) || !response.body) return response;
  let copy: Response;
  try {
    copy = response.clone();
  } catch (err) {
    cacheFailed(err, 'clone');
    return response;
  }
  const headers = new Headers(copy.headers);
  headers.set(EDGE_CC_HEADER, headers.get('cache-control') ?? '');
  headers.set(EDGE_STORED_HEADER, String(edge.now?.() ?? Date.now()));
  headers.set('cache-control', `public, max-age=${edge.ttl}`);
  edge.waitUntil(
    edge.cache
      .put(keyFor(request.url), new Response(copy.body, { status: 200, headers }))
      .catch((err: unknown) => cacheFailed(err, 'put')),
  );
  return response;
}

/**
 * Media (media.ts): a stored copy of this file answering the visitor's own
 * range and conditional headers (the Cache API turns them into 206 and 304),
 * or null. Called only after the file's visibility was checked.
 */
export async function cachedFile(edge: EdgeCache, request: Request): Promise<Response | null> {
  if (request.method !== 'GET') return null;
  const headers: Record<string, string> = {};
  for (const name of ['range', 'if-none-match']) {
    const v = request.headers.get(name);
    if (v !== null) headers[name] = v;
  }
  try {
    return (await edge.cache.match(keyFor(fileUrl(request.url), headers))) ?? null;
  } catch (err) {
    return cacheFailed(err, 'match');
  }
}

/**
 * Media: stores a whole file (bytes already read) for `ttl` seconds after
 * the answer has gone. `headers` are the file's own (type, length, ETag).
 */
export function storeFile(
  edge: EdgeCache,
  request: Request,
  body: ReadableStream,
  headers: Headers,
): void {
  const url = fileUrl(request.url);
  if (storing.has(url)) {
    void body.cancel();
    return;
  }
  storing.add(url);
  const stored = new Headers(headers);
  stored.set('cache-control', `public, max-age=${edge.ttl}`);
  edge.waitUntil(
    new Response(body)
      .arrayBuffer()
      .then((bytes) =>
        edge.cache.put(keyFor(url), new Response(bytes, { status: 200, headers: stored })),
      )
      .catch((err: unknown) => cacheFailed(err, 'put'))
      .finally(() => storing.delete(url)),
  );
}
