/**
 * Site-wide public data kept in the Worker isolate's memory under the change
 * counter (Train 8 lane B, interface I-1; amends D-185's "never across
 * requests"). Only a fixed, small set of site-wide answers is kept: the
 * public settings, the category list, the tag list, the filter fields, the
 * site licence and the set of public item addresses. Nothing per item or per
 * visitor, so memory stays bounded.
 *
 * INV-1 rule (I-1): a copy records the counter value seen BEFORE its database
 * read, and is reused only while the isolate's last confirmed value is still
 * that value AND was confirmed less than PUBLIC_VERSION_STALE_MS (60 s) ago.
 * The database bumps the counter on every change to anything public (lane
 * A's triggers), so a hidden item drops out of every copy as soon as the
 * pipeline confirms the new value (~10–15 s). Without a usable stamp (none
 * yet, or too old) nothing is kept or reused: every call reads the database,
 * and a failed read fails (the caller shows the busy page).
 *
 * Only resolved values are kept, never a pending promise: in Workers a
 * promise begun by one request must not be awaited by another (if the first
 * request ends, its I/O is cancelled). Copies are deep-frozen so no caller can
 * change what the next request sees.
 *
 * Callers pass the database the read goes through: the request's read
 * session (lane D, read-session.ts) or the database binding itself. With read
 * replication a session may be answered by a copy of the database, so a copy
 * is kept under a counter value only if the session was opened under that
 * same value (its reads are then at least that new); otherwise the answer is
 * used once and not kept. The admin Worker never confirms a counter, so there
 * every call simply reads.
 */
import { sql } from 'drizzle-orm';
import { publiclyVisible } from './items.ts';
import { knownPublicVersion, stampUsable, type PublicVersionStamp } from './public-version.ts';
import { drizzleRead, readsAtLeast, type PublicReadDb } from './read-session.ts';

/** Where the counter stamp and the time come from (tests pass their own). */
export interface VersionSource {
  known(): PublicVersionStamp | null;
  now(): number;
}

const liveSource: VersionSource = { known: knownPublicVersion, now: () => Date.now() };
let source: VersionSource = liveSource;

/** The fixed set of names kept: memory can hold one copy of each, no more. */
export type SiteMemoryName =
  'settings' | 'categories' | 'tags' | 'filter-fields' | 'site-license' | 'item-slugs';

const memory = new Map<SiteMemoryName, { version: string; value: unknown }>();

/** The stamp copies may be kept or reused under right now, or null. */
function usableStamp(): PublicVersionStamp | null {
  const stamp = source.known();
  // Lane A's one rule for every copy (public-version.ts): under 60 s old.
  return stampUsable(stamp, source.now()) ? stamp : null;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    if (value instanceof Set || value instanceof Map) return value;
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/**
 * The kept copy of `name`, if one is usable under the I-1 rule; no I/O. For
 * the busy and 404 pages, which never wait for the database.
 */
export function rememberedOnly<T>(name: SiteMemoryName): T | undefined {
  const stamp = usableStamp();
  const kept = stamp ? memory.get(name) : undefined;
  return kept && kept.version === stamp?.value ? (kept.value as T) : undefined;
}

/**
 * `read()`'s answer, from memory while the I-1 rule allows, else read now
 * through `db` (and kept, if the counter didn't move during the read and
 * `db`'s reads are at least as new as that counter value: lane D). Errors
 * from the read propagate: no stale copy is ever used in its place.
 */
export async function remembered<T>(
  name: SiteMemoryName,
  db: PublicReadDb,
  read: (db: PublicReadDb) => Promise<T>,
): Promise<T> {
  const before = usableStamp();
  if (!before) return read(db);
  const kept = memory.get(name);
  if (kept && kept.version === before.value) return kept.value as T;
  const value = deepFreeze(await read(db));
  // Kept only under the value seen before the read, only if that is still
  // the current one (a newer copy is never overwritten by an older), and only
  // if the read can't have come from a database copy older than that value.
  if (usableStamp()?.value === before.value && readsAtLeast(db, before)) {
    memory.set(name, { version: before.value, value });
  }
  return value;
}

// ------------------------------------------------------------------ public item addresses

/**
 * The addresses (slugs) of every publicly visible item, kept in memory so an
 * item page for a missing, hidden or made-up address answers 404 without
 * reading the database (PUB-15). Null when memory can't be used (no usable
 * stamp, or not read yet under the current value): the page then does what
 * it always did. Server-side only: never sent to a visitor.
 */
export function knownPublicItemSlugs(): ReadonlySet<string> | null {
  return rememberedOnly<ReadonlySet<string>>('item-slugs') ?? null;
}

/**
 * Reads the public item addresses into memory, only when the I-1 rule allows
 * keeping them (else null, with no read: without memory the set is no use).
 */
export async function loadPublicItemSlugs(d1: PublicReadDb): Promise<ReadonlySet<string> | null> {
  if (!usableStamp()) return null;
  return remembered('item-slugs', d1, async (db) => {
    const rows = await drizzleRead(db).all<{ slug: string }>(
      sql`SELECT items.slug AS slug FROM items WHERE ${publiclyVisible}`,
    );
    return new Set(rows.map((r) => r.slug));
  });
}

// ------------------------------------------------------------------ tests

/** Tests only: use this stamp source (a fake counter and clock); `null` restores the real one. */
export function useVersionSourceForTests(fake: VersionSource | null): void {
  source = fake ?? liveSource;
}

/** Tests only: forget every kept copy. */
export function forgetSiteMemoryForTests(): void {
  memory.clear();
}
