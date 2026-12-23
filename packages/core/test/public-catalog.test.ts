/**
 * The public catalog (PUB-01/04/05/07/08/15, MED-10) and the search index's
 * privacy rule (INV-1). Real D1 and R2 inside workerd; data is created through
 * the admin data layer, exactly as the owner would.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { createCategory, moveCategory, updateCategory } from '../src/admin/categories.ts';
import {
  createItem,
  restoreItem,
  setItemCategories,
  setItemStatus,
  setItemTags,
  trashItem,
  updateItem,
} from '../src/admin/items.ts';
import {
  beginUpload,
  finalizeUpload,
  removeMedia,
  setMediaAlt,
  storeUploadPart,
} from '../src/admin/media.ts';
import { purgeItemNow } from '../src/admin/purge.ts';
import {
  categoryCovers,
  contextPosition,
  getPublicItemDetail,
  listCategoryIndex,
  listContextCards,
  listContextItems,
  listPublicCategories,
  parseRange,
  servePublicMedia,
  toFtsQuery,
  type ListContext,
} from '../src/public/index.ts';
import type { PlannedPart } from '../src/media/index.ts';
import { randomKey, ulid } from '../src/ids.ts';
import { ACTOR } from './db-helpers.ts';

/** The public change counter's value now (migration 0026). */
async function counter(): Promise<string> {
  const row = await env.DB.prepare('SELECT version FROM public_version WHERE id = 1').first<{
    version: number;
  }>();
  return String(row?.version);
}
import { makeJpeg, makeWebp } from './image-fixtures.ts';

let n = 0;
const uid = () => `${Date.now().toString(36)}${(n++).toString(36)}`;

async function addPhoto(itemId: string): Promise<string> {
  const { uploadId, parts } = await beginUpload(env.DB, itemId, { width: 1000, height: 800 });
  for (const p of parts as PlannedPart[]) {
    const bytes = p.format === 'image/jpeg' ? makeJpeg(p) : makeWebp(p);
    await storeUploadPart(env.DB, env, uploadId, p.name, bytes, 'Insignificant Nobody');
  }
  return (await finalizeUpload(env.DB, env, uploadId, '', ACTOR)).mediaId;
}

async function category(name: string, parentId: string | null = null) {
  return createCategory(
    env.DB,
    { name, slug: `${name.toLowerCase().replace(/\W+/g, '-')}-${uid()}`, parentId },
    ACTOR,
  );
}

/** An item with a photo, filed in `categoryIds`, published unless `status` says otherwise. */
async function item(
  title: string,
  categoryIds: string[],
  opts: {
    tags?: string[];
    status?: 'public' | 'private' | 'draft';
    postedAt?: string;
    description?: string;
  } = {},
) {
  const row = await createItem(
    env.DB,
    {
      title,
      description: opts.description ?? '',
      ...(opts.postedAt ? { postedAt: opts.postedAt } : {}),
    },
    ACTOR,
  );
  const mediaId = await addPhoto(row.id);
  await setItemCategories(env.DB, row.id, categoryIds, ACTOR);
  if (opts.tags) await setItemTags(env.DB, row.id, opts.tags, ACTOR);
  if ((opts.status ?? 'public') !== 'draft')
    await setItemStatus(env.DB, row.id, opts.status ?? 'public', ACTOR);
  return { ...row, mediaId };
}

async function indexedIds(): Promise<string[]> {
  const { results } = await env.DB.prepare('SELECT item_id FROM search_index').all<{
    item_id: string;
  }>();
  return results.map((r) => r.item_id);
}

async function searchSlugs(q: string, category?: string): Promise<string[]> {
  const { cards } = await listContextCards(
    env.DB,
    { kind: 'search', q, ...(category ? { category } : {}) },
    0,
    100,
  );
  return cards.map((c) => c.slug);
}

