/**
 * The cover photo of a category (D-214): automatic (its newest item's), or
 * one the owner chose from the photos of the items in it and below it.
 *
 * The choice is only a wish: every reader checks again whether the photo may
 * be used (the public site in `categoryCovers`, public/catalog.ts, INV-1), so
 * hiding, moving or trashing its item needs no change here, and the choice
 * comes back by itself. Deleting the photo for good empties the field.
 *
 * Admin data throughout: drafts' photos can be listed and chosen here.
 */
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { categories } from '../db/schema.ts';
import { ULID_PATTERN } from '../ids.ts';
import { NEWEST_ITEM, smallestThumbs } from './browse.ts';
import { audit, run } from './db-util.ts';
import { DomainError } from './domain-error.ts';

/** Photos per page of the picker. */
export const COVER_PAGE = 60;

export const CategoryCoverInput = z.strictObject({
  /** null: back to automatic. */
  mediaId: z.string().regex(ULID_PATTERN).nullable(),
});

/** Whether item `i` is filed in the category or below it. */
const filedIn = (categoryId: string) => sql`i.id IN (
  SELECT ic.item_id FROM category_closure cc
  JOIN item_categories ic ON ic.category_id = cc.descendant_id
  WHERE cc.ancestor_id = ${categoryId})`;

/** The photos (and video posters) a category's cover can be chosen from. */
const choosable = (categoryId: string) => sql`
  FROM media m JOIN items i ON i.id = m.item_id
  WHERE m.deleted_at IS NULL AND i.deleted_at IS NULL AND ${filedIn(categoryId)}
    AND EXISTS (SELECT 1 FROM media_variants v
                WHERE v.media_id = m.id AND v.role IN ('image', 'poster'))`;

type ItemState = 'draft' | 'public' | 'private' | 'wishlist';
const STATE = sql.raw("CASE WHEN i.kind = 'wishlist' THEN 'wishlist' ELSE i.status END");

export interface CoverChoice {
  mediaId: string;
  itemTitle: string;
  /** Its place among the item's photos, from 1. */
  photo: number;
  state: ItemState;
  thumbKey: string | null;
}

/**
 * One page of the photos to choose from: public items' first (only theirs can
 * show on the public site), then newest item first, as in Browse.
 */
export async function coverChoices(
  d1: D1Database,
  categoryId: string,
  page: number,
  pageSize = COVER_PAGE,
): Promise<{ photos: CoverChoice[]; total: number }> {
  const db = drizzle(d1);
  const [rows, count] = await Promise.all([
    db.all<Omit<CoverChoice, 'thumbKey'>>(sql`
      SELECT m.id AS mediaId, i.title AS itemTitle, ${STATE} AS state,
        (SELECT count(*) FROM media b WHERE b.item_id = m.item_id AND b.deleted_at IS NULL
           AND (b.position, b.id) <= (m.position, m.id)) AS photo
      ${choosable(categoryId)}
      ORDER BY ${STATE} = 'public' DESC, ${NEWEST_ITEM}, m.position, m.id
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
    db.get<{ n: number }>(sql`SELECT count(*) AS n ${choosable(categoryId)}`),
  ]);
  const thumbs = await smallestThumbs(
    d1,
    rows.map((r) => r.mediaId),
  );
  return {
    photos: rows.map((r) => ({ ...r, thumbKey: thumbs.get(r.mediaId) ?? null })),
    total: count?.n ?? 0,
  };
}

/** Why the public site isn't using a chosen cover right now. */
export type CoverUnused = 'draft' | 'private' | 'wishlist' | 'trashed' | 'photo_removed' | 'moved';

export interface ChosenCover {
  mediaId: string;
  itemId: string;
  itemTitle: string;
  thumbKey: string | null;
  /** null: the public site can use it. */
  unused: CoverUnused | null;
}

/** The cover the owner chose for a category, and whether it is in use; null: automatic. */
export async function chosenCover(d1: D1Database, categoryId: string): Promise<ChosenCover | null> {
  const row = await drizzle(d1).get<{
    mediaId: string;
    itemId: string;
    itemTitle: string;
    state: ItemState;
    trashed: number;
    removed: number;
    filed: number;
  }>(sql`
    SELECT m.id AS mediaId, i.id AS itemId, i.title AS itemTitle, ${STATE} AS state,
      i.deleted_at IS NOT NULL AS trashed, m.deleted_at IS NOT NULL AS removed,
      ${filedIn(categoryId)} AS filed
    FROM categories c JOIN media m ON m.id = c.cover_media_id JOIN items i ON i.id = m.item_id
    WHERE c.id = ${categoryId}`);
  if (!row) return null;
  const { mediaId, itemId, itemTitle, state } = row;
  let unused: CoverUnused | null = state === 'public' ? null : state;
  if (!row.filed) unused = 'moved';
  if (row.removed) unused = 'photo_removed';
  if (row.trashed) unused = 'trashed';
  const thumbs = await smallestThumbs(d1, [mediaId]);
  return { mediaId, itemId, itemTitle, thumbKey: thumbs.get(mediaId) ?? null, unused };
}

/** Chooses a category's cover photo, or (null) goes back to the automatic one. */
export async function setCategoryCover(
  d1: D1Database,
  categoryId: string,
  input: z.input<typeof CategoryCoverInput>,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const { mediaId } = CategoryCoverInput.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  const [current] = await db
    .select({ coverMediaId: categories.coverMediaId })
    .from(categories)
    .where(eq(categories.id, categoryId))
    .limit(1);
  if (!current) throw new DomainError('not_found');
  if (mediaId === current.coverMediaId) return;
  if (mediaId !== null) {
    const found = await db.get<{ id: string }>(
      sql`SELECT m.id AS id ${choosable(categoryId)} AND m.id = ${mediaId}`,
    );
    if (!found) throw new DomainError('invalid', { reason: 'photo_not_in_category' });
  }
  await run(db, [
    db
      .update(categories)
      .set({ coverMediaId: mediaId, updatedAt: at })
      .where(eq(categories.id, categoryId)),
    audit(
      db,
      'category',
      actor,
      'category.cover',
      categoryId,
      { from: current.coverMediaId, to: mediaId },
      at,
    ),
  ]);
}
