/**
 * The permission grants log (ADM-17, D-99, D-106; M6 step 7): a lasting
 * record of who may use which photos, for what, where and with what credit.
 *
 * - A grant keeps the requester's contact details (name, email, where the
 *   photos are used) for as long as the grant exists, withdrawn or not, and
 *   the message it came from (owner, D-106): a linked message is never
 *   deleted by the 180-day clean-up or by hand.
 * - A grant can name several photos (requests can since D-102), each with
 *   the number the requester saw. A photo deleted for good keeps its number
 *   in the grant; the item's title is kept too, so the record still reads.
 * - Permission is revocable (D-99): **withdrawing** marks the grant with a
 *   date and a note; it is never deleted.
 * - Every change is audited. Admin-only (INV-1); never read by public code.
 *
 * Only the admin Worker may import this module.
 */
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import {
  items,
  media,
  permissionGrantMedia,
  permissionGrants,
  permissionRequestMedia,
  permissionRequests,
} from '../db/schema.ts';
import { ULID_PATTERN, ulid } from '../ids.ts';
import { audit, run, slices, type Db, type Op } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { hasInvisible } from './validation.ts';

export const GRANT_TEXT_MAX = 5_000;
export const GRANT_LINE_MAX = 300;
export const GRANT_MAX_PHOTOS = 50;

const id = z.string().regex(ULID_PATTERN);

const line = (max: number) =>
  z
    .string()
    .transform((s) => s.normalize('NFC').replace(/\s+/g, ' ').trim())
    .pipe(
      z
        .string()
        .max(max)
        .refine((s) => !hasInvisible(s), 'Contains an invisible character.'),
    );
const text = (max: number) =>
  z
    .string()
    .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim())
    .pipe(z.string().max(max));

const grantFields = {
  requesterName: line(200).pipe(z.string().min(1, 'Required.')),
  requesterEmail: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  mediaIds: z.array(id).max(GRANT_MAX_PHOTOS),
  intendedUse: text(GRANT_TEXT_MAX),
  whereUsed: text(GRANT_TEXT_MAX),
  creditLine: line(GRANT_LINE_MAX),
  grantedOn: z.iso.date(),
  terms: text(GRANT_TEXT_MAX),
  notes: text(GRANT_TEXT_MAX),
};

export const GrantCreate = z.strictObject({
  ...grantFields,
  itemId: id.nullable().default(null),
  /** The message it came from (links them; the message is then kept). */
  requestId: id.nullable().default(null),
  mediaIds: grantFields.mediaIds.default([]),
  intendedUse: grantFields.intendedUse.default(''),
  whereUsed: grantFields.whereUsed.default(''),
  creditLine: grantFields.creditLine.default(''),
  terms: grantFields.terms.default(''),
  notes: grantFields.notes.default(''),
});
export type GrantCreateInput = z.input<typeof GrantCreate>;

/** Only the fields given change. The item and the message stay as they are. */
export const GrantUpdate = z.strictObject(grantFields).partial();
export type GrantUpdateInput = z.input<typeof GrantUpdate>;

export const GrantWithdraw = z.strictObject({
  withdrawnOn: z.iso.date(),
  note: text(GRANT_TEXT_MAX).default(''),
});

export type GrantRow = typeof permissionGrants.$inferSelect;

export interface GrantPhoto {
  n: number;
  mediaId: string | null;
  /** The smallest public picture, for a thumbnail (null once the photo is gone). */
  thumbKey: string | null;
}

export interface GrantView extends GrantRow {
  /** The item's current title, or null if the item was deleted (then `itemTitle` is what it was). */
  currentItemTitle: string | null;
  photos: GrantPhoto[];
  /** Messages this grant came from (normally one). */
  messages: Array<{ id: string; receivedAt: string; name: string; message: string }>;
}

// ------------------------------------------------------------------ helpers

/** The item's live photos by id, with the number a visitor sees (position + 1). */
async function itemPhotoNumbers(db: Db, itemId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ id: media.id, position: media.position })
    .from(media)
    .where(and(eq(media.itemId, itemId), isNull(media.deletedAt)));
  return new Map(rows.map((r) => [r.id, r.position + 1]));
}

async function grantRow(db: Db, grantId: string): Promise<GrantRow> {
  if (!ULID_PATTERN.test(grantId)) throw new DomainError('not_found');
  const [row] = await db
    .select()
    .from(permissionGrants)
    .where(eq(permissionGrants.id, grantId))
    .limit(1);
  if (!row) throw new DomainError('not_found');
  return row;
}

