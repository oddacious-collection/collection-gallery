/**
 * Which public addresses are kept at the edge, and their one clean form
 * (Train 8 lane A2, rec. 2's key hygiene).
 *
 * - A cacheable route has an allowlist of the query parameters its page
 *   really reads, taken from the code (apps/public/src/lib/context.ts,
 *   lib/all-items.ts, category/[slug].astro, feed.astro, similar.astro).
 *   Anything else on it gets a 301 to the clean address, decided from the
 *   address alone: no database, no render (an unknown parameter could
 *   otherwise make a fresh copy, and a fresh render, each time).
 * - Values are normalised the way the pages read them, so a nonsensical
 *   value can't make a fresh copy either: a value the page would ignore is
 *   dropped (`sort=junk`, a malformed month or slug, `n` without a shuffle,
 *   `sub` other than 0), numbers are written the way the page parses them
 *   (`page=02` → `page=2`, `page=1` dropped as the default, `limit=99` →
 *   `limit=5`), and a singular parameter keeps its first value only (pages
 *   read the first).
 * - Tracking parameters (`utm_*`, `fbclid`, …) are dropped silently: links
 *   shared with them still work without a redirect, and they never reach a
 *   page or a key.
 * - Parameters are sorted by name (repeated ones keep their order), so one
 *   page has one key however its parameters are ordered.
 * - Item pages and feed fragments with a search (`q`) are never kept: they
 *   are built from the visitor's remembered search (R-14), which isn't
 *   keyed by the change counter.
 *
 * The clean address is what the app renders AND what the cache key is built
 * from, so a stored copy always matches the address it is served for. Only
 * values the page would treat the same are merged, so the page a visitor
 * gets is the page they asked for.
 */
import { LIST_SORTS, MAX_AWAY, MAX_FILTER_VALUES } from './catalog.ts';
import { SHUFFLE_CODE } from './shuffle.ts';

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

// The same patterns as apps/public/src/lib/context.ts.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const FIELD_PARAM = /^f\.([a-z0-9]+(?:-[a-z0-9]+)*)(\.min|\.max)?$/;
const LIST_VIEWS = ['feed', 'grid', 'list', 'masonry'];

/** A parameter's values as the page reads them: the values to keep (possibly none). */
type Normalise = (values: string[]) => string[];

/** Integer the way `Number.parseInt` reads it, clamped; null when the page would use its default. */
function int(raw: string | undefined, min: number, max: number): number | null {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : null;
}
const first =
  (keep: (v: string) => string | null): Normalise =>
  (values) => {
    const v = values[0] === undefined ? null : keep(values[0]);
    return v === null ? [] : [v];
  };
/** Repeatable slugs: trimmed, valid, unique, at most `cap` (lib/context.ts uniqueSlugs). */
const slugs =
  (cap: number): Normalise =>
  (values) =>
    [...new Set(values.map((v) => v.trim()).filter((v) => SLUG.test(v)))].slice(0, cap);

const PARAMS: Record<string, Normalise> = {
  cat: slugs(MAX_FILTER_VALUES),
  tag: slugs(MAX_FILTER_VALUES),
  away: slugs(Math.min(MAX_FILTER_VALUES, MAX_AWAY)),
  from: first((v) => (MONTH.test(v) ? v : null)),
  to: first((v) => (MONTH.test(v) ? v : null)),
  sort: first((v) => ((LIST_SORTS as readonly string[]).includes(v) ? v : null)),
  shuffle: first((v) => (SHUFFLE_CODE.test(v) ? v : null)),
  // `n` only counts with a shuffle (handled below).
  n: first((v) => String(int(v, 1, 100_000) ?? 1)),
  page: first((v) => {
    const n = int(v, 1, 1000);
    return n === null || n === 1 ? null : String(n);
  }),
  view: first((v) => (LIST_VIEWS.includes(v) ? v : null)),
  sub: first((v) => (v === '0' ? '0' : null)),
  in: first((v) => (SLUG.test(v) ? v : null)),
  offset: first((v) => {
    const n = int(v, 0, Number.MAX_SAFE_INTEGER);
    return n === null ? null : String(n);
  }),
  limit: first((v) => {
    const n = int(v, 1, 5);
    return n === null ? null : String(n);
  }),
};
/** `similar.astro` only knows `view=list`. */
const SIMILAR_VIEW: Normalise = first((v) => (v === 'list' ? 'list' : null));

/** A field filter's value (lib/context.ts listOptionsFromUrl): trimmed, 1–200 characters, numbers for min/max. */
function fieldValue(name: string, values: string[]): string[] {
  const m = FIELD_PARAM.exec(name);
  // The page keeps the last of repeated field parameters (it walks them all).
  const v = (values.at(-1) ?? '').trim();
  if (!m || !v || v.length > 200) return [];
  if (m[2] && !Number.isFinite(Number(v))) return [];
  return [v];
}

