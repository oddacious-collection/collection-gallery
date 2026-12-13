/**
 * Edge caching inside the public Worker (D-45, D-113 (6), M7 step 5; Train 8
 * lane A2: the change-counter cache).
 *
 * Cloudflare's Cache API, called from our own code, rather than the newer
 * Workers Cache (where a hit never reaches the Worker). So every request
 * still runs the Worker and is noted in the request log (seclog.ts).
 *
 * Copies are kept under the public change counter (public-version.ts): every
 * key includes the counter's value, so when anything public changes, every
 * old copy becomes unreachable at once, in every data centre, as each one
 * learns the new value (about 10–15 s). Every key also includes the
 * deployed Worker's version (the `version_metadata` binding), so a deploy
 * (a fix, a rollback) makes every copy rendered by other code unreachable
 * at once too, and two versions running side by side during a gradual
 * rollout never share a copy. A visitor can never choose or inject
 * a key: it is built here from the counter and the clean address
 * (cache-keys.ts). Nothing is served on a counter value confirmed 60 s ago
 * or more (`edgeCacheFor` returns null then; the pipeline answers with the
 * busy page). A copy is also never served past `ttl` seconds (the ceiling,
 * at most an hour, EDGE_CACHE_MAX_SECONDS), which bounds any trigger bug and
 * keeps things like the footer year fresh; the age is checked here from a
 * note on the stored copy, so the limit holds even if Cloudflare keeps a
 * copy longer than asked.
 *
 * Kept: pages on the allowlist, feed fragments of lists that aren't
 * searches, embeds, the sitemap (cache-keys.ts), and their 404 answers; for
 * media files, the visibility verdict (public with its type, or not public)
 * and, separately, the bytes of files up to EDGE_MEDIA_MAX_BYTES (keyed by
 * the file's address alone: a file's bytes never change, MED-13, and they
 * are only served after a current verdict said "public").
 *
 * What is stored: only an answer our own code gave, with status 200 or 404,
 * no cookie, no refusing rule (`x-cg-rule`), and nothing in its
 * Cache-Control that forbids keeping it (pages that must stay live say
 * `no-store`: search, a search's feed, slideshow, contact, Surprise me,
 * likes, a search over its limit). The public site shows the same page to
 * everyone, so one stored copy per address is right for every visitor.
 * Security headers and CORS are added after the cache, on the way out.
 *
 * Identical renders in flight in one isolate are collapsed (`renderOnce`):
 * one render per key at a time, the others wait and get a copy of its
 * answer, but only if that answer is one that may be stored for everyone;
 * otherwise each renders its own (so nothing per-visitor is ever shared).
 *
 * Any failure of the cache (missing, throwing, full) means the request is
 * served live.
 *
 * Staging can't exercise this: the Cache API does nothing on `workers.dev`
 * and behind Access, and local runs leave EDGE_CACHE_SECONDS unset.
 */
import { logEvent } from '../errors.ts';
import { routeIsCacheable } from './cache-keys.ts';
import { knownPublicVersion, stampUsable, type PublicVersionStamp } from './public-version.ts';

/** On a stored copy only: when it was stored (milliseconds since 1970). */
export const EDGE_STORED_HEADER = 'x-cg-edge-stored';
/** On a stored copy only: the app's own Cache-Control, given back on the way out. */
export const EDGE_CC_HEADER = 'x-cg-edge-cc';
/** On a stored copy only: the answer's status (copies are stored as 200). */
export const EDGE_STATUS_HEADER = 'x-cg-edge-status';
/** Where keys live: a path on the request's own origin that no page uses. */
export const EDGE_KEY_PREFIX = '/.cg-cache/v/';
/**
 * A request waiting for another's render gives up after this and renders its
 * own (the first request may have been cancelled mid-render).
 */
export const EDGE_WAIT_MS = 10_000;
/** Answers bigger than this aren't stored or shared (pages are tens of KB). */
export const EDGE_SHARE_MAX_BYTES = 4 * 1024 * 1024;

