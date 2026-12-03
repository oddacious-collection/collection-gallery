/**
 * Likes (ANL-03; M6 step 4): one like per visitor per item per day, with
 * nothing kept that could later say who liked what.
 *
 * - A visitor is their connection address (IPv6 by its /64, as D-103). It is
 *   never stored: only `HMAC(today's secret, visitor + item)` goes into
 *   `like_dedupe`, so a second like the same day changes nothing.
 * - Today's secret is random, made on the day's first like, and destroyed
 *   (with the hashes) after 48 hours. Neither table is ever exported or
 *   backed up: an old backup plus its secret could otherwise be used to test
 *   every IPv4 address and recover who liked what.
 * - The like itself is a daily count in `analytics_daily` (item, country,
 *   region), like a view.
 * - "Already liked today?" is answered from the same hash, so the button can
 *   show its state with nothing stored in the browser.
 *
 * Hidden and unknown items answer exactly like a public item nobody liked:
 * nothing is counted and nothing is said about whether the item exists.
 */
import { and, eq, lt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { items, likeDedupe, likeSecrets } from '../db/schema.ts';
import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '../slug.ts';
import { type Where, count, dayOf } from './analytics.ts';
import { publiclyVisible } from './items.ts';

/** Hashes and secrets are kept for today and yesterday only (≤ 48 hours), then deleted. */
const KEEP_DAYS = 2;

async function publicItemId(d1: D1Database, slug: string): Promise<string | null> {
  if (slug.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(slug)) return null;
  const [row] = await drizzle(d1)
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.slug, slug), publiclyVisible))
    .limit(1);
  return row?.id ?? null;
}

const toHex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The oldest date still kept. */
const keepFrom = (now: Date) => dayOf(new Date(now.getTime() - (KEEP_DAYS - 1) * 86_400_000));

/**
 * Today's secret: made on the day's first like (`create`), otherwise only
 * read. Making it also deletes everything older than 48 hours, so the
 * promise holds even if the daily clean-up job fails.
 */
async function secretFor(d1: D1Database, now: Date, create: boolean): Promise<CryptoKey | null> {
  const date = dayOf(now);
  const db = drizzle(d1);
  let [row] = await db.select().from(likeSecrets).where(eq(likeSecrets.date, date)).limit(1);
  if (!row && create) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const secret = btoa(String.fromCharCode(...bytes));
    await db.insert(likeSecrets).values({ date, secret }).onConflictDoNothing();
    await purgeOldLikes(d1, now);
    [row] = await db.select().from(likeSecrets).where(eq(likeSecrets.date, date)).limit(1);
  }
  if (!row) return null;
  const raw = Uint8Array.from(atob(row.secret), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

async function hashOf(key: CryptoKey, visitor: string, itemId: string): Promise<string> {
  const data = new TextEncoder().encode(`${visitor}\n${itemId}`);
  return toHex(await crypto.subtle.sign('HMAC', key, data));
}

/**
 * A like from `visitor` (D-103's visitor string, never stored). Counts it
 * once per visitor, item and day; anything that isn't a public item counts
 * nothing. Returns nothing either way.
 */
export async function likeItem(
  d1: D1Database,
  slug: string,
  visitor: string,
  where: Where,
  now: Date = new Date(),
): Promise<void> {
  const itemId = await publicItemId(d1, slug);
  if (!itemId) return;
  const key = await secretFor(d1, now, true);
  if (!key) return;
  const hash = await hashOf(key, visitor, itemId);
  const res = await d1
    .prepare('INSERT OR IGNORE INTO like_dedupe (date, item_id, hash) VALUES (?, ?, ?)')
    .bind(dayOf(now), itemId, hash)
    .run();
  if (res.meta.changes === 1) await count(d1, { metric: 'like', itemId, ...where }, now);
}

/** Has `visitor` liked this item today? False for anything that isn't a public item. */
export async function likedToday(
  d1: D1Database,
  slug: string,
  visitor: string,
  now: Date = new Date(),
): Promise<boolean> {
  const itemId = await publicItemId(d1, slug);
  if (!itemId) return false;
  const key = await secretFor(d1, now, false);
  if (!key) return false;
  const hash = await hashOf(key, visitor, itemId);
  const [row] = await drizzle(d1)
    .select({ hash: likeDedupe.hash })
    .from(likeDedupe)
    .where(
      and(
        eq(likeDedupe.date, dayOf(now)),
        eq(likeDedupe.itemId, itemId),
        eq(likeDedupe.hash, hash),
      ),
    )
    .limit(1);
  return !!row;
}

/** An item's likes, all time (only shown when the owner turns on `like_count_public`). */
export async function likeCount(d1: D1Database, slug: string): Promise<number> {
  const itemId = await publicItemId(d1, slug);
  if (!itemId) return 0;
  const row = await d1
    .prepare(
      "SELECT coalesce(sum(count), 0) AS n FROM analytics_daily WHERE metric = 'like' AND item_id = ?",
    )
    .bind(itemId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Deletes secrets and hashes older than 48 hours (also run by the admin's daily job). */
export async function purgeOldLikes(d1: D1Database, now: Date = new Date()): Promise<number> {
  const from = keepFrom(now);
  const db = drizzle(d1);
  const a = await db.delete(likeSecrets).where(lt(likeSecrets.date, from));
  const b = await db.delete(likeDedupe).where(lt(likeDedupe.date, from));
  return (a.meta.changes ?? 0) + (b.meta.changes ?? 0);
}
