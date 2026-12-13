/**
 * Which public addresses are kept at the edge, and their one clean form
 * (Train 8 lane A2, rec. 2's key hygiene).
 *
 * - A cacheable route has an allowlist of the query parameters its page
 *   really reads (taken from the code: lib/context.ts, feed.astro,
 *   similar.astro, Base.astro's `page`). Anything else on it gets a 301 to
 *   the clean address, decided from the address alone: no database, no
 *   render (an unknown parameter could otherwise make a fresh copy, and a
 *   fresh render, each time).
 * - Tracking parameters (`utm_*`, `fbclid`, …) are dropped silently: links
 *   shared with them still work without a redirect, and they never reach a
 *   page or a key.
 * - Parameters are sorted by name (repeated ones keep their order), so one
 *   page has one key however its parameters are ordered.
 *
 * The clean address is what the app renders AND what the cache key is built
 * from, so a stored copy always matches the address it is served for.
 */

/** Tracking parameters: dropped from every cacheable address, never redirected for. */
export const TRACKING_PARAMS: readonly string[] = [
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'mc_eid',
  'mc_cid',
  'igshid',
  'igsh',
  'yclid',
  'twclid',
  'ttclid',
  'li_fat_id',
  'rdt_cid',
  'srsltid',
  'si',
  '_ga',
  '_gl',
  'ref',
  'ref_src',
  'ref_url',
];
const TRACKING = new Set(TRACKING_PARAMS);
export function isTrackingParam(name: string): boolean {
  return TRACKING.has(name) || name.startsWith('utm_');
}

/** A list's context, filters, sort, shuffle, page and view (lib/context.ts). */
const LIST_PARAMS = [
  'q',
  'in',
  'sub',
  'cat',
  'tag',
  'from',
  'to',
  'sort',
  'shuffle',
  'n',
  'away',
  'page',
  'view',
];
/** Field filters: `f.<field>`, `f.<field>.min`, `f.<field>.max` (lib/context.ts). */
const FIELD_PARAM = /^f\.[a-z0-9]+(?:-[a-z0-9]+)*(?:\.min|\.max)?$/;

/** What kind of cached answer a route gives (the pipeline counts and keys by it). */
export type CacheClass = 'page' | 'feed' | 'embed' | 'sitemap';

interface Route {
  cls: CacheClass;
  params: ReadonlySet<string>;
  fields: boolean;
}

const none = new Set<string>();
const list = new Set(LIST_PARAMS);
const feed = new Set([...LIST_PARAMS, 'offset', 'limit']);

const EXACT: Record<string, Route> = {
  '/': { cls: 'page', params: list, fields: true },
  '/collections': { cls: 'page', params: none, fields: false },
  '/about': { cls: 'page', params: none, fields: false },
  '/privacy': { cls: 'page', params: none, fields: false },
  '/using-photos': { cls: 'page', params: none, fields: false },
  '/robots.txt': { cls: 'page', params: none, fields: false },
  '/rss.xml': { cls: 'page', params: none, fields: false },
  '/.well-known/security.txt': { cls: 'page', params: none, fields: false },
  '/sitemap.xml': { cls: 'sitemap', params: none, fields: false },
  '/feed': { cls: 'feed', params: feed, fields: true },
};
const SEGMENT = '[^/]+';
const PATTERNS: Array<[RegExp, Route]> = [
  [new RegExp(`^/item/${SEGMENT}$`), { cls: 'page', params: list, fields: true }],
  [new RegExp(`^/item/${SEGMENT}/photo/${SEGMENT}$`), { cls: 'page', params: none, fields: false }],
  [
    new RegExp(`^/item/${SEGMENT}/similar$`),
    { cls: 'page', params: new Set(['view']), fields: false },
  ],
  [new RegExp(`^/category/${SEGMENT}$`), { cls: 'page', params: list, fields: true }],
  [new RegExp(`^/embed/item/${SEGMENT}$`), { cls: 'embed', params: none, fields: false }],
  [new RegExp(`^/embed/category/${SEGMENT}$`), { cls: 'embed', params: none, fields: false }],
];

function routeFor(path: string): Route | null {
  const exact = EXACT[path];
  if (exact) return exact;
  for (const [re, route] of PATTERNS) if (re.test(path)) return route;
  return null;
}

export interface CacheableAddress {
  cls: CacheClass;
  /** The clean address: tracking parameters dropped, the rest sorted. */
  url: URL;
  /** Set when the address had a parameter the route doesn't read: 301 here (path + query). */
  redirect: string | null;
}

/**
 * The address's cache class and clean form, or null for a route that is
 * never kept (search, a search's feed, contact, shuffle, likes, beacons,
 * slideshow, media files, anything unknown).
 */
export function cacheableAddress(url: URL): CacheableAddress | null {
  const route = routeFor(url.pathname);
  if (!route) return null;
  // A search's feed is remembered per visitor (R-14) and never kept.
  if (route.cls === 'feed' && url.searchParams.has('q')) return null;
  const kept: Array<[string, string]> = [];
  let unknown = false;
  for (const [name, value] of url.searchParams) {
    if (isTrackingParam(name)) continue;
    if (route.params.has(name) || (route.fields && FIELD_PARAM.test(name)))
      kept.push([name, value]);
    else unknown = true;
  }
  // Stable sort by name: repeated parameters (tag, cat, away) keep their order.
  kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const clean = new URL(url.origin + url.pathname);
  for (const [name, value] of kept) clean.searchParams.append(name, value);
  return {
    cls: route.cls,
    url: clean,
    redirect: unknown ? `${clean.pathname}${clean.search}` : null,
  };
}

/** Is this path one of the cacheable routes (whatever its query)? */
export function routeIsCacheable(path: string): boolean {
  return routeFor(path) !== null;
}