export interface EdgeCache {
  cache: Cache;
  /** The ceiling: seconds a copy may be served at most (1 to 3600). */
  ttl: number;
  /** Stores happen after the answer has gone (ExecutionContext.waitUntil). */
  waitUntil: (promise: Promise<unknown>) => void;
  /** The change counter's value the keys are built from. */
  version: string;
  /** The deployed Worker's version id (keys include it); left out in tests. */
  deploy?: string;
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

/**
 * An edge cache for this request, or null when caching is off (no ttl, no
 * Cache API) or when the change counter wasn't confirmed in the last 60 s
 * (INV-1: never serve or store on a stamp that old).
 */
export function edgeCacheFor(
  ttl: number | undefined,
  waitUntil: EdgeCache['waitUntil'],
  cache: Cache | null = defaultCache(),
  stamp: PublicVersionStamp | null = knownPublicVersion(),
  now: () => number = Date.now,
  deploy?: string,
): EdgeCache | null {
  if (!cache || !ttl || ttl < 1) return null;
  if (!stampUsable(stamp, now())) return null;
  return deploy === undefined
    ? { cache, ttl, waitUntil, version: stamp.value, now }
    : { cache, ttl, waitUntil, version: stamp.value, now, deploy };
}

/** The key segment: the Worker's version (when known) and the counter's value. */
function generation(edge: EdgeCache): string {
  const deploy = (edge.deploy ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 64);
  return deploy ? `${deploy}.${edge.version}` : edge.version;
}

/** Pages that may be kept at the edge (cache-keys.ts has the allowlist). */
export function pageCacheable(path: string): boolean {
  return routeIsCacheable(path);
}

/** May this answer be stored for everyone? (See the module comment.) */
export function storable(response: Response, rule: string): boolean {
  if (rule !== '' || (response.status !== 200 && response.status !== 404)) return false;
  if (response.headers.has('set-cookie')) return false;
  const cc = (response.headers.get('cache-control') ?? '').toLowerCase();
  return !/\b(no-store|no-cache|private)\b/.test(cc);
}

/** The key of a page (or 404) for this clean address under the current counter. */
export function pageKey(edge: EdgeCache, url: URL): string {
  return `${url.origin}${EDGE_KEY_PREFIX}${generation(edge)}/page${url.pathname}${url.search}`;
}

/** The key of a media file's visibility verdict under the current counter. */
function verdictKey(edge: EdgeCache, url: string): string {
  const u = new URL(url);
  return `${u.origin}${EDGE_KEY_PREFIX}${generation(edge)}/verdict${u.pathname}`;
}

/** Only our own keys and a GET: a visitor's headers never pick or shape a stored copy. */
function keyFor(url: string, headers?: HeadersInit): Request {
  return new Request(url, headers ? { method: 'GET', headers } : { method: 'GET' });
}

/**
 * A media file's bytes key: host and path only. File addresses never carry a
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

/** A stored copy younger than the ceiling, or null (and an old one is let go). */
async function fresh(edge: EdgeCache, key: string): Promise<Response | null> {
  let hit: Response | undefined;
  try {
    hit = await edge.cache.match(keyFor(key));
  } catch (err) {
    return cacheFailed(err, 'match');
  }
  if (!hit) return null;
  const stored = Number(hit.headers.get(EDGE_STORED_HEADER));
  const now = edge.now?.() ?? Date.now();
  // Too old, or no (or a future) note: never trust it.
  if (
    !Number.isFinite(stored) ||
    stored <= 0 ||
    now - stored > edge.ttl * 1000 ||
    stored > now + 5000
  ) {
    await hit.body?.cancel().catch(() => undefined);
    return null;
  }
  return hit;
}

/** A stored copy of this page (status 200 or 404) under the current counter, ready to serve; otherwise null. */
export async function cachedPage(edge: EdgeCache, url: URL): Promise<Response | null> {
  const hit = await fresh(edge, pageKey(edge, url));
  if (!hit) return null;
  const headers = new Headers(hit.headers);
  const own = headers.get(EDGE_CC_HEADER) ?? '';
  const status = headers.get(EDGE_STATUS_HEADER) === '404' ? 404 : 200;
  headers.delete(EDGE_STORED_HEADER);
  headers.delete(EDGE_CC_HEADER);
  headers.delete(EDGE_STATUS_HEADER);
  if (own) headers.set('cache-control', own);
  else headers.delete('cache-control');
  return new Response(hit.body, { status, headers });
}

/** An answer read into memory, so it can be stored and handed to every waiting request. */
export interface SharedAnswer {
  status: number;
  headers: Array<[string, string]>;
  body: ArrayBuffer;
}

function answerFrom(shared: SharedAnswer): Response {
  return new Response(shared.body.slice(0), {
    status: shared.status,
    headers: shared.headers,
  });
}

/** Stores a page's answer under its key, after the answer has gone. */
export function storePage(edge: EdgeCache, url: URL, shared: SharedAnswer): void {
  const headers = new Headers(shared.headers);
  headers.set(EDGE_CC_HEADER, headers.get('cache-control') ?? '');
  headers.set(EDGE_STORED_HEADER, String(edge.now?.() ?? Date.now()));
  headers.set(EDGE_STATUS_HEADER, String(shared.status));
  headers.set('cache-control', `public, max-age=${edge.ttl}`);
  edge.waitUntil(
    edge.cache
      .put(keyFor(pageKey(edge, url)), new Response(shared.body.slice(0), { status: 200, headers }))
      .catch((err: unknown) => cacheFailed(err, 'put')),
  );
}

export interface Rendered {
  rule: string;
  response: Response;
}

/** Renders in flight in this isolate, by key. */
const rendering = new Map<string, { promise: Promise<SharedAnswer | null>; since: number }>();

/**
 * One render per key at a time in this isolate (rec. 2). The first request
 * renders; requests arriving meanwhile wait for it and get a copy of its
 * answer if that answer may be stored for everyone (`storable`), or render
 * their own if not. A failed render fails the waiting requests too (they
 * get the busy page) rather than starting a render each. Only plain bytes
 * cross from one request to another (Workers forbids sharing a Response),
 * and a request never waits longer than EDGE_WAIT_MS for another's render.
 *
 * Returns the answer to send, and `store` when this request rendered an
 * answer that should be put in the cache.
 */
export async function renderOnce(
  key: string,
  render: () => Promise<Rendered>,
  waitMs = EDGE_WAIT_MS,
): Promise<Rendered & { store: SharedAnswer | null }> {
  const entry = rendering.get(key);
  // A render older than the wait is presumed lost (its request cancelled):
  // this request takes its place.
  const running = entry && Date.now() - entry.since < waitMs ? entry.promise : undefined;
  if (running) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), waitMs);
    });
    const shared = await Promise.race([running, late]).finally(() => clearTimeout(timer));
    if (shared && shared !== 'late') {
      return { rule: '', response: answerFrom(shared), store: null };
    }
    return { ...(await render()), store: null };
  }
  let settle!: { resolve: (s: SharedAnswer | null) => void; reject: (e: unknown) => void };
  const promise = new Promise<SharedAnswer | null>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // Nobody may be waiting: a failure here must not go unhandled.
  promise.catch(() => undefined);
  const mine = { promise, since: Date.now() };
  rendering.set(key, mine);
  try {
    const out = await render();
    if (!storable(out.response, out.rule) || !out.response.body) {
      settle.resolve(null);
      return { ...out, store: null };
    }
    const body = await out.response.arrayBuffer();
    const shared: SharedAnswer = {
      status: out.response.status,
      headers: [...out.response.headers],
      body,
    };
    if (body.byteLength > EDGE_SHARE_MAX_BYTES) {
      settle.resolve(null);
      return { rule: out.rule, response: answerFrom(shared), store: null };
    }
    settle.resolve(shared);
    return { rule: out.rule, response: answerFrom(shared), store: shared };
  } catch (err) {
    settle.reject(err);
    throw err;
  } finally {
    if (rendering.get(key) === mine) rendering.delete(key);
  }
}

