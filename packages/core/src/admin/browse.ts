/**
 * Browse the collection by category in the admin (Train 1, admin browsing),
 * and the review scroll's photos.
 *
 * Browse shows the category tree as cover tiles with counts, an
 * Uncategorized door for items in no category, and a thumbnail grid of every
 * item, drafts included. Counts follow the tree (`category_closure`) the way
 * the public pages count, but over every item that isn't in the trash: all
 * statuses and the wishlist. The grid itself is the item list's query
 * (item-list.ts), so its filters mean the same everywhere.
 *
 * Admin data throughout: only the admin Worker may import this module.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { media, mediaVariants } from '../db/schema.ts';
import { ULID_PATTERN } from '../ids.ts';
import { slices } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { getItem } from './items.ts';
import { queuePlace } from './post-queue.ts';

/** Items per Browse page. */
export const BROWSE_PAGE = 60;
/** Items per review-scroll page (big photos). */
export const SCROLL_PAGE = 20;

/**
 * What a Browse address names: "uncategorized", or a category's ID (checked
 * to exist by categoryTrail). Anything else: null (the page is a 404).
 */
export function parseBrowseTarget(param: string): 'uncategorized' | { categoryId: string } | null {
  if (param === 'uncategorized') return 'uncategorized';
  return ULID_PATTERN.test(param) ? { categoryId: param } : null;
}

export interface BrowseTile {
  /** A category's ID; null for the Uncategorized tile. */
  id: string | null;
  name: string;
  /** Items in it or any subcategory, each once, trash left out. */
  items: number;
  /** Of those, how many are marked "Needs fixing". */
  needsFixing: number;
  /** The cover photo's smallest public size, if any item there has a photo. */
  thumbKey: string | null;
  /** Subcategories (0 for Uncategorized). */
  children: number;
}

/** Every item in a category's subtree: `ancestor` is the category's column. */
const IN_SUBTREE = (ancestor: ReturnType<typeof sql.raw>) => sql`
  FROM category_closure cc
  JOIN item_categories ic ON ic.category_id = cc.descendant_id
  JOIN items i ON i.id = ic.item_id AND i.deleted_at IS NULL
  WHERE cc.ancestor_id = ${ancestor}`;

/**
 * Newest first: when it was published here, else when it was first posted
 * elsewhere (an imported draft's Instagram date, D-206), else when it was
 * added (as the scroll's sort).
 */
export const NEWEST_ITEM = sql.raw(
  'coalesce(i.posted_at, i.original_posted_at, i.created_at) DESC, i.id DESC',
);

/**
 * The tiles for a level of the tree: the top level (`parentId` null) or a
 * category's subcategories, in the tree's order. A category's cover is the
 * one the owner chose (category-cover.ts), whatever its item's status, while
 * that item is still filed here; else the cover of its newest item.
 */
export async function browseTiles(d1: D1Database, parentId: string | null): Promise<BrowseTile[]> {
  const db = drizzle(d1);
  const c = sql.raw('c.id');
  const rows = await db.all<{
    id: string;
    name: string;
    items: number;
    fixes: number;
    chosen: string | null;
    newest: string | null;
    children: number;
  }>(sql`
    SELECT c.id AS id, c.name AS name,
      (SELECT count(DISTINCT i.id) ${IN_SUBTREE(c)}) AS items,
      (SELECT count(DISTINCT i.id) ${IN_SUBTREE(c)}
         AND EXISTS (SELECT 1 FROM item_fix_marks f WHERE f.item_id = i.id)) AS fixes,
      (SELECT m.id FROM media m JOIN items i ON i.id = m.item_id
         WHERE m.id = c.cover_media_id AND m.deleted_at IS NULL AND i.deleted_at IS NULL
           AND i.id IN (SELECT ic.item_id FROM category_closure cc
             JOIN item_categories ic ON ic.category_id = cc.descendant_id
             WHERE cc.ancestor_id = c.id)) AS chosen,
      (SELECT m.id FROM media m WHERE m.is_cover = 1 AND m.deleted_at IS NULL AND m.item_id = (
         SELECT i.id ${IN_SUBTREE(c)}
           AND EXISTS (SELECT 1 FROM media m1 WHERE m1.item_id = i.id AND m1.is_cover = 1
                       AND m1.deleted_at IS NULL)
           ORDER BY ${NEWEST_ITEM} LIMIT 1)) AS newest,
      (SELECT count(*) FROM categories k WHERE k.parent_id = c.id) AS children
    FROM categories c
    WHERE c.parent_id IS ${parentId}
    ORDER BY c.position, c.name`);
  const thumbs = await smallestThumbs(
    d1,
    rows.map((r) => r.chosen ?? r.newest).filter((m): m is string => m !== null),
  );
  return rows.map((r) => {
    const cover = r.chosen ?? r.newest;
    return {
      id: r.id,
      name: r.name,
      items: r.items,
      needsFixing: r.fixes,
      thumbKey: cover ? (thumbs.get(cover) ?? null) : null,
      children: r.children,
    };
  });
}

