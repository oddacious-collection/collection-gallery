/**
 * A category's chosen cover photo (D-214): the admin's picker and its checks,
 * and the public side's rule that a choice counts only while its item is
 * public and filed there (INV-1). Real D1 and R2 inside workerd.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { browseTiles } from '../src/admin/browse.ts';
import { createCategory, moveCategory } from '../src/admin/categories.ts';
import { chosenCover, coverChoices, setCategoryCover } from '../src/admin/category-cover.ts';
import { DomainError } from '../src/admin/domain-error.ts';
import {
  createItem,
  restoreItem,
  setItemCategories,
  setItemStatus,
  trashItem,
  updateItem,
} from '../src/admin/items.ts';
import { removeMedia, restoreMedia } from '../src/admin/media.ts';
import { purgeItemNow } from '../src/admin/purge.ts';
import { randomKey } from '../src/ids.ts';
import { categoryCovers, servePublicMedia } from '../src/public/index.ts';
import { ACTOR, count, insertMedia } from './db-helpers.ts';

let n = 0;
const uniq = (s: string) => `${s} ${++n}`;

/** A photo with one public size and its file, as the uploader leaves it. */
async function addPhoto(itemId: string, position: number): Promise<string> {
  const mediaId = await insertMedia(itemId, position);
  const key = randomKey();
  await env.DB.prepare(
    `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
     VALUES (?, ?, 'image', 400, 300, 'image/webp', 3)`,
  )
    .bind(key, mediaId)
    .run();
  await env.MEDIA_PUBLIC.put(key, new Uint8Array([1, 2, 3]));
  return mediaId;
}

/** A public item with `photos` photos, filed in `categoryId`. */
async function item(title: string, categoryId: string, postedAt: string, photos = 1) {
  const row = await createItem(env.DB, { title: uniq(title), postedAt }, ACTOR);
  const media: string[] = [];
  for (let i = 0; i < photos; i++) media.push(await addPhoto(row.id, i));
  await setItemCategories(env.DB, row.id, [categoryId], ACTOR);
  await setItemStatus(env.DB, row.id, 'public', ACTOR);
  return { id: row.id, title: row.title, media };
}

async function keysOf(mediaId: string): Promise<string[]> {
  const { results } = await env.DB.prepare('SELECT key FROM media_variants WHERE media_id = ?')
    .bind(mediaId)
    .all<{ key: string }>();
  return results.map((r) => r.key);
}

/** Which photo the public site shows for a category now. */
async function publicCover(slug: string): Promise<string | null> {
  const covers = [
    (await categoryCovers(env.DB, [slug])).get(slug),
    (await categoryCovers(env.DB, { childrenOf: null })).get(slug),
  ];
  // The way /collections asks gives the same answer as asking by name.
  expect(covers[1]).toEqual(covers[0]);
  const key = covers[0]?.sources[0]?.key;
  if (!key) return null;
  const row = await env.DB.prepare('SELECT media_id AS id FROM media_variants WHERE key = ?')
    .bind(key)
    .first<{ id: string }>();
  return row?.id ?? null;
}

/** What the media host answers for a file: its status, or null for "not found". */
async function served(key: string): Promise<number | null> {
  const request = new Request(`https://media.example.test/media/${key}`);
  return (await servePublicMedia(env.DB, env.MEDIA_PUBLIC, key, request))?.status ?? null;
}

async function version(): Promise<number> {
  const row = await env.DB.prepare('SELECT version AS v FROM public_version').first<{
    v: number;
  }>();
  return row?.v ?? 0;
}