describe('a category’s full list by title (D-221)', () => {
  type CategoryContext = ListContext & { kind: 'category' };
  const of = (slug: string, more: Partial<CategoryContext> = {}): CategoryContext => ({
    kind: 'category',
    slug,
    descendants: true,
    ...more,
  });

  it('has the items its page counts, each once, and no hidden one (INV-1)', async () => {
    const top = await category('Index top');
    const sub = await category('Index sub', top.id);
    const other = await category('Index other');
    const tag = `green-${uid()}`;
    const b = await item('beryl', [top.id]);
    const a = await item('Azurite', [sub.id, top.id]);
    const c = await item('Calcite', [sub.id], { tags: [tag] });
    await item('Elsewhere', [other.id], { tags: [tag] });
    await item('Aa draft', [top.id], { status: 'draft', tags: [tag] });
    await item('Aa private', [sub.id], { status: 'private', tags: [tag] });
    const wish = await item('Aa wish', [top.id], { status: 'draft' });
    await updateItem(env.DB, wish.id, { kind: 'wishlist' }, ACTOR);
    const trashed = await item('Aa trashed', [top.id]);
    await trashItem(env.DB, trashed.id, ACTOR);

    const cases: Array<[CategoryContext, string[]]> = [
      [of(top.slug), [a.slug, b.slug, c.slug]],
      [of(top.slug, { sort: 'oldest' }), [a.slug, b.slug, c.slug]],
      [of(top.slug, { descendants: false }), [a.slug, b.slug]],
      [of(top.slug, { filters: { tags: [tag] } }), [c.slug]],
      [of(sub.slug), [a.slug, c.slug]],
      [of('no-such-category'), []],
      [of("x' OR 1=1 --"), []],
    ];
    for (const [ctx, slugs] of cases) {
      expect((await listCategoryIndex(env.DB, ctx)).map((e) => e.slug)).toEqual(slugs);
      expect((await listContextCards(env.DB, ctx, 0, 1)).total).toBe(slugs.length);
    }
    // Nothing but the address and the title leaves.
    const [first] = await listCategoryIndex(env.DB, of(top.slug));
    expect(Object.keys(first ?? {}).sort()).toEqual(['slug', 'title']);
  });
});

