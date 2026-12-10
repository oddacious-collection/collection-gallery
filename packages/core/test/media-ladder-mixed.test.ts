/**
 * Two size ladders at once (Train 7, D-NEW-M-1). Photos made before the 600
 * and 1000 px sizes were added keep their five older sizes until "Rebuild
 * every public file" makes them again, and the owner may stop that rebuild
 * half way. Old and new photos must both keep working everywhere in the
 * meantime: an upload begun before the deploy, the public page and its
 * srcset, file serving, the watermark check, the rebuild, removal, restore
 * and the purge.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import {
  beginUpload,
  finalizeUpload,
  purgeRemovedMedia,
  removeMedia,
  restoreMedia,
  storeUploadPart,
} from '../src/admin/media.ts';
import { updateSettings } from '../src/admin/settings.ts';
import {
  beginRemake,
  finalizeRemake,
  rebuildStatus,
  startRebuild,
  watermarkStatus,
} from '../src/admin/watermark.ts';
import { randomKey } from '../src/ids.ts';
import {
  DERIVATIVE_EDGES,
  MAX_BYTES,
  OG_EDGE,
  scaledTo,
  uploadPlan,
  type PlannedPart,
} from '../src/media/index.ts';
import { getPublicItemDetail, servePublicMedia } from '../src/public/index.ts';
import { ACTOR } from './db-helpers.ts';
import { makeJpeg, makeWebp } from './image-fixtures.ts';

const OWNER = 'Oddacious';
const DEFAULTS = { ownerName: OWNER, domain: 'example.org' };
const TEXT = '© Oddacious · example.org';
const ENV = 'mixed-ladder-test';
const DAY = 24 * 3600 * 1000;

/** The ladder before Train 7, and the plan it made (same rules as uploadPlan). */
const OLD_EDGES = [400, 800, 1200, 1600, 2048];
function oldPlan(width: number, height: number): PlannedPart[] {
  const plan = uploadPlan(width, height);
  const original = plan.find((p) => p.role === 'original') as PlannedPart;
  const og = plan.find((p) => p.role === 'og') as PlannedPart;
  const images: PlannedPart[] = [];
  const seen = new Set<number>();
  for (const edge of OLD_EDGES) {
    const size = scaledTo(width, height, edge);
    const long = Math.max(size.width, size.height);
    if (seen.has(long)) continue;
    seen.add(long);
    images.push({
      name: `w${long}`,
      role: 'image',
      format: 'image/webp',
      ...size,
      maxBytes: MAX_BYTES.image,
    });
  }
  return [original, ...images, og];
}

const fileFor = (p: PlannedPart) =>
  p.format === 'image/jpeg'
    ? makeJpeg({ width: p.width, height: p.height })
    : makeWebp({ width: p.width, height: p.height });

async function storeAll(uploadId: string, parts: PlannedPart[]) {
  for (const p of parts) await storeUploadPart(env.DB, env, uploadId, p.name, fileFor(p), OWNER);
}

/**
 * A photo uploaded with the old ladder: its upload record is written as the
 * old server wrote it (begun before the deploy), then finished by today's code.
 */
async function addOldPhoto(itemId: string, watermark: string | null): Promise<string> {
  const parts = oldPlan(4032, 3024);
  const uploadId = randomKey();
  await env.DB.prepare(
    'INSERT INTO media_uploads (id, item_id, parts, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(
      uploadId,
      itemId,
      JSON.stringify(parts.map((p) => ({ ...p, key: randomKey() }))),
      new Date().toISOString(),
    )
    .run();
  await storeAll(uploadId, parts);
  return (await finalizeUpload(env.DB, env, uploadId, '', ACTOR, new Date(), { watermark }))
    .mediaId;
}

async function addNewPhoto(itemId: string, watermark: string | null): Promise<string> {
  const { uploadId, parts } = await beginUpload(env.DB, itemId, { width: 4032, height: 3024 });
  await storeAll(uploadId, parts);
  return (await finalizeUpload(env.DB, env, uploadId, '', ACTOR, new Date(), { watermark }))
    .mediaId;
}

const variants = async (mediaId: string) =>
  (
    await env.DB.prepare(
      'SELECT key, role, width, height FROM media_variants WHERE media_id = ? ORDER BY width',
    )
      .bind(mediaId)
      .all<{ key: string; role: string; width: number; height: number }>()
  ).results;

const imageEdges = async (mediaId: string) =>
  (await variants(mediaId))
    .filter((v) => v.role === 'image')
    .map((v) => Math.max(v.width, v.height));

let n = 0;
/** A public item with one old-ladder photo (the cover) and one new one. */
async function mixedItem(watermark: string | null = null) {
  const item = await createItem(env.DB, { title: `Mixed ladder ${n++}` }, ACTOR);
  const old = await addOldPhoto(item.id, watermark);
  const fresh = await addNewPhoto(item.id, watermark);
  const cat = await createCategory(
    env.DB,
    { name: `Ladders ${n}`, slug: `ladders-${Date.now().toString(36)}-${n}`, parentId: null },
    ACTOR,
  );
  await setItemCategories(env.DB, item.id, [cat.id], ACTOR);
  const row = await setItemStatus(env.DB, item.id, 'public', ACTOR);
  return { item: row, old, fresh };
}

