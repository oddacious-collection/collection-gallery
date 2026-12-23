/**
 * Search engines and sharing (PUB-14, RGT-04, RGT-06, D-93), the parts shared
 * by the public pages: page descriptions, structured data (JSON-LD), the
 * sitemap and robots.txt. Everything here is made from public data only
 * (INV-1): callers pass in what the public catalog already returned.
 *
 * Only practices search engines' own guidelines allow (D-93): accurate titles
 * and descriptions from the item's own words, no hidden text, no invented
 * ratings or reviews.
 */
import { markdownToText } from './markdown.ts';

/** Search engines show about 155 characters of a description. */
export const DESCRIPTION_MAX = 155;

/**
 * A short plain-text description: the text's start, cut at a word boundary
 * with an ellipsis when it's longer than `max`.
 */
export function summarize(text: string, max: number = DESCRIPTION_MAX): string {
  const plain = text.replace(/\s+/g, ' ').trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, '')}…`;
}

/** An item's description: its caption; else its title with public fields and category. */
export function itemDescription(item: {
  title: string;
  description: string;
  fields: Array<{ label: string; values: string[]; type: string }>;
  categories: Array<{ trail: Array<{ name: string }> }>;
}): string {
  const caption = markdownToText(item.description);
  if (caption.trim()) return summarize(caption);
  const facts = item.fields
    .filter((f) => f.type !== 'long_text' && f.type !== 'url' && f.type !== 'bool')
    .slice(0, 3)
    .map((f) => `${f.label}: ${f.values.join(', ')}`);
  const where = item.categories[0]?.trail.map((s) => s.name).join(' › ');
  return summarize([item.title, ...facts, where ? `In ${where}` : ''].filter(Boolean).join('. '));
}

/** Lower case, without accents, as words: for comparing a title with a text. */
function wordsOf(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Words that say nothing about what an item is. */
const SMALL_WORDS = new Set(
  'a an and as at by de der des die for from in into is it its la le my no of on or the this to with'.split(
    ' ',
  ),
);

/**
 * The item's description for search results (D-218): {@link itemDescription},
 * starting with the title when the caption's first `DESCRIPTION_MAX`
 * characters have fewer than half of the title's own words, so a result says
 * what the thing is. Link previews and RSS show the title above the text and
 * keep the caption alone.
 */
export function itemSearchDescription(item: Parameters<typeof itemDescription>[0]): string {
  const text = itemDescription(item);
  const words = wordsOf(item.title).filter((w) => !SMALL_WORDS.has(w));
  const there = new Set(wordsOf(text));
  if (words.filter((w) => there.has(w)).length * 2 >= words.length) return text;
  const title = item.title.trim();
  const stop = /[.!?…]$/.test(title) ? '' : '.';
  return summarize(`${title}${stop} ${markdownToText(item.description)}`);
}

/**
 * A category's description when the owner wrote none (D-218): its size and
 * the names of its first items, as many as fit whole.
 */
export function categoryFallback(name: string, count: number, titles: readonly string[]): string {
  const size = `${name}: ${count} item${count === 1 ? '' : 's'}`;
  let best = `${size}.`;
  for (let n = 1; n <= titles.length; n++) {
    const some = titles.slice(0, n).map((t) => t.trim());
    const list = n === 1 ? some[0] : `${some.slice(0, -1).join(', ')} and ${some[n - 1]}`;
    const text = n < count ? `${size}, including ${list}` : `${name}: ${list}`;
    const whole = /[.!?…]$/.test(text) ? text : `${text}.`;
    if (whole.length > DESCRIPTION_MAX) break;
    best = whole;
  }
  return best;
}

/**
 * JSON for a `<script type="application/ld+json">` block. The JSON is made
 * safe to sit inside HTML: `<`, `>` and `&` become \u escapes, so no title or
 * caption can close the block early. Browsers never run these blocks.
 */
export function jsonLd(data: unknown): string {
  // Each risky character becomes its JSON escape (backslash, u, four hex
  // digits). Built from char codes so this file holds no escape sequences.
  const escape = (ch: string) =>
    String.fromCharCode(92) + 'u' + ch.charCodeAt(0).toString(16).padStart(4, '0');
  const risky = new Set(['<', '>', '&', String.fromCharCode(0x2028), String.fromCharCode(0x2029)]);
  let out = '';
  for (const ch of JSON.stringify(data)) out += risky.has(ch) ? escape(ch) : ch;
  return out;
}

/**
 * Crawlers that gather pages to train AI models (RGT-06). They're asked to
 * stay away; search engines stay welcome (D-93). Google-Extended and
 * Applebot-Extended are opt-out tokens for training only: disallowing them
 * doesn't affect Google or Apple search. Advisory (robots.txt can't enforce
 * anything); the owner's Cloudflare "Disallow AI Training" setting is the
 * other half (O-06, amended).
 */
export const AI_TRAINING_CRAWLERS = [
  'GPTBot',
  'ClaudeBot',
  'anthropic-ai',
  'Google-Extended',
  'Applebot-Extended',
  'CCBot',
  'Bytespider',
  'meta-externalagent',
  'cohere-training-data-crawler',
  'Diffbot',
  'omgili',
] as const;

/**
 * Crawlers that index pages for an AI search the owner doesn't want to be in
 * (D-216): Meta's, which feeds Meta AI's answers. Not `facebookexternalhit`:
 * that one makes the link previews on Facebook, WhatsApp and Messenger.
 */
export const AI_SEARCH_CRAWLERS = ['meta-webindexer'] as const;

/**
 * robots.txt. Production: search engines welcome except for pages that are
 * only variants or fragments (feed pieces, shuffle, search results); the AI
 * training crawlers and Meta's AI search are disallowed; the sitemap is
 * named. Anywhere else (staging, local): nothing may be crawled.
 */
export function robotsTxt(production: boolean, sitemapUrl: string): string {
  if (!production) return 'User-agent: *\nDisallow: /\n';
  const lines = [
    '# Search engines are welcome.',
    'User-agent: *',
    'Disallow: /feed',
    'Disallow: /shuffle',
    'Disallow: /search',
    'Disallow: /embed/',
    // Variants of pages that are crawled at their own address (D-221): lists
    // filtered, sorted or shown another way, the contact form for one photo,
    // and "See more like this". Every item keeps a link that isn't refused:
    // its categories' full lists, and the sitemap.
    ...['tag', 'sort', 'view'].flatMap((p) => [`Disallow: /*?${p}=`, `Disallow: /*&${p}=`]),
    'Disallow: /contact?item=',
    'Disallow: /item/*/similar',
    '',
    '# Crawlers that collect pages to train AI models are not (RGT-06).',
    ...AI_TRAINING_CRAWLERS.map((ua) => `User-agent: ${ua}`),
    'Disallow: /',
    '',
    "# Nor is the crawler for Meta's AI search.",
    ...AI_SEARCH_CRAWLERS.map((ua) => `User-agent: ${ua}`),
    'Disallow: /',
    '',
    `Sitemap: ${sitemapUrl}`,
    '',
  ];
  return lines.join('\n');
}