describe('search index holds only public items (INV-1, PUB-08)', () => {
  it('follows every visibility change in the same transaction', async () => {
    const cat = await category('Index cat');
    const word = `zorbonite${uid()}`;
    const it = await item(`A ${word} specimen`, [cat.id], { status: 'draft' });
    expect(await indexedIds()).not.toContain(it.id);

    await setItemStatus(env.DB, it.id, 'public', ACTOR);
    expect(await indexedIds()).toContain(it.id);
    expect(await searchSlugs(word)).toEqual([it.slug]);

    await setItemStatus(env.DB, it.id, 'private', ACTOR);
    expect(await indexedIds()).not.toContain(it.id);
    expect(await searchSlugs(word)).toEqual([]);

    await setItemStatus(env.DB, it.id, 'public', ACTOR);
    await trashItem(env.DB, it.id, ACTOR);
    expect(await indexedIds()).not.toContain(it.id);
    await restoreItem(env.DB, it.id, ACTOR);
    expect(await indexedIds()).toContain(it.id);

    await setItemStatus(env.DB, it.id, 'draft', ACTOR);
    expect(await indexedIds()).not.toContain(it.id);
    await updateItem(env.DB, it.id, { kind: 'wishlist' }, ACTOR);
    await expect(setItemStatus(env.DB, it.id, 'public', ACTOR)).rejects.toThrow();
    expect(await indexedIds()).not.toContain(it.id);
    await updateItem(env.DB, it.id, { kind: 'owned' }, ACTOR);

    await setItemStatus(env.DB, it.id, 'public', ACTOR);
    await trashItem(env.DB, it.id, ACTOR);
    await restoreItem(env.DB, it.id, ACTOR);
    await trashItem(env.DB, it.id, ACTOR);
    await purgeItemNow(env.DB, env, it.id, ACTOR);
    expect(await indexedIds()).not.toContain(it.id);
  });

  it('indexes title, description, tags and every ancestor category name; never admin fields', async () => {
    const top = await category(`Meteorites ${uid()}`);
    const sub = await category(`Pallasites ${uid()}`, top.id);
    const secret = `secretprice${uid()}`;
    const it = await item('Seymchan slice', [sub.id], {
      tags: ['Olivine'],
      description: 'Etched **Widmanstätten** pattern',
    });
    await updateItem(
      env.DB,
      it.id,
      { sourceCaption: secret, purchaseCurrency: 'USD', purchasePriceCents: 4242 },
      ACTOR,
    );

    expect(await searchSlugs('olivine')).toContain(it.slug);
    expect(await searchSlugs('widmanstatten')).toContain(it.slug); // diacritics folded
    expect(await searchSlugs(top.name.split(' ')[0] ?? '')).toContain(it.slug);
    expect(await searchSlugs('seym')).toContain(it.slug); // prefix
    expect(await searchSlugs(secret)).toEqual([]);
    const row = await env.DB.prepare('SELECT * FROM search_index WHERE item_id = ?')
      .bind(it.id)
      .first<Record<string, string>>();
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(JSON.stringify(row)).not.toContain('4242');

    // Renaming or moving a category re-indexes the items under it.
    const renamed = `Stonyirons${uid()}`;
    await updateCategory(env.DB, top.id, { name: renamed }, ACTOR);
    expect(await searchSlugs(renamed)).toContain(it.slug);
    const other = await category(`Elsewhere${uid()}`);
    await moveCategory(env.DB, sub.id, other.id, ACTOR);
    expect(await searchSlugs(renamed)).not.toContain(it.slug);
    expect(await searchSlugs(other.name)).toContain(it.slug);

    // Scoped search: only items under the category.
    expect(await searchSlugs('olivine', other.slug)).toContain(it.slug);
    expect(await searchSlugs('olivine', top.slug)).toEqual([]);
  });

  it('turns visitor input into plain prefix words (no FTS syntax injection)', () => {
    expect(toFtsQuery('meteor  slice')).toBe('"meteor"* "slice"*');
    expect(toFtsQuery('title:x OR "y" NEAR(z) *')).toBe('"title"* "x"* "OR"* "y"* "NEAR"* "z"*');
    expect(toFtsQuery('  -- ;; ')).toBeNull();
    expect((toFtsQuery('a b c d e f g h i j') ?? '').split(' ')).toHaveLength(8);
  });
});

