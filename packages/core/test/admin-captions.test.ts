/**
 * Captions for a video (MED-12, D-65): the file as uploaded stays private,
 * the rebuilt WebVTT is public only while the item is publicly visible, the
 * file a save or removal replaced is kept privately as the previous version
 * (INV-2, Train 5), and purges leave no files behind.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  editableCaptions,
  getCaptionsForEditing,
  getCaptionsSource,
  removeVideoCaptions,
  restorePreviousCaptions,
  serveEditorVideo,
  setVideoCaptions,
  shortTime,
} from '../src/admin/captions.ts';
import { DomainError } from '../src/admin/domain-error.ts';
import {
  createItem,
  restoreItem,
  setItemCategories,
  setItemStatus,
  trashItem,
} from '../src/admin/items.ts';
import { listItemMedia, purgeRemovedMedia, removeMedia } from '../src/admin/media.ts';
import { purgeItemNow } from '../src/admin/purge.ts';
import { ulid, randomKey } from '../src/ids.ts';
import { parseCaptions } from '../src/media/vtt.ts';
import { servePublicMedia } from '../src/public/media.ts';
import { ACTOR, count, insertCategory, insertMedia } from './db-helpers.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const FILE = 'WEBVTT\n\nNOTE caption-sentinel-note\n\n00:01.000 --> 00:02.000\nHello\n';

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    if (err instanceof DomainError) return { code: err.code, ...err.details };
    throw err;
  }
  return 'no error';
}

async function video(): Promise<{ itemId: string; mediaId: string }> {
  const item = await createItem(env.DB, { title: `Captioned ${Math.random()}` }, ACTOR);
  const mediaId = ulid();
  await env.DB.prepare(
    `INSERT INTO media (id, item_id, position, is_cover, kind, original_key, width, height,
       duration_s, has_audio, created_at)
     VALUES (?, ?, 0, 1, 'video', ?, 1280, 720, 10, 1, ?)`,
  )
    .bind(mediaId, item.id, randomKey(), new Date().toISOString())
    .run();
  return { itemId: item.id, mediaId };
}

async function captionKeys(
  mediaId: string,
): Promise<{ priv: string | null; prev: string | null; pub: string[] }> {
  const row = await env.DB.prepare(
    'SELECT captions_key AS k, previous_captions_key AS p FROM media WHERE id = ?',
  )
    .bind(mediaId)
    .first<{ k: string | null; p: string | null }>();
  const pub = await env.DB.prepare(
    "SELECT key FROM media_variants WHERE media_id = ? AND role = 'captions'",
  )
    .bind(mediaId)
    .all<{ key: string }>();
  return { priv: row?.k ?? null, prev: row?.p ?? null, pub: pub.results.map((r) => r.key) };
}

const get = (key: string) =>
  servePublicMedia(env.DB, env.MEDIA_PUBLIC, key, new Request(`https://x.test/media/${key}`));

describe('video captions (MED-12)', () => {
  it('keeps the upload private and serves the cleaned copy only while the item is public', async () => {
    const v = await video();
    expect(await setVideoCaptions(env.DB, env, v.mediaId, enc(FILE), ACTOR)).toMatchObject({
      cues: 1,
    });
    const keys = await captionKeys(v.mediaId);
    expect(keys.priv).not.toBeNull();
    expect(keys.pub).toHaveLength(1);
    const pubKey = keys.pub[0] as string;

    // As uploaded, privately (note included); never in the public bucket.
    const source = await getCaptionsSource(env.DB, env, v.mediaId);
    expect(await source?.text()).toBe(FILE);
    expect(await env.MEDIA_PUBLIC.head(String(keys.priv))).toBeNull();

    // Draft item: the public file is a 404 like any unknown key.
    expect(await get(pubKey)).toBeNull();

    const cat = await insertCategory('Captioned', `captioned-${Date.now()}`);
    await setItemCategories(env.DB, v.itemId, [cat], ACTOR);
    await setItemStatus(env.DB, v.itemId, 'public', ACTOR);
    const res = await get(pubKey);
    expect(res?.status).toBe(200);
    expect(res?.headers.get('content-type')).toBe('text/vtt');
    const body = (await res?.text()) ?? '';
    expect(body).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n');
    expect(body).not.toContain('caption-sentinel-note');

    const { active } = await listItemMedia(env.DB, v.itemId);
    expect(active[0]?.hasCaptions).toBe(true);

    await setItemStatus(env.DB, v.itemId, 'private', ACTOR);
    expect(await get(pubKey)).toBeNull();
  });

  it('keeps the replaced file as the previous version, deleting only the one before it', async () => {
    const v = await video();
    await setVideoCaptions(env.DB, env, v.mediaId, enc(FILE), ACTOR);
    const first = await captionKeys(v.mediaId);
    expect(first.prev).toBeNull();
    await setVideoCaptions(
      env.DB,
      env,
      v.mediaId,
      enc('1\n00:00:03,000 --> 00:00:04,000\nAgain\n'),
      ACTOR,
    );
    const second = await captionKeys(v.mediaId);
    expect(second.priv).not.toBe(first.priv);
    expect(second.prev).toBe(first.priv);
    expect(second.pub).toHaveLength(1);
    // The replaced file is kept privately, as it was uploaded; its public copy goes.
    expect(await (await getCaptionsSource(env.DB, env, v.mediaId, 'previous'))?.text()).toBe(FILE);
    expect(await env.MEDIA_PUBLIC.head(String(first.pub[0]))).toBeNull();
    expect(
      await count('audit_log', "action = 'media.captions_replace' AND target_id = ?", v.mediaId),
    ).toBe(1);
    const [listed] = (await listItemMedia(env.DB, v.itemId)).active;
    expect(listed?.hasPreviousCaptions).toBe(true);

    // A third save keeps only the second as previous: the first is deleted.
    await setVideoCaptions(env.DB, env, v.mediaId, enc('0:05 - 0:06\nThird\n'), ACTOR);
    const third = await captionKeys(v.mediaId);
    expect(third.prev).toBe(second.priv);
    expect(await env.MEDIA_PRIVATE.head(String(first.priv))).toBeNull();

    // Removing keeps the removed file as the previous version.
    await removeVideoCaptions(env.DB, env, v.mediaId, ACTOR);
    const removed = await captionKeys(v.mediaId);
    expect(removed).toEqual({ priv: null, prev: third.priv, pub: [] });
    expect(await env.MEDIA_PRIVATE.head(String(second.priv))).toBeNull();
    expect(await env.MEDIA_PUBLIC.head(String(third.pub[0]))).toBeNull();
    expect(await getCaptionsSource(env.DB, env, v.mediaId)).toBeNull();

    // New captions after a removal keep the removed ones as previous.
    await setVideoCaptions(env.DB, env, v.mediaId, enc(FILE), ACTOR);
    expect((await captionKeys(v.mediaId)).prev).toBe(third.priv);
  });

  it('restores the previous captions through the upload path, and can switch back', async () => {
    const v = await video();
    expect(await failure(restorePreviousCaptions(env.DB, env, v.mediaId, ACTOR))).toEqual({
      code: 'conflict',
      reasons: ['no_previous_captions'],
    });
    await setVideoCaptions(env.DB, env, v.mediaId, enc(FILE), ACTOR);
    await setVideoCaptions(env.DB, env, v.mediaId, enc('0:05 - 0:06\nNewer\n'), ACTOR);
    const before = await captionKeys(v.mediaId);

    const restored = await restorePreviousCaptions(env.DB, env, v.mediaId, ACTOR);
    expect(restored.cues).toBe(1);
    const after = await captionKeys(v.mediaId);
    // New keys for both files (MED-13); the newer captions are now the previous ones.
    expect(after.priv).not.toBe(before.prev);
    expect(after.pub).toEqual([restored.vttKey]);
    expect(after.prev).toBe(before.priv);
    expect(await (await getCaptionsSource(env.DB, env, v.mediaId))?.text()).toBe(FILE);
    expect(await env.MEDIA_PRIVATE.head(String(before.prev))).toBeNull();
    expect(await (await env.MEDIA_PUBLIC.get(restored.vttKey))?.text()).toContain('Hello');
    expect(
      await count('audit_log', "action = 'media.captions_restore' AND target_id = ?", v.mediaId),
    ).toBe(1);

    // And back again.
    await restorePreviousCaptions(env.DB, env, v.mediaId, ACTOR);
    expect(await (await getCaptionsSource(env.DB, env, v.mediaId))?.text()).toBe(
      '0:05 - 0:06\nNewer\n',
    );

    // After a removal, restoring brings the removed captions back and leaves no previous.
    await removeVideoCaptions(env.DB, env, v.mediaId, ACTOR);
    await restorePreviousCaptions(env.DB, env, v.mediaId, ACTOR);
    const back = await captionKeys(v.mediaId);
    expect(back.prev).toBeNull();
    expect(await (await getCaptionsSource(env.DB, env, v.mediaId))?.text()).toBe(
      '0:05 - 0:06\nNewer\n',
    );
  });

  it('never serves the previous file publicly, whatever the item’s status', async () => {
    const v = await video();
    const cat = await insertCategory('Captions previous', `captions-previous-${Date.now()}`);
    await setItemCategories(env.DB, v.itemId, [cat], ACTOR);
    await setVideoCaptions(env.DB, env, v.mediaId, enc(FILE), ACTOR);
    await setVideoCaptions(env.DB, env, v.mediaId, enc('0:05 - 0:06\nNewer\n'), ACTOR);
    await setItemStatus(env.DB, v.itemId, 'public', ACTOR);
    const { prev, pub } = await captionKeys(v.mediaId);
    expect(prev).not.toBeNull();
    // The public lookup reads only public variants: the previous key isn't one,
    // even if a public bucket somehow held a file under it.
    expect(await get(String(pub[0]))).not.toBeNull();
    expect(await get(String(prev))).toBeNull();
    expect(
      await servePublicMedia(
        env.DB,
        env.MEDIA_PRIVATE,
        String(prev),
        new Request(`https://x.test/media/${String(prev)}`),
      ),
    ).toBeNull();
    expect(await env.MEDIA_PUBLIC.head(String(prev))).toBeNull();
    // The admin's preview route for videos doesn't serve it either.
    expect(
      await serveEditorVideo(env.DB, env, v.mediaId, new Request('https://admin.test/x')),
    ).toBeNull();
  });

  it('keeps the previous file through the trash, and purges delete it', async () => {
    // An item in the trash keeps both files; restoring it keeps them; purging deletes them.
    const a = await video();
    await setVideoCaptions(env.DB, env, a.mediaId, enc(FILE), ACTOR);
    await setVideoCaptions(env.DB, env, a.mediaId, enc('0:05 - 0:06\nNewer\n'), ACTOR);
    const keysA = await captionKeys(a.mediaId);
    await trashItem(env.DB, a.itemId, ACTOR);
    await restoreItem(env.DB, a.itemId, ACTOR);
    expect(await captionKeys(a.mediaId)).toEqual(keysA);
    expect(await env.MEDIA_PRIVATE.head(String(keysA.prev))).not.toBeNull();
    await trashItem(env.DB, a.itemId, ACTOR);
    await purgeItemNow(env.DB, env, a.itemId, ACTOR);
    expect(await env.MEDIA_PRIVATE.head(String(keysA.priv))).toBeNull();
    expect(await env.MEDIA_PRIVATE.head(String(keysA.prev))).toBeNull();

    // A removed video is purged with both files after its 30 days.
    const b = await video();
    await setVideoCaptions(env.DB, env, b.mediaId, enc(FILE), ACTOR);
    await removeVideoCaptions(env.DB, env, b.mediaId, ACTOR);
    const keysB = await captionKeys(b.mediaId);
    expect(keysB.prev).not.toBeNull();
    await removeMedia(env.DB, b.mediaId, ACTOR);
    await purgeRemovedMedia(env.DB, env, new Date(Date.now() + 31 * 24 * 3600 * 1000));
    expect(await env.MEDIA_PRIVATE.head(String(keysB.prev))).toBeNull();
  });

  it('refuses photos, removed videos and bad files, storing nothing', async () => {
    const item = await createItem(env.DB, { title: 'A photo' }, ACTOR);
    const photo = await insertMedia(item.id);
    expect(await failure(setVideoCaptions(env.DB, env, photo, enc(FILE), ACTOR))).toEqual({
      code: 'invalid',
      reason: 'not_a_video',
    });

    const v = await video();
    expect(
      await failure(
        setVideoCaptions(
          env.DB,
          env,
          v.mediaId,
          enc('WEBVTT\n\n00:20.000 --> 00:21.000\nx\n'),
          ACTOR,
        ),
      ),
    ).toEqual({ code: 'invalid', reason: 'captions_starts_after_end', block: 1 });
    expect(await captionKeys(v.mediaId)).toEqual({ priv: null, prev: null, pub: [] });

    // A removed video (in its 30 days of restore) takes no new captions.
    await removeMedia(env.DB, v.mediaId, ACTOR);
    expect(await failure(setVideoCaptions(env.DB, env, v.mediaId, enc(FILE), ACTOR))).toEqual({
      code: 'conflict',
      reasons: ['media_removed'],
    });
    expect(await failure(setVideoCaptions(env.DB, env, 'nope', enc(FILE), ACTOR))).toEqual({
      code: 'not_found',
    });
  });

  it('opens captions as the plain text the help teaches, reading back to the same file', async () => {
    const v = await video();
    expect(await getCaptionsForEditing(env.DB, env, v.mediaId)).toEqual({
      text: '',
      cues: 0,
      vttKey: null,
    });
    const saved = await setVideoCaptions(env.DB, env, v.mediaId, enc(FILE), ACTOR);
    const opened = await getCaptionsForEditing(env.DB, env, v.mediaId);
    // The NOTE is the owner's own and stays in the downloadable file, not in the text.
    expect(opened).toEqual({ text: '0:01 - 0:02\nHello\n', cues: 1, vttKey: saved.vttKey });

    // Saving the text unchanged publishes the same captions, under new keys (MED-13).
    const before = await captionKeys(v.mediaId);
    const firstPublic = await (await env.MEDIA_PUBLIC.get(saved.vttKey))?.text();
    const again = await setVideoCaptions(env.DB, env, v.mediaId, enc(opened.text), ACTOR);
    const after = await captionKeys(v.mediaId);
    expect(again.vttKey).not.toBe(saved.vttKey);
    expect(after.priv).not.toBe(before.priv);
    expect(after.pub).toEqual([again.vttKey]);
    expect(await (await env.MEDIA_PUBLIC.get(again.vttKey))?.text()).toBe(firstPublic);
    expect(await env.MEDIA_PUBLIC.head(saved.vttKey)).toBeNull();
  });

  it('refuses to open captions of a photo, a removed video or an unknown id', async () => {
    const item = await createItem(env.DB, { title: 'Another photo' }, ACTOR);
    const photo = await insertMedia(item.id);
    expect(await failure(getCaptionsForEditing(env.DB, env, photo))).toEqual({
      code: 'invalid',
      reason: 'not_a_video',
    });
    expect(await failure(getCaptionsForEditing(env.DB, env, 'nope'))).toEqual({
      code: 'not_found',
    });
    const v = await video();
    await removeMedia(env.DB, v.mediaId, ACTOR);
    expect(await failure(getCaptionsForEditing(env.DB, env, v.mediaId))).toEqual({
      code: 'conflict',
      reasons: ['media_removed'],
    });
  });

  it('serves the video to the editor with byte ranges, and nothing else', async () => {
    const v = await video();
    const key = randomKey();
    const bytes = new Uint8Array(1000).map((_, i) => i % 251);
    await env.MEDIA_PUBLIC.put(key, bytes);
    await env.DB.prepare(
      `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
       VALUES (?, ?, 'video', 1280, 720, 'video/mp4', 1000)`,
    )
      .bind(key, v.mediaId)
      .run();
    const ask = (range?: string) =>
      serveEditorVideo(
        env.DB,
        env,
        v.mediaId,
        new Request('https://admin.test/x', range ? { headers: { range } } : {}),
      );

    const whole = await ask();
    expect(whole?.status).toBe(200);
    expect(whole?.headers.get('content-type')).toBe('video/mp4');
    expect(whole?.headers.get('accept-ranges')).toBe('bytes');
    expect((await whole?.arrayBuffer())?.byteLength).toBe(1000);

    const part = await ask('bytes=10-19');
    expect(part?.status).toBe(206);
    expect(part?.headers.get('content-range')).toBe('bytes 10-19/1000');
    expect([...new Uint8Array((await part?.arrayBuffer()) ?? new ArrayBuffer(0))]).toEqual([
      ...bytes.slice(10, 20),
    ]);
    expect((await ask('bytes=-5'))?.headers.get('content-range')).toBe('bytes 995-999/1000');
    expect((await ask('bytes=5000-'))?.status).toBe(416);

    // Never a master, a photo or an unknown id.
    const item = await createItem(env.DB, { title: 'Photo, no video' }, ACTOR);
    const photo = await insertMedia(item.id);
    const req = new Request('https://admin.test/x');
    expect(await serveEditorVideo(env.DB, env, photo, req)).toBeNull();
    expect(await serveEditorVideo(env.DB, env, 'nope', req)).toBeNull();
    expect(await serveEditorVideo(env.DB, env, ulid(), req)).toBeNull();
  });
});

describe('captions as editable text', () => {
  const roundTrip = (file: string, duration = 120) => {
    const { vtt } = parseCaptions(enc(file), duration);
    const text = editableCaptions(vtt, duration);
    expect(parseCaptions(enc(text), duration).vtt).toBe(vtt);
    return text;
  };

  it('writes times the short way people type them, exact to the millisecond', () => {
    expect(shortTime(0)).toBe('0:00');
    expect(shortTime(3)).toBe('0:03');
    expect(shortTime(62.5)).toBe('1:02.5');
    expect(shortTime(7.25)).toBe('0:07.25');
    expect(shortTime(0.001)).toBe('0:00.001');
    expect(shortTime(3607.125)).toBe('1:00:07.125');
  });

  it('turns WebVTT, SubRip and typed text into the same plain form', () => {
    expect(
      roundTrip(
        'WEBVTT Kind: captions\n\nNOTE private\n\nc1\n00:00:01.500 --> 00:00:03.000\n<v Bob>Hi</v> <i>there</i>\n\n00:04.000 --> 00:05.000\nTwo\nlines\n',
      ),
    ).toBe('0:01.5 - 0:03\nHi <i>there</i>\n\n0:04 - 0:05\nTwo\nlines\n');
    expect(roundTrip('1\n00:00:01,000 --> 00:00:02,000\nSRT\n')).toBe('0:01 - 0:02\nSRT\n');
    expect(roundTrip('0:00.5 - 0:03\nTyped\n')).toBe('0:00.5 - 0:03\nTyped\n');
  });

  it('keeps placement settings, with an arrow so they still read', () => {
    expect(roundTrip('WEBVTT\n\n00:01.000 --> 00:02.000 align:start line:10%\nLeft\n')).toBe(
      '0:01 --> 0:02 align:start line:10%\nLeft\n',
    );
  });

  it('shows & < > as typed when that reads back the same, and as written when not', () => {
    expect(roundTrip('0:01 - 0:02\nTom & Jerry, 1 < 2 > 0\n')).toBe(
      '0:01 - 0:02\nTom & Jerry, 1 < 2 > 0\n',
    );
    // `&lt;3 x>` shown as `<3 x>` would read back as a tag and vanish.
    expect(roundTrip('0:01 - 0:02\nI &lt;3 x>y\n')).toBe('0:01 - 0:02\nI &lt;3 x&gt;y\n');
  });
});
