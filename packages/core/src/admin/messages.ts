/**
 * The admin's Messages inbox (CON-06, D-96 first part): contact-form
 * submissions, newest first, readable and deletable; deleted automatically
 * after 180 days unless linked to a permission grant (M6, ADM-17): a
 * linked message is kept with its grant and can't be deleted by hand either
 * (D-106: a grant keeps the conversation it came from).
 *
 * The messages are written by strangers: shown as plain text only (Astro
 * escapes them), never rendered as Markdown or HTML (INV-5).
 *
 * Only the admin Worker may import this module.
 */
import { and, desc, eq, isNull, lt, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { items, permissionRequests } from '../db/schema.ts';
import { ULID_PATTERN } from '../ids.ts';
import { audit, run, slices } from './db-util.ts';
import { DomainError } from './domain-error.ts';

export const MESSAGE_RETENTION_DAYS = 180;

export interface MessageView {
  id: string;
  receivedAt: string;
  name: string;
  email: string;
  /** What the visitor chose (D-102). */
  about: 'message' | 'photo';
  itemId: string | null;
  itemTitle: string | null;
  intendedUse: string;
  whereUsed: string;
  creditLine: string;
  message: string;
  /** The grant made from it, if any (then it's kept and can't be deleted). */
  grantId: string | null;
  /** The photos asked about, as numbered on the item's page, with a small image. */
  photos: Array<{ n: number; thumbKey: string | null }>;
}

export async function listMessages(d1: D1Database, limit = 200): Promise<MessageView[]> {
  const rows = await drizzle(d1)
    .select({
      id: permissionRequests.id,
      receivedAt: permissionRequests.receivedAt,
      name: permissionRequests.name,
      email: permissionRequests.email,
      about: permissionRequests.about,
      itemId: permissionRequests.itemId,
      itemTitle: items.title,
      intendedUse: permissionRequests.intendedUse,
      whereUsed: permissionRequests.whereUsed,
      creditLine: permissionRequests.creditLine,
      message: permissionRequests.message,
      grantId: permissionRequests.grantId,
    })
    .from(permissionRequests)
    .leftJoin(items, eq(items.id, permissionRequests.itemId))
    .orderBy(desc(permissionRequests.receivedAt))
    .limit(limit);
  const photos = await requestedPhotos(
    d1,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({ ...r, photos: photos.get(r.id) ?? [] }));
}

/**
 * The photos each request names (D-102), in number order, each with its
 * smallest public picture (a photo's smallest size, a video's poster) for
 * a thumbnail. A photo removed since is simply no longer listed.
 */
async function requestedPhotos(
  d1: D1Database,
  ids: string[],
): Promise<Map<string, Array<{ n: number; thumbKey: string | null }>>> {
  const out = new Map<string, Array<{ n: number; thumbKey: string | null }>>();
  for (const part of slices(ids)) {
    const marks = part.map(() => '?').join(', ');
    const { results } = await d1
      .prepare(
        `SELECT r.request_id AS requestId, r.photo_no AS n,
                (SELECT v.key FROM media_variants v
                   WHERE v.media_id = r.media_id AND v.role IN ('image', 'poster')
                   ORDER BY v.width LIMIT 1) AS thumbKey
         FROM permission_request_media r
         WHERE r.request_id IN (${marks})
         ORDER BY r.request_id, r.photo_no`,
      )
      .bind(...part)
      .all<{ requestId: string; n: number; thumbKey: string | null }>();
    for (const row of results) {
      const list = out.get(row.requestId) ?? [];
      list.push({ n: row.n, thumbKey: row.thumbKey });
      out.set(row.requestId, list);
    }
  }
  return out;
}

/** Messages received in the last `days` days (for the menu). */
export async function countRecentMessages(
  d1: D1Database,
  days = 30,
  now: Date = new Date(),
): Promise<number> {
  const since = new Date(now.getTime() - days * 24 * 3600 * 1000).toISOString();
  const [row] = await drizzle(d1)
    .select({ n: sql<number>`count(*)` })
    .from(permissionRequests)
    .where(sql`${permissionRequests.receivedAt} >= ${since}`);
  return row?.n ?? 0;
}

export async function deleteMessage(
  d1: D1Database,
  id: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  if (!ULID_PATTERN.test(id)) throw new DomainError('not_found');
  const db = drizzle(d1);
  const [row] = await db
    .select({ id: permissionRequests.id, grantId: permissionRequests.grantId })
    .from(permissionRequests)
    .where(eq(permissionRequests.id, id))
    .limit(1);
  if (!row) throw new DomainError('not_found');
  if (row.grantId !== null) throw new DomainError('conflict', { reasons: ['linked_to_grant'] });
  await run(db, [
    db.delete(permissionRequests).where(eq(permissionRequests.id, id)),
    audit(db, 'settings', actor, 'message.delete', id, {}, now.toISOString()),
  ]);
}

/** Nightly: delete messages older than 180 days that aren't linked to a grant (CON-06). */
export async function purgeOldMessages(d1: D1Database, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - MESSAGE_RETENTION_DAYS * 24 * 3600 * 1000).toISOString();
  const db = drizzle(d1);
  const where = and(lt(permissionRequests.receivedAt, cutoff), isNull(permissionRequests.grantId));
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(permissionRequests)
    .where(where);
  if ((row?.n ?? 0) > 0) await db.delete(permissionRequests).where(where);
  return row?.n ?? 0;
}