describe('categories and lists', () => {
  it('shows only categories with public items, counting subcategories', async () => {
    const top = await category(`Rocks ${uid()}`);
    const sub = await category(`Fossils ${uid()}`, top.id);
    const empty = await category(`Planned ${uid()}`);
    const hiddenOnly = await category(`Hidden ${uid()}`);
    await item('Ammonite', [sub.id]);
    await item('Trilobite', [sub.id]);
    await item('Private thing', [hiddenOnly.id], { status: 'private' });

    const cats = await listPublicCategories(env.DB);
    const bySlug = new Map(cats.map((c) => [c.slug, c]));
    expect(bySlug.get(top.slug)?.itemCount).toBe(2);
    expect(bySlug.get(sub.slug)).toMatchObject({ itemCount: 2, parentSlug: top.slug });
    expect(bySlug.has(empty.slug)).toBe(false);
    expect(bySlug.has(hiddenOnly.slug)).toBe(false);
    expect(
      (await categoryCovers(env.DB, [top.slug])).get(top.slug)?.sources.length,
    ).toBeGreaterThan(0);
  });

  it('subcategory tiles: each cover is a public photo, never a newer hidden one (discovery step 3)', async () => {
    const top = await category(`Minerals ${uid()}`);
    const sub = await category(`Quartz ${uid()}`, top.id);
    const hiddenSub = await category(`Unfinished ${uid()}`, top.id);
    const shown = await item('Public quartz', [sub.id], { postedAt: '2026-01-01T00:00:00.000Z' });
    await item('Private quartz', [sub.id], {
      status: 'private',
      postedAt: '2026-02-01T00:00:00.000Z',
    });
    await item('Draft quartz', [hiddenSub.id], { status: 'draft' });

    const children = (await listPublicCategories(env.DB)).filter((c) => c.parentSlug === top.slug);
    expect(children.map((c) => c.slug)).toEqual([sub.slug]);
    const covers = await categoryCovers(env.DB, [sub.slug, hiddenSub.slug]);
    const publicKeys = (await getPublicItemDetail(env.DB, shown.slug))?.media[0]?.sources.map(
      (s) => s.key,
    );
    expect(covers.get(sub.slug)?.sources.map((s) => s.key)).toEqual(publicKeys);
    expect(covers.has(hiddenSub.slug)).toBe(false);
  });

  it('lists a category with or without subcategories, newest first, never private items', async () => {
    const top = await category(`Books ${uid()}`);
    const sub = await category(`Signed ${uid()}`, top.id);
    const a = await item('Direct book', [top.id], { postedAt: '2026-01-01T00:00:00.000Z' });
    const b = await item('Signed book', [sub.id], { postedAt: '2026-02-01T00:00:00.000Z' });
    await item('Private book', [top.id], { status: 'private' });
    await item('Draft book', [sub.id], { status: 'draft' });

    const all = await listContextCards(
      env.DB,
      { kind: 'category', slug: top.slug, descendants: true },
      0,
      50,
    );
    expect(all.cards.map((c) => c.slug)).toEqual([b.slug, a.slug]);
    expect(all.total).toBe(2);
    const direct = await listContextCards(
      env.DB,
      { kind: 'category', slug: top.slug, descendants: false },
      0,
      50,
    );
    expect(direct.cards.map((c) => c.slug)).toEqual([a.slug]);

    expect(
      await contextPosition(
        env.DB,
        { kind: 'category', slug: top.slug, descendants: true },
        a.slug,
      ),
    ).toBe(1);
    expect(
      await contextPosition(
        env.DB,
        { kind: 'category', slug: top.slug, descendants: false },
        b.slug,
      ),
    ).toBeNull();

    const feed = await listContextItems(
      env.DB,
      { kind: 'category', slug: top.slug, descendants: true },
      1,
      5,
    );
    expect(feed.items.map((i) => i.slug)).toEqual([a.slug]);

    // Cards carry public data only: no internal IDs anywhere.
    const json = JSON.stringify(all);
    for (const id of [a.id, b.id, a.mediaId, b.mediaId]) expect(json).not.toContain(id);
  });
});

describe('first posted elsewhere (D-206)', () => {
  it('sorts by first publish here; the credit year is the original year, never its date', async () => {
    const top = await category(`Imports ${uid()}`);
    // Posted on Instagram in 2014, imported, published here on 15 December 2026.
    const imported = await createItem(
      env.DB,
      { title: 'Imported find', originalPostedAt: '2014-05-02T18:30:00.000Z' },
      ACTOR,
      new Date(),
      { importKey: `ig:1399055400:${'9'.repeat(64)}` },
    );
    await addPhoto(imported.id);
    await setItemCategories(env.DB, imported.id, [top.id], ACTOR);
    await setItemStatus(env.DB, imported.id, 'public', ACTOR, new Date('2026-12-15T09:00:00Z'));
    // Made here, published in June 2026.
    const handMade = await item('Hand-made find', [top.id], {
      postedAt: '2026-06-01T00:00:00.000Z',
    });

    const ctx = { kind: 'category', slug: top.slug, descendants: true } as const;
    const cards = await listContextCards(env.DB, ctx, 0, 50);
    expect(cards.cards.map((c) => c.slug)).toEqual([imported.slug, handMade.slug]);
    const feed = await listContextItems(env.DB, ctx, 0, 50);
    expect(feed.items.map((i) => [i.slug, i.postedAt, i.creditYear])).toEqual([
      [imported.slug, '2026-12-15T09:00:00.000Z', '2014'],
      [handMade.slug, '2026-06-01T00:00:00.000Z', '2026'],
    ]);
    const detail = await getPublicItemDetail(env.DB, imported.slug);
    expect(detail?.creditYear).toBe('2014');

    // INV-1: only the year leaves; the full date, in no form, does.
    for (const out of [cards, feed, detail]) {
      const json = JSON.stringify(out);
      expect(json).not.toContain('2014-05');
      expect(json).not.toContain('18:30');
    }
  });
});