/** What kind of cached answer a route gives (the pipeline counts and keys by it). */
export type CacheClass = 'page' | 'feed' | 'embed' | 'sitemap';

interface Route {
  cls: CacheClass;
  params: readonly string[];
  /** Field filters (`f.<field>…`) are read. */
  fields: boolean;
  /** A `q` (search) makes the address live (R-14). */
  liveWithSearch?: boolean;
  /** Overrides for this route. */
  special?: Record<string, Normalise>;
}

/** listOptionsFromUrl (lib/context.ts): filters, sort, shuffle, away. */
const LIST_OPTIONS = ['cat', 'tag', 'from', 'to', 'sort', 'shuffle', 'n', 'away'];
const PAGE = (params: readonly string[], fields = false): Route => ({
  cls: 'page',
  params,
  fields,
});

const EXACT: Record<string, Route> = {
  // lib/all-items.ts: the list options, view and page.
  '/': PAGE([...LIST_OPTIONS, 'view', 'page'], true),
  '/collections': PAGE([]),
  '/about': PAGE([]),
  '/privacy': PAGE([]),
  '/using-photos': PAGE([]),
  '/robots.txt': PAGE([]),
  '/rss.xml': PAGE([]),
  '/.well-known/security.txt': PAGE([]),
  '/sitemap.xml': { cls: 'sitemap', params: [], fields: false },
  // feed.astro: the list's context (contextFromUrl) and offset/limit.
  '/feed': {
    cls: 'feed',
    params: [...LIST_OPTIONS, 'in', 'sub', 'offset', 'limit'],
    fields: true,
    liveWithSearch: true,
  },
};
const SEGMENT = '[^/]+';
const PATTERNS: Array<[RegExp, Route]> = [
  // item/[slug].astro: the list's context (contextFromUrl); no page or view.
  [
    new RegExp(`^/item/${SEGMENT}$`),
    { cls: 'page', params: [...LIST_OPTIONS, 'in', 'sub'], fields: true, liveWithSearch: true },
  ],
  [new RegExp(`^/item/${SEGMENT}/photo/${SEGMENT}$`), PAGE([])],
  [
    new RegExp(`^/item/${SEGMENT}/similar$`),
    { cls: 'page', params: ['view'], fields: false, special: { view: SIMILAR_VIEW } },
  ],
  // category/[slug].astro: sub, the list options, view and page.
  [new RegExp(`^/category/${SEGMENT}$`), PAGE([...LIST_OPTIONS, 'sub', 'view', 'page'], true)],
  [new RegExp(`^/embed/item/${SEGMENT}$`), { cls: 'embed', params: [], fields: false }],
  [new RegExp(`^/embed/category/${SEGMENT}$`), { cls: 'embed', params: [], fields: false }],
];

function routeFor(path: string): Route | null {
  const exact = EXACT[path];
  if (exact) return exact;
  for (const [re, route] of PATTERNS) if (re.test(path)) return route;
  return null;
}

/** Is this path one of the cacheable routes (whatever its query)? */
export function routeIsCacheable(path: string): boolean {
  return routeFor(path) !== null;
}

export interface CacheableAddress {
  cls: CacheClass;
  /** The clean address: tracking parameters dropped, values normalised, names sorted. */
  url: URL;
  /** Set when the address had a parameter the route doesn't read: 301 here (path + query). */
  redirect: string | null;
}

/**
 * The address's cache class and clean form, or null for an address that is
 * never kept (search, a search's feed or item page, contact, shuffle, likes,
 * beacons, slideshow, media files, anything unknown).
 */
export function cacheableAddress(url: URL): CacheableAddress | null {
  const route = routeFor(url.pathname);
  if (!route) return null;
  if (route.liveWithSearch && url.searchParams.has('q')) return null;
  const allowed = new Set(route.params);
  const byName = new Map<string, string[]>();
  let unknown = false;
  for (const [name, value] of url.searchParams) {
    if (isTrackingParam(name)) continue;
    if (allowed.has(name) || (route.fields && FIELD_PARAM.test(name))) {
      byName.set(name, [...(byName.get(name) ?? []), value]);
    } else unknown = true;
  }
  const kept: Array<[string, string]> = [];
  for (const [name, values] of byName) {
    const normalise = route.special?.[name] ?? PARAMS[name];
    const out = normalise ? normalise(values) : fieldValue(name, values);
    for (const v of out) kept.push([name, v]);
  }
  // `n` (which surprise) means nothing without a valid shuffle code.
  const clean = kept.some(([name]) => name === 'shuffle')
    ? kept
    : kept.filter(([name]) => name !== 'n');
  // Stable sort by name: repeated parameters (tag, cat, away) keep their order.
  clean.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const out = new URL(url.origin + url.pathname);
  for (const [name, value] of clean) out.searchParams.append(name, value);
  return {
    cls: route.cls,
    url: out,
    redirect: unknown ? `${out.pathname}${out.search}` : null,
  };
}