/** Tests only: renders in flight now. */
export function renderingCount(): number {
  return rendering.size;
}

// ------------------------------------------------------------------ media

/**
 * Media (media.ts): the file's visibility verdict under the current counter:
 * its content type when public, null when not public, undefined when there
 * is no current verdict (ask the database).
 */
export async function cachedVerdict(
  edge: EdgeCache,
  request: Request,
): Promise<string | null | undefined> {
  const hit = await fresh(edge, verdictKey(edge, request.url));
  if (!hit) return undefined;
  const text = await hit.text().catch(() => '');
  if (text === 'gone') return null;
  const m = /^public\n([a-z0-9.+-]+\/[a-z0-9.+-]+)$/i.exec(text);
  return m?.[1] ?? undefined;
}

/** Media: stores the verdict (a content type, or null for not public), after the answer has gone. */
export function storeVerdict(edge: EdgeCache, request: Request, format: string | null): void {
  edge.waitUntil(
    edge.cache
      .put(
        keyFor(verdictKey(edge, request.url)),
        new Response(format === null ? 'gone' : `public\n${format}`, {
          status: 200,
          headers: {
            'content-type': 'text/plain',
            'cache-control': `public, max-age=${edge.ttl}`,
            [EDGE_STORED_HEADER]: String(edge.now?.() ?? Date.now()),
          },
        }),
      )
      .catch((err: unknown) => cacheFailed(err, 'put')),
  );
}

/**
 * Media: a stored copy of this file answering the visitor's own range and
 * conditional headers (the Cache API turns them into 206 and 304), or null.
 * Called only after a current verdict said the file is public.
 */
export async function cachedFile(edge: EdgeCache, request: Request): Promise<Response | null> {
  if (request.method !== 'GET') return null;
  const headers: Record<string, string> = {};
  for (const name of ['range', 'if-none-match']) {
    const v = request.headers.get(name);
    if (v !== null) headers[name] = v;
  }
  let hit: Response | undefined;
  try {
    hit = await edge.cache.match(keyFor(fileUrl(request.url), headers));
  } catch (err) {
    return cacheFailed(err, 'match');
  }
  if (!hit) return null;
  // The ceiling, enforced here as for every copy: no note (not ours, or an
  // answer that doesn't carry it), a future note, or too old: not served.
  const stored = Number(hit.headers.get(EDGE_STORED_HEADER));
  const now = edge.now?.() ?? Date.now();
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
  out.headers.delete(EDGE_STORED_HEADER);
  return out;
}

/**
 * Media: stores a whole file (bytes already read) for up to the ceiling after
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
  stored.set(EDGE_STORED_HEADER, String(edge.now?.() ?? Date.now()));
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