/** The link rows for `mediaIds` on an item, refusing photos that aren't the item's. */
async function photoLinks(
  db: Db,
  grantId: string,
  itemId: string | null,
  mediaIds: string[],
): Promise<Array<typeof permissionGrantMedia.$inferInsert>> {
  const unique = [...new Set(mediaIds)];
  if (unique.length === 0) return [];
  if (itemId === null) throw new DomainError('invalid', { reason: 'photos_need_item' });
  const numbers = await itemPhotoNumbers(db, itemId);
  if (unique.some((m) => !numbers.has(m))) {
    throw new DomainError('invalid', { reason: 'not_items_photo' });
  }
  return unique
    .map((mediaId) => ({ id: ulid(), grantId, mediaId, photoNo: numbers.get(mediaId) ?? 0 }))
    .sort((a, b) => a.photoNo - b.photoNo);
}

// ------------------------------------------------------------------ writing

export async function createGrant(
  d1: D1Database,
  input: GrantCreateInput,
  actor: string,
  now: Date = new Date(),
): Promise<GrantRow> {
  const g = GrantCreate.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  let itemTitle = '';
  if (g.itemId !== null) {
    const [item] = await db
      .select({ title: items.title })
      .from(items)
      .where(eq(items.id, g.itemId))
      .limit(1);
    if (!item) throw new DomainError('invalid', { reason: 'unknown_item' });
    itemTitle = item.title;
  }
  if (g.requestId !== null) {
    const [req] = await db
      .select({ grantId: permissionRequests.grantId })
      .from(permissionRequests)
      .where(eq(permissionRequests.id, g.requestId))
      .limit(1);
    if (!req) throw new DomainError('invalid', { reason: 'unknown_message' });
    if (req.grantId !== null) throw new DomainError('conflict', { reasons: ['already_granted'] });
  }
  const row: GrantRow = {
    id: ulid(now.getTime()),
    requesterName: g.requesterName,
    requesterEmail: g.requesterEmail,
    itemId: g.itemId,
    mediaId: null,
    intendedUse: g.intendedUse,
    creditLine: g.creditLine,
    grantedOn: g.grantedOn,
    terms: g.terms,
    notes: g.notes,
    createdAt: at,
    whereUsed: g.whereUsed,
    itemTitle,
    withdrawnOn: null,
    withdrawnNote: '',
    updatedAt: at,
  };
  const links = await photoLinks(db, row.id, g.itemId, g.mediaIds);
  const ops: Op[] = [
    db.insert(permissionGrants).values(row),
    ...links.map((l) => db.insert(permissionGrantMedia).values(l)),
    audit(
      db,
      'grant',
      actor,
      'grant.create',
      row.id,
      { itemId: g.itemId, photos: links.map((l) => l.photoNo), requestId: g.requestId },
      at,
    ),
  ];
  if (g.requestId !== null) {
    ops.push(
      db
        .update(permissionRequests)
        .set({ grantId: row.id })
        // Never re-points a message already linked (two grants sent at once).
        .where(and(eq(permissionRequests.id, g.requestId), isNull(permissionRequests.grantId))),
    );
  }
  await run(db, ops);
  return row;
}

export async function updateGrant(
  d1: D1Database,
  grantId: string,
  input: GrantUpdateInput,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const patch = GrantUpdate.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  const row = await grantRow(db, grantId);
  const { mediaIds, ...fields } = patch;
  // Only what actually changes, with its earlier value kept in the audit
  // log, so a grant's original terms stay provable after an edit (D-106).
  const set: Record<string, unknown> = {};
  const changed: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const before = (row as Record<string, unknown>)[key];
    if (before === value) continue;
    set[key] = value;
    changed[key] = { from: before, to: value };
  }
  const ops: Op[] = [];
  let photos: { added: number[]; removed: number[] } | null = null;
  if (mediaIds !== undefined) {
    // The form lists only the item's live photos. A photo it doesn't list
    // (in the trash, or deleted for good) keeps its link, and every photo
    // that stays keeps the number the requester saw.
    const current = await db
      .select({
        id: permissionGrantMedia.id,
        mediaId: permissionGrantMedia.mediaId,
        photoNo: permissionGrantMedia.photoNo,
      })
      .from(permissionGrantMedia)
      .where(eq(permissionGrantMedia.grantId, grantId));
    const live = row.itemId === null ? new Map() : await itemPhotoNumbers(db, row.itemId);
    const wanted = new Set(mediaIds);
    const linked = new Set(current.map((l) => l.mediaId));
    const removed = current.filter(
      (l) => l.mediaId !== null && live.has(l.mediaId) && !wanted.has(l.mediaId),
    );
    const added = await photoLinks(
      db,
      grantId,
      row.itemId,
      [...wanted].filter((m) => !linked.has(m)),
    );
    ops.push(
      ...removed.map((l) =>
        db.delete(permissionGrantMedia).where(eq(permissionGrantMedia.id, l.id)),
      ),
      ...added.map((l) => db.insert(permissionGrantMedia).values(l)),
    );
    if (removed.length > 0 || added.length > 0) {
      photos = { added: added.map((l) => l.photoNo), removed: removed.map((l) => l.photoNo) };
    }
  }
  if (Object.keys(changed).length === 0 && photos === null) return;
  ops.unshift(
    db
      .update(permissionGrants)
      .set({ ...set, updatedAt: at })
      .where(eq(permissionGrants.id, grantId)),
  );
  ops.push(
    audit(
      db,
      'grant',
      actor,
      'grant.update',
      grantId,
      { changed, ...(photos ? { photos } : {}) },
      at,
    ),
  );
  await run(db, ops);
}

