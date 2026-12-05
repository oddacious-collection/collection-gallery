/**
 * D1 allows at most 100 values in one SQL statement ("too many SQL
 * variables"); local workerd enforces the same limit. On 2026-12-01 the admin
 * item list (100 items a page) failed on staging with a 500. These tests use
 * more than 100 of each thing so any list that isn't sliced fails here first.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { MAX_IN_LIST, slices } from '../src/admin/db-util.ts';
import { createItem } from '../src/admin/items.ts';
import {
  coverThumbKeys,
  listItemMedia,
  purgeRemovedInbox,
  purgeRemovedMedia,
  removeInboxPhotos,
  restoreInboxPhotos,
} from '../src/admin/media.ts';
import { ulid } from '../src/ids.ts';
import { ACTOR, count, insertMedia } from './db-helpers.ts';

const DAY = 24 * 3600 * 1000;
const MANY = 150;

async function insertInbox(n: number, deletedAt: string | null): Promise<string[]> {
  const ids = Array.from({ length: n }, () => ulid());
  const at = new Date().toISOString();
  await env.DB.batch(
    ids.map((id) =>
      env.DB.prepare(
        `INSERT INTO inbox_photos (id, parts, width, height, created_at, deleted_at)
         VALUES (?, '[]', 800, 600, ?, ?)`,
      ).bind(id, at, deletedAt),
    ),
  );
  return ids;
}

describe('lists longer than D1 allows in one statement', () => {
  it('slices keeps order and size', () => {
    const list = Array.from({ length: 200 }, (_, i) => i);
    const parts = slices(list);
    expect(parts.map((p) => p.length)).toEqual([MAX_IN_LIST, MAX_IN_LIST, 200 - 2 * MAX_IN_LIST]);
    expect(parts.flat()).toEqual(list);
    expect(slices([])).toEqual([]);
  });

  it('admin item list thumbnails: more than 100 items', async () => {
    const item = await createItem(env.DB, { title: 'Many neighbours' }, ACTOR);
    const ids = [item.id, ...Array.from({ length: MANY }, () => ulid())];
    await expect(coverThumbKeys(env.DB, ids)).resolves.toBeInstanceOf(Map);
  });

  it('an item with more than 100 photos (active and removed) still lists them', async () => {
    const item = await createItem(env.DB, { title: 'Many photos' }, ACTOR);
    for (let i = 0; i < 105; i++) await insertMedia(item.id, i);
    const { active } = await listItemMedia(env.DB, item.id);
    expect(active).toHaveLength(105);
  });

  it('daily purge of removed photos takes them in slices', async () => {
    const item = await createItem(env.DB, { title: 'Removed photos' }, ACTOR);
    for (let i = 0; i < 100; i++) await insertMedia(item.id, i);
    const old = new Date(Date.now() - 31 * DAY).toISOString();
    await env.DB.prepare('UPDATE media SET deleted_at = ? WHERE item_id = ?')
      .bind(old, item.id)
      .run();
    expect(await purgeRemovedMedia(env.DB, env)).toBe(MAX_IN_LIST);
    while ((await purgeRemovedMedia(env.DB, env)) > 0);
    expect(await count('media', 'item_id = ?', item.id)).toBe(0);
  });

  it('inbox: remove and restore more than 100 photos at once', async () => {
    const ids = await insertInbox(MANY, null);
    expect(await removeInboxPhotos(env.DB, ids, ACTOR)).toBe(MANY);
    expect(await restoreInboxPhotos(env.DB, ids, ACTOR)).toBe(MANY);
    // Repeating is harmless.
    expect(await restoreInboxPhotos(env.DB, ids, ACTOR)).toBe(0);
  });

  it('daily purge of removed inbox photos takes them in slices', async () => {
    const ids = await insertInbox(100, new Date(Date.now() - 31 * DAY).toISOString());
    expect(await purgeRemovedInbox(env.DB, env)).toBe(MAX_IN_LIST);
    while ((await purgeRemovedInbox(env.DB, env)) > 0);
    const left = await Promise.all(ids.map((id) => count('inbox_photos', 'id = ?', id)));
    expect(left.every((n) => n === 0)).toBe(true);
  });
});
