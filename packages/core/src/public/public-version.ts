/**
 * The public change counter, as the public Worker sees it (Train 8, rec. 2;
 * interface I-1).
 *
 * The database moves one number (`public_version.version`, migration 0026)
 * whenever anything a public answer shows changes; SQLite triggers do it, so
 * it moves whatever code path writes. Copies of public answers (the edge
 * cache, isolate memory) are kept under the value they saw, so a change makes
 * every old copy unreachable as soon as this module learns the new value.
 *
 * How fresh the value is (INV-1):
 * - each isolate asks at most every CHECK_EVERY_MS (2 s), one ask in flight;
 * - each ask first looks at the data centre's copy (a tiny Cache API entry
 *   that no visitor's request can read or write: only this module uses its
 *   key), used only if it was read from the database at most DC_COPY_MS
 *   (10 s) earlier; otherwise it reads the database and refreshes that copy;
 * - `confirmedAt` is when the value was read from the database (for a data
 *   centre copy: when that copy was read), never later. So a change reaches
 *   every isolate within about 12 s.
 * - Nothing may be served on the strength of a stamp whose `confirmedAt` is
 *   PUBLIC_VERSION_STALE_MS (60 s) old or older: callers check.
 *
 * Never throws: when the database (or the cache) fails, the last stamp is
 * returned as it was, and its `confirmedAt` ages until callers stop trusting it.
 */
import { logEvent } from '../errors.ts';

export interface PublicVersionStamp {
  /** The counter value, as text (opaque to callers: compare for equality only). */
  value: string;
  /**
   * Date.now() when this isolate last confirmed the value with the database
   * (directly, or through the data centre's copy, in which case it is the
   * time that copy was read from the database).
   */
  confirmedAt: number;
  /**
   * The D1 bookmark taken right after the counter was read (Train 8 lane D):
   * a read session started from it sees the database at least as new as
   * `value` (read-session.ts). Absent when the database gave none (no
   * sessions, or a data centre copy written before lane D).
   */
  bookmark?: string;
}

/**
 * The tables whose every insert, update and delete bumps the counter
 * (migration 0026's triggers, `public_version_<table>_<ins|upd|del>`; for
 * `public_pages`, 0029's, whenever a page's date changes).
 * The test public-version-triggers.test.ts checks this list against the
 * tables the public layer reads; the smoke tests check the triggers exist.
 */
export const PUBLIC_VERSION_TABLES = [
  'categories',
  'category_closure',
  'category_fields',
  'field_definitions',
  'item_categories',
  'item_field_values',
  'item_tags',
  'items',
  'media',
  'media_variants',
  'public_pages',
  'settings',
  'site_pages',
  'slug_redirects',
  'tag_redirects',
  'tags',
] as const;

/** The trigger names the database must have (smoke tests, the guard test). */
export function publicVersionTriggerNames(): string[] {
  return PUBLIC_VERSION_TABLES.flatMap((t) =>
    ['ins', 'upd', 'del'].map((op) => `public_version_${t}_${op}`),
  );
}

/** Older than this since confirmedAt: nothing may be served on the strength of this stamp (INV-1). */
export const PUBLIC_VERSION_STALE_MS = 60_000;
/** Per isolate: ask again at most this often. */
export const PUBLIC_VERSION_CHECK_MS = 2_000;
/** The data centre's copy is used only if read from the database at most this long ago. */
export const PUBLIC_VERSION_DC_COPY_MS = 10_000;

/** On the data centre's copy: when its value was read from the database (ms since 1970). */
const CONFIRMED_HEADER = 'x-cg-confirmed-at';
/** On the data centre's copy: the bookmark read with the value (lane D). */
const BOOKMARK_HEADER = 'x-cg-bookmark';
/**
 * What a bookmark may look like (D1's are hex groups joined by dashes). The
 * copy is written only by this module, but a value that doesn't fit is
 * ignored rather than handed to `withSession`.
 */
const BOOKMARK_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/;
/** The path of the data centre's copy, on the site's own origin (see `copyKey`). */
export const PUBLIC_VERSION_KEY_PATH = '/.cg-cache/public-version';
/** Used when the caller gives no origin. */
const FALLBACK_ORIGIN = 'https://public-version.invalid';

export interface PublicVersionDeps {
  db: D1Database;
  /** The data centre's cache, or null (none: every ask reads the database). */
  cache: Cache | null;
  waitUntil(p: Promise<unknown>): void;
  now?: () => number;
  /**
   * The site's own origin, for the data centre copy's key (Cloudflare's docs
   * don't promise keys on other hostnames work). Optional: an addition to I-1.
   */
  origin?: string;
}

let known: PublicVersionStamp | null = null;
/** When this isolate last asked (successfully or not). */
let checkedAt = Number.NEGATIVE_INFINITY;
let inFlight: Promise<PublicVersionStamp | null> | null = null;

/** What this isolate last confirmed; synchronous, no I/O; null before the first confirmation. */
export function knownPublicVersion(): PublicVersionStamp | null {
  return known;
}

/** Tests only. */
export function resetPublicVersionForTests(): void {
  known = null;
  checkedAt = Number.NEGATIVE_INFINITY;
  inFlight = null;
}