/** A top-level category with a subcategory; the older item is filed in the subcategory. */
async function setup() {
  const top = await createCategory(env.DB, { name: uniq('Rocks') }, ACTOR);
  const sub = await createCategory(env.DB, { name: uniq('Meteorites'), parentId: top.id }, ACTOR);
  const other = await createCategory(env.DB, { name: uniq('Books') }, ACTOR);
  const older = await item('Older', sub.id, '2020-01-01T00:00:00.000Z', 2);
  const newer = await item('Newer', top.id, '2024-01-01T00:00:00.000Z');
  const outside = await item('Outside', other.id, '2025-01-01T00:00:00.000Z');
  const chosen = older.media[1] ?? '';
  const automatic = newer.media[0] ?? '';
  return { top, sub, other, older, newer, outside, chosen, automatic };
}

async function refusal(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  );
}

describe('choosing a category cover (D-214)', () => {
  it('shows the chosen photo (any photo of an item below), refreshes cached pages, and goes back', async () => {
    const { top, sub, chosen, automatic, older } = await setup();
    expect(await publicCover(top.slug)).toBe(automatic);
    expect(await chosenCover(env.DB, top.id)).toBeNull();

    const before = await version();
    await setCategoryCover(env.DB, top.id, { mediaId: chosen }, ACTOR);
    expect(await version()).toBeGreaterThan(before);
    expect(await publicCover(top.slug)).toBe(chosen);
    expect(await chosenCover(env.DB, top.id)).toMatchObject({
      mediaId: chosen,
      itemId: older.id,
      itemTitle: older.title,
      unused: null,
    });
    // Only this category's: the subcategory keeps its own (its item's first photo).
    expect(
      (await categoryCovers(env.DB, [sub.slug])).get(sub.slug)?.sources.map((s) => s.key),
    ).not.toContain((await keysOf(chosen))[0]);

    const mid = await version();
    await setCategoryCover(env.DB, top.id, { mediaId: null }, ACTOR);
    expect(await version()).toBeGreaterThan(mid);
    expect(await publicCover(top.slug)).toBe(automatic);
  });

  it('writes one audit entry per change, and none when nothing changes', async () => {
    const { top, chosen } = await setup();
    const entries = () => count('audit_log', "action = 'category.cover' AND target_id = ?", top.id);
    await setCategoryCover(env.DB, top.id, { mediaId: null }, ACTOR);
    expect(await entries()).toBe(0);
    await setCategoryCover(env.DB, top.id, { mediaId: chosen }, ACTOR);
    await setCategoryCover(env.DB, top.id, { mediaId: chosen }, ACTOR);
    expect(await entries()).toBe(1);
    const row = await env.DB.prepare(
      "SELECT actor_email, target_type, details FROM audit_log WHERE action = 'category.cover' AND target_id = ?",
    )
      .bind(top.id)
      .first<{ actor_email: string; target_type: string; details: string }>();
    expect(row).toMatchObject({ actor_email: ACTOR, target_type: 'category' });
    expect(JSON.parse(row?.details ?? '')).toEqual({ from: null, to: chosen });
    await setCategoryCover(env.DB, top.id, { mediaId: null }, ACTOR);
    expect(await entries()).toBe(2);
  });

  it('refuses a photo from outside the category, a removed or trashed one, and bad input', async () => {
    const { top, sub, newer, outside, older, chosen } = await setup();
    const refused = async (categoryId: string, mediaId: string) => {
      const err = await refusal(setCategoryCover(env.DB, categoryId, { mediaId }, ACTOR));
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).details).toEqual({ reason: 'photo_not_in_category' });
    };
    await refused(top.id, outside.media[0] ?? '');
    // The parent's own item isn't in the subcategory.
    await refused(sub.id, newer.media[0] ?? '');
    // An item's ID is no photo.
    await refused(top.id, older.id);
    await removeMedia(env.DB, chosen, ACTOR);
    await refused(top.id, chosen);
    await trashItem(env.DB, older.id, ACTOR);
    await refused(top.id, older.media[0] ?? '');

    for (const bad of [{ mediaId: "x' OR 1" }, { mediaId: 7 }, {}, { mediaId: null, slug: 'x' }]) {
      const err = await refusal(setCategoryCover(env.DB, top.id, bad as { mediaId: null }, ACTOR));
      expect((err as Error).name).toBe('ZodError');
    }
    const missing = await refusal(
      setCategoryCover(env.DB, '01ZZZZZZZZZZZZZZZZZZZZZZZZ', { mediaId: null }, ACTOR),
    );
    expect((missing as DomainError).code).toBe('not_found');
    expect(await chosenCover(env.DB, top.id)).toBeNull();
  });
});

