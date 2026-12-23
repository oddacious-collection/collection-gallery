/** Image URLs and responsive attributes (MED-05, NFR-01). */
import { env } from 'cloudflare:workers';
import type { PublicImage } from '@cg/core/public';

/**
 * Where public files live: on the media host when MEDIA_ORIGIN is set
 * (production, M7 step 4, ABU-03), else under /media/ on this host (D-25:
 * staging, and the local dev server). The pipeline has already checked the
 * configuration before any page runs.
 */
export function mediaUrl(key: string): string {
  const base = import.meta.env.DEV ? '' : (env.MEDIA_ORIGIN ?? '');
  return `${base}/media/${key}`;
}

/**
 * The media host's origin when files live there (production), else ''. Pages
 * name it in a preconnect hint, so the phone opens that second connection
 * while the stylesheet loads instead of after (M7 step 8: on Lighthouse's slow
 * 4G that connection was most of the main photo's delay).
 */
export function mediaOrigin(): string {
  return import.meta.env.DEV ? '' : (env.MEDIA_ORIGIN ?? '');
}

export function srcset(img: PublicImage): string {
  return img.sources.map((s) => `${mediaUrl(s.key)} ${Math.max(s.width, 1)}w`).join(', ');
}

/** The smallest source at least `width` pixels wide (or the largest there is). */
export function sourceFor(img: PublicImage, width: number): string {
  const s = img.sources.find((x) => x.width >= width) ?? img.sources[img.sources.length - 1];
  return s ? mediaUrl(s.key) : '';
}

/**
 * A photo's text for screen readers and link previews: the owner's alt text,
 * or the item's public title when that is blank (owner, 2026-12-08; no photo
 * numbers, which the carousel announces separately). `||`, not `??`: an empty
 * string must fall back too. Owner-written text always wins. The core already
 * fills blanks in the same way (catalog.ts); this keeps pages right on their own.
 */
export function photoAlt(img: Pick<PublicImage, 'alt'>, title: string): string {
  return img.alt.trim() || title;
}

/** A page's link-preview picture (og:image): this photo's preview file, if it has one. */
export function previewImage(img: PublicImage | null | undefined, title: string) {
  if (!img?.og) return null;
  return {
    url: mediaUrl(img.og.key),
    width: img.og.width,
    height: img.og.height,
    alt: photoAlt(img, title),
  };
}

export function largest(img: PublicImage) {
  return img.sources[img.sources.length - 1] ?? null;
}

/** A video length as "0:20" or "1:05" (no hours: videos are ≤ 2 minutes, D-59). */
export function clock(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '';
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