/** A stamp is usable while it is younger than PUBLIC_VERSION_STALE_MS (and not from the future). */
export function stampUsable(
  stamp: PublicVersionStamp | null,
  now: number = Date.now(),
): stamp is PublicVersionStamp {
  return (
    stamp !== null &&
    now - stamp.confirmedAt < PUBLIC_VERSION_STALE_MS &&
    stamp.confirmedAt <= now + 5_000
  );
}

function copyKey(origin: string | undefined): Request {
  let base = FALLBACK_ORIGIN;
  if (origin) {
    try {
      base = new URL(origin).origin;
    } catch {
      // keep the fallback
    }
  }
  return new Request(`${base}${PUBLIC_VERSION_KEY_PATH}`, { method: 'GET' });
}

/**
 * Accept a stamp only if it was confirmed later than the one already known:
 * a data centre copy read before this isolate's own database read must never
 * take it back to an older value.
 */
function adopt(stamp: PublicVersionStamp): PublicVersionStamp {
  if (known && known.confirmedAt >= stamp.confirmedAt) return known;
  known = stamp;
  return known;
}

const VALUE_PATTERN = /^\d{1,20}$/;

async function fromDataCentre(
  cache: Cache,
  key: Request,
  now: number,
): Promise<PublicVersionStamp | null> {
  let hit: Response | undefined;
  try {
    hit = await cache.match(key);
  } catch (err) {
    logEvent('warn', 'public_version_cache_failed', {
      op: 'match',
      error: err instanceof Error ? err.name : 'error',
    });
    return null;
  }
  if (!hit) return null;
  const confirmedAt = Number(hit.headers.get(CONFIRMED_HEADER));
  const value = (await hit.text().catch(() => '')).trim();
  if (
    !VALUE_PATTERN.test(value) ||
    !Number.isFinite(confirmedAt) ||
    confirmedAt <= 0 ||
    confirmedAt > now + 5_000 ||
    now - confirmedAt > PUBLIC_VERSION_DC_COPY_MS
  ) {
    return null;
  }
  const bookmark = hit.headers.get(BOOKMARK_HEADER);
  return {
    value,
    confirmedAt: Math.min(confirmedAt, now),
    ...(bookmark && BOOKMARK_PATTERN.test(bookmark) ? { bookmark } : {}),
  };
}

async function fromDatabase(deps: PublicVersionDeps, key: Request, now: number) {
  // Read on the main database (lane D): a `'first-primary'` session sends its
  // first query there, and its bookmark afterwards covers this value.
  const session =
    typeof deps.db.withSession === 'function' ? deps.db.withSession('first-primary') : null;
  const row = await (session ?? deps.db)
    .prepare('SELECT version FROM public_version WHERE id = 1')
    .first<{ version: number | string }>();
  // No row (it should always exist): nothing is confirmed, so copies age out.
  if (!row || row.version === null || row.version === undefined) {
    throw new Error('public_version row missing');
  }
  const value = String(row.version);
  if (!VALUE_PATTERN.test(value)) throw new Error('public_version value invalid');
  const taken = session?.getBookmark() ?? null;
  const bookmark = taken && BOOKMARK_PATTERN.test(taken) ? taken : undefined;
  const stamp: PublicVersionStamp = { value, confirmedAt: now, ...(bookmark ? { bookmark } : {}) };
  if (deps.cache) {
    const cache = deps.cache;
    deps.waitUntil(
      cache
        .put(
          key,
          new Response(value, {
            headers: {
              'content-type': 'text/plain',
              'cache-control': `max-age=${PUBLIC_VERSION_DC_COPY_MS / 1000}`,
              [CONFIRMED_HEADER]: String(now),
              ...(bookmark ? { [BOOKMARK_HEADER]: bookmark } : {}),
            },
          }),
        )
        .catch((err: unknown) =>
          logEvent('warn', 'public_version_cache_failed', {
            op: 'put',
            error: err instanceof Error ? err.name : 'error',
          }),
        ),
    );
  }
  return stamp;
}

async function ask(deps: PublicVersionDeps, now: () => number): Promise<PublicVersionStamp | null> {
  const key = copyKey(deps.origin);
  try {
    if (deps.cache) {
      const copy = await fromDataCentre(deps.cache, key, now());
      if (copy) return adopt(copy);
    }
    return adopt(await fromDatabase(deps, key, now()));
  } catch (err) {
    logEvent('warn', 'public_version_unconfirmed', {
      error: err instanceof Error ? err.name : 'error',
    });
    return known;
  }
}

/**
 * Confirms the counter (at most every ~2 s per isolate, ~10 s per data centre
 * through a tiny Cache API entry, one read in flight). Never throws: on
 * failure returns the last stamp (which may be stale; callers check
 * confirmedAt).
 */
export function currentPublicVersion(deps: PublicVersionDeps): Promise<PublicVersionStamp | null> {
  const now = deps.now ?? Date.now;
  if (inFlight) return inFlight;
  const t = now();
  if (t - checkedAt < PUBLIC_VERSION_CHECK_MS && t >= checkedAt) return Promise.resolve(known);
  checkedAt = t;
  const p = ask(deps, now).finally(() => {
    if (inFlight === p) inFlight = null;
  });
  inFlight = p;
  return p;
}
