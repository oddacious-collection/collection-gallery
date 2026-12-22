/**
 * Visitor statistics, admin side (M6). The public Worker only adds to daily
 * counts (public/analytics.ts); this module reads them for the dashboard
 * (step 9) and runs the daily clean-up.
 *
 * Only the admin Worker may import this module.
 */
import { VISITOR_TEXT_RETENTION_DAYS } from '../public/analytics.ts';
import { purgeOldLikes } from '../public/likes.ts';

/** Like hashes and secrets older than 48 hours (ANL-03); the day's first like also does it. */
export { VISITOR_TEXT_RETENTION_DAYS, purgeOldLikes };

/**
 * The daily job: searches that found nothing (words visitors typed) older
 * than 90 days are deleted (D-106), and every not-found address, which nothing
 * collects or shows any more (D-212; the empty table goes in a later
 * migration). Returns how many rows went.
 */
export async function purgeOldVisitorText(d1: D1Database, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - VISITOR_TEXT_RETENTION_DAYS * 24 * 3600_000)
    .toISOString()
    .slice(0, 10);
  const [a, b] = await d1.batch([
    d1.prepare('DELETE FROM search_misses WHERE date < ?').bind(cutoff),
    d1.prepare('DELETE FROM not_found_paths'),
  ]);
  return (a?.meta.changes ?? 0) + (b?.meta.changes ?? 0);
}
