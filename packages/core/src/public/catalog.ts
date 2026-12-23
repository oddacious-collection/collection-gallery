/**
 * Public catalog queries: categories, item cards, item pages, list contexts
 * (for paging and the vertical feed, PUB-05) and search (PUB-08).
 * Exported through `@cg/core/public`.
 *
 * INV-1 rules for this file:
 * - every query that touches items filters with `publiclyVisible`, the single
 *   definition of "public" (items.ts);
 * - only allowlisted public values leave: slugs, titles, descriptions, posted
 *   dates, category and tag names, alt text and public media keys. Internal
 *   IDs are used inside queries only and never returned.
 * - a category is shown only if at least one public item is filed under it
 *   or its subcategories, so unused or work-in-progress categories stay hidden.
 */
import { sql, type SQL } from 'drizzle-orm';
import { SHUFFLE_CODE, shuffleOrder, shuffleSpot } from './shuffle.ts';
import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '../slug.ts';
import { sortByTagName, sortTagNames } from '../tag-order.ts';
import { LICENSE_INFO, resolveLicense, type LicenseInfo } from '../licenses.ts';
import { publiclyVisible } from './items.ts';
import { remembered } from './site-memory.ts';
import { drizzleRead, type PublicReadDb } from './read-session.ts';

type Db = ReturnType<typeof drizzleRead>;

// ------------------------------------------------------------------ types

export interface PublicImageSource {
  key: string;
  width: number;
  height: number;
}

/** The playable part of a video (D-60, PUB-06). */
export interface PublicVideo {
  /** The public H.264 + AAC MP4 (≤1080p, fast start). */
  key: string;
  width: number;
  height: number;
  durationS: number | null;
  hasAudio: boolean;
  /** The rebuilt public WebVTT captions, if any (D-65). */
  captions: string | null;
}

/**
 * A photo, or a video shown through its poster: everything that shows a
 * picture (cards, covers, link previews) uses `sources`/`og`, which for a
 * video are its poster frame's sizes. Players also read `video`.
 */
export interface PublicImage {
  /** The alt text, or the item title when blank (ADM-03). */
  alt: string;
  width: number;
  height: number;
  /** Public WebP sizes, smallest first (MED-05); a video's poster. */
  sources: PublicImageSource[];
  /** The 1200 px JPEG for link previews. */
  og: PublicImageSource | null;
  /** Set for a video. */
  video: PublicVideo | null;
}

export interface PublicCard {
  slug: string;
  title: string;
  postedAt: string | null;
  cover: PublicImage | null;
  /** Names of the categories the item is filed in (the List view, D-81). */
  categories: string[];
}

export interface PublicCategory {
  slug: string;
  name: string;
  description: string;
  parentSlug: string | null;
  /** Public items filed here or in any subcategory. Always ≥ 1. */
  itemCount: number;
}

export interface PublicItemDetail {
  slug: string;
  title: string;
  description: string;
  postedAt: string | null;
  /**
   * RGT-03, D-206: the year for "Photo © {year}": the year the item was first
   * posted anywhere (an imported item's original post), else the year it was
   * first published here; null if neither is known. A year only, never a date.
   */
  creditYear: string | null;
  media: PublicImage[];
  /** Each category the item is filed in, with its path from the top level. */
  categories: Array<{ trail: Array<{ slug: string; name: string }> }>;
  tags: string[];
  /**
   * The same tags with their addresses, for links: a tag opens the list of
   * public items carrying it (`/items?tag=<slug>`), not a word search
   * (D-165), in the same order as `tags`.
   */
  tagLinks: Array<{ name: string; slug: string }>;
  /**
   * Public custom fields (PUB-04, D-79): only fields that are public, not
   * retired and apply to the item, in the editor's order. Values are as
   * stored (yes/no as "1"/"0"; several values in order).
   */
  fields: PublicField[];
  /** The item's effective licence (RGT-02): override, else its categories', else the site's. */
  license: LicenseInfo;
}

export interface PublicField {
  label: string;
  type: 'text' | 'long_text' | 'number' | 'date' | 'bool' | 'select' | 'url';
  values: string[];
}

/**
 * Filters a visitor can add to any list (PUB-03, D-82). Categories: an item in
 * any of them (subcategories included). Tags: an item with all of them.
 * Posted months: inclusive. Fields: only public, live choice or number
 * fields, and only values of fields that apply to the item (INV-1: filtering
 * must never reveal a value the item page wouldn't show).
 */
export interface ListFilters {
  categories?: string[];
  tags?: string[];
  /** YYYY-MM */
  from?: string;
  /** YYYY-MM */
  to?: string;
  fields?: Array<{ key: string; value?: string; min?: number; max?: number }>;
}

/** PUB-03 sorts; "best" (search only) is the search ranking (D-82). */
export const LIST_SORTS = ['newest', 'oldest', 'title', 'title-desc', 'category', 'best'] as const;
export type ListSort = (typeof LIST_SORTS)[number];
export const MAX_FILTER_VALUES = 10;

/** Which list an item page or feed belongs to (PUB-05), with its filters and sort. */
export type ListContext = (
  | { kind: 'all' }
  | { kind: 'category'; slug: string; descendants: boolean }
  | { kind: 'search'; q: string; category?: string }
) & {
  filters?: ListFilters;
  sort?: ListSort;
  /**
   * Shuffle mode (PUB-10, D-83): the order a shuffle code stands for, in the
   * cycle that holds surprise number `n` (1-based).
   */
  shuffle?: { code: string; n: number };
  /**
   * A search's remembered result list (R-14): internal IDs in this
   * context's order, set only by server code (`rememberSearch`), never read
   * from an address. Each use rechecks that the items are still public.
   */
  searchIds?: readonly string[];
};

export const SEARCH_MAX_RESULTS = 1000;
export const SEARCH_MAX_QUERY = 100;

// ------------------------------------------------------------------ helpers

function validSlug(s: string): boolean {
  return s.length <= SLUG_MAX_LENGTH && SLUG_PATTERN.test(s);
}

function idList(ids: string[]): SQL {
  return sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
}

/**
 * Which items a query is about: a list of internal IDs, or a subquery that
 * selects them (`SELECT items.id … WHERE publiclyVisible …`). A subquery lets
 * the queries that need the IDs run at the same time as the one that finds
 * them, instead of one database round trip after another (NFR-01). Every
 * query that takes one still applies `publiclyVisible` itself (INV-1).
 */
type ItemIds = string[] | SQL;

function idsIn(ids: ItemIds): SQL {
  return Array.isArray(ids) ? idList(ids) : ids;
}

function noIds(ids: ItemIds): boolean {
  return Array.isArray(ids) && ids.length === 0;
}

/** The © year (D-206): four characters of a date, never more. */
const CREDIT_YEAR_SQL = 'substr(coalesce(items.original_posted_at, items.posted_at), 1, 4)';

