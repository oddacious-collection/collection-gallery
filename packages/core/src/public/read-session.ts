/**
 * Public reads and D1 read replication (Train 8 lane D; amends D-185).
 *
 * With read replication switched on (the owner's click, per database), a D1
 * query may be answered by a copy of the database near the visitor rather
 * than by the main one. A copy can lag behind. INV-1 needs every public
 * answer, and every copy of one (edge cache, isolate memory), to be at least
 * as new as the change-counter value that keys it, so a hidden item can't
 * come back from a lagging copy.
 *
 * How (Cloudflare's "Sessions API"):
 * - The counter is read in a `'first-primary'` session (public-version.ts),
 *   and its stamp carries that session's bookmark: a token for "the database
 *   as it was at least at that read".
 * - Every public read of one request runs in ONE session started from that
 *   bookmark (`withSession(bookmark)`): D1 then answers only from a copy that
 *   has caught up with it. So nothing a request reads is older than the
 *   counter value its copies are keyed by.
 * - No usable stamp, or one without a bookmark: `'first-primary'` (the first
 *   query goes to the main database, the rest to copies at least that new).
 *   That is also never older than a stamp confirmed before the session's
 *   first query.
 * - Writes (likes, beacons, counts, the contact form) never come here: they
 *   use the database binding itself, which always means the main database.
 *
 * Without replication (or with it switched off again) every session is
 * answered by the main database, so this code is correct either way.
 *
 * Read functions take a `PublicReadDb`: only `prepare` and `batch`, which both
 * a database binding and a session have. A session has no `exec`, `dump` or
 * `withSession`, so the type doesn't offer them.
 */
import { drizzle } from 'drizzle-orm/d1';
import { stampUsable, type PublicVersionStamp } from './public-version.ts';

/** What the public read functions need from a database: a binding and a session both fit. */
export interface PublicReadDb {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

/** A session (it has `getBookmark`), as opposed to a database binding (the main database). */
function isSession(db: PublicReadDb): db is PublicReadDb & { getBookmark(): string | null } {
  return typeof (db as { getBookmark?: unknown }).getBookmark === 'function';
}

/** A database binding itself (it can open sessions; a session can't). */
function isDatabase(db: PublicReadDb): db is D1Database {
  return !isSession(db) && typeof (db as { withSession?: unknown }).withSession === 'function';
}

/**
 * The sessions this module opened, with the stamp each was opened under
 * (null: none usable). Everything the session reads is at least as new as
 * that stamp's value (site-memory.ts keeps copies only on that strength).
 */
const openedUnder = new WeakMap<object, PublicVersionStamp | null>();

/**
 * A read session for one request: from the stamp's bookmark when the stamp is
 * usable (under 60 s old) and has one, else `'first-primary'`. A database
 * without sessions (some test fakes) is used as it is: the main database.
 */
export function openPublicReads(
  db: D1Database,
  stamp: PublicVersionStamp | null,
  now: number = Date.now(),
): PublicReadDb {
  if (typeof db.withSession !== 'function') return db;
  const usable = stampUsable(stamp, now) ? stamp : null;
  const session = db.withSession(usable?.bookmark ?? 'first-primary');
  openedUnder.set(session, usable);
  return session;
}

/**
 * May a copy of what was read through `db` be kept under `stamp` (site
 * memory, I-1)? The database binding itself: yes (the main database is
 * always newest). A session: only one this module opened under that very
 * counter value, so its reads are at least that new. Anything else: no.
 */
export function readsAtLeast(db: PublicReadDb, stamp: PublicVersionStamp): boolean {
  if (!isSession(db)) return true;
  const under = openedUnder.get(db);
  return under !== undefined && under !== null && under.value === stamp.value;
}

// ------------------------------------------------------------------ per request

interface RequestReads {
  db: D1Database;
  stamp: PublicVersionStamp | null;
  at: number;
  session: PublicReadDb | null;
}

/**
 * The read session of each request, keyed by the request's ExecutionContext
 * (Workers make one per request; Astro hands it to pages as
 * `Astro.locals.cfContext`). A WeakMap: nothing outlives the request.
 */
const perRequest = new WeakMap<object, RequestReads>();

/**
 * The pipeline (index.ts), once per request after confirming the counter:
 * this request's public reads go to a session opened from `stamp` (opened on
 * first use, so a cache hit opens none).
 */
export function bindPublicReads(
  ctx: object,
  db: D1Database,
  stamp: PublicVersionStamp | null,
  now: number = Date.now(),
): void {
  perRequest.set(ctx, { db, stamp, at: now, session: null });
}

/**
 * This request's read session (the same one for every read of the request),
 * found from `Astro.locals`. Without one (no pipeline: some tests), the
 * `fallback` database binding: the main database, never older than anything.
 */
export function publicReadsFor(locals: unknown, fallback: D1Database): PublicReadDb {
  const reads = readsOf(locals);
  if (!reads) return fallback;
  reads.session ??= openPublicReads(reads.db, reads.stamp, reads.at);
  return reads.session;
}

/**
 * The stamp this request's read session is opened under, for a copy the app
 * keys itself (the photo route's verdicts): keying by the isolate's latest
 * stamp instead could file an answer read from an older database copy under
 * a newer counter value. Without the pipeline: `fallback()` (reads then go
 * to the main database, which is never older than any stamp).
 */
export function publicReadStamp(
  locals: unknown,
  fallback: () => PublicVersionStamp | null,
): PublicVersionStamp | null {
  const reads = readsOf(locals);
  return reads ? reads.stamp : fallback();
}

function readsOf(locals: unknown): RequestReads | undefined {
  const ctx =
    locals && typeof locals === 'object' ? (locals as { cfContext?: unknown }).cfContext : null;
  return ctx && typeof ctx === 'object' ? perRequest.get(ctx) : undefined;
}

// ------------------------------------------------------------------ Drizzle

const clients = new WeakMap<object, D1Database>();

/**
 * Drizzle's D1 driver is typed for a database binding, but uses only
 * `prepare` and `batch` (drizzle-orm 0.45: d1/session.js; read-session.test.ts
 * checks this against a database that throws on anything else). So a session
 * goes in through a small adapter whose other members refuse, rather than a
 * cast that would pretend a session can `exec`.
 */
function drizzleClient(db: PublicReadDb): D1Database {
  if (isDatabase(db)) return db;
  let client = clients.get(db);
  if (!client) {
    const refuse = (what: string) => (): never => {
      throw new Error(`${what} is not available on a public read session`);
    };
    const adapter: D1Database = {
      prepare: (query) => db.prepare(query),
      batch: <T = unknown>(statements: D1PreparedStatement[]) => db.batch<T>(statements),
      exec: refuse('exec'),
      withSession: refuse('withSession'),
      dump: refuse('dump'),
    };
    client = adapter;
    clients.set(db, client);
  }
  return client;
}

/** Drizzle over a public read database (a binding or a session). */
export function drizzleRead(db: PublicReadDb) {
  return drizzle(drizzleClient(db));
}
