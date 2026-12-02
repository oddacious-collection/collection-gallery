/**
 * The admin's Messages inbox (CON-06, D-96 first part): contact-form
 * submissions, newest first, readable and deletable; deleted automatically
 * after 180 days unless linked to a permission grant (the grants log and
 * replying from the site come with M6, ADM-17).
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
import { audit, run } from './db-util.ts';
import { DomainError } from './domain-error.ts';

export const MESSAGE_RETENTION_DAYS = 180;

export interface MessageView {
  id: string;
  receivedAt: string;
  name: string;
  email: string;
  itemId: string | null;
  itemTitle: string | null;
  intendedUse: string;
  whereUsed: string;
  creditLine: string;
  message: string;
}

export async function listMessages(d1: D1Database, limit = 200): Promise<MessageView[]> {
  return drizzle(d1)
    .select({
      id: permissionRequests.id,
      receivedAt: permissionRequests.receivedAt,
      name: permissionRequests.name,
      email: permissionRequests.email,
      itemId: permissionRequests.itemId,
      itemTitle: items.title,
      intendedUse: permissionRequests.intendedUse,
      whereUsed: permissionRequests.whereUsed,
      creditLine: permissionRequests.creditLine,
      message: permissionRequests.message,
    })
    .from(permissionRequests)
    .leftJoin(items, eq(items.id, permissionRequests.itemId))
    .orderBy(desc(permissionRequests.receivedAt))
    .limit(limit);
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
    .select({ id: permissionRequests.id })
    .from(permissionRequests)
    .where(eq(permissionRequests.id, id))
    .limit(1);
  if (!row) throw new DomainError('not_found');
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