describe('item detail (PUB-04, PUB-15)', () => {
  it('has photos with alt fallback, category trails and tags; non-public items are null', async () => {
    const top = await category(`Coins ${uid()}`);
    const sub = await category(`Roman ${uid()}`, top.id);
    const it = await item('Denarius', [sub.id], { tags: ['Silver', 'Ancient'] });
    const second = await addPhoto(it.id);
    await setMediaAlt(env.DB, second, 'Reverse side', ACTOR);

    const d = await getPublicItemDetail(env.DB, it.slug);
    expect(d?.media.map((m) => m.alt)).toEqual(['Denarius', 'Reverse side']);
    expect(d?.media[0]?.sources.map((s) => s.width)).toEqual([400, 600, 800, 1000]);
    expect(d?.media[0]?.og).toMatchObject({ width: 1000, height: 800 });
    expect(d?.categories).toEqual([
      {
        trail: [
          { slug: top.slug, name: top.name },
          { slug: sub.slug, name: sub.name },
        ],
      },
    ]);
    expect(d?.tags).toEqual(['Ancient', 'Silver']);

    await removeMedia(env.DB, second, ACTOR);
    expect((await getPublicItemDetail(env.DB, it.slug))?.media).toHaveLength(1);

    await setItemStatus(env.DB, it.id, 'private', ACTOR);
    expect(await getPublicItemDetail(env.DB, it.slug)).toBeNull();
    expect(await getPublicItemDetail(env.DB, 'Not A Slug!')).toBeNull();
  });

  it('a blank or spaces-only alt text is the item title alone, everywhere a photo goes (owner, 2026-12-08)', async () => {
    const top = await category(`Fossils ${uid()}`);
    const title = `Ammonite ${uid()}`;
    const it = await item(title, [top.id]);
    const second = await addPhoto(it.id);
    // Written straight to the table: the admin may tidy spaces itself.
    await env.DB.prepare("UPDATE media SET alt_text = '   ' WHERE id = ?").bind(second).run();

    const d = await getPublicItemDetail(env.DB, it.slug);
    // The title alone: no photo numbers.
    expect(d?.media.map((m) => m.alt)).toEqual([title, title]);
    // Cards, the feed and category covers use the same text.
    const { cards } = await listContextCards(
      env.DB,
      { kind: 'category', slug: top.slug, descendants: true },
      0,
      10,
    );
    expect(cards.find((c) => c.slug === it.slug)?.cover?.alt).toBe(title);
    const feed = await listContextItems(
      env.DB,
      { kind: 'category', slug: top.slug, descendants: true },
      0,
      10,
    );
    expect(feed.items[0]?.media.map((m) => m.alt)).toEqual([title, title]);
    expect((await categoryCovers(env.DB, [top.slug])).get(top.slug)?.alt).toBe(title);

    // Owner-written text always wins.
    await setMediaAlt(env.DB, second, 'Suture pattern', ACTOR);
    const again = await getPublicItemDetail(env.DB, it.slug);
    expect(again?.media.map((m) => m.alt)).toEqual([title, 'Suture pattern']);
  });

  it('includes videos as their poster plus the file, sound and captions (PUB-06)', async () => {
    const cat = await category(`Clips ${uid()}`);
    const it = await item('Spinning slice', [cat.id]);
    // A video row as the uploader leaves it (D-60), plus captions (D-65).
    const video = async (variants: Array<[string, number]>) => {
      const id = ulid();
      await env.DB.prepare(
        `INSERT INTO media (id, item_id, position, is_cover, kind, original_key, width, height,
           duration_s, has_audio, alt_text, created_at)
         VALUES (?, ?, 9, 0, 'video', ?, 640, 360, 20.4, 1, 'Turning slowly', ?)`,
      )
        .bind(id, it.id, randomKey(), new Date().toISOString())
        .run();
      for (const [role, width] of variants) {
        await env.DB.prepare(
          `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
           VALUES (?, ?, ?, ?, ?, 'x', 1)`,
        )
          .bind(randomKey(), id, role, width, width ? Math.round((width * 9) / 16) : 0)
          .run();
      }
      return id;
    };
    await video([
      ['poster', 400],
      ['poster', 640],
      ['og', 640],
      ['video', 640],
      ['captions', 0],
    ]);
    // A video missing its file is left out rather than shown as a still.
    await video([['poster', 400]]);

    const d = await getPublicItemDetail(env.DB, it.slug);
    expect(d?.media).toHaveLength(2);
    const [photo, clip] = d?.media ?? [];
    expect(photo?.video).toBeNull();
    expect(clip?.alt).toBe('Turning slowly');
    expect(clip?.sources.map((s) => s.width)).toEqual([400, 640]);
    expect(clip?.og).toMatchObject({ width: 640 });
    expect(clip?.video).toMatchObject({ width: 640, height: 360, durationS: 20.4, hasAudio: true });
    expect(clip?.video?.captions).toMatch(/^[0-9a-z]{26}$/);
    expect(clip?.video?.key).not.toBe(clip?.video?.captions);
  });
});