/** Withdraw permission (D-99). The grant stays, marked with the date and a note. */
export async function withdrawGrant(
  d1: D1Database,
  grantId: string,
  input: z.input<typeof GrantWithdraw>,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const w = GrantWithdraw.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  const row = await grantRow(db, grantId);
  // A withdrawal stands as recorded; to change it, reinstate (logged) first.
  if (row.withdrawnOn !== null) {
    throw new DomainError('conflict', { reasons: ['already_withdrawn'] });
  }
  await run(db, [
    db
      .update(permissionGrants)
      .set({ withdrawnOn: w.withdrawnOn, withdrawnNote: w.note, updatedAt: at })
      .where(eq(permissionGrants.id, grantId)),
    audit(db, 'grant', actor, 'grant.withdraw', grantId, { withdrawnOn: w.withdrawnOn }, at),
  ]);
}

/** Undo a withdrawal entered by mistake (the audit log keeps both). */
export async function reinstateGrant(
  d1: D1Database,
  grantId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const at = now.toISOString();
  const row = await grantRow(db, grantId);
  if (row.withdrawnOn === null) return;
  await run(db, [
    db
      .update(permissionGrants)
      .set({ withdrawnOn: null, withdrawnNote: '', updatedAt: at })
      .where(eq(permissionGrants.id, grantId)),
    audit(
      db,
      'grant',
      actor,
      'grant.reinstate',
      grantId,
      { wasWithdrawnOn: row.withdrawnOn, note: row.withdrawnNote },
      at,
    ),
  ]);
}

// ------------------------------------------------------------------ reading

async function photosFor(d1: D1Database, grantIds: string[]): Promise<Map<string, GrantPhoto[]>> {
  const out = new Map<string, GrantPhoto[]>();
  for (const part of slices(grantIds)) {
    const marks = part.map(() => '?').join(', ');
    const { results } = await d1
      .prepare(
        `SELECT g.grant_id AS grantId, g.photo_no AS n, g.media_id AS mediaId,
                (SELECT v.key FROM media_variants v
                   WHERE v.media_id = g.media_id AND v.role IN ('image', 'poster')
                   ORDER BY v.width LIMIT 1) AS thumbKey
         FROM permission_grant_media g
         WHERE g.grant_id IN (${marks})
         ORDER BY g.grant_id, g.photo_no`,
      )
      .bind(...part)
      .all<{ grantId: string; n: number; mediaId: string | null; thumbKey: string | null }>();
    for (const r of results) {
      const list = out.get(r.grantId) ?? [];
      list.push({ n: r.n, mediaId: r.mediaId, thumbKey: r.thumbKey });
      out.set(r.grantId, list);
    }
  }
  return out;
}

export interface GrantSummary {
  id: string;
  requesterName: string;
  requesterEmail: string;
  itemId: string | null;
  itemTitle: string;
  grantedOn: string;
  withdrawnOn: string | null;
  intendedUse: string;
  whereUsed: string;
  photoNos: number[];
}

/**
 * Grants, newest first, optionally searched (name, email, item, use, where,
 * credit, terms and notes; plain text, `%` and `_` mean themselves) or for one item.
 */
