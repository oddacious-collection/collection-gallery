/**
 * The RSS feed of new items (D-NEW-P-2): RSS 2.0 at `/rss.xml`, the newest
 * public items, newest first, so visitors can follow the collection in a
 * feed reader. Exported through `@cg/core/public`.
 *
 * INV-1: the items come from `listContextItems` over the whole collection,
 * the same query the home page uses, so the visibility rule is the single
 * `publiclyVisible` (items.ts): drafts, private, wishlist and trashed items
 * never appear, and hiding one drops it within the page cache's 60 s. Only
 * what an item page already shows leaves: title, address name, posted date,
 * the page's own description (`itemDescription`) and the cover's link-preview
 * JPEG with its alt text. Nothing is stored, and no tracking parameters.
 *
 * No library: a small template, every text value escaped for XML, and
 * characters XML 1.0 forbids (most control characters) removed, so no title
 * or caption can break the document or a reader.
 */
import { listContextItems, type PublicImageSource } from './catalog.ts';
import { itemDescription } from './seo.ts';
import type { PublicReadDb } from './read-session.ts';

/** How many items the feed holds. */
export const RSS_ITEMS = 30;

export interface RssItem {
  slug: string;
  title: string;
  /** Plain text, as the item page's meta description. */
  summary: string;
  postedAt: string | null;
  /** The cover's 1200 px link-preview JPEG (a video's poster), if any. */
  image: (PublicImageSource & { alt: string }) | null;
}

/** The newest public items for the feed, newest first. */
export async function listRssItems(
  d1: PublicReadDb,
  limit: number = RSS_ITEMS,
): Promise<RssItem[]> {
  const { items } = await listContextItems(d1, { kind: 'all' }, 0, limit);
  return items.map((item) => {
    const cover = item.media[0];
    return {
      slug: item.slug,
      title: item.title,
      summary: itemDescription(item),
      postedAt: item.postedAt,
      image: cover?.og ? { ...cover.og, alt: cover.alt } : null,
    };
  });
}

export interface RssChannel {
  title: string;
  /** Absolute URL of the site's home page. */
  link: string;
  description: string;
  /** Absolute URL of the feed itself (atom:link rel="self"). */
  self: string;
}

export interface RssEntry {
  title: string;
  /** Absolute URL of the item page; also the entry's permanent ID. */
  link: string;
  summary: string;
  postedAt: string | null;
  /** Absolute URL and size of the cover image. */
  image: { url: string; width: number; height: number; alt: string } | null;
}

/** Is this code point allowed in an XML 1.0 document? */
function xmlAllowed(code: number): boolean {
  return (
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

/**
 * Text made safe for XML element content and attribute values: the five
 * special characters escaped (so `]]>` and markup are only text) and
 * characters XML forbids (control characters, lone surrogates) left out.
 */
export function xmlText(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    if (!xmlAllowed(code)) continue;
    out += ESCAPES[ch] ?? ch;
  }
  return out;
}

/** An ISO date as RSS wants it (RFC 822, in GMT), or null if it isn't one. */
export function rssDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toUTCString();
}

/** The feed document: RSS 2.0, with atom:link self and Media RSS covers. */
export function rssXml(channel: RssChannel, entries: readonly RssEntry[]): string {
  const newest = entries.map((e) => rssDate(e.postedAt)).find((d) => d !== null);
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">',
    '  <channel>',
    `    <title>${xmlText(channel.title)}</title>`,
    `    <link>${xmlText(channel.link)}</link>`,
    `    <description>${xmlText(channel.description)}</description>`,
    `    <atom:link href="${xmlText(channel.self)}" rel="self" type="application/rss+xml"/>`,
    '    <language>en</language>',
  ];
  if (newest) out.push(`    <lastBuildDate>${newest}</lastBuildDate>`);
  for (const e of entries) {
    out.push(
      '    <item>',
      `      <title>${xmlText(e.title)}</title>`,
      `      <link>${xmlText(e.link)}</link>`,
      `      <guid isPermaLink="true">${xmlText(e.link)}</guid>`,
    );
    const date = rssDate(e.postedAt);
    if (date) out.push(`      <pubDate>${date}</pubDate>`);
    if (e.summary) out.push(`      <description>${xmlText(e.summary)}</description>`);
    if (e.image) {
      const i = e.image;
      out.push(
        `      <media:content url="${xmlText(i.url)}" type="image/jpeg" medium="image" width="${Math.trunc(i.width)}" height="${Math.trunc(i.height)}">`,
        `        <media:description type="plain">${xmlText(i.alt)}</media:description>`,
        '      </media:content>',
      );
    }
    out.push('    </item>');
  }
  out.push('  </channel>', '</rss>', '');
  return out.join('\n');
}