describe('media serving (MED-10)', () => {
  async function keysOf(mediaId: string) {
    const { results } = await env.DB.prepare(
      'SELECT key, role FROM media_variants WHERE media_id = ? ORDER BY width',
    )
      .bind(mediaId)
      .all<{ key: string; role: string }>();
    const orig = await env.DB.prepare('SELECT original_key FROM media WHERE id = ?')
      .bind(mediaId)
      .first<{ original_key: string }>();
    return { variants: results, original: orig?.original_key ?? '' };
  }
  const get = (key: string, headers: Record<string, string> = {}, method = 'GET') =>
    servePublicMedia(
      env.DB,
      env.MEDIA_PUBLIC,
      key,
      new Request(`https://x/media/${key}`, { method, headers }),
    );

  it('serves public files with type, caching and ranges', async () => {
    const cat = await category('Media cat');
    const it = await item('Served', [cat.id]);
    const { variants } = await keysOf(it.mediaId);
    const key = variants[0]?.key ?? '';

    const full = await get(key);
    expect(full?.status).toBe(200);
    expect(full?.headers.get('content-type')).toBe('image/webp');
    expect(full?.headers.get('accept-ranges')).toBe('bytes');
    // Long in the visitor's browser only; the edge keeps it ≤ 60 s (M7 step 5).
    expect(full?.headers.get('cache-control')).toBe('private, max-age=86400, immutable');
    const body = new Uint8Array(await (full as Response).arrayBuffer());

    const part = await get(key, { range: 'bytes=0-9' });
    expect(part?.status).toBe(206);
    expect(part?.headers.get('content-range')).toBe(`bytes 0-9/${body.length}`);
    expect(new Uint8Array(await (part as Response).arrayBuffer())).toEqual(body.subarray(0, 10));
    expect((await get(key, { range: `bytes=${body.length + 5}-` }))?.status).toBe(416);

    const etag = full?.headers.get('etag') ?? '';
    expect((await get(key, { 'if-none-match': etag }))?.status).toBe(304);
    expect((await get(key, {}, 'HEAD'))?.headers.get('content-length')).toBe(String(body.length));

    const og = variants.find((v) => v.role === 'og')?.key ?? '';
    expect((await get(og))?.headers.get('content-type')).toBe('image/jpeg');
  });

  it('answers 404 (null) for masters, removed photos and non-public items', async () => {
    const cat = await category('Media hidden');
    const it = await item('Hidden later', [cat.id]);
    const { variants, original } = await keysOf(it.mediaId);
    const key = variants[0]?.key ?? '';
    expect(await get(original)).toBeNull();
    expect(await get('x'.repeat(26))).toBeNull();
    expect(await get('../../etc/passwd')).toBeNull();

    for (const hide of [
      () => setItemStatus(env.DB, it.id, 'private', ACTOR),
      () => setItemStatus(env.DB, it.id, 'draft', ACTOR),
      () => trashItem(env.DB, it.id, ACTOR),
    ]) {
      await hide();
      expect(await get(key)).toBeNull();
      await restoreItem(env.DB, it.id, ACTOR);
      await setItemStatus(env.DB, it.id, 'public', ACTOR);
      expect((await get(key))?.status).toBe(200);
    }
    const extra = await addPhoto(it.id);
    const extraKey = (await keysOf(extra)).variants[0]?.key ?? '';
    expect((await get(extraKey))?.status).toBe(200);
    await removeMedia(env.DB, extra, ACTOR);
    expect(await get(extraKey)).toBeNull();
  });

  it('takes the bytes and the verdict from the edge cache, under the change counter (Train 8)', async () => {
    const cache = await caches.open(`media-edge-${uid()}`);
    const pending: Promise<unknown>[] = [];
    // The edge as the pipeline builds it: keyed by the counter's current value.
    let edge = {
      cache,
      ttl: 3600,
      waitUntil: (p: Promise<unknown>) => void pending.push(p),
      version: await counter(),
    };
    const cat = await category('Media edge');
    const it = await item('Cached file', [cat.id]);
    const key = (await keysOf(it.mediaId)).variants[0]?.key ?? '';
    const serve = (headers: Record<string, string> = {}) =>
      servePublicMedia(
        env.DB,
        env.MEDIA_PUBLIC,
        key,
        new Request(`https://media.x/media/${key}`, { headers }),
        edge,
      );
    const first = await serve();
    const body = new Uint8Array(await (first as Response).arrayBuffer());
    await Promise.all(pending);
    // The file leaves the bucket: what follows can only come from the cache.
    await env.MEDIA_PUBLIC.delete(key);
    const hit = await serve();
    expect(hit?.status).toBe(200);
    expect(hit?.headers.get('cache-control')).toBe('private, max-age=86400, immutable');
    expect(hit?.headers.get('content-type')).toBe('image/webp');
    expect(new Uint8Array(await (hit as Response).arrayBuffer())).toEqual(body);
    const part = await serve({ range: 'bytes=0-9' });
    expect(part?.status).toBe(206);
    expect(new Uint8Array(await (part as Response).arrayBuffer())).toEqual(body.subarray(0, 10));
    // Hidden: the counter moves, the old verdict is unreachable, so 404,
    // although the cache still holds the bytes.
    await setItemStatus(env.DB, it.id, 'private', ACTOR);
    await Promise.all(pending);
    edge = { ...edge, version: await counter() };
    expect(await serve()).toBeNull();
    expect(await cache.match(`https://media.x/media/${key}`)).toBeDefined();
    // The "not public" verdict is kept too: no database needed for it either.
    await Promise.all(pending);
    const query = vi.spyOn(env.DB, 'prepare');
    expect(await serve()).toBeNull();
    expect(query).not.toHaveBeenCalled();
    query.mockRestore();
  });

  it('parses ranges strictly', () => {
    expect(parseRange(null, 100)).toBeNull();
    expect(parseRange('bytes=0-', 100)).toEqual({ offset: 0, length: 100 });
    expect(parseRange('bytes=10-19', 100)).toEqual({ offset: 10, length: 10 });
    expect(parseRange('bytes=90-500', 100)).toEqual({ offset: 90, length: 10 });
    expect(parseRange('bytes=-20', 100)).toEqual({ suffix: 20 });
    expect(parseRange('bytes=0-1,5-6', 100)).toBeNull();
    expect(parseRange('bytes=100-', 100)).toBe('invalid');
    expect(parseRange('bytes=5-2', 100)).toBe('invalid');
    expect(parseRange('items=0-1', 100)).toBeNull();
  });
});
