/**
 * Serving public photo, video and caption files (MED-10). Exported through
 * `@cg/core/public`.
 *
 * A file is served only while ALL of these hold:
 * - the key is a known public variant (media_variants), never a master;
 * - its photo isn't removed;
 * - its item is publicly visible.
 * Anything else gets the same 404 as a key that never existed.
 *
 * With the edge cache on (Train 8 lane A2) the answer to that question, the
 * file's "verdict" (public with its type, or not public), is kept under the
 * public change counter (edge-cache.ts), so a hit needs no database: when
 * the item is hidden the counter moves and the old verdict is unreachable
 * within about 10–15 s (amends D-119 (6), which checked the database on
 * every request). Videos fetched in ranges are never stored whole, but their
 * verdict is, so their ranges skip the database too.
 *
 * Supports single-range `Range` requests (Safari needs them for video, M4)
 * and conditional requests (`If-None-Match` → 304).
 */
import { sql } from 'drizzle-orm';
import { RANDOM_KEY_PATTERN } from '../ids.ts';
import { hotlinkRefused } from './hotlink.ts';
import { publiclyVisible } from './items.ts';
import {
  cachedFile,
  cachedVerdict,
  storeFile,
  storeVerdict,
  type EdgeCache,
} from './edge-cache.ts';
import { drizzleRead, type PublicReadDb } from './read-session.ts';

/**
 * A visitor's own browser may keep a file for a day (MED-10's long-lived
 * caching, D-119 (7)): keys are never reused (MED-13), so a file never
 * changes. Only the visitor's browser (`private`): shared caches don't keep
 * it, and our own edge cache serves it only after a current verdict
 * (edge-cache.ts), so hiding an item takes effect for everyone else within
 * the AC's 60 s (about 10–15 s). Someone who already saw a
 * photo may still see it from their own browser for up to a day; after that
 * the browser asks again and gets the 404. The owner chose a day over a
 * year (2026-12-04): it caps how long a hidden photo lingers there.
 */
export const MEDIA_CACHE_CONTROL = 'private, max-age=86400, immutable';

/** Files larger than this are never put in the edge cache (they are read whole into memory first). */
export const EDGE_MEDIA_MAX_BYTES = 8 * 1024 * 1024;

/** The answer for a file that isn't public (or doesn't exist): the same for every key. */
export function mediaNotFound(): Response {
  return new Response('Not found\n', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export type ByteRange = { offset: number; length: number } | { suffix: number };

/**
 * Parses a single `bytes=` range. Returns null for no/unsupported ranges
 * (serve the whole file) and 'invalid' for unsatisfiable ones (416).
 */
export function parseRange(header: string | null, size: number): ByteRange | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header.trim());
  if (!m) return null; // multiple or malformed ranges: ignore, send everything
  const [, a = '', b = ''] = m;
  if (a === '' && b === '') return null;
  if (a === '') {
    const n = Number(b);
    if (n === 0) return 'invalid';
    return { suffix: Math.min(n, size) };
  }
  const start = Number(a);
  if (start >= size) return 'invalid';
  const end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
  if (end < start) return 'invalid';
  return { offset: start, length: end - start + 1 };
}

/** The public file response for `key`, or null for a 404. */
export async function servePublicMedia(
  d1: PublicReadDb,
  bucket: R2Bucket,
  key: string,
  request: Request,
  /** The edge cache (M7 step 5), when it is on. */
  edge: EdgeCache | null = null,
  /** Photos only (a search result page asked, D-218): a public video or caption file is refused. */
  photosOnly = false,
): Promise<Response | null> {
  if (!RANDOM_KEY_PATTERN.test(key)) return null;
  let format = edge ? await cachedVerdict(edge, request) : undefined;
  if (format === undefined) {
    const db = drizzleRead(d1);
    const row = await db.get<{ format: string }>(sql`
      SELECT v.format AS format
      FROM media_variants v
      JOIN media m ON m.id = v.media_id
      JOIN items ON items.id = m.item_id
      WHERE v.key = ${key} AND m.deleted_at IS NULL AND ${publiclyVisible}
      LIMIT 1`);
    format = row?.format ?? null;
    if (edge) storeVerdict(edge, request, format);
  }
  if (format === null) return null;
  if (photosOnly && !format.startsWith('image/')) return hotlinkRefused();
  const row = { format };

  // Visible: the bytes may come from the edge cache, which answers the
  // visitor's range and conditional headers itself.
  if (edge) {
    const hit = await cachedFile(edge, request);
    if (hit) {
      const out = new Response(hit.body, hit);
      out.headers.set('Cache-Control', MEDIA_CACHE_CONTROL);
      return out;
    }
  }

  const head = await bucket.head(key);
  if (!head) return null;
  const etag = head.httpEtag;
  const headers = new Headers({
    'Content-Type': row.format,
    'Cache-Control': MEDIA_CACHE_CONTROL,
    'Accept-Ranges': 'bytes',
    ETag: etag,
  });
  const inm = request.headers.get('if-none-match');
  if (inm !== null && inm.split(',').some((t) => t.trim() === etag || t.trim() === '*')) {
    return new Response(null, { status: 304, headers });
  }

  const range = parseRange(request.headers.get('range'), head.size);
  if (range === 'invalid') {
    headers.set('Content-Range', `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }
  const isHead = request.method === 'HEAD';
  if (range === null) {
    headers.set('Content-Length', String(head.size));
    if (isHead) return new Response(null, { status: 200, headers });
    const obj = await bucket.get(key);
    if (!obj) return null;
    if (edge && head.size <= EDGE_MEDIA_MAX_BYTES) {
      const [mine, stored] = obj.body.tee();
      storeFile(edge, request, stored, headers);
      return new Response(mine, { status: 200, headers });
    }
    return new Response(obj.body, { status: 200, headers });
  }
  const offset = 'suffix' in range ? head.size - range.suffix : range.offset;
  const length = 'suffix' in range ? range.suffix : range.length;
  headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${head.size}`);
  headers.set('Content-Length', String(length));
  if (isHead) return new Response(null, { status: 206, headers });
  const obj = await bucket.get(key, { range: { offset, length } });
  if (!obj) return null;
  return new Response(obj.body, { status: 206, headers });
}
