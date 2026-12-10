/**
 * Captions for a video (MED-12, D-65). One caption file per video:
 *
 * - the file **as uploaded** is kept in media-private (`media.captions_key`),
 *   so nothing the owner wrote is lost and they can download it again;
 * - the **rebuilt** public WebVTT (media/vtt.ts: no comments, styles or
 *   unknown tags) is a `captions` variant in media-public, served like every
 *   other public file: only while the item is publicly visible (MED-10).
 *
 * Replacing or removing captions keeps the private file it replaced as the
 * **previous version** (`media.previous_captions_key`, INV-2; amends D-65 (5),
 * Train 5), which the owner can download or restore; the one before that is
 * deleted once the database points at the new state, and stays in the
 * off-site backup for 365 days (BAK-03). Restoring swaps the two through the
 * same checks and new keys as an upload (MED-13). The previous file is never
 * public: it has no public variant, and public pages serve only variants.
 */
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { items, media, mediaVariants } from '../db/schema.ts';
import { logEvent } from '../errors.ts';
import { ULID_PATTERN, randomKey } from '../ids.ts';
import { CaptionsError, parseCaptions, parseTiming } from '../media/vtt.ts';
import { audit, run, type Db } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import type { MediaBuckets } from './media.ts';

export { CAPTIONS_MAX_BYTES } from '../media/vtt.ts';

async function videoRow(db: Db, mediaId: string) {
  if (!ULID_PATTERN.test(mediaId)) throw new DomainError('not_found');
  const [row] = await db
    .select({
      id: media.id,
      itemId: media.itemId,
      kind: media.kind,
      durationS: media.durationS,
      captionsKey: media.captionsKey,
      previousCaptionsKey: media.previousCaptionsKey,
      deletedAt: media.deletedAt,
    })
    .from(media)
    .where(eq(media.id, mediaId))
    .limit(1);
  if (!row) throw new DomainError('not_found');
  if (row.kind !== 'video') throw new DomainError('invalid', { reason: 'not_a_video' });
  if (row.deletedAt !== null) throw new DomainError('conflict', { reasons: ['media_removed'] });
  return row;
}

async function captionVariantKeys(db: Db, mediaId: string): Promise<string[]> {
  const rows = await db
    .select({ key: mediaVariants.key })
    .from(mediaVariants)
    .where(and(eq(mediaVariants.mediaId, mediaId), eq(mediaVariants.role, 'captions')));
  return rows.map((r) => r.key);
}

async function deleteQuietly(bucket: R2Bucket, keys: string[], which: string): Promise<void> {
  if (keys.length === 0) return;
  try {
    await bucket.delete(keys);
  } catch {
    logEvent('error', 'captions_storage_delete_failed', { bucket: which, count: keys.length });
  }
}

/**
 * For re-making a video's public files from the masters (D-100; the rebuild
 * of every public file, M7 step 6): the public captions are made again from
 * the private file as uploaded, and stored under a new key. Returns that
 * file and the old public ones (to delete once the records are swapped), or
 * null if the video has no captions. A missing private file is an error:
 * the video's re-make stops before anything is swapped.
 */
export async function remakeCaptionsFile(
  db: Db,
  buckets: MediaBuckets,
  mediaId: string,
): Promise<{ key: string; bytes: number; old: string[] } | null> {
  const [row] = await db
    .select({ captionsKey: media.captionsKey, durationS: media.durationS })
    .from(media)
    .where(eq(media.id, mediaId))
    .limit(1);
  if (!row?.captionsKey) return null;
  const source = await buckets.MEDIA_PRIVATE.get(row.captionsKey);
  if (!source) throw new DomainError('conflict', { reasons: ['captions_missing'] });
  let vtt: string;
  try {
    ({ vtt } = parseCaptions(new Uint8Array(await source.arrayBuffer()), row.durationS ?? 0));
  } catch (err) {
    if (err instanceof CaptionsError)
      throw new DomainError('invalid', { reason: `captions_${err.reason}` });
    throw err;
  }
  const bytes = new TextEncoder().encode(vtt);
  const key = randomKey();
  await buckets.MEDIA_PUBLIC.put(key, bytes, {
    httpMetadata: { contentType: 'text/vtt; charset=utf-8' },
  });
  return { key, bytes: bytes.length, old: await captionVariantKeys(db, mediaId) };
}

