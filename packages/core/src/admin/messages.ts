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
import { items, permissionRequests, settings } from '../db/schema.ts';
import { ULID_PATTERN } from '../ids.ts';
import { audit, run, slices } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { conversationSummaries } from './replies.ts';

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
  /** The newest message either way (D-96). */
  lastActivityAt: string;
  /** Set when the owner closed the conversation. */
  closedAt: string | null;
  /** Replies either way, and whether the newest is the visitor's (M6 step 8). */
  replies: number;
  lastIsTheirs: boolean;
  /** When the visitor last wrote: the message itself or their newest answer. */
  latestIncomingAt: string;
}

const ACTIVITY = sql<string>`coalesce(nullif(${permissionRequests.lastActivityAt}, ''), ${permissionRequests.receivedAt})`;

/** When the visitor last wrote: the message, or their newest answer (D-96). */
const LATEST_INCOMING = sql<string>`max(${permissionRequests.receivedAt}, coalesce((SELECT max(r.at) FROM message_replies r WHERE r.request_id = ${permissionRequests.id} AND r.direction = 'in'), ''))`;

/**
 * The menu's Messages count (2026-12-03, owner's request): conversations
 * where the visitor wrote something since the owner last opened Messages.
 * Kept as one time in `settings`, not per message.
 */
const SEEN_KEY = 'messages_seen_through';

async function seenThrough(d1: D1Database): Promise<string> {
  const [row] = await drizzle(d1)
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, SEEN_KEY));
  return row?.value ?? '';
}

/** How many conversations have something new from the visitor. */
export async function countNewMessages(d1: D1Database): Promise<number> {
  const seen = await seenThrough(d1);
  const [row] = await drizzle(d1)
    .select({ n: sql<number>`count(*)` })
    .from(permissionRequests)
    .where(sql`${LATEST_INCOMING} > ${seen}`);
  return row?.n ?? 0;
}

/**
 * The Messages page: every message, each marked `isNew` if the visitor wrote
 * since the owner last looked, and then everything shown counts as seen.
 * "Seen" moves only up to the newest thing actually listed, so a message
 * arriving while the page is drawn still counts as new next time.
 */
export async function openMessages(
  d1: D1Database,
  now: Date = new Date(),
): Promise<Array<MessageView & { isNew: boolean }>> {
  const seen = await seenThrough(d1);
  const list = await listMessages(d1);
  const newest = list.reduce((a, m) => (m.latestIncomingAt > a ? m.latestIncomingAt : a), seen);
  if (newest > seen) {
    await drizzle(d1)
      .insert(settings)
      .values({ key: SEEN_KEY, value: newest, updatedAt: now.toISOString() })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: sql`max(${settings.value}, excluded.value)`, updatedAt: now.toISOString() },
      });
  }
  return list.map((m) => ({ ...m, isNew: m.latestIncomingAt > seen }));
}

function selectMessages(d1: D1Database) {
  return drizzle(d1)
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
      lastActivityAt: ACTIVITY,
      closedAt: permissionRequests.closedAt,
      latestIncomingAt: LATEST_INCOMING,
    })
    .from(permissionRequests)
    .leftJoin(items, eq(items.id, permissionRequests.itemId));
}

async function withDetails(
  d1: D1Database,
  rows: Array<Omit<MessageView, 'photos' | 'replies' | 'lastIsTheirs'>>,
): Promise<MessageView[]> {
  const ids = rows.map((r) => r.id);
  const [photos, convs] = await Promise.all([
    requestedPhotos(d1, ids),
    conversationSummaries(d1, ids),
  ]);
  return rows.map((r) => ({
    ...r,
    photos: photos.get(r.id) ?? [],
    replies: convs.get(r.id)?.replies ?? 0,
    lastIsTheirs: convs.get(r.id)?.lastIsTheirs ?? false,
  }));
}

/** Newest activity first: a conversation with a new answer comes to the top. */
export async function listMessages(d1: D1Database, limit = 200): Promise<MessageView[]> {
  const rows = await selectMessages(d1)
    .orderBy(desc(ACTIVITY), desc(permissionRequests.receivedAt))
    .limit(limit);
  return withDetails(d1, rows);
}

export async function getMessage(d1: D1Database, id: string): Promise<MessageView> {
  if (!ULID_PATTERN.test(id)) throw new DomainError('not_found');
  const rows = await selectMessages(d1).where(eq(permissionRequests.id, id)).limit(1);
  const [view] = await withDetails(d1, rows);
  if (!view) throw new DomainError('not_found');
  return view;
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
  // Counted from the newest message either way (D-96): an ongoing
  // conversation stays. Rows from before migration 0021 fall back to arrival.
  const where = and(
    lt(
      sql`coalesce(nullif(${permissionRequests.lastActivityAt}, ''), ${permissionRequests.receivedAt})`,
      cutoff,
    ),
    isNull(permissionRequests.grantId),
  );
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(permissionRequests)
    .where(where);
  if ((row?.n ?? 0) > 0) await db.delete(permissionRequests).where(where);
  return row?.n ?? 0;
}
