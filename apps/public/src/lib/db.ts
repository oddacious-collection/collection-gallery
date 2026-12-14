/**
 * The database for the public site (Train 8 lane D, read replication).
 *
 * Public reads go through `publicDb(Astro.locals)`: the request's one read
 * session, started by the pipeline from the change counter's bookmark (core
 * read-session.ts), so nothing a page reads is older than the counter value
 * its cached copies are keyed by (INV-1), even when D1 answers from a copy of
 * the database near the visitor.
 *
 * Writes (counts, likes, beacons, the contact form, limit records) go through
 * `primaryDb()`: the database binding itself, always the main database.
 *
 * These are the only places in `apps/public/src` that touch `env.DB`, and
 * only a fixed list of write paths may call `primaryDb()`
 * (public-db-guard.test.ts in core).
 */
import { env } from 'cloudflare:workers';
import { publicReadsFor, type PublicReadDb } from '@cg/core/public';

/** This request's read session (pass `Astro.locals`). Without it, or without the pipeline: the main database. */
export function publicDb(locals: object | undefined): PublicReadDb {
  return publicReadsFor(locals, env.DB);
}

/** The main database, for writes only. */
export function primaryDb(): D1Database {
  return env.DB;
}