/**
 * A caption time as people type it (D-65 (1)): `0:03`, `1:02.5`, `1:00:07.25`.
 * Exact to the millisecond, so the text reads back to the same times.
 */
export function shortTime(seconds: number): string {
  const total = Math.round(seconds * 1000);
  const ms = total % 1000;
  const s = Math.floor(total / 1000) % 60;
  const min = Math.floor(total / 60_000) % 60;
  const h = Math.floor(total / 3_600_000);
  const frac = ms ? `.${String(ms).padStart(3, '0').replace(/0+$/, '')}` : '';
  const ss = `${String(s).padStart(2, '0')}${frac}`;
  return h ? `${h}:${String(min).padStart(2, '0')}:${ss}` : `${min}:${ss}`;
}

/** `&amp;`, `&lt;` and `&gt;` back to the characters the owner typed. */
const plainText = (line: string) =>
  line.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/**
 * Captions as the plain text the editor's help teaches (D-65 (1)): a time
 * line (`0:01 - 0:03`; with `-->` when the caption has placement settings),
 * its words, an empty line. Made from the cleaned public copy, so comments,
 * styles and cue names a caption tool added are not in it.
 *
 * The text always reads back to exactly the same public captions: `&amp;`
 * and friends are shown as the characters they stand for only when that
 * holds for the whole file (a `<` that would read back as a tag stays `&lt;`).
 */
export function editableCaptions(vtt: string, durationS: number): string {
  const blocks = vtt
    .replace(/^WEBVTT\n\n/, '')
    .trimEnd()
    .split('\n\n');
  const render = (plain: boolean) =>
    `${blocks
      .map((block) => {
        const [head = '', ...lines] = block.split('\n');
        const t = parseTiming(head);
        if (!t) throw new Error('editableCaptions: not a rebuilt caption file');
        const time = t.settings
          ? `${shortTime(t.start)} --> ${shortTime(t.end)}${t.settings}`
          : `${shortTime(t.start)} - ${shortTime(t.end)}`;
        return [time, ...(plain ? lines.map(plainText) : lines)].join('\n');
      })
      .join('\n\n')}\n`;
  const readsBack = (text: string) => {
    try {
      return parseCaptions(new TextEncoder().encode(text), durationS).vtt === vtt;
    } catch {
      return false;
    }
  };
  const plain = render(true);
  return readsBack(plain) ? plain : render(false);
}

/** What the item editor's caption editor opens with. */
export interface CaptionsForEditing {
  /** The captions as editable text; empty when the video has none yet. */
  text: string;
  /** How many captions that is. */
  cues: number;
  /** The public caption file (served to the owner at /media/<key>), to show on the video. */
  vttKey: string | null;
}

/** A video's captions as plain text for editing in place (owner only). */
export async function getCaptionsForEditing(
  d1: D1Database,
  buckets: MediaBuckets,
  mediaId: string,
): Promise<CaptionsForEditing> {
  const db = drizzle(d1);
  const row = await videoRow(db, mediaId);
  const [vttKey = null] = await captionVariantKeys(db, mediaId);
  if (!row.captionsKey) return { text: '', cues: 0, vttKey };
  const source = await buckets.MEDIA_PRIVATE.get(row.captionsKey);
  if (!source) throw new DomainError('conflict', { reasons: ['captions_missing'] });
  const bytes = new Uint8Array(await source.arrayBuffer());
  try {
    const { vtt, cues } = parseCaptions(bytes, row.durationS ?? 0);
    return { text: editableCaptions(vtt, row.durationS ?? 0), cues, vttKey };
  } catch (err) {
    if (!(err instanceof CaptionsError)) throw err;
    // Can't happen for a file that was accepted; show it as it is, so the
    // owner can still fix it.
    return { text: new TextDecoder().decode(bytes), cues: 0, vttKey };
  }
}

/**
 * One `bytes=` range of a file of `size` bytes, as the public media host reads
 * it (public/media.ts, not imported here: it brings the edge cache with it).
 * Null: send the whole file; 'invalid': 416.
 */