/** The Uncategorized door: items (trash left out) in no category at all. */
export async function uncategorizedTile(d1: D1Database): Promise<BrowseTile> {
  const db = drizzle(d1);
  const none = sql.raw(`FROM items i WHERE i.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM item_categories ic WHERE ic.item_id = i.id)`);
  const row = await db.get<{ items: number; fixes: number; cover: string | null }>(sql`
    SELECT
      (SELECT count(*) ${none}) AS items,
      (SELECT count(*) ${none} AND EXISTS (SELECT 1 FROM item_fix_marks f WHERE f.item_id = i.id)) AS fixes,
      (SELECT m.id FROM media m WHERE m.is_cover = 1 AND m.deleted_at IS NULL AND m.item_id = (
         SELECT i.id ${none}
           AND EXISTS (SELECT 1 FROM media m1 WHERE m1.item_id = i.id AND m1.is_cover = 1
                       AND m1.deleted_at IS NULL)
           ORDER BY ${NEWEST_ITEM} LIMIT 1)) AS cover`);
  const cover = row?.cover ?? null;
  const thumbs = cover ? await smallestThumbs(d1, [cover]) : new Map<string, string>();
  return {
    id: null,
    name: 'Uncategorized',
    items: row?.items ?? 0,
    needsFixing: row?.fixes ?? 0,
    thumbKey: cover ? (thumbs.get(cover) ?? null) : null,
    children: 0,
  };
}

/** A category and its parents, top first (the breadcrumbs); null if there's no such category. */
export async function categoryTrail(
  d1: D1Database,
  categoryId: string,
): Promise<Array<{ id: string; name: string }> | null> {
  const rows = await drizzle(d1).all<{ id: string; name: string }>(sql`
    SELECT c.id AS id, c.name AS name
    FROM category_closure cc JOIN categories c ON c.id = cc.ancestor_id
    WHERE cc.descendant_id = ${categoryId}
    ORDER BY cc.depth DESC`);
  return rows.length > 0 ? rows : null;
}

export interface StatusCounts {
  all: number;
  draft: number;
  public: number;
  private: number;
  wishlist: number;
  needsFixing: number;
}

/**
 * How many items of each status a Browse page holds (trash left out), for its
 * status filter: a category with or without its subcategories, or the
 * uncategorized items.
 */
