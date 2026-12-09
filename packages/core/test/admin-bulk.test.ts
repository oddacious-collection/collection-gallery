/**
 * Bulk actions, M3 step 7 (ADM-09, D-85): ticked items only, each item
 * succeeding or failing on its own.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  createItem,
  getItem,
  setItemCategories,
  setItemStatus,
  setItemTags,
} from '../src/admin/items.ts';
import { BulkAction, bulkItems } from '../src/admin/review.ts';
import { trashTag, listTags } from '../src/admin/tags.ts';
import { ACTOR, insertCategory, insertMedia } from './db-helpers.ts';

let n = 0;
const uniq = (s: string) => `${s}${++n}`;

async function publicItem(title: string, categoryId: string) {
  const item = await createItem(env.DB, { title }, ACTOR);
  await setItemCategories(env.DB, item.id, [categoryId], ACTOR);
  await insertMedia(item.id);
  await setItemStatus(env.DB, item.id, 'public', ACTOR);
  return item;
}

describe('bulk actions', () => {
  it('status: make private, back to draft, publish (skipping items that are not ready)', async () => {
    const cat = await insertCategory(uniq('Bulk cat '), uniq('bulk-cat-'));
    const a = await publicItem('Bulk A', cat);
    const b = await publicItem('Bulk B', cat);
    const bare = await createItem(env.DB, { title: 'Bulk bare' }, ACTOR);

    expect(await bulkItems(env.DB, { ids: [a.id, b.id], action: 'private' }, ACTOR)).toEqual([
      { id: a.id, ok: true },
      { id: b.id, ok: true },
    ]);
    expect((await getItem(env.DB, a.id)).status).toBe('private');
    await bulkItems(env.DB, { ids: [a.id], action: 'draft' }, ACTOR);
    expect((await getItem(env.DB, a.id)).status).toBe('draft');
    const res = await bulkItems(env.DB, { ids: [a.id, bare.id], action: 'publish' }, ACTOR);
    expect(res[0]).toEqual({ id: a.id, ok: true });
    expect(res[1]?.ok).toBe(false);
    expect(res[1]?.reasons).toEqual(expect.arrayContaining(['needs_category', 'needs_media']));
  });

  it('categories: add and remove; a public item keeps one', async () => {
    const cat = await insertCategory(uniq('Bulk keep '), uniq('bulk-keep-'));
    const extra = await insertCategory(uniq('Bulk extra '), uniq('bulk-extra-'));
    const pub = await publicItem('Bulk public', cat);
    const draft = await createItem(env.DB, { title: 'Bulk draft' }, ACTOR);
    await bulkItems(
      env.DB,
      { ids: [pub.id, draft.id], action: 'add-category', categoryId: extra },
      ACTOR,
    );
    expect((await getItem(env.DB, draft.id)).categoryIds).toEqual([extra]);
    expect((await getItem(env.DB, pub.id)).categoryIds.sort()).toEqual([cat, extra].sort());

    await bulkItems(env.DB, { ids: [pub.id], action: 'remove-category', categoryId: extra }, ACTOR);
    expect((await getItem(env.DB, pub.id)).categoryIds).toEqual([cat]);
    const res = await bulkItems(
      env.DB,
      { ids: [pub.id, draft.id], action: 'remove-category', categoryId: cat },
      ACTOR,
    );
    expect(res[0]).toEqual({ id: pub.id, ok: false, reasons: ['needs_category'] });
    expect(res[1]).toEqual({ id: draft.id, ok: true }); // didn't have it: nothing to do
  });

  it('tags: add and remove by name (any case); a trashed tag is restored', async () => {
    const a = await createItem(env.DB, { title: 'Tag A' }, ACTOR);
    const b = await createItem(env.DB, { title: 'Tag B' }, ACTOR);
    const tag = uniq('Bulktag');
    await setItemTags(env.DB, b.id, [tag], ACTOR);
    await bulkItems(
      env.DB,
      { ids: [a.id, b.id], action: 'add-tag', tagName: tag.toLowerCase() },
      ACTOR,
    );
    expect((await getItem(env.DB, a.id)).tagNames).toEqual([tag]);
    expect((await getItem(env.DB, b.id)).tagNames).toEqual([tag]);
    await bulkItems(
      env.DB,
      { ids: [a.id, b.id], action: 'remove-tag', tagName: tag.toUpperCase() },
      ACTOR,
    );
    expect((await getItem(env.DB, a.id)).tagNames).toEqual([]);

    const gone = uniq('Bulkgone');
    await setItemTags(env.DB, a.id, [gone], ACTOR);
    await trashTag(env.DB, (await listTags(env.DB)).find((t) => t.name === gone)?.id ?? '', ACTOR);
    // Its name brings it back (2026-12-08, amending D-84), on item A too.
    const res = await bulkItems(env.DB, { ids: [b.id], action: 'add-tag', tagName: gone }, ACTOR);
    expect(res).toEqual([
      {
        id: b.id,
        ok: true,
        note: `Restored “${gone}” from the trash (it's back on 1 other item too).`,
      },
    ]);
    expect((await getItem(env.DB, b.id)).tagNames).toEqual([gone]);
    expect((await getItem(env.DB, a.id)).tagNames).toEqual([gone]);
    // An invalid tag name is refused for the whole request.
    expect(BulkAction.safeParse({ ids: [a.id], action: 'add-tag', tagName: '💎' }).success).toBe(
      false,
    );
  });

  it('watermark and licence overrides are saved (they take effect in M5)', async () => {
    const a = await createItem(env.DB, { title: 'Rights A' }, ACTOR);
    await bulkItems(env.DB, { ids: [a.id], action: 'watermark', watermark: 'off' }, ACTOR);
    await bulkItems(env.DB, { ids: [a.id], action: 'license', license: 'arr' }, ACTOR);
    expect(await getItem(env.DB, a.id)).toMatchObject({
      watermarkOverride: 'off',
      licenseOverride: 'arr',
    });
    await bulkItems(env.DB, { ids: [a.id], action: 'license', license: '' }, ACTOR);
    expect((await getItem(env.DB, a.id)).licenseOverride).toBeNull();
  });

  it('needs the value its action asks for', () => {
    const ids = ['01M8SXXX320DR7R64M66SJ7A28'];
    expect(BulkAction.safeParse({ ids, action: 'add-category' }).success).toBe(false);
    expect(BulkAction.safeParse({ ids, action: 'remove-tag' }).success).toBe(false);
    expect(BulkAction.safeParse({ ids, action: 'watermark' }).success).toBe(false);
    expect(BulkAction.safeParse({ ids, action: 'license' }).success).toBe(false);
    expect(BulkAction.safeParse({ ids, action: 'everything' }).success).toBe(false);
  });
});