describe('a chosen cover the public site may not use (INV-1)', () => {
  type Setup = Awaited<ReturnType<typeof setup>>;
  const cases: Array<{
    name: string;
    unused: string;
    hide: (s: Setup) => Promise<unknown>;
    undo: (s: Setup) => Promise<unknown>;
    /** Whether the photo itself stops being public (a moved item's doesn't). */
    hidden: boolean;
  }> = [
    {
      name: 'made private',
      unused: 'private',
      hide: (s) => setItemStatus(env.DB, s.older.id, 'private', ACTOR),
      undo: (s) => setItemStatus(env.DB, s.older.id, 'public', ACTOR),
      hidden: true,
    },
    {
      name: 'back to draft',
      unused: 'draft',
      hide: (s) => setItemStatus(env.DB, s.older.id, 'draft', ACTOR),
      undo: (s) => setItemStatus(env.DB, s.older.id, 'public', ACTOR),
      hidden: true,
    },
    {
      name: 'put on the wishlist',
      unused: 'wishlist',
      hide: async (s) => {
        await setItemStatus(env.DB, s.older.id, 'draft', ACTOR);
        await updateItem(env.DB, s.older.id, { kind: 'wishlist' }, ACTOR);
      },
      undo: async (s) => {
        await updateItem(env.DB, s.older.id, { kind: 'owned' }, ACTOR);
        await setItemStatus(env.DB, s.older.id, 'public', ACTOR);
      },
      hidden: true,
    },
    {
      name: 'in the trash',
      unused: 'trashed',
      hide: (s) => trashItem(env.DB, s.older.id, ACTOR),
      undo: (s) => restoreItem(env.DB, s.older.id, ACTOR),
      hidden: true,
    },
    {
      name: 'photo removed from the item',
      unused: 'photo_removed',
      hide: (s) => removeMedia(env.DB, s.chosen, ACTOR),
      undo: (s) => restoreMedia(env.DB, s.chosen, ACTOR),
      hidden: true,
    },
    {
      name: 'item moved out of the category',
      unused: 'moved',
      hide: (s) => setItemCategories(env.DB, s.older.id, [s.other.id], ACTOR),
      undo: (s) => setItemCategories(env.DB, s.older.id, [s.sub.id], ACTOR),
      hidden: false,
    },
    {
      name: 'its subcategory moved elsewhere',
      unused: 'moved',
      hide: (s) => moveCategory(env.DB, s.sub.id, s.other.id, ACTOR),
      undo: (s) => moveCategory(env.DB, s.sub.id, s.top.id, ACTOR),
      hidden: false,
    },
  ];

  it.each(cases)('$name: automatic instead, and back when undone', async (c) => {
    const s = await setup();
    await setCategoryCover(env.DB, s.top.id, { mediaId: s.chosen }, ACTOR);
    const keys = await keysOf(s.chosen);
    expect(keys).toHaveLength(1);
    expect(await served(keys[0] ?? '')).toBe(200);
    const before = await version();

    await c.hide(s);
    expect(await version()).toBeGreaterThan(before);
    expect(await publicCover(s.top.slug)).toBe(s.automatic);
    expect((await chosenCover(env.DB, s.top.id))?.unused).toBe(c.unused);
    if (c.hidden) {
      // Its address is in no category's cover, and answers nothing.
      const all = JSON.stringify([
        ...(await categoryCovers(env.DB, { childrenOf: null })),
        ...(await categoryCovers(env.DB, [s.top.slug, s.sub.slug, s.other.slug])),
      ]);
      for (const key of keys) {
        expect(all).not.toContain(key);
        expect(await served(key)).toBeNull();
      }
    }

    const hidden = await version();
    await c.undo(s);
    expect(await version()).toBeGreaterThan(hidden);
    expect(await publicCover(s.top.slug)).toBe(s.chosen);
    expect((await chosenCover(env.DB, s.top.id))?.unused).toBeNull();
  });

  it('photo deleted for good: the choice is gone, automatic from then on', async () => {
    const s = await setup();
    await setCategoryCover(env.DB, s.top.id, { mediaId: s.chosen }, ACTOR);
    await trashItem(env.DB, s.older.id, ACTOR);
    await purgeItemNow(env.DB, env, s.older.id, ACTOR);
    expect(await publicCover(s.top.slug)).toBe(s.automatic);
    expect(await chosenCover(env.DB, s.top.id)).toBeNull();
    expect(await count('categories', 'id = ? AND cover_media_id IS NULL', s.top.id)).toBe(1);
  });

  it('no public photo at all: no cover, whatever was chosen', async () => {
    const s = await setup();
    await setCategoryCover(env.DB, s.top.id, { mediaId: s.chosen }, ACTOR);
    await setItemStatus(env.DB, s.older.id, 'private', ACTOR);
    await setItemStatus(env.DB, s.newer.id, 'private', ACTOR);
    expect(await publicCover(s.top.slug)).toBeNull();
  });
});