export async function browseStatusCounts(
  d1: D1Database,
  scope: { categoryId: string; direct: boolean } | 'uncategorized',
): Promise<StatusCounts> {
  const where =
    scope === 'uncategorized'
      ? sql`NOT EXISTS (SELECT 1 FROM item_categories ic WHERE ic.item_id = i.id)`
      : scope.direct
        ? sql`EXISTS (SELECT 1 FROM item_categories ic
            WHERE ic.item_id = i.id AND ic.category_id = ${scope.categoryId})`
        : sql`EXISTS (SELECT 1 FROM item_categories ic
            JOIN category_closure cc ON cc.descendant_id = ic.category_id
            WHERE ic.item_id = i.id AND cc.ancestor_id = ${scope.categoryId})`;
  const rows = await drizzle(d1).all<{ kind: string; status: string; n: number; fixes: number }>(
    sql`SELECT i.kind AS kind, i.status AS status, count(*) AS n,
          sum(EXISTS (SELECT 1 FROM item_fix_marks f WHERE f.item_id = i.id)) AS fixes
        FROM items i WHERE i.deleted_at IS NULL AND ${where}
        GROUP BY i.kind, i.status`,
  );
  const out: StatusCounts = {
    all: 0,
    draft: 0,
    public: 0,
    private: 0,
    wishlist: 0,
    needsFixing: 0,
  };
  for (const r of rows) {
    out.all += r.n;
    out.needsFixing += r.fixes ?? 0;
    if (r.kind === 'wishlist') out.wishlist += r.n;
    else if (r.status === 'draft' || r.status === 'public' || r.status === 'private') {
      out[r.status] += r.n;
    }
  }
  return out;
}

/** The smallest public size of each photo or video poster: a thumbnail. */
export async function smallestThumbs(
  d1: D1Database,
  mediaIds: readonly string[],
): Promise<Map<string, string>> {
  const db = drizzle(d1);
  const out = new Map<string, string>();
  const best = new Map<string, number>();
  for (const part of slices([...new Set(mediaIds)])) {
    const rows = await db
      .select({
        mediaId: mediaVariants.mediaId,
        key: mediaVariants.key,
        width: mediaVariants.width,
        height: mediaVariants.height,
      })
      .from(mediaVariants)
      .where(
        and(inArray(mediaVariants.mediaId, part), inArray(mediaVariants.role, ['image', 'poster'])),
      );
    for (const r of rows) {
      const edge = Math.max(r.width, r.height);
      if (edge < (best.get(r.mediaId) ?? Infinity)) {
        best.set(r.mediaId, edge);
        out.set(r.mediaId, r.key);
      }
    }
  }
  return out;
}

export interface CoverImage {
  alt: string;
  /** Every public size, smallest first (for `srcset`). */
  sizes: Array<{ key: string; width: number; height: number }>;
}

/** The cover photo (or video poster) of each item, in every public size: the scroll's big photos. */
export async function coverImages(
  d1: D1Database,
  itemIds: readonly string[],
): Promise<Map<string, CoverImage>> {
  const db = drizzle(d1);
  const out = new Map<string, CoverImage>();
  for (const part of slices(itemIds)) {
    const rows = await db
      .select({
        itemId: media.itemId,
        alt: media.altText,
        key: mediaVariants.key,
        width: mediaVariants.width,
        height: mediaVariants.height,
      })
      .from(media)
      .innerJoin(mediaVariants, eq(mediaVariants.mediaId, media.id))
      .where(
        and(
          inArray(media.itemId, part),
          eq(media.isCover, true),
          isNull(media.deletedAt),
          inArray(mediaVariants.role, ['image', 'poster']),
        ),
      );
    for (const r of rows) {
      const img = out.get(r.itemId) ?? { alt: r.alt, sizes: [] };
      img.sizes.push({ key: r.key, width: r.width, height: r.height });
      out.set(r.itemId, img);
    }
  }
  for (const img of out.values()) img.sizes.sort((a, b) => a.width - b.width);
  return out;
}

/** Each listed item's category names, A–Z (the scroll's cards). */
export async function categoryNamesForItems(
  d1: D1Database,
  itemIds: readonly string[],
): Promise<Map<string, string[]>> {
  const db = drizzle(d1);
  const out = new Map<string, string[]>();
  for (const part of slices(itemIds)) {
    const rows = await db.all<{ itemId: string; name: string }>(sql`
      SELECT ic.item_id AS itemId, c.name AS name
      FROM item_categories ic JOIN categories c ON c.id = ic.category_id
      WHERE ic.item_id IN (${sql.join(
        part.map((id) => sql`${id}`),
        sql`, `,
      )})`);
    for (const r of rows) out.set(r.itemId, [...(out.get(r.itemId) ?? []), r.name]);
  }
  for (const names of out.values()) names.sort((a, b) => a.localeCompare(b));
  return out;
}

