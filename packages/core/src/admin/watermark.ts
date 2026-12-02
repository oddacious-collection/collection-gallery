/**
 * The watermark on the server (MED-06, D-100): which text an item's public
 * files should carry, which text each file does carry (recorded when it is
 * made), which photos are out of date, and the "re-make" upload that replaces
 * a photo's public files in place.
 *
 * The browser draws the watermark (it makes every public file, D-43); the
 * server decides the text, records what was drawn, and swaps files in one
 * batch so the public site never points at a missing file.
 *
 * Only the admin Worker may import this module.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { items, media, mediaUploads, mediaVariants } from '../db/schema.ts';
import { RANDOM_KEY_PATTERN, randomKey } from '../ids.ts';
import { WATERMARK_TEXT_MAX, watermarkEligible } from '../media/watermark.ts';
import { uploadPlan, type PlannedPart } from '../media/plan.ts';
import { audit, run } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { getSettings, watermarkLine, type SettingDefaults, type SiteSettings } from './settings.ts';

export interface WatermarkDefaults extends SettingDefaults {
  /** The site's real domain, for {domain} (SITE_DOMAIN, else the public host). */
  domain: string;
}

/** The text a browser sends with a finished upload: what it drew, or null. */
export const DrawnWatermark = z.string().trim().min(1).max(WATERMARK_TEXT_MAX).nullable();

/** Settings on/off and text, unless the item's own override says on or off. */
export function effectiveWatermark(
  settings: SiteSettings,
  override: string | null | undefined,
  domain: string,
): string | null {
  const on = override === 'on' ? true : override === 'off' ? false : settings.watermarkEnabled;
  return on ? watermarkLine(settings, domain) : null;
}

/** The text an item's public files should carry; `itemId` null: the inbox (Settings only). */
export async function watermarkFor(
  d1: D1Database,
  itemId: string | null,
  defaults: WatermarkDefaults,
): Promise<string | null> {
  const settings = await getSettings(d1, defaults);
  if (itemId === null) return effectiveWatermark(settings, 'inherit', defaults.domain);
  const [row] = await drizzle(d1)
    .select({ override: items.watermarkOverride })
    .from(items)
    .where(eq(items.id, itemId))
    .limit(1);
  return effectiveWatermark(settings, row?.override, defaults.domain);
}

/** The text recorded for one public file: the drawn text if this file is one that carries it, else null. */
export function recordedWatermark(
  part: { role: string; width: number; height: number },
  drawn: string | null | undefined,
): string | null {
  return drawn && watermarkEligible(part) ? drawn : null;
}

export interface WatermarkStatus {
  /** The text public files should carry now (Settings, before item overrides). */
  text: string | null;
  /** Photos whose public files carry a different text than they should. */
  photos: string[];
  /** Videos likewise (their poster or the video file). */
  videos: string[];
  /** Photos and videos checked. */
  checked: number;
}

/**
 * Which photos and videos are out of date: any public file that should carry
 * the watermark (≥ 800 px, the share image, the video) carrying a different
 * text, or one that shouldn't carry any carrying one. Items in the trash are
 * left alone (restoring one shows it in the next check), and so are the
 * privacy suite's planted test records (fixed IDs starting 01SENT, staging
 * and local only, with no real files behind them: tests/leak/sentinels.sql).
 */
export async function watermarkStatus(
  d1: D1Database,
  defaults: WatermarkDefaults,
): Promise<WatermarkStatus> {
  const settings = await getSettings(d1, defaults);
  const rows = await drizzle(d1).all<{
    mediaId: string;
    kind: string;
    override: string | null;
    role: string;
    width: number;
    height: number;
    text: string | null;
  }>(sql`
    SELECT m.id AS mediaId, m.kind AS kind, i.watermark_override AS override,
           v.role AS role, v.width AS width, v.height AS height, v.watermark_text AS text
    FROM media m
    JOIN items i ON i.id = m.item_id
    JOIN media_variants v ON v.media_id = m.id
    WHERE m.deleted_at IS NULL AND i.deleted_at IS NULL
      AND m.id NOT LIKE '01SENT%'
      AND v.role IN ('image', 'og', 'poster', 'video')
    ORDER BY m.id`);
  const stale = new Map<string, string>();
  const seen = new Set<string>();
  for (const r of rows) {
    seen.add(r.mediaId);
    const want = effectiveWatermark(settings, r.override, defaults.domain);
    const should = watermarkEligible(r) ? want : null;
    if ((r.text ?? null) !== should) stale.set(r.mediaId, r.kind);
  }
  return {
    text: effectiveWatermark(settings, 'inherit', defaults.domain),
    photos: [...stale].filter(([, kind]) => kind === 'image').map(([id]) => id),
    videos: [...stale].filter(([, kind]) => kind === 'video').map(([id]) => id),
    checked: seen.size,
  };
}

// ------------------------------------------------------------------ re-make

export interface RemakeInfo {
  kind: 'image' | 'video';
  /** The text to draw, or null for none. */
  watermark: string | null;
  /** Videos: the master's length, and the poster frame's time in it. */
  durationS: number | null;
  posterTimeS: number | null;
}

/**
 * What the browser needs before re-making a photo or video. A video's poster
 * is made again from a clean master frame (never from a poster that may
 * already carry a watermark); videos from before the poster time was
 * recorded use the importer's rule: 1 s in, or half of a shorter clip.
 */
