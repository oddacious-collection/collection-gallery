/**
 * "I got it" for a wishlist item (ADM-11, D-80).
 *
 * Makes a new DRAFT owned item with the wishlist entry's title, description,
 * notes, categories, tags and the field values that apply, but no photos
 * (a dealer's or auction photo must never reach a post), then moves the
 * wishlist entry to the trash (restorable for 30 days). Each step goes
 * through the normal item functions, so history and the audit log record it.
 *
 * Only the admin Worker may import this module.
 */
import { drizzle } from 'drizzle-orm/d1';
import { audit, run } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { applicableFieldIdsFor, readItemFieldValues, setItemFieldValues } from './fields.ts';
import { createItem, getItem, setItemCategories, setItemTags, trashItem } from './items.ts';

/** Returns the new draft's id. */
export async function acquireWishlistItem(
  d1: D1Database,
  wishlistId: string,
  actor: string,
  now: Date = new Date(),
): Promise<string> {
  const wish = await getItem(d1, wishlistId);
  if (wish.kind !== 'wishlist') throw new DomainError('conflict', { reasons: ['not_wishlist'] });
  if (wish.deletedAt !== null) throw new DomainError('conflict', { reasons: ['in_trash'] });

  const owned = await createItem(
    d1,
    { title: wish.title, description: wish.description, notes: wish.notes, kind: 'owned' },
    actor,
    now,
  );
  if (wish.categoryIds.length) {
    await setItemCategories(d1, owned.id, wish.categoryIds, actor, now);
  }
  if (wish.tagNames.length) await setItemTags(d1, owned.id, wish.tagNames, actor, now);
  const applies = await applicableFieldIdsFor(d1, wish.categoryIds);
  const values = Object.fromEntries(
    Object.entries(await readItemFieldValues(d1, wishlistId)).filter(([f]) => applies.has(f)),
  );
  if (Object.keys(values).length) await setItemFieldValues(d1, owned.id, values, actor, now);
  await trashItem(d1, wishlistId, actor, now);
  const db = drizzle(d1);
  await run(db, [
    audit(
      db,
      'item',
      actor,
      'item.acquired',
      wishlistId,
      { newItemId: owned.id },
      now.toISOString(),
    ),
  ]);
  return owned.id;
}