describe('the picker and Browse', () => {
  it('pages through every photo once, public items first, each named and numbered', async () => {
    const { top, older, newer, outside } = await setup();
    const draft = await item('Draft', top.id, '2026-01-01T00:00:00.000Z');
    await setItemStatus(env.DB, draft.id, 'draft', ACTOR);
    const gone = await item('Gone', top.id, '2026-02-01T00:00:00.000Z');
    await trashItem(env.DB, gone.id, ACTOR);

    const pages = [
      await coverChoices(env.DB, top.id, 1, 3),
      await coverChoices(env.DB, top.id, 2, 3),
      await coverChoices(env.DB, top.id, 3, 3),
    ];
    expect(pages.map((p) => p.total)).toEqual([4, 4, 4]);
    expect(pages.map((p) => p.photos.length)).toEqual([3, 1, 0]);
    const photos = pages.flatMap((p) => p.photos);
    expect(photos.map((p) => p.mediaId)).toEqual([...newer.media, ...older.media, ...draft.media]);
    expect(photos.map((p) => [p.photo, p.state])).toEqual([
      [1, 'public'],
      [1, 'public'],
      [2, 'public'],
      [1, 'draft'],
    ]);
    expect(photos.every((p) => p.thumbKey !== null)).toBe(true);
    expect(photos.map((p) => p.mediaId)).not.toContain(outside.media[0]);
  });

  it('a draft’s photo can be chosen: Browse shows it, the public site does not until it is public', async () => {
    const { top, automatic } = await setup();
    const draft = await item('Draft', top.id, '2019-01-01T00:00:00.000Z');
    await setItemStatus(env.DB, draft.id, 'draft', ACTOR);
    const photo = draft.media[0] ?? '';
    await setCategoryCover(env.DB, top.id, { mediaId: photo }, ACTOR);
    const tile = async () =>
      (await browseTiles(env.DB, null)).find((t) => t.id === top.id)?.thumbKey ?? '';
    expect(await keysOf(photo)).toContain(await tile());
    expect(await publicCover(top.slug)).toBe(automatic);
    await setItemStatus(env.DB, draft.id, 'public', ACTOR);
    expect(await publicCover(top.slug)).toBe(photo);
    // Filed elsewhere, it is no longer this category's cover in Browse either.
    const elsewhere = await createCategory(env.DB, { name: uniq('Elsewhere') }, ACTOR);
    await setItemCategories(env.DB, draft.id, [elsewhere.id], ACTOR);
    expect(await keysOf(automatic)).toContain(await tile());
  });
});