export async function remakeInfo(
  d1: D1Database,
  mediaId: string,
  defaults: WatermarkDefaults,
): Promise<RemakeInfo> {
  const [row] = await drizzle(d1)
    .select({
      itemId: media.itemId,
      kind: media.kind,
      durationS: media.durationS,
      posterTimeS: media.posterTimeS,
      deletedAt: media.deletedAt,
    })
    .from(media)
    .where(eq(media.id, mediaId))
    .limit(1);
  if (!row || row.deletedAt !== null) throw new DomainError('not_found');
  const kind = row.kind === 'video' ? 'video' : 'image';
  const duration = row.durationS ?? null;
  return {
    kind,
    watermark: await watermarkFor(d1, row.itemId, defaults),
    durationS: duration,
    posterTimeS:
      kind === 'video' ? (row.posterTimeS ?? (duration ? Math.min(1, duration / 2) : 0)) : null,
  };
}

const StoredPart = z.object({
  name: z.string(),
  role: z.enum(['image', 'og']),
  format: z.enum(['image/jpeg', 'image/webp']),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  maxBytes: z.number().int().positive(),
  key: z.string().regex(RANDOM_KEY_PATTERN),
});

export interface BeganRemake {
  uploadId: string;
  /** The photo's size: the private master's (the browser starts from it). */
  width: number;
  height: number;
  /** The public files to make (no private copy: the master stays as it is). */
  parts: PlannedPart[];
  /** The text to draw, or null for none. */
  watermark: string | null;
}

/**
 * Starts re-making a photo's public files (D-100). The browser downloads the
 * private master, makes these parts with the watermark, uploads them like any
 * photo's files, then finishes with `finalizeRemake`.
 */
export async function beginRemake(
  d1: D1Database,
  mediaId: string,
  defaults: WatermarkDefaults,
  now: Date = new Date(),
): Promise<BeganRemake> {
  const db = drizzle(d1);
  const [row] = await db
    .select({
      id: media.id,
      itemId: media.itemId,
      kind: media.kind,
      width: media.width,
      height: media.height,
      deletedAt: media.deletedAt,
    })
    .from(media)
    .where(eq(media.id, mediaId))
    .limit(1);
  if (!row || row.deletedAt !== null) throw new DomainError('not_found');
  if (row.kind !== 'image') throw new DomainError('invalid', { reason: 'not_a_photo' });
  const plan = uploadPlan(row.width, row.height).filter((p) => p.role !== 'original');
  const parts = plan.map((p) => ({ ...p, key: randomKey() }));
  const uploadId = randomKey();
  await db.insert(mediaUploads).values({
    id: uploadId,
    itemId: row.itemId,
    parts: JSON.stringify(parts),
    replacesMediaId: mediaId,
    createdAt: now.toISOString(),
  });
  return {
    uploadId,
    width: row.width,
    height: row.height,
    parts: plan,
    watermark: await watermarkFor(d1, row.itemId, defaults),
  };
}

/**
 * Finishes a re-make: checks every new file is stored (by this upload), then
 * in one batch replaces the photo's public file records, and afterwards
 * deletes the old files. Until the batch, the old files keep serving.
 */
export async function finalizeRemake(
  d1: D1Database,
  buckets: { MEDIA_PUBLIC: R2Bucket },
  uploadId: string,
  drawn: string | null,
  actor: string,
  now: Date = new Date(),
): Promise<{ mediaId: string; replaced: number }> {
  const text = DrawnWatermark.parse(drawn);
  const db = drizzle(d1);
  if (!RANDOM_KEY_PATTERN.test(uploadId)) throw new DomainError('not_found');
  const [upload] = await db
    .select()
    .from(mediaUploads)
    .where(eq(mediaUploads.id, uploadId))
    .limit(1);
  if (!upload?.replacesMediaId) throw new DomainError('not_found');
  const mediaId = upload.replacesMediaId;
  const parts = z.array(StoredPart).parse(JSON.parse(upload.parts));
  const heads = await Promise.all(
    parts.map(async (p) => ({ part: p, head: await buckets.MEDIA_PUBLIC.head(p.key) })),
  );
  const missing = heads
    .filter(({ head }) => !head || head.customMetadata?.['upload'] !== uploadId)
    .map(({ part }) => part.name);
  if (missing.length > 0)
    throw new DomainError('conflict', { reasons: ['missing_files'], missing });

  const old = await db
    .select({ key: mediaVariants.key })
    .from(mediaVariants)
    .where(and(eq(mediaVariants.mediaId, mediaId), inArray(mediaVariants.role, ['image', 'og'])));
  const at = now.toISOString();
  await run(db, [
    db
      .delete(mediaVariants)
      .where(and(eq(mediaVariants.mediaId, mediaId), inArray(mediaVariants.role, ['image', 'og']))),
    ...heads.map(({ part, head }) => {
      const recorded = recordedWatermark(part, text);
      return db.insert(mediaVariants).values({
        key: part.key,
        mediaId,
        role: part.role,
        width: part.width,
        height: part.height,
        format: part.format,
        bytes: head?.size ?? 0,
        watermarked: recorded !== null,
        watermarkText: recorded,
      });
    }),
    db.delete(mediaUploads).where(eq(mediaUploads.id, uploadId)),
    audit(
      db,
      'media',
      actor,
      'media.remake',
      mediaId,
      { watermark: text, files: parts.length },
      at,
    ),
  ]);
  // The new files are live; the old ones can go. A failure here only leaves
  // unreferenced files behind, never a broken page.
  await Promise.allSettled(old.map((o) => buckets.MEDIA_PUBLIC.delete(o.key)));
  return { mediaId, replaced: old.length };
}

/** Whether an upload replaces an existing photo's public files. */
export async function isRemakeUpload(d1: D1Database, uploadId: string): Promise<boolean> {
  if (!RANDOM_KEY_PATTERN.test(uploadId)) return false;
  const [row] = await drizzle(d1)
    .select({ replaces: mediaUploads.replacesMediaId })
    .from(mediaUploads)
    .where(eq(mediaUploads.id, uploadId))
    .limit(1);
  return Boolean(row?.replaces);
}