export async function listGrants(
  d1: D1Database,
  opts: { q?: string | undefined; itemId?: string | undefined; limit?: number } = {},
): Promise<GrantSummary[]> {
  const db = drizzle(d1);
  const where = [];
  const q = opts.q?.trim().slice(0, 200);
  if (q) {
    const has = (col: unknown) => sql`instr(lower(${col}), lower(${q})) > 0`;
    where.push(
      sql`(${has(permissionGrants.requesterName)} OR ${has(permissionGrants.requesterEmail)}
        OR ${has(permissionGrants.itemTitle)} OR ${has(permissionGrants.intendedUse)}
        OR ${has(permissionGrants.whereUsed)} OR ${has(permissionGrants.creditLine)}
        OR ${has(permissionGrants.terms)} OR ${has(permissionGrants.notes)}
        OR ${has(permissionGrants.withdrawnNote)}
        OR ${has(sql`coalesce(${items.title}, '')`)})`,
    );
  }
  if (opts.itemId) where.push(eq(permissionGrants.itemId, opts.itemId));
  const rows = await db
    .select({
      id: permissionGrants.id,
      requesterName: permissionGrants.requesterName,
      requesterEmail: permissionGrants.requesterEmail,
      itemId: permissionGrants.itemId,
      savedTitle: permissionGrants.itemTitle,
      currentTitle: items.title,
      grantedOn: permissionGrants.grantedOn,
      withdrawnOn: permissionGrants.withdrawnOn,
      intendedUse: permissionGrants.intendedUse,
      whereUsed: permissionGrants.whereUsed,
    })
    .from(permissionGrants)
    .leftJoin(items, eq(items.id, permissionGrants.itemId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(permissionGrants.grantedOn), desc(permissionGrants.createdAt))
    .limit(opts.limit ?? 200);
  const photos = await photosFor(
    d1,
    rows.map((r) => r.id),
  );
  return rows.map(({ savedTitle, currentTitle, ...r }) => ({
    ...r,
    itemTitle: currentTitle ?? savedTitle,
    photoNos: (photos.get(r.id) ?? []).map((p) => p.n),
  }));
}

export async function getGrant(d1: D1Database, grantId: string): Promise<GrantView> {
  const db = drizzle(d1);
  const row = await grantRow(db, grantId);
  const [itemRows, messages, photos] = await Promise.all([
    row.itemId
      ? db.select({ title: items.title }).from(items).where(eq(items.id, row.itemId)).limit(1)
      : Promise.resolve([]),
    db
      .select({
        id: permissionRequests.id,
        receivedAt: permissionRequests.receivedAt,
        name: permissionRequests.name,
        message: permissionRequests.message,
      })
      .from(permissionRequests)
      .where(eq(permissionRequests.grantId, grantId))
      .orderBy(permissionRequests.receivedAt),
    photosFor(d1, [grantId]),
  ]);
  return {
    ...row,
    currentItemTitle: itemRows[0]?.title ?? null,
    photos: photos.get(grantId) ?? [],
    messages,
  };
}

/** A new grant's form, filled in from a message (D-102: the exact photos asked about). */
export async function grantDraftFromMessage(
  d1: D1Database,
  requestId: string,
): Promise<GrantCreateInput & { alreadyGrantedId: string | null }> {
  if (!ULID_PATTERN.test(requestId)) throw new DomainError('not_found');
  const db = drizzle(d1);
  const [req] = await db
    .select()
    .from(permissionRequests)
    .where(eq(permissionRequests.id, requestId))
    .limit(1);
  if (!req) throw new DomainError('not_found');
  const asked = await db
    .select({ mediaId: permissionRequestMedia.mediaId })
    .from(permissionRequestMedia)
    .where(eq(permissionRequestMedia.requestId, requestId))
    // In the order of the photo numbers the visitor asked about (without it,
    // SQLite's order followed the photos' IDs, which a test caught at random).
    .orderBy(permissionRequestMedia.photoNo);
  // Only photos still on the item.
  const live = req.itemId ? await itemPhotoNumbers(db, req.itemId) : new Map<string, number>();
  return {
    requesterName: req.name,
    requesterEmail: req.email,
    itemId: req.itemId,
    requestId,
    mediaIds: asked.map((a) => a.mediaId).filter((m) => live.has(m)),
    intendedUse: req.intendedUse,
    whereUsed: req.whereUsed,
    creditLine: req.creditLine,
    grantedOn: new Date().toISOString().slice(0, 10),
    terms: '',
    notes: '',
    alreadyGrantedId: req.grantId,
  };
}

/** The item's live photos, numbered as visitors see them, with thumbnails (the grant form's choices). */
export async function grantPhotoChoices(
  d1: D1Database,
  itemId: string,
): Promise<Array<{ mediaId: string; n: number; thumbKey: string | null }>> {
  const { results } = await d1
    .prepare(
      `SELECT m.id AS mediaId, m.position + 1 AS n,
              (SELECT v.key FROM media_variants v
                 WHERE v.media_id = m.id AND v.role IN ('image', 'poster')
                 ORDER BY v.width LIMIT 1) AS thumbKey
       FROM media m WHERE m.item_id = ? AND m.deleted_at IS NULL
       ORDER BY m.position`,
    )
    .bind(itemId)
    .all<{ mediaId: string; n: number; thumbKey: string | null }>();
  return results;
}