/**
 * When security.txt stops being valid (SEC-15, RFC 9116: at most a year
 * ahead). Renewed once a year (PROGRESS, Recurring maintenance); a unit test
 * fails once it is less than 30 days away, so it can't lapse unnoticed.
 */
export const SECURITY_TXT_EXPIRES = '2027-12-01T00:00:00.000Z';

/**
 * `/.well-known/security.txt` (SEC-15, RFC 9116): how to report a security
 * problem. The contact is the site's own contact form (the owner's address
 * never appears); a `mailto:` contact can be added once a security@ address
 * forwards to the owner.
 */
export function securityTxt(origin: string): string {
  return [
    `Contact: ${origin}/contact`,
    `Expires: ${SECURITY_TXT_EXPIRES}`,
    'Preferred-Languages: en',
    `Canonical: ${origin}/.well-known/security.txt`,
    '',
  ].join('\n');
}

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};
const xml = (s: string) => s.replace(/[&<>"']/g, (c) => XML_ESCAPES[c] ?? c);

export interface SitemapEntry {
  /** Absolute URL. */
  loc: string;
  /** When what the page shows last changed (ISO); left out when not known (D-219). */
  lastmod?: string | null;
  images?: Array<{ loc: string; title?: string }>;
}

/** sitemap.xml with image entries (sitemaps.org, Google's image extension). */
export function sitemapXml(entries: readonly SitemapEntry[]): string {
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
  ];
  for (const e of entries) {
    out.push('  <url>', `    <loc>${xml(e.loc)}</loc>`);
    if (e.lastmod) out.push(`    <lastmod>${xml(e.lastmod)}</lastmod>`);
    for (const img of e.images ?? []) {
      out.push(
        '    <image:image>',
        `      <image:loc>${xml(img.loc)}</image:loc>`,
        '    </image:image>',
      );
    }
    out.push('  </url>');
  }
  out.push('</urlset>', '');
  return out.join('\n');
}