// ------------------------------------------------------------------ the way back

/** Admin pages an item's editor may link back to. */
const RETURN_PAGES: ReadonlyArray<{ path: string; under: boolean; label: string }> = [
  { path: '/browse', under: true, label: 'Back to browse' },
  { path: '/review/scroll', under: false, label: 'Back to the review scroll' },
  { path: '/review', under: false, label: 'Back to the review queue' },
  { path: '/queue', under: false, label: 'Back to the posting queue' },
  { path: '/items', under: false, label: 'Back to the item list' },
];
const BASE = 'https://admin.invalid';
const SAFE_HASH = /^#[A-Za-z0-9_-]{1,80}$/;

/**
 * The editor's "Back to …" link, from the `back` value in its address.
 *
 * Only a path on this admin site, on one of the pages that send people to
 * the editor (Browse, the review scroll and queue, the item list), is accepted, so a
 * crafted link can't send the owner to another site or anywhere unexpected.
 * Anything else: null (no link is shown).
 */
export function safeReturnPath(
  raw: string | null | undefined,
): { href: string; label: string } | null {
  if (!raw || raw.length > 1000) return null;
  // Only a plain path: no other site ("//host", "https:"), no backslashes,
  // no control characters (which URL parsing would silently drop).
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;
  const page = RETURN_PAGES.find((p) =>
    p.under
      ? url.pathname === p.path || url.pathname.startsWith(`${p.path}/`)
      : url.pathname === p.path,
  );
  if (!page) return null;
  const hash = SAFE_HASH.test(url.hash) ? url.hash : '';
  return { href: `${url.pathname}${url.search}${hash}`, label: page.label };
}

/** The editor's way back when its address names none (or a refused one). */
export const DEFAULT_RETURN = '/items';

/**
 * Where the editor goes after Publish, Make private or Back to draft
 * (Train 12): the page the owner came from (safeReturnPath, else the item
 * list), with `changed=<item>` so that page confirms what happened
 * (changedNote). The query is rebuilt with URLSearchParams, so the result
 * holds no `{id}`-style placeholder the editor's script would fill in.
 */
export function returnAfterChange(back: string | null | undefined, itemId: string): string {
  const url = new URL(safeReturnPath(back)?.href ?? DEFAULT_RETURN, BASE);
  url.searchParams.set('changed', itemId);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The confirmation a list shows after the editor changed an item's status. */
export interface ChangedNote {
  title: string;
  status: 'draft' | 'public' | 'private';
  /** The public page, for a public item only. */
  url: string | null;
  /** A draft waiting in the posting queue: its place, from 1 (D-222). */
  queuePlace: number | null;
}

/**
 * The confirmation for `?changed=<id>` on a page the editor returns to: the
 * item's status as it is now (so a stale or hand-made address can't claim
 * something that isn't true). Null for anything that isn't an item's ID, an
 * unknown item, the trash or the wishlist.
 */
export async function changedNote(
  d1: D1Database,
  raw: string | null | undefined,
  publicOrigin: string,
): Promise<ChangedNote | null> {
  if (!raw || !ULID_PATTERN.test(raw)) return null;
  let item;
  try {
    item = await getItem(d1, raw);
  } catch (err) {
    if (err instanceof DomainError) return null;
    throw err;
  }
  if (item.deletedAt !== null || item.kind !== 'owned') return null;
  return {
    title: item.title,
    status: item.status,
    url:
      item.status === 'public'
        ? new URL(`/item/${encodeURIComponent(item.slug)}`, publicOrigin).href
        : null,
    queuePlace: item.status === 'draft' ? ((await queuePlace(d1, raw))?.place ?? null) : null,
  };
}