describe('the ladder (D-NEW-M-1)', () => {
  it('is 400, 600, 800, 1000, 1200, 1600 and 2048 px, and the share image stays 1200', () => {
    expect([...DERIVATIVE_EDGES]).toEqual([400, 600, 800, 1000, 1200, 1600, 2048]);
    expect(OG_EDGE).toBe(1200);
    // Strictly rising: srcset never gets two files of one width.
    expect([...DERIVATIVE_EDGES].sort((a, b) => a - b)).toEqual([...DERIVATIVE_EDGES]);
    expect(new Set(DERIVATIVE_EDGES).size).toBe(DERIVATIVE_EDGES.length);
  });
});

describe('old and new photos side by side', () => {
  it('an upload begun before the deploy (old sizes) still finishes', async () => {
    const { old, fresh } = await mixedItem();
    expect(await imageEdges(old)).toEqual(OLD_EDGES);
    expect(await imageEdges(fresh)).toEqual([...DERIVATIVE_EDGES]);
    expect((await variants(old)).filter((v) => v.role === 'og')).toHaveLength(1);
  });

  it('the public page lists each photo’s own sizes, narrowest first, no repeats; both are served', async () => {
    const { item, old, fresh } = await mixedItem();
    const detail = await getPublicItemDetail(env.DB, item.slug);
    expect(detail?.media).toHaveLength(2);
    const [first, second] = detail?.media ?? [];
    expect(first?.sources.map((s) => s.width)).toEqual([400, 800, 1200, 1600, 2048]);
    expect(second?.sources.map((s) => s.width)).toEqual([400, 600, 800, 1000, 1200, 1600, 2048]);
    for (const img of detail?.media ?? []) {
      const widths = img.sources.map((s) => s.width);
      expect(new Set(widths).size).toBe(widths.length);
      expect(img.og?.width).toBe(1200);
    }
    for (const id of [old, fresh]) {
      const [smallest] = await variants(id);
      const res = await servePublicMedia(
        env.DB,
        env.MEDIA_PUBLIC,
        smallest?.key ?? '',
        new Request('https://example.org/media/x'),
      );
      expect(res?.status).toBe(200);
    }
  });

  it('the watermark check does not call an old photo out of date for its sizes', async () => {
    await updateSettings(env.DB, { watermarkEnabled: true }, ACTOR);
    const { old, fresh } = await mixedItem(TEXT);
    const status = await watermarkStatus(env.DB, DEFAULTS);
    expect(status.photos).not.toContain(old);
    expect(status.photos).not.toContain(fresh);
  });

  it('a rebuild stopped half way: the re-made photo has the new sizes, the other keeps its old ones', async () => {
    const { item, old, fresh } = await mixedItem();
    const before = await variants(old);
    const master = await env.DB.prepare('SELECT original_key AS k FROM media WHERE id = ?')
      .bind(old)
      .first<{ k: string }>();
    await startRebuild(env.DB, ENV, true, ACTOR);

    const began = await beginRemake(env.DB, old, DEFAULTS);
    expect(began.parts.filter((p) => p.role === 'image').map((p) => p.width)).toEqual([
      ...DERIVATIVE_EDGES,
    ]);
    await storeAll(began.uploadId, began.parts);
    const done = await finalizeRemake(env.DB, env, began.uploadId, null, ACTOR);
    expect(done).toEqual({ mediaId: old, replaced: before.length }); // 5 sizes + og

    expect(await imageEdges(old)).toEqual([...DERIVATIVE_EDGES]);
    for (const v of before) expect(await env.MEDIA_PUBLIC.head(v.key)).toBeNull();
    // The master is untouched (INV-2).
    const after = await env.DB.prepare('SELECT original_key AS k FROM media WHERE id = ?')
      .bind(old)
      .first<{ k: string }>();
    expect(after?.k).toBe(master?.k);
    expect(await env.MEDIA_PRIVATE.head(master?.k ?? '')).not.toBeNull();

    // Stopped here: the rebuild knows what's left, and the page shows both.
    const left = await rebuildStatus(env.DB, ENV);
    expect(left.photos).not.toContain(old);
    expect(left.photos).toContain(fresh);
    const detail = await getPublicItemDetail(env.DB, item.slug);
    expect(detail?.media.map((m) => m.sources.length)).toEqual([7, 7]);
  });

  it('an old photo goes to the trash, comes back and is purged with all its files', async () => {
    const { old } = await mixedItem();
    const files = await variants(old);
    expect(files).toHaveLength(OLD_EDGES.length + 1);
    const t0 = new Date();
    await removeMedia(env.DB, old, ACTOR, t0);
    await restoreMedia(env.DB, old, ACTOR, t0);
    expect(await variants(old)).toEqual(files);

    await removeMedia(env.DB, old, ACTOR, t0);
    await purgeRemovedMedia(env.DB, env, new Date(t0.getTime() + 31 * DAY));
    expect(await variants(old)).toEqual([]);
    for (const v of files) expect(await env.MEDIA_PUBLIC.head(v.key)).toBeNull();
  });
});
