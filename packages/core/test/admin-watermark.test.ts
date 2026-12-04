/**
 * The watermark (MED-06, D-100): which files carry it, the effective text,
 * what uploads record, which photos are out of date, and the re-make that
 * swaps a photo's public files in place.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createItem, trashItem, updateItem } from '../src/admin/items.ts';
import {
  assignInboxPhotos,
  beginUpload,
  finalizeInboxUpload,
  finalizeUpload,
  removeMedia,
  storeUploadPart,
} from '../src/admin/media.ts';
import { getSettings, updateSettings } from '../src/admin/settings.ts';
import {
  REBUILD_SETTING_KEY,
  rebuildStatus,
  startRebuild,
  beginRemake,
  effectiveWatermark,
  finalizeRemake,
  isRemakeUpload,
  recordedWatermark,
  watermarkFor,
  watermarkStatus,
} from '../src/admin/watermark.ts';
import { watermarkBox, watermarkEligible, type PlannedPart } from '../src/media/index.ts';
import { ACTOR } from './db-helpers.ts';
import { makeJpeg, makeWebp } from './image-fixtures.ts';

const DEFAULTS = { ownerName: 'Oddacious', domain: 'example.org' };
const TEXT = '© Oddacious · example.org';

const fileFor = (p: PlannedPart) =>
  p.format === 'image/jpeg'
    ? makeJpeg({ width: p.width, height: p.height })
    : makeWebp({ width: p.width, height: p.height });

async function storeAll(uploadId: string, parts: PlannedPart[]) {
  for (const p of parts)
    await storeUploadPart(env.DB, env, uploadId, p.name, fileFor(p), 'Oddacious');
}

async function addPhoto(itemId: string, watermark: string | null): Promise<string> {
  const { uploadId, parts } = await beginUpload(env.DB, itemId, { width: 4032, height: 3024 });
  await storeAll(uploadId, parts);
  return (await finalizeUpload(env.DB, env, uploadId, '', ACTOR, new Date(), { watermark }))
    .mediaId;
}

const variants = async (mediaId: string) =>
  (
    await env.DB.prepare(
      'SELECT key, role, width, height, watermark_text AS text, watermarked FROM media_variants WHERE media_id = ? ORDER BY width',
    )
      .bind(mediaId)
      .all<{
        key: string;
        role: string;
        width: number;
        height: number;
        text: string | null;
        watermarked: number;
      }>()
  ).results;

describe('which files and where (MED-06)', () => {
  it('only public sizes of 800 px and up, the share image, posters and videos', () => {
    expect(watermarkEligible({ role: 'image', width: 400, height: 300 })).toBe(false);
    expect(watermarkEligible({ role: 'image', width: 600, height: 800 })).toBe(true); // long edge
    expect(watermarkEligible({ role: 'og', width: 1200, height: 630 })).toBe(true);
    expect(watermarkEligible({ role: 'poster', width: 400, height: 225 })).toBe(false);
    expect(watermarkEligible({ role: 'video', width: 1080, height: 1920 })).toBe(true);
    expect(watermarkEligible({ role: 'original', width: 4032, height: 3024 })).toBe(false);
  });

  it('sits bottom-right inside the image, and long text shrinks to fit', () => {
    const measure = (size: number) => size * 20; // about 20 em wide
    const box = watermarkBox(2048, 1365, measure);
    expect(box.fontSize).toBe(37);
    expect(box.x + box.width).toBe(2048 - 41); // 2 % margin
    expect(box.y + box.height).toBe(1365 - 41);
    const narrow = watermarkBox(800, 1200, (size) => size * 60);
    expect(narrow.width).toBeLessThanOrEqual(800 * 0.9 + 1);
    expect(narrow.x).toBeGreaterThanOrEqual(0);
  });
});

describe('the text (Settings and item overrides)', () => {
  it('fills the tokens; an item can switch it on or off', async () => {
    const s = await getSettings(env.DB, DEFAULTS);
    expect(effectiveWatermark(s, 'inherit', 'example.org')).toBe(TEXT);
    expect(effectiveWatermark(s, 'off', 'example.org')).toBeNull();
    expect(effectiveWatermark({ ...s, watermarkEnabled: false }, 'inherit', 'x.org')).toBeNull();
    expect(effectiveWatermark({ ...s, watermarkEnabled: false }, 'on', 'x.org')).toBe(
      '© Oddacious · x.org',
    );
    expect(recordedWatermark({ role: 'image', width: 400, height: 300 }, TEXT)).toBeNull();
    expect(recordedWatermark({ role: 'video', width: 1080, height: 1920 }, TEXT)).toBe(TEXT);
    expect(recordedWatermark({ role: 'video', width: 1080, height: 1920 }, null)).toBeNull();
  });
});

describe('recording and the out-of-date list', () => {
  it('uploads record the drawn text on the files that carry it', async () => {
    const item = await createItem(env.DB, { title: 'Watermarked' }, ACTOR);
    const id = await addPhoto(item.id, TEXT);
    for (const v of await variants(id)) {
      const should = Math.max(v.width, v.height) >= 800 || v.role === 'og';
      expect(v.text).toBe(should ? TEXT : null);
      expect(Boolean(v.watermarked)).toBe(should);
    }
    expect((await watermarkStatus(env.DB, DEFAULTS)).photos).not.toContain(id);
  });

  it('old photos, a changed text and an item switched off are out of date; the trash is not', async () => {
    const item = await createItem(env.DB, { title: 'Old photos' }, ACTOR);
    const old = await addPhoto(item.id, null);
    expect((await watermarkStatus(env.DB, DEFAULTS)).photos).toContain(old);

    const fresh = await addPhoto(item.id, TEXT);
    await updateSettings(env.DB, { watermarkText: '© {owner}' }, ACTOR);
    expect((await watermarkStatus(env.DB, DEFAULTS)).photos).toContain(fresh);
    await updateSettings(env.DB, { watermarkText: '© {owner} · {domain}' }, ACTOR);
    expect((await watermarkStatus(env.DB, DEFAULTS)).photos).not.toContain(fresh);

    await updateItem(env.DB, item.id, { watermarkOverride: 'off' }, ACTOR);
    expect(await watermarkFor(env.DB, item.id, DEFAULTS)).toBeNull();
    const status = await watermarkStatus(env.DB, DEFAULTS);
    expect(status.photos).toContain(fresh); // carries text it shouldn't
    expect(status.photos).not.toContain(old); // carries none, as it should now

    await trashItem(env.DB, item.id, ACTOR);
    const after = await watermarkStatus(env.DB, DEFAULTS);
    expect(after.photos).not.toContain(fresh);
    expect(after.photos).not.toContain(old);
  });

  it('inbox photos keep their drawn text when filed into an item', async () => {
    const { uploadId, parts } = await beginUpload(env.DB, null, { width: 4032, height: 3024 });
    await storeAll(uploadId, parts);
    const { inboxId } = await finalizeInboxUpload(env.DB, env, uploadId, ACTOR, new Date(), TEXT);
    const item = await createItem(env.DB, { title: 'From the inbox' }, ACTOR);
    await assignInboxPhotos(env.DB, { photoIds: [inboxId], itemId: item.id }, ACTOR);
    const row = await env.DB.prepare('SELECT id FROM media WHERE item_id = ?')
      .bind(item.id)
      .first<{ id: string }>();
    const vs = await variants(row?.id ?? '');
    expect(vs.filter((v) => v.text === TEXT).length).toBeGreaterThan(0);
    expect(vs.find((v) => v.width === 400)?.text ?? null).toBeNull();
  });
});

describe('re-making a photo (D-100)', () => {
  it('replaces the public files in one swap, deletes the old ones, keeps the master', async () => {
    const item = await createItem(env.DB, { title: 'Remake me' }, ACTOR);
    const id = await addPhoto(item.id, null);
    const before = await variants(id);
    const masterBefore = await env.DB.prepare('SELECT original_key AS k FROM media WHERE id = ?')
      .bind(id)
      .first<{ k: string }>();

    const began = await beginRemake(env.DB, id, DEFAULTS);
    expect(began.watermark).toBe(TEXT);
    expect(began.parts.some((p) => p.role === 'original')).toBe(false);
    expect(await isRemakeUpload(env.DB, began.uploadId)).toBe(true);
    // Not finished: missing files are refused, and nothing changes.
    await expect(finalizeRemake(env.DB, env, began.uploadId, TEXT, ACTOR)).rejects.toThrow();
    expect(await variants(id)).toEqual(before);

    await storeAll(began.uploadId, began.parts);
    const done = await finalizeRemake(env.DB, env, began.uploadId, TEXT, ACTOR);
    expect(done).toEqual({ mediaId: id, replaced: before.length });

    const after = await variants(id);
    expect(after.map((v) => v.key)).not.toEqual(expect.arrayContaining(before.map((v) => v.key)));
    expect(after.filter((v) => v.text === TEXT).length).toBeGreaterThan(0);
    for (const v of before) expect(await env.MEDIA_PUBLIC.head(v.key)).toBeNull();
    const masterAfter = await env.DB.prepare('SELECT original_key AS k FROM media WHERE id = ?')
      .bind(id)
      .first<{ k: string }>();
    expect(masterAfter?.k).toBe(masterBefore?.k);
    expect(await env.MEDIA_PRIVATE.head(masterAfter?.k ?? '')).not.toBeNull();
    expect((await watermarkStatus(env.DB, DEFAULTS)).photos).not.toContain(id);
    expect(await isRemakeUpload(env.DB, began.uploadId)).toBe(false);
  });

  it('refuses unknown media', async () => {
    await expect(beginRemake(env.DB, '01AAAAAAAAAAAAAAAAAAAAAAAA', DEFAULTS)).rejects.toThrow();
    expect(await isRemakeUpload(env.DB, 'not-a-key')).toBe(false);
  });
});

describe("the privacy suite's planted records", () => {
  it('are never listed for re-making (they have no real files)', async () => {
    const item = await createItem(env.DB, { title: 'Sentinel holder' }, ACTOR);
    await env.DB.prepare(
      "INSERT INTO media (id, item_id, position, is_cover, kind, original_key, width, height, created_at) VALUES ('01SENTMTESTTESTTESTTEST001', ?, 0, 1, 'image', 'nosuchkey00000000000000000', 4032, 3024, ?)",
    )
      .bind(item.id, new Date().toISOString())
      .run();
    await env.DB.prepare(
      "INSERT INTO media_variants (key, media_id, role, width, height, format, bytes) VALUES ('nosuchvariant0000000000001', '01SENTMTESTTESTTESTTEST001', 'image', 1200, 900, 'image/webp', 10)",
    ).run();
    expect((await watermarkStatus(env.DB, DEFAULTS)).photos).not.toContain(
      '01SENTMTESTTESTTESTTEST001',
    );
  });
});

describe('rebuilding every public file (M7 step 6)', () => {
  async function remake(id: string): Promise<void> {
    const began = await beginRemake(env.DB, id, DEFAULTS);
    await storeAll(began.uploadId, began.parts);
    await finalizeRemake(env.DB, env, began.uploadId, began.watermark, ACTOR);
  }

  it('covers every photo, trash included, and carries on where it stopped', async () => {
    const item = await createItem(env.DB, { title: 'Rebuild me' }, ACTOR);
    const a = await addPhoto(item.id, TEXT); // up to date: still rebuilt
    const b = await addPhoto(item.id, TEXT);
    const removed = await addPhoto(item.id, TEXT);
    await removeMedia(env.DB, removed, ACTOR);
    const trashed = await createItem(env.DB, { title: 'Rebuild me, trashed' }, ACTOR);
    const inTrash = await addPhoto(trashed.id, TEXT);
    await trashItem(env.DB, trashed.id, ACTOR);

    const before = await rebuildStatus(env.DB, 'staging');
    expect(before.since).toBeNull();
    expect(before.photos).toEqual(expect.arrayContaining([a, b, removed, inTrash]));
    expect(before.total).toBeGreaterThanOrEqual(4);
    // D-100's out-of-date list has none of them.
    expect((await watermarkStatus(env.DB, DEFAULTS)).photos).not.toContain(a);

    const t0 = new Date();
    const started = await startRebuild(env.DB, 'staging', false, ACTOR, t0);
    expect(started.since).toBe(t0.toISOString());
    expect(started.photos).toEqual(expect.arrayContaining([a, b, removed, inTrash]));

    // Re-made after the start: done, including the ones in the trash.
    await remake(a);
    await remake(removed);
    await remake(inTrash);
    const mid = await startRebuild(env.DB, 'staging', false, ACTOR, new Date(Date.now() + 5000));
    expect(mid.since).toBe(t0.toISOString()); // carrying on keeps the start
    expect(mid.photos).toContain(b);
    expect(mid.photos).not.toContain(a);
    expect(mid.photos).not.toContain(removed);
    expect(mid.photos).not.toContain(inTrash);

    // Starting again from the beginning: everything is left again.
    const again = await startRebuild(env.DB, 'staging', true, ACTOR, new Date(Date.now() + 60_000));
    expect(again.photos).toEqual(expect.arrayContaining([a, b, removed, inTrash]));
    const audit = await env.DB.prepare(
      "SELECT count(*) AS n FROM audit_log WHERE action = 'media.rebuild_start'",
    ).first<{ n: number }>();
    expect(audit?.n).toBeGreaterThanOrEqual(2);
  });

  it("a rebuild started on another environment doesn't count (settings move with the collection)", async () => {
    await startRebuild(env.DB, 'staging', true, ACTOR);
    expect((await rebuildStatus(env.DB, 'staging')).since).not.toBeNull();
    const there = await rebuildStatus(env.DB, 'production');
    expect(there.since).toBeNull();
    expect(there.photos.length + there.videos.length).toBe(there.total);
    // A damaged setting is "not started", never an error.
    await env.DB.prepare('UPDATE settings SET value = ? WHERE key = ?')
      .bind('{not json', REBUILD_SETTING_KEY)
      .run();
    expect((await rebuildStatus(env.DB, 'staging')).since).toBeNull();
  });

  it("leaves out the privacy suite's planted records and counts the inbox", async () => {
    const item = await createItem(env.DB, { title: 'Sentinel holder 2' }, ACTOR);
    await env.DB.prepare(
      "INSERT INTO media (id, item_id, position, is_cover, kind, original_key, width, height, created_at) VALUES ('01SENTMTESTTESTTESTTEST002', ?, 0, 1, 'image', 'nosuchkey00000000000000001', 4032, 3024, ?)",
    )
      .bind(item.id, new Date().toISOString())
      .run();
    const { uploadId, parts } = await beginUpload(env.DB, null, { width: 4032, height: 3024 });
    await storeAll(uploadId, parts);
    await finalizeInboxUpload(env.DB, env, uploadId, ACTOR);
    const s = await rebuildStatus(env.DB, 'local');
    expect(s.photos).not.toContain('01SENTMTESTTESTTESTTEST002');
    expect(s.inbox).toBeGreaterThanOrEqual(1);
  });
});