/**
 * The columns of `ItemRowLite`, from `items`. `creditYear` (D-206) is the only
 * public use of the admin-only first-posted-elsewhere date, and only its year:
 * the full date never leaves the database (a guard test pins this expression).
 */
const ITEM_ROW_COLUMNS = sql.raw(`items.id AS id, items.slug AS slug, items.title AS title,
           items.description AS description, items.posted_at AS postedAt,
           items.license_override AS licenseOverride,
           ${CREDIT_YEAR_SQL} AS creditYear`);

/**
 * The FTS5 query for visitor input: words only, each matched as a prefix,
 * all required. No FTS syntax from the visitor ever reaches the engine.
 */
export function toFtsQuery(q: string): string | null {
  const words = (
    q
      .slice(0, SEARCH_MAX_QUERY)
      .normalize('NFKC')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
    .map((w) => w.slice(0, 40))
    .slice(0, 8);
  if (words.length === 0) return null;
  return words.map((w) => `"${w}"*`).join(' ');
}

/** SQL condition: the item (table `items`) belongs to the context. */
function contextCondition(ctx: ListContext): SQL | null {
  const base = baseCondition(ctx);
  if (!base) return null;
  const filters = filterConditions(ctx.filters);
  if (!filters) return null;
  return filters.length ? sql.join([base, ...filters], sql` AND `) : base;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const FIELD_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The filters as SQL conditions on `items`; null if a filter can match nothing valid. */
function filterConditions(f: ListFilters | undefined): SQL[] | null {
  if (!f) return [];
  const out: SQL[] = [];
  const cats = (f.categories ?? []).slice(0, MAX_FILTER_VALUES);
  if (cats.length) {
    if (!cats.every(validSlug)) return null;
    out.push(sql`items.id IN (
      SELECT ic.item_id FROM item_categories ic
      JOIN category_closure cc ON cc.descendant_id = ic.category_id
      JOIN categories c ON c.id = cc.ancestor_id
      WHERE c.slug IN (${idList(cats)}))`);
  }
  for (const tag of (f.tags ?? []).slice(0, MAX_FILTER_VALUES)) {
    if (!validSlug(tag)) return null;
    out.push(sql`EXISTS (SELECT 1 FROM item_tags it
      JOIN tags t ON t.id = it.tag_id AND t.deleted_at IS NULL
      WHERE it.item_id = items.id AND t.slug = ${tag})`);
  }
  if (f.from) {
    if (!MONTH.test(f.from)) return null;
    out.push(sql`items.posted_at >= ${`${f.from}-01T00:00:00.000Z`}`);
  }
  if (f.to) {
    if (!MONTH.test(f.to)) return null;
    const [y, m] = f.to.split('-').map(Number);
    const next = new Date(Date.UTC(y ?? 0, m ?? 1, 1)).toISOString();
    out.push(sql`items.posted_at < ${next}`);
  }
  for (const field of (f.fields ?? []).slice(0, MAX_FILTER_VALUES)) {
    if (!FIELD_KEY.test(field.key)) return null;
    const value =
      field.value !== undefined
        ? sql`f.type = 'select' AND v.value = ${field.value}`
        : sql`f.type = 'number'
            AND (${field.min ?? null} IS NULL OR CAST(v.value AS REAL) >= ${field.min ?? null})
            AND (${field.max ?? null} IS NULL OR CAST(v.value AS REAL) <= ${field.max ?? null})`;
    out.push(sql`EXISTS (SELECT 1 FROM item_field_values v
      JOIN field_definitions f ON f.id = v.field_id
      WHERE v.item_id = items.id AND f.key = ${field.key}
        AND f.visibility = 'public' AND f.retired_at IS NULL AND ${value}
        AND EXISTS (SELECT 1 FROM item_categories ic
          JOIN category_closure cc ON cc.descendant_id = ic.category_id
          JOIN category_fields cf ON cf.category_id = cc.ancestor_id AND cf.field_id = v.field_id
          WHERE ic.item_id = items.id))`);
  }
  return out;
}

/**
 * "category" sorts by the category tree: a key per category from the top
 * (position, then name), computed in the query, so no list of values is sent.
 */
const CATEGORY_TREE = sql.raw(`WITH RECURSIVE tree(id, k) AS (
    SELECT id, printf('%06d|', position) || lower(name) FROM categories WHERE parent_id IS NULL
    UNION ALL
    SELECT c.id, tree.k || '/' || printf('%06d|', c.position) || lower(c.name)
    FROM categories c JOIN tree ON c.parent_id = tree.id)`);

function sortOf(ctx: ListContext): ListSort {
  const s = ctx.sort ?? (ctx.kind === 'search' ? 'best' : 'newest');
  return s === 'best' && ctx.kind !== 'search' ? 'newest' : s;
}

/** ORDER BY for a context's sort (and the WITH it needs, if any). */
function orderOf(ctx: ListContext): { with: SQL; order: SQL } {
  const newest = sql`items.posted_at DESC, items.slug DESC`;
  switch (sortOf(ctx)) {
    case 'oldest':
      return { with: sql``, order: sql`items.posted_at ASC, items.slug ASC` };
    case 'title':
      return { with: sql``, order: sql`lower(items.title) ASC, items.slug ASC` };
    case 'title-desc':
      return { with: sql``, order: sql`lower(items.title) DESC, items.slug DESC` };
    case 'category':
      return {
        with: CATEGORY_TREE,
        order: sql`(SELECT min(tree.k) FROM item_categories ic JOIN tree ON tree.id = ic.category_id
          WHERE ic.item_id = items.id) ASC, ${newest}`,
      };
    case 'best':
      return {
        with: sql``,
        order: sql`bm25(search_index, 0.0, 10.0, 3.0, 4.0, 2.0, 2.0), ${newest}`,
      };
    default:
      return { with: sql``, order: newest };
  }
}

function baseCondition(ctx: ListContext): SQL | null {
  if (ctx.kind === 'all') return sql`1`;
  if (ctx.kind === 'category') {
    if (!validSlug(ctx.slug)) return null;
    return ctx.descendants
      ? sql`items.id IN (
          SELECT ic.item_id FROM item_categories ic
          JOIN category_closure cc ON cc.descendant_id = ic.category_id
          JOIN categories c ON c.id = cc.ancestor_id
          WHERE c.slug = ${ctx.slug})`
      : sql`items.id IN (
          SELECT ic.item_id FROM item_categories ic
          JOIN categories c ON c.id = ic.category_id
          WHERE c.slug = ${ctx.slug})`;
  }
  if (ctx.category !== undefined && !validSlug(ctx.category)) return null;
  return ctx.category === undefined
    ? sql`1`
    : baseCondition({ kind: 'category', slug: ctx.category, descendants: true });
}

/** Every id in a context's scope (no order needed: shuffleOrder sorts them). */
async function scopeIds(db: Db, ctx: ListContext): Promise<string[]> {
  const cond = contextCondition(ctx);
  if (!cond) return [];
  if (ctx.kind === 'search' && ctx.searchIds) return liveIds(db, ctx.searchIds);
  if (ctx.kind === 'search') {
    const match = toFtsQuery(ctx.q);
    if (!match) return [];
    const rows = await db.all<{ id: string }>(sql`SELECT items.id AS id
      FROM search_index JOIN items ON items.id = search_index.item_id
      WHERE search_index MATCH ${match} AND ${publiclyVisible} AND ${cond}
      LIMIT ${SEARCH_MAX_RESULTS}`);
    return rows.map((r) => r.id);
  }
  const rows = await db.all<{ id: string }>(
    sql`SELECT items.id AS id FROM items WHERE ${publiclyVisible} AND ${cond}`,
  );
  return rows.map((r) => r.id);
}

/** The shuffled order of a shuffle context's cycle (D-83). */
async function shuffledIds(db: Db, ctx: ListContext): Promise<string[]> {
  if (!ctx.shuffle) return [];
  const ids = await scopeIds(db, ctx);
  const { cycle } = shuffleSpot(ctx.shuffle.n, ids.length);
  return shuffleOrder(ids, ctx.shuffle.code, cycle);
}

/**
 * The item for surprise number `n` (1-based) of shuffle `code` over a
 * context's scope: its URL name, or null when the scope is empty.
 */
export async function shufflePick(
  d1: PublicReadDb,
  ctx: ListContext,
  code: string,
  n: number,
): Promise<string | null> {
  if (!SHUFFLE_CODE.test(code)) return null;
  const db = drizzleRead(d1);
  const ids = await scopeIds(db, ctx);
  if (ids.length === 0) return null;
  const { cycle, index } = shuffleSpot(n, ids.length);
  const id = shuffleOrder(ids, code, cycle)[index];
  if (!id) return null;
  const row = await db.get<{ slug: string }>(
    sql`SELECT items.slug AS slug FROM items WHERE items.id = ${id} AND ${publiclyVisible}`,
  );
  return row?.slug ?? null;
}

/**
 * A search's whole result list (at most SEARCH_MAX_RESULTS internal IDs), in
 * the context's order: the remembered list (R-14) rechecked, or one search.
 */
async function searchList(db: Db, ctx: ListContext & { kind: 'search' }): Promise<string[]> {
  if (ctx.searchIds) return liveIds(db, ctx.searchIds);
  return runSearch(db, ctx);
}

/** One full-text search: every match's ID (at most SEARCH_MAX_RESULTS), in the context's order. */
async function runSearch(db: Db, ctx: ListContext & { kind: 'search' }): Promise<string[]> {
  const cond = contextCondition(ctx);
  const match = toFtsQuery(ctx.q);
  if (!cond || !match) return [];
  const { with: prefix, order } = orderOf(ctx);
  const rows = await db.all<{ id: string }>(sql`${prefix} SELECT items.id AS id
    FROM search_index JOIN items ON items.id = search_index.item_id
    WHERE search_index MATCH ${match} AND ${publiclyVisible} AND ${cond}
    ORDER BY ${order} LIMIT ${SEARCH_MAX_RESULTS}`);
  return rows.map((r) => r.id);
}

/**
 * The search result list for a search context, for remembering (R-14):
 * public items' internal IDs only, in the context's order. Server-side
 * only: never rendered or sent.
 */
export async function searchResultIds(d1: PublicReadDb, ctx: ListContext): Promise<string[]> {
  if (ctx.kind !== 'search') return [];
  return runSearch(drizzleRead(d1), ctx);
}

/**
 * The IDs still publicly visible, in the given order (INV-1: a remembered
 * list may be minutes old, so visibility is checked on every use). One
 * bound value (a JSON array), whatever the length: D1 allows 100.
 */
async function liveIds(db: Db, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const list = ids.slice(0, SEARCH_MAX_RESULTS);
  const rows = await db.all<{ id: string }>(sql`SELECT items.id AS id FROM items
    WHERE items.id IN (SELECT value FROM json_each(${JSON.stringify(list)})) AND ${publiclyVisible}`);
  const live = new Set(rows.map((r) => r.id));
  return list.filter((id) => live.has(id));
}

function pageBounds(offset: number, limit: number): { lim: number; off: number } {
  return {
    lim: Math.min(Math.max(Math.trunc(limit), 1), 100),
    off: Math.min(Math.max(Math.trunc(offset), 0), SEARCH_MAX_RESULTS),
  };
}

/**
 * One page of an ordinary list (everything, or a category) or of a search
 * whose result list is known (`searchIds`, R-14): the query for its rows in
 * display order, its count, and the page's IDs as a subquery, so the page's
 * photos and details load in the same round trip (NFR-01). Same conditions,
 * order and bounds as `contextIds`, so the same items. Null for other lists
 * (a shuffle, or a search not yet run, whose order is worked out in code).
 *
 * D1 allows 100 bound values a query: a subquery repeats the list's (at most
 * about 75 with every filter at its limit) plus a few of its own. A search's
 * list is one bound value (a JSON array), as in `liveIds`.
 */
function plainPage(
  ctx: ListContext,
  offset: number,
  limit: number,
): { rows: SQL; count: SQL; ids: SQL } | null {
  if (ctx.shuffle) return null;
  const cond = contextCondition(ctx);
  if (!cond) return null;
  const { lim, off } = pageBounds(offset, limit);
  if (ctx.kind === 'search') {
    if (!ctx.searchIds) return null;
    // The remembered list in its own order, keeping only items still public
    // (INV-1: as `liveIds`, rechecked on every use), then the page of that.
    const list = JSON.stringify(ctx.searchIds.slice(0, SEARCH_MAX_RESULTS));
    const from = sql`FROM json_each(${list}) AS j JOIN items ON items.id = j.value
      WHERE ${publiclyVisible}`;
    return {
      rows: sql`SELECT ${ITEM_ROW_COLUMNS} ${from} ORDER BY j.key LIMIT ${lim} OFFSET ${off}`,
      count: sql`SELECT count(*) AS n ${from}`,
      ids: sql`SELECT items.id ${from} ORDER BY j.key LIMIT ${lim} OFFSET ${off}`,
    };
  }
  const { with: prefix, order } = orderOf(ctx);
  const where = sql`WHERE ${publiclyVisible} AND ${cond}`;
  return {
    rows: sql`${prefix} SELECT ${ITEM_ROW_COLUMNS} FROM items ${where}
      ORDER BY ${order} LIMIT ${lim} OFFSET ${off}`,
    count: sql`SELECT count(*) AS n FROM items ${where}`,
    ids: sql`${prefix} SELECT items.id FROM items ${where}
      ORDER BY ${order} LIMIT ${lim} OFFSET ${off}`,
  };
}

/** Internal ids of a context's items, in display order. */
async function contextIds(
  db: Db,
  ctx: ListContext,
  offset: number,
  limit: number,
): Promise<{ ids: string[]; total: number }> {
  const cond = contextCondition(ctx);
  if (!cond) return { ids: [], total: 0 };
  const { lim, off } = pageBounds(offset, limit);

  if (ctx.shuffle) {
    const order = await shuffledIds(db, ctx);
    return { ids: order.slice(off, off + lim), total: order.length };
  }
  const { with: prefix, order } = orderOf(ctx);
  if (ctx.kind === 'search') {
    const all = await searchList(db, ctx);
    return { ids: all.slice(off, off + lim), total: all.length };
  }
  const where = sql`WHERE ${publiclyVisible} AND ${cond}`;
  const [rows, count] = await Promise.all([
    db.all<{ id: string }>(sql`${prefix} SELECT items.id AS id FROM items ${where}
      ORDER BY ${order} LIMIT ${lim} OFFSET ${off}`),
    db.get<{ n: number }>(sql`SELECT count(*) AS n FROM items ${where}`),
  ]);
  return { ids: rows.map((r) => r.id), total: count?.n ?? 0 };
}

interface ItemRowLite {
  id: string;
  slug: string;
  title: string;
  description: string;
  postedAt: string | null;
  licenseOverride: string | null;
  creditYear: string | null;
}

async function itemRows(db: Db, ids: string[]): Promise<ItemRowLite[]> {
  if (ids.length === 0) return [];
  const rows = await db.all<ItemRowLite>(sql`
    SELECT ${ITEM_ROW_COLUMNS}
    FROM items WHERE items.id IN (${idList(ids)}) AND ${publiclyVisible}`);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * Public photos and videos of the given items (only those publicly visible),
 * in order. Alt falls back to the title. Only public variants are read (never
 * a master), under the same visibility rule as everything else here.
 */
async function mediaFor(db: Db, ids: ItemIds): Promise<Map<string, PublicImage[]>> {
  const out = new Map<string, PublicImage[]>();
  for (const [itemId, list] of await mediaEntries(db, ids)) {
    out.set(
      itemId,
      list.map((e) => e.image),
    );
  }
  return out;
}

/**
 * `mediaFor` with each photo's internal ID alongside, for server-side use
 * only (the contact form, D-102; category covers, D-214): the IDs are never
 * rendered. Same order and same rules, so "photo 2" here is photo 2 on the
 * item's page.
 */
async function mediaEntries(
  db: Db,
  ids: ItemIds,
): Promise<Map<string, Array<{ mediaId: string; image: PublicImage }>>> {
  const out = new Map<string, Array<{ mediaId: string; image: PublicImage }>>();
  if (noIds(ids)) return out;
  const variants = await db.all<{
    mediaId: string;
    itemId: string;
    title: string;
    alt: string;
    width: number;
    height: number;
    kind: string;
    durationS: number | null;
    hasAudio: number;
    key: string;
    role: string;
    vw: number;
    vh: number;
  }>(sql`
    SELECT m.id AS mediaId, m.item_id AS itemId, items.title AS title, m.alt_text AS alt,
           m.width AS width, m.height AS height, m.kind AS kind, m.duration_s AS durationS,
           m.has_audio AS hasAudio, v.key AS key, v.role AS role, v.width AS vw, v.height AS vh
    FROM media m
    JOIN media_variants v ON v.media_id = m.id
    JOIN items ON items.id = m.item_id
    WHERE m.item_id IN (${idsIn(ids)})
      AND m.deleted_at IS NULL AND ${publiclyVisible}
    ORDER BY m.item_id, m.position, m.id, v.width`);
  const images = new Map<
    string,
    PublicImage & { itemId: string; kind: string; captions: string | null }
  >();
  for (const v of variants) {
    let img = images.get(v.mediaId);
    if (!img) {
      img = {
        itemId: v.itemId,
        alt: v.alt.trim() || v.title,
        width: v.width,
        height: v.height,
        sources: [],
        og: null,
        video: null,
        kind: v.kind,
        captions: null,
      };
      images.set(v.mediaId, img);
    }
    const source = { key: v.key, width: v.vw, height: v.vh };
    if (v.role === 'image' || v.role === 'poster') img.sources.push(source);
    else if (v.role === 'og') img.og = source;
    else if (v.role === 'captions') img.captions = v.key;
    else if (v.role === 'video') {
      img.video = {
        key: v.key,
        width: v.vw,
        height: v.vh,
        durationS: v.durationS,
        hasAudio: v.hasAudio === 1,
        captions: null,
      };
    }
  }
  for (const [mediaId, { itemId, kind, captions, ...img }] of images) {
    // A photo needs its sizes; a video also needs its file (else it's left out).
    if (img.sources.length === 0) continue;
    if (kind === 'video' && !img.video) continue;
    if (img.video) img.video = { ...img.video, captions };
    const list = out.get(itemId) ?? [];
    list.push({ mediaId, image: img });
    out.set(itemId, list);
  }
  return out;
}

function cardsOf(
  rows: ItemRowLite[],
  media: Map<string, PublicImage[]>,
  categoryNames: Map<string, string[]> = new Map(),
): PublicCard[] {
  return rows.map((r) => ({
    slug: r.slug,
    title: r.title,
    postedAt: r.postedAt,
    cover: media.get(r.id)?.[0] ?? null,
    categories: categoryNames.get(r.id) ?? [],
  }));
}

/**
 * Category names of these items, by item id, alphabetical. Only read for
 * items the caller shows (cardsOf takes the rows, which are public only).
 */
async function categoryNamesOf(db: Db, ids: ItemIds): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (noIds(ids)) return out;
  const names = await db.all<{ itemId: string; name: string }>(sql`
    SELECT ic.item_id AS itemId, c.name AS name
    FROM item_categories ic JOIN categories c ON c.id = ic.category_id
    WHERE ic.item_id IN (${idsIn(ids)})
    ORDER BY c.name`);
  for (const n of names) out.set(n.itemId, [...(out.get(n.itemId) ?? []), n.name]);
  return out;
}

// ------------------------------------------------------------------ categories

/**
 * Categories that have public items (in themselves or below), in tree order.
 * Kept in isolate memory under the change counter (site-memory.ts, I-1): the
 * heaviest query on a page miss (Train 8). Frozen: never change the answer.
 */
export function listPublicCategories(d1: PublicReadDb): Promise<PublicCategory[]> {
  return remembered('categories', d1, readPublicCategories);
}

async function readPublicCategories(d1: PublicReadDb): Promise<PublicCategory[]> {
  const db = drizzleRead(d1);
  const rows = await db.all<{
    id: string;
    parentId: string | null;
    slug: string;
    name: string;
    description: string;
    n: number;
  }>(sql`
    SELECT c.id AS id, c.parent_id AS parentId, c.slug AS slug, c.name AS name,
           c.description AS description,
           (SELECT count(DISTINCT ic.item_id)
              FROM category_closure cc
              JOIN item_categories ic ON ic.category_id = cc.descendant_id
              JOIN items ON items.id = ic.item_id
             WHERE cc.ancestor_id = c.id AND ${publiclyVisible}) AS n
    FROM categories c
    ORDER BY c.position, c.name`);
  const slugOf = new Map(rows.map((r) => [r.id, r.slug]));
  return rows
    .filter((r) => r.n > 0)
    .map((r) => ({
      slug: r.slug,
      name: r.name,
      description: r.description,
      parentSlug: r.parentId ? (slugOf.get(r.parentId) ?? null) : null,
      itemCount: r.n,
    }));
}

/** The path from the top level down to `slug` (inclusive), or [] if not public. */
export function categoryTrail(
  all: PublicCategory[],
  slug: string,
): Array<{ slug: string; name: string }> {
  const bySlug = new Map(all.map((c) => [c.slug, c]));
  const trail: Array<{ slug: string; name: string }> = [];
  let current = bySlug.get(slug);
  const seen = new Set<string>();
  while (current && !seen.has(current.slug)) {
    seen.add(current.slug);
    trail.unshift({ slug: current.slug, name: current.name });
    current = current.parentSlug ? bySlug.get(current.parentSlug) : undefined;
  }
  return trail;
}

/**
 * A cover photo per category: the one the owner chose (D-214), else the cover
 * of its newest public item. The choice only decides which of the category's
 * public items comes first: a chosen photo whose item isn't public, is in the
 * trash or is no longer filed here matches none of them, so the automatic
 * cover is used and the hidden photo's address is never read (INV-1). For the
 * given category slugs, or for every subcategory of one (`childrenOf`; null:
 * the top-level categories), so a page needn't list its categories first.
 * Categories without a public item have no cover either way.
 */
export async function categoryCovers(
  d1: PublicReadDb,
  which: string[] | { childrenOf: string | null },
): Promise<Map<string, PublicImage>> {
  const out = new Map<string, PublicImage>();
  let scope: SQL;
  if (Array.isArray(which)) {
    const valid = which.filter(validSlug);
    if (valid.length === 0) return out;
    scope = sql`c.slug IN (${idList(valid)})`;
  } else if (which.childrenOf === null) {
    scope = sql`c.parent_id IS NULL`;
  } else {
    if (!validSlug(which.childrenOf)) return out;
    scope = sql`c.parent_id IN (SELECT p.id FROM categories p WHERE p.slug = ${which.childrenOf})`;
  }
  const db = drizzleRead(d1);
  const pickSql = sql`
    SELECT slug, itemId, chosenId FROM (
      SELECT c.slug AS slug, items.id AS itemId,
             CASE WHEN items.id IS chosen.item_id THEN chosen.id END AS chosenId,
             row_number() OVER (PARTITION BY c.id
               ORDER BY items.id IS chosen.item_id DESC, items.posted_at DESC, items.slug DESC) AS rn
      FROM categories c
      LEFT JOIN media chosen ON chosen.id = c.cover_media_id AND chosen.deleted_at IS NULL
      JOIN category_closure cc ON cc.ancestor_id = c.id
      JOIN item_categories ic ON ic.category_id = cc.descendant_id
      JOIN items ON items.id = ic.item_id
      WHERE ${scope} AND ${publiclyVisible}
        AND EXISTS (SELECT 1 FROM media m WHERE m.item_id = items.id AND m.deleted_at IS NULL)
    ) WHERE rn = 1`;
  // The picks and their photos in one round trip (NFR-01).
  const [picks, media] = await Promise.all([
    db.all<{ slug: string; itemId: string; chosenId: string | null }>(pickSql),
    mediaEntries(db, sql`SELECT itemId FROM (${pickSql})`),
  ]);
  for (const p of picks) {
    const photos = media.get(p.itemId);
    const cover = photos?.find((e) => e.mediaId === p.chosenId) ?? photos?.[0];
    if (cover) out.set(p.slug, cover.image);
  }
  return out;
}

// ------------------------------------------------------------------ lists

export interface CardPage {
  cards: PublicCard[];
  total: number;
}

/** One page of a list (home, category, search), as cards. */
export async function listContextCards(
  d1: PublicReadDb,
  ctx: ListContext,
  offset: number,
  limit: number,
): Promise<CardPage> {
  const db = drizzleRead(d1);
  const plain = plainPage(ctx, offset, limit);
  if (plain) {
    // One round trip: the page, its count, photos and category names together.
    const [rows, count, media, names] = await Promise.all([
      db.all<ItemRowLite>(plain.rows),
      db.get<{ n: number }>(plain.count),
      mediaFor(db, plain.ids),
      categoryNamesOf(db, plain.ids),
    ]);
    return { cards: cardsOf(rows, media, names), total: count?.n ?? 0 };
  }
  const { ids, total } = await contextIds(db, ctx, offset, limit);
  return { cards: await cardsFor(db, ids, true), total };
}

/**
 * Full public items of a context, for the feed (PUB-05). `categories`: the
 * page's own `listPublicCategories` answer, when it has one, so it isn't
 * read twice.
 */
export async function listContextItems(
  d1: PublicReadDb,
  ctx: ListContext,
  offset: number,
  limit: number,
  options: { categories?: Promise<PublicCategory[]> } = {},
): Promise<{ items: PublicItemDetail[]; total: number }> {
  const db = drizzleRead(d1);
  const plain = plainPage(ctx, offset, limit);
  if (plain) {
    // One round trip: the page, its count and every detail of its items.
    const [rows, count, parts] = await Promise.all([
      db.all<ItemRowLite>(plain.rows),
      db.get<{ n: number }>(plain.count),
      detailParts(d1, db, plain.ids, options.categories),
    ]);
    return { items: assembleDetails(rows, parts), total: count?.n ?? 0 };
  }
  const { ids, total } = await contextIds(db, ctx, offset, limit);
  if (ids.length === 0) return { items: [], total };
  const [rows, parts] = await Promise.all([
    itemRows(db, ids),
    detailParts(d1, db, ids, options.categories),
  ]);
  return { items: assembleDetails(rows, parts), total };
}

/** Cards for these IDs, in this order; rows, photos and names in one round trip. */
async function cardsFor(db: Db, ids: string[], withCategories: boolean): Promise<PublicCard[]> {
  if (ids.length === 0) return [];
  const [rows, media, names] = await Promise.all([
    itemRows(db, ids),
    mediaFor(db, ids),
    withCategories ? categoryNamesOf(db, ids) : Promise.resolve(new Map<string, string[]>()),
  ]);
  return cardsOf(rows, media, names);
}

/**
 * Cards for these items, in the order given ("More like this", similar.ts).
 * The card loader rechecks `publiclyVisible`, so an ID that is no longer
 * public is left out rather than shown. Category names only when asked (the
 * List view needs them; the row doesn't).
 */
export async function publicCardsFor(
  d1: PublicReadDb,
  ids: string[],
  withCategories = false,
): Promise<PublicCard[]> {
  return cardsFor(drizzleRead(d1), ids, withCategories);
}

/** One line of a category's full list: an item's address and its title. */
export interface CategoryIndexEntry {
  slug: string;
  title: string;
}

/**
 * Every item a category page counts, by title (D-221): the same condition as
 * its list (subcategories or not, filters), whatever the sort or page. Its
 * links are the items' real addresses. One statement, so it joins the page's
 * one round trip (NFR-01).
 */
export async function listCategoryIndex(
  d1: PublicReadDb,
  ctx: ListContext & { kind: 'category' },
): Promise<CategoryIndexEntry[]> {
  const cond = contextCondition(ctx);
  if (!cond) return [];
  const { order } = orderOf({ ...ctx, sort: 'title' });
  return drizzleRead(d1).all<CategoryIndexEntry>(sql`
    SELECT items.slug AS slug, items.title AS title FROM items
    WHERE ${publiclyVisible} AND ${cond}
    ORDER BY ${order}`);
}

/** Where an item sits in a context (0-based), or null if it isn't in it. */
export async function contextPosition(
  d1: PublicReadDb,
  ctx: ListContext,
  slug: string,
): Promise<number | null> {
  if (!validSlug(slug)) return null;
  const db = drizzleRead(d1);
  // The list and the item's ID at the same time (NFR-01).
  const findId = () =>
    db.get<{ id: string }>(
      sql`SELECT items.id AS id FROM items WHERE items.slug = ${slug} AND ${publiclyVisible}`,
    );
  const listed = ctx.shuffle
    ? shuffledIds(db, ctx)
    : ctx.kind === 'search'
      ? searchList(db, ctx)
      : null;
  if (listed) {
    const [order, row] = await Promise.all([listed, findId()]);
    const index = row ? order.indexOf(row.id) : -1;
    return index === -1 ? null : index;
  }
  const cond = contextCondition(ctx);
  if (!cond) return null;
  const { with: prefix, order } = orderOf(ctx);
  const row = await db.get<{ n: number }>(sql`${prefix}
    SELECT n FROM (
      SELECT items.slug AS slug, ROW_NUMBER() OVER (ORDER BY ${order}) - 1 AS n
      FROM items WHERE ${publiclyVisible} AND ${cond})
    WHERE slug = ${slug}`);
  return row ? row.n : null;
}

// ------------------------------------------------------------------ items

type DetailParts = Awaited<ReturnType<typeof detailParts>>;

/**
 * Everything an item page shows beyond its row, for these items, read at the
 * same time (and, with a subquery for `itemIds`, at the same time as the rows
 * themselves). Keyed by internal ID; `assembleDetails` keeps only the items
 * whose (public) rows it is given, so nothing of any other item leaves.
 */
async function detailParts(
  d1: PublicReadDb,
  db: Db,
  itemIds: ItemIds,
  categories?: Promise<PublicCategory[]>,
) {
  const ids = idsIn(itemIds);
  const [media, cats, tagRows, allCats, fieldRows, picks, catLicenses, siteLicense] =
    await Promise.all([
      mediaFor(db, itemIds),
      db.all<{ itemId: string; slug: string }>(sql`
      SELECT ic.item_id AS itemId, c.slug AS slug
      FROM item_categories ic JOIN categories c ON c.id = ic.category_id
      WHERE ic.item_id IN (${ids}) ORDER BY c.name`),
      db.all<{ itemId: string; name: string; slug: string }>(sql`
      SELECT it.item_id AS itemId, t.name AS name, t.slug AS slug
      FROM item_tags it JOIN tags t ON t.id = it.tag_id AND t.deleted_at IS NULL
      WHERE it.item_id IN (${ids})`),
      categories ?? listPublicCategories(d1),
      // INV-1: public, live fields that apply to the item (one of its
      // categories, or one above, picks the field). Nothing else is selected.
      db.all<{
        itemId: string;
        fieldId: string;
        label: string;
        type: PublicField['type'];
        value: string;
      }>(sql`
      SELECT v.item_id AS itemId, f.id AS fieldId, f.label AS label, f.type AS type, v.value AS value
      FROM item_field_values v
      JOIN field_definitions f ON f.id = v.field_id
      WHERE v.item_id IN (${ids})
        AND f.visibility = 'public' AND f.retired_at IS NULL
        AND EXISTS (
          SELECT 1
          FROM item_categories ic
          JOIN category_closure cc ON cc.descendant_id = ic.category_id
          JOIN category_fields cf ON cf.category_id = cc.ancestor_id AND cf.field_id = v.field_id
          WHERE ic.item_id = v.item_id)
      ORDER BY v.item_id, v.field_id, v.position`),
      // The order of those fields: the item's categories in tree order, each
      // category's ancestors' picks first, then its own (as in the editor).
      db.all<{
        itemId: string;
        fieldId: string;
        slug: string;
        depth: number;
        position: number;
      }>(sql`
      SELECT ic.item_id AS itemId, cf.field_id AS fieldId, c.slug AS slug,
             cc.depth AS depth, cf.position AS position
      FROM item_categories ic
      JOIN categories c ON c.id = ic.category_id
      JOIN category_closure cc ON cc.descendant_id = ic.category_id
      JOIN category_fields cf ON cf.category_id = cc.ancestor_id
      WHERE ic.item_id IN (${ids})`),
      // RGT-02: each category's licence, its own or the nearest ancestor's.
      db.all<{ itemId: string; license: string | null }>(sql`
      SELECT ic.item_id AS itemId,
             (SELECT c.default_license FROM category_closure cc
                JOIN categories c ON c.id = cc.ancestor_id
               WHERE cc.descendant_id = ic.category_id AND c.default_license IS NOT NULL
               ORDER BY cc.depth LIMIT 1) AS license
      FROM item_categories ic
      WHERE ic.item_id IN (${ids})`),
      // Site-wide: kept in memory under the change counter (site-memory.ts).
      remembered('site-license', d1, (via) =>
        drizzleRead(via).get<{ value: string }>(
          sql`SELECT value FROM settings WHERE key = 'default_license'`,
        ),
      ),
    ]);
  return { media, cats, tagRows, allCats, fieldRows, picks, catLicenses, siteLicense };
}

/** Item pages from public rows (in their order) and their `detailParts`. */
function assembleDetails(rows: ItemRowLite[], parts: DetailParts): PublicItemDetail[] {
  if (rows.length === 0) return [];
  const { media, cats, tagRows, allCats, fieldRows, picks, catLicenses, siteLicense } = parts;
  const order = categoryOrder(allCats);
  const fieldsOf = (itemId: string): PublicField[] => {
    const byField = new Map<string, PublicField>();
    for (const f of fieldRows) {
      if (f.itemId !== itemId) continue;
      const cur = byField.get(f.fieldId) ?? { label: f.label, type: f.type, values: [] };
      cur.values.push(f.value);
      byField.set(f.fieldId, cur);
    }
    const ranked = picks
      .filter((p) => p.itemId === itemId)
      .sort(
        (a, b) =>
          (order.get(a.slug) ?? Infinity) - (order.get(b.slug) ?? Infinity) ||
          b.depth - a.depth ||
          a.position - b.position,
      );
    const out: PublicField[] = [];
    for (const p of ranked) {
      const f = byField.get(p.fieldId);
      if (f) {
        out.push(f);
        byField.delete(p.fieldId);
      }
    }
    return out;
  };
  return rows.map((r) => ({
    slug: r.slug,
    title: r.title,
    description: r.description,
    postedAt: r.postedAt,
    creditYear: r.creditYear,
    media: media.get(r.id) ?? [],
    categories: cats
      .filter((c) => c.itemId === r.id)
      .map((c) => ({ trail: categoryTrail(allCats, c.slug) }))
      .filter((c) => c.trail.length > 0),
    tags: sortTagNames(tagRows.filter((t) => t.itemId === r.id).map((t) => t.name)), // D-92
    tagLinks: sortByTagName(
      tagRows.filter((t) => t.itemId === r.id).map((t) => ({ name: t.name, slug: t.slug })),
    ),
    fields: fieldsOf(r.id),
    license:
      LICENSE_INFO[
        resolveLicense(
          r.licenseOverride,
          catLicenses.filter((c) => c.itemId === r.id).map((c) => c.license),
          siteLicense?.value,
        )
      ],
  }));
}

/** Depth-first display position of each public category, by slug. */
function categoryOrder(all: PublicCategory[]): Map<string, number> {
  const children = new Map<string | null, string[]>();
  for (const c of all) children.set(c.parentSlug, [...(children.get(c.parentSlug) ?? []), c.slug]);
  const order = new Map<string, number>();
  const walk = (parent: string | null) => {
    for (const slug of children.get(parent) ?? []) {
      if (order.has(slug)) continue;
      order.set(slug, order.size);
      walk(slug);
    }
  };
  walk(null);
  return order;
}

/**
 * One public item's page data, or null (PUB-15: callers answer 404 or
 * redirect). One round trip: the row and its details are read together,
 * each selecting the item by its slug and visibility. `categories`: the
 * page's own `listPublicCategories` answer, if it has one.
 */
export async function getPublicItemDetail(
  d1: PublicReadDb,
  slug: string,
  options: { categories?: Promise<PublicCategory[]> } = {},
): Promise<PublicItemDetail | null> {
  if (!validSlug(slug)) return null;
  const db = drizzleRead(d1);
  const where = sql`WHERE items.slug = ${slug} AND ${publiclyVisible}`;
  const [rows, parts] = await Promise.all([
    db.all<ItemRowLite>(sql`SELECT ${ITEM_ROW_COLUMNS} FROM items ${where} LIMIT 1`),
    detailParts(d1, db, sql`SELECT items.id FROM items ${where}`, options.categories),
  ]);
  const [detail] = assembleDetails(rows, parts);
  return detail ?? null;
}

/**
 * Every public item's page data, newest first, in one round trip. For the
 * admin's hourly look at what changed (admin/search-engines.ts, D-219): the
 * same query parts and rules as an item page, so nothing a visitor can't see
 * is in it. Never called while serving a visitor.
 */
export async function allPublicItemDetails(d1: PublicReadDb): Promise<PublicItemDetail[]> {
  const db = drizzleRead(d1);
  const where = sql`WHERE ${publiclyVisible}`;
  const [rows, parts] = await Promise.all([
    db.all<ItemRowLite>(sql`SELECT ${ITEM_ROW_COLUMNS} FROM items ${where}
      ORDER BY items.posted_at DESC, items.slug DESC`),
    detailParts(d1, db, sql`SELECT items.id FROM items ${where}`),
  ]);
  return assembleDetails(rows, parts);
}

/**
 * A public item's photos as numbered on its page (1 = the first), with their
 * internal IDs, for recording which photos a permission request names
 * (D-102). Server-side only: never render the IDs. Null for anything not
 * publicly visible.
 */
export async function publicPhotoIds(
  d1: PublicReadDb,
  slug: string,
): Promise<{ itemId: string; slug: string; title: string; mediaIds: string[] } | null> {
  if (!validSlug(slug)) return null;
  const db = drizzleRead(d1);
  const rows = await itemRows(
    db,
    (
      await db.all<{ id: string }>(
        sql`SELECT items.id AS id FROM items WHERE items.slug = ${slug} AND ${publiclyVisible}`,
      )
    ).map((r) => r.id),
  );
  const [row] = rows;
  if (!row) return null;
  const entries = (await mediaEntries(db, [row.id])).get(row.id) ?? [];
  return {
    itemId: row.id,
    slug: row.slug,
    title: row.title,
    mediaIds: entries.map((e) => e.mediaId),
  };
}

// ------------------------------------------------------------------ filter options (PUB-03, D-82)

export interface PublicTag {
  name: string;
  slug: string;
  /** Public items carrying it. */
  count: number;
}

/**
 * Tags used on public items (never trashed ones), A–Z (D-92), each with its
 * count. Kept in memory under the change counter (site-memory.ts); frozen.
 */
export function listPublicTags(d1: PublicReadDb): Promise<PublicTag[]> {
  return remembered('tags', d1, readPublicTags);
}

async function readPublicTags(d1: PublicReadDb): Promise<PublicTag[]> {
  const db = drizzleRead(d1);
  const rows = await db.all<PublicTag>(sql`
    SELECT t.name AS name, t.slug AS slug, count(*) AS count
    FROM tags t
    JOIN item_tags it ON it.tag_id = t.id
    JOIN items ON items.id = it.item_id
    WHERE t.deleted_at IS NULL AND ${publiclyVisible}
    GROUP BY t.id`);
  return sortByTagName(rows);
}

export interface PublicFilterField {
  key: string;
  label: string;
  type: 'select' | 'number';
  /** Choice fields: the values public items have, alphabetical. */
  options: string[];
  /** Number fields: the range public items span. */
  min: number | null;
  max: number | null;
}

/**
 * Public, live choice and number fields with at least one value on a public
 * item that the field applies to (D-82), with those values. Admin fields are
 * never offered. Kept in memory under the change counter (site-memory.ts); frozen.
 */
export function listPublicFilterFields(d1: PublicReadDb): Promise<PublicFilterField[]> {
  return remembered('filter-fields', d1, readPublicFilterFields);
}

async function readPublicFilterFields(d1: PublicReadDb): Promise<PublicFilterField[]> {
  const db = drizzleRead(d1);
  const rows = await db.all<{
    key: string;
    label: string;
    type: 'select' | 'number';
    value: string;
  }>(sql`
    SELECT DISTINCT f.key AS key, f.label AS label, f.type AS type, v.value AS value
    FROM item_field_values v
    JOIN field_definitions f ON f.id = v.field_id
    JOIN items ON items.id = v.item_id
    WHERE f.visibility = 'public' AND f.retired_at IS NULL AND f.type IN ('select', 'number')
      AND ${publiclyVisible}
      AND EXISTS (SELECT 1 FROM item_categories ic
        JOIN category_closure cc ON cc.descendant_id = ic.category_id
        JOIN category_fields cf ON cf.category_id = cc.ancestor_id AND cf.field_id = v.field_id
        WHERE ic.item_id = items.id)`);
  const byKey = new Map<string, PublicFilterField>();
  for (const r of rows) {
    const f = byKey.get(r.key) ?? {
      key: r.key,
      label: r.label,
      type: r.type,
      options: [],
      min: null,
      max: null,
    };
    if (r.type === 'select') {
      if (!f.options.includes(r.value)) f.options.push(r.value);
    } else {
      const n = Number(r.value);
      if (Number.isFinite(n)) {
        f.min = f.min === null ? n : Math.min(f.min, n);
        f.max = f.max === null ? n : Math.max(f.max, n);
      }
    }
    byKey.set(r.key, f);
  }
  return [...byKey.values()]
    .map((f) => ({ ...f, options: f.options.sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** The current address name of a renamed or merged tag (D-84), if it is live. */
export async function publicTagRedirect(d1: PublicReadDb, oldSlug: string): Promise<string | null> {
  if (!validSlug(oldSlug)) return null;
  const db = drizzleRead(d1);
  const row = await db.get<{ slug: string }>(sql`
    SELECT t.slug AS slug FROM tag_redirects r JOIN tags t ON t.id = r.tag_id
    WHERE r.old_slug = ${oldSlug} AND t.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM tags live WHERE live.slug = ${oldSlug} AND live.deleted_at IS NULL)`);
  return row?.slug ?? null;
}

export interface SitemapData {
  /**
   * Public items, newest first, each with its photos' largest public size (or
   * a video's poster) and when its page last changed (D-219; null: not known).
   */
  items: Array<{ slug: string; images: string[]; changedAt: string | null }>;
  /** Public categories (those with at least one public item). */
  categories: Array<{ slug: string; changedAt: string | null }>;
  /** When each of the site's other pages last changed, by path; a page not here has no known date. */
  pages: Record<string, string>;
}

/** The sitemap's pages that aren't an item or a category. */
export const SITEMAP_PAGES = ['/', '/collections', '/about', '/using-photos', '/privacy'] as const;

/**
 * Everything the sitemap lists (PUB-14, D-93): only public items and their
 * public image sizes, under the same visibility rule as every other public
 * query (INV-1), and only categories that show publicly. An item's date is
 * read through the item, so a hidden item's date is never read.
 */
export async function listSitemap(d1: PublicReadDb): Promise<SitemapData> {
  const db = drizzleRead(d1);
  const [rows, images, cats, dated, saved] = await Promise.all([
    db.all<{ id: string; slug: string; changedAt: string | null }>(sql`
      SELECT items.id AS id, items.slug AS slug, p.changed_at AS changedAt FROM items
      LEFT JOIN public_pages p ON p.path = '/item/' || items.slug
      WHERE ${publiclyVisible}
      ORDER BY items.posted_at IS NULL, items.posted_at DESC, items.id DESC`),
    db.all<{ itemId: string; mediaId: string; key: string }>(sql`
      SELECT m.item_id AS itemId, m.id AS mediaId, v.key AS key
      FROM media m
      JOIN media_variants v ON v.media_id = m.id AND v.role IN ('image', 'poster')
      JOIN items ON items.id = m.item_id
      WHERE m.deleted_at IS NULL AND ${publiclyVisible}
        AND (m.kind <> 'video' OR EXISTS (
          SELECT 1 FROM media_variants vv WHERE vv.media_id = m.id AND vv.role = 'video'))
      ORDER BY m.item_id, m.position, m.id, v.width DESC`),
    listPublicCategories(d1),
    // Home, Collections and the categories: never an item's.
    db.all<{ path: string; changedAt: string }>(sql`
      SELECT path, changed_at AS changedAt FROM public_pages
      WHERE changed_at IS NOT NULL AND path NOT LIKE '/item/%'`),
    // The owner's own pages show this date themselves ("Last updated").
    db.all<{ path: string; changedAt: string }>(
      sql`SELECT '/' || slug AS path, updated_at AS changedAt FROM site_pages`,
    ),
  ]);
  // The first row per photo is its largest size.
  const seen = new Set<string>();
  const byItem = new Map<string, string[]>();
  for (const img of images) {
    if (seen.has(img.mediaId)) continue;
    seen.add(img.mediaId);
    byItem.set(img.itemId, [...(byItem.get(img.itemId) ?? []), img.key]);
  }
  const dates = new Map([...dated, ...saved].map((r) => [r.path, r.changedAt]));
  return {
    items: rows.map((r) => ({
      slug: r.slug,
      images: byItem.get(r.id) ?? [],
      changedAt: r.changedAt,
    })),
    // Looked up by the categories that are public now, so nothing else leaves.
    categories: cats.map((c) => ({
      slug: c.slug,
      changedAt: dates.get(`/category/${c.slug}`) ?? null,
    })),
    pages: Object.fromEntries(
      SITEMAP_PAGES.flatMap((path) => {
        const at = dates.get(path);
        return at ? [[path, at]] : [];
      }),
    ),
  };
}

/** Every address the sitemap lists, as paths, in its order. */
export function sitemapPaths(
  data: SitemapData,
): Array<{ path: string; changedAt: string | null; images: string[] }> {
  return [
    ...SITEMAP_PAGES.map((path) => ({ path, changedAt: data.pages[path] ?? null, images: [] })),
    ...data.categories.map((c) => ({
      path: `/category/${encodeURIComponent(c.slug)}`,
      changedAt: c.changedAt,
      images: [],
    })),
    ...data.items.map((i) => ({
      path: `/item/${encodeURIComponent(i.slug)}`,
      changedAt: i.changedAt,
      images: i.images,
    })),
  ];
}