function editorRange(
  header: string | null,
  size: number,
): { offset: number; length: number } | null | 'invalid' {
  const m = header ? /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header.trim()) : null;
  if (!m) return null;
  const [, a = '', b = ''] = m;
  if (a === '' && b === '') return null;
  if (a === '') {
    const n = Math.min(Number(b), size);
    return n === 0 ? 'invalid' : { offset: size - n, length: n };
  }
  const start = Number(a);
  const end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
  if (start >= size || end < start) return 'invalid';
  return { offset: start, length: end - start + 1 };
}

/**
 * The video's public file for the owner's caption editor, with single-range
 * requests (Safari plays video only with them). Any of the owner's videos,
 * whatever its item's status; never a master. Null for a 404.
 */
export async function serveEditorVideo(
  d1: D1Database,
  buckets: MediaBuckets,
  mediaId: string,
  request: Request,
): Promise<Response | null> {
  if (!ULID_PATTERN.test(mediaId)) return null;
  const db = drizzle(d1);
  const [row] = await db
    .select({ key: mediaVariants.key, format: mediaVariants.format })
    .from(mediaVariants)
    .where(and(eq(mediaVariants.mediaId, mediaId), eq(mediaVariants.role, 'video')))
    .limit(1);
  if (!row) return null;
  const head = await buckets.MEDIA_PUBLIC.head(row.key);
  if (!head) return null;
  const headers = new Headers({
    'Content-Type': row.format,
    'Cache-Control': 'private, no-cache',
    'Accept-Ranges': 'bytes',
    ETag: head.httpEtag,
  });
  const range = editorRange(request.headers.get('range'), head.size);
  if (range === 'invalid') {
    headers.set('Content-Range', `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (range === null) {
    const obj = await buckets.MEDIA_PUBLIC.get(row.key);
    if (!obj) return null;
    headers.set('Content-Length', String(head.size));
    return new Response(obj.body, { status: 200, headers });
  }
  const { offset, length } = range;
  const obj = await buckets.MEDIA_PUBLIC.get(row.key, { range: { offset, length } });
  if (!obj) return null;
  headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${head.size}`);
  headers.set('Content-Length', String(length));
  return new Response(obj.body, { status: 206, headers });
}

/**
 * Adds or replaces a video's captions, from an uploaded file or the text
 * edited in place (the same checks and the same new keys either way, MED-13).
 * The file replaced becomes the previous version. Returns the number of
 * captions published and the new public file's key.
 */
export async function setVideoCaptions(
  d1: D1Database,
  buckets: MediaBuckets,
  mediaId: string,
  bytes: Uint8Array,
  actor: string,
  now: Date = new Date(),
): Promise<{ cues: number; vttKey: string }> {
  const db = drizzle(d1);
  return writeCaptions(db, buckets, await videoRow(db, mediaId), bytes, actor, now, false);
}

/**
 * Brings the previous captions back: they are checked again and published
 * under new keys like an upload, and the captions they replace (if any)
 * become the previous version, so a restore can itself be undone.
 */
export async function restorePreviousCaptions(
  d1: D1Database,
  buckets: MediaBuckets,
  mediaId: string,
  actor: string,
  now: Date = new Date(),
): Promise<{ cues: number; vttKey: string }> {
  const db = drizzle(d1);
  const row = await videoRow(db, mediaId);
  if (!row.previousCaptionsKey) {
    throw new DomainError('conflict', { reasons: ['no_previous_captions'] });
  }
  const source = await buckets.MEDIA_PRIVATE.get(row.previousCaptionsKey);
  if (!source) throw new DomainError('conflict', { reasons: ['captions_missing'] });
  const bytes = new Uint8Array(await source.arrayBuffer());
  return writeCaptions(db, buckets, row, bytes, actor, now, true);
}

async function writeCaptions(
  db: Db,
  buckets: MediaBuckets,
  row: Awaited<ReturnType<typeof videoRow>>,
  bytes: Uint8Array,
  actor: string,
  now: Date,
  restoring: boolean,
): Promise<{ cues: number; vttKey: string }> {
  const mediaId = row.id;
  let vtt: string;
  let cues: number;
  try {
    ({ vtt, cues } = parseCaptions(bytes, row.durationS ?? 0));
  } catch (err) {
    if (err instanceof CaptionsError) {
      throw new DomainError('invalid', {
        reason: `captions_${err.reason}`,
        ...(err.cue === null ? {} : { block: err.cue }),
      });
    }
    throw err;
  }
  // Restoring: the current file (if any) becomes the previous one, and the
  // restored file lives on under its new key. Otherwise the current file
  // becomes the previous one; with no current file, the previous one stays.
  const previous = restoring ? row.captionsKey : (row.captionsKey ?? row.previousCaptionsKey);
  const dropped = restoring
    ? row.previousCaptionsKey
    : row.captionsKey
      ? row.previousCaptionsKey
      : null;
  const publicBytes = new TextEncoder().encode(vtt);
  const privateKey = randomKey();
  const publicKey = randomKey();
  await buckets.MEDIA_PRIVATE.put(privateKey, bytes, {
    httpMetadata: { contentType: 'text/plain; charset=utf-8' },
  });
  await buckets.MEDIA_PUBLIC.put(publicKey, publicBytes, {
    httpMetadata: { contentType: 'text/vtt; charset=utf-8' },
  });
  const oldPublic = await captionVariantKeys(db, mediaId);
  const at = now.toISOString();
  try {
    await run(db, [
      db
        .delete(mediaVariants)
        .where(and(eq(mediaVariants.mediaId, mediaId), eq(mediaVariants.role, 'captions'))),
      db.insert(mediaVariants).values({
        key: publicKey,
        mediaId,
        role: 'captions',
        width: 0,
        height: 0,
        format: 'text/vtt',
        bytes: publicBytes.length,
      }),
      db
        .update(media)
        .set({ captionsKey: privateKey, previousCaptionsKey: previous })
        .where(eq(media.id, mediaId)),
      db.update(items).set({ updatedAt: at }).where(eq(items.id, row.itemId)),
      audit(
        db,
        'media',
        actor,
        restoring
          ? 'media.captions_restore'
          : row.captionsKey
            ? 'media.captions_replace'
            : 'media.captions_add',
        mediaId,
        { itemId: row.itemId, cues },
        at,
      ),
    ]);
  } catch (err) {
    await deleteQuietly(buckets.MEDIA_PRIVATE, [privateKey], 'private');
    await deleteQuietly(buckets.MEDIA_PUBLIC, [publicKey], 'public');
    throw err;
  }
  await deleteQuietly(buckets.MEDIA_PUBLIC, oldPublic, 'public');
  if (dropped) await deleteQuietly(buckets.MEDIA_PRIVATE, [dropped], 'private');
  return { cues, vttKey: publicKey };
}

/**
 * Removes a video's captions: the public file at once; the private file
 * becomes the previous version (see the module note).
 */
export async function removeVideoCaptions(
  d1: D1Database,
  buckets: MediaBuckets,
  mediaId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const row = await videoRow(db, mediaId);
  const oldPublic = await captionVariantKeys(db, mediaId);
  if (!row.captionsKey && oldPublic.length === 0) return;
  const previous = row.captionsKey ?? row.previousCaptionsKey;
  const dropped = row.captionsKey ? row.previousCaptionsKey : null;
  const at = now.toISOString();
  await run(db, [
    db
      .delete(mediaVariants)
      .where(and(eq(mediaVariants.mediaId, mediaId), eq(mediaVariants.role, 'captions'))),
    db
      .update(media)
      .set({ captionsKey: null, previousCaptionsKey: previous })
      .where(eq(media.id, mediaId)),
    db.update(items).set({ updatedAt: at }).where(eq(items.id, row.itemId)),
    audit(db, 'media', actor, 'media.captions_remove', mediaId, { itemId: row.itemId }, at),
  ]);
  await deleteQuietly(buckets.MEDIA_PUBLIC, oldPublic, 'public');
  if (dropped) await deleteQuietly(buckets.MEDIA_PRIVATE, [dropped], 'private');
}

/** The caption file as uploaded (or its previous version), for the owner to download. */
export async function getCaptionsSource(
  d1: D1Database,
  buckets: MediaBuckets,
  mediaId: string,
  which: 'current' | 'previous' = 'current',
): Promise<R2ObjectBody | null> {
  if (!ULID_PATTERN.test(mediaId)) return null;
  const db = drizzle(d1);
  const [row] = await db
    .select({ key: which === 'previous' ? media.previousCaptionsKey : media.captionsKey })
    .from(media)
    .where(eq(media.id, mediaId))
    .limit(1);
  if (!row?.key) return null;
  return buckets.MEDIA_PRIVATE.get(row.key);
}
