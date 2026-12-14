/**
 * "More like this" (discovery step 1, docs/plans/discovery.md): other public
 * items that share a tag or a category tree with a public item, best match
 * first. Worked out on each request from the items' own labels; nothing is
 * stored and nothing about the visitor is used.
 *
 * Score, per candidate (owner, 2026-12-06: rare labels say more than common
 * ones):
 * - each shared tag: 3 × rarity; trashed tags count for nothing;
 * - each shared category (both items filed directly in it): 2 × rarity;
 * - the best shared ancestor in the category tree (`category_closure`),
 *   counted once: 1 × rarity. A category both items are filed in directly
 *   already scored as a shared category, so it isn't an ancestor too.
 *
 * rarity = ln(N / n), clamped to 1–3, where N is the number of public items
 * and n the number of public items carrying that label (for an ancestor: in
 * it or below it). So a label on more than about a third of the public items
 * counts at its plain value, and one on 1 in 20 or fewer counts triple.
 * The floor "a tag counts only if 2+ public items carry it" holds by
 * construction: a shared tag is on this item and on the candidate, both
 * public.
 *
 * Ties are shuffled with a seed made from the item's slug and the date (UTC),
 * so the row varies from day to day and stays the same within a day (and
 * across the 60 s edge cache). An item with no match gets no row: nothing
 * unrelated is ever shown just to fill it.
 *
 * INV-1: the item itself, its labels, every count and every candidate pass
 * `publiclyVisible`. A hidden item (draft, private, wishlist, trashed) is
 * never a candidate and never counted, so it can't appear in or reorder the
 * row (tested in public-similar.test.ts and by the leak suite's sentinels).
 * Every label that can link two items is already shown on both public
 * items' pages, so the row reveals nothing a visitor couldn't see. Internal
 * IDs stay on the server: callers get cards (slugs, titles, public photos).
 *
 * Cost: one query (about the public items' rows plus their few label rows),
 * then the card loader for the cards shown.
 */
import { sql } from 'drizzle-orm';
import { publicCardsFor, type PublicCard } from './catalog.ts';
import { publiclyVisible } from './items.ts';
import { shuffleOrder } from './shuffle.ts';
import { drizzleRead, type PublicReadDb } from './read-session.ts';

/** Cards in the row under an item. */
export const SIMILAR_ROW = 6;
/** Cards on the full list, `/item/{slug}/similar`. */
export const SIMILAR_MAX = 48;

const TAG_SCORE = 3;
const CATEGORY_SCORE = 2;
const ANCESTOR_SCORE = 1;
const RARITY_MIN = 1;
const RARITY_MAX = 3;

/** How much a label on `carrying` of `total` public items says: ln(N/n), clamped to 1–3. */
export function rarity(total: number, carrying: number): number {
  if (!(total > 0) || !(carrying > 0)) return RARITY_MIN;
  return Math.min(RARITY_MAX, Math.max(RARITY_MIN, Math.log(total / carrying)));
}

/**
 * One public item that shares something with the current one, and which of
 * the current item's labels it carries. The current item is a row too (it
 * carries all of them), so the rows count how many public items carry each.
 */
export interface SimilarRow {
  id: string;
  slug: string;
  /** The current item's live tags this item carries. */
  tags: string[];
  /** The current item's categories this item is filed in directly. */
  cats: string[];
  /** Categories in the current item's tree (its categories and their ancestors) this item is in or below. */
  tree: string[];
}

/** Scores every other row against the current item (pure; see the module comment). */
export function scoreSimilar(
  slug: string,
  rows: readonly SimilarRow[],
  total: number,
): Array<{ id: string; slug: string; score: number }> {
  if (!rows.some((r) => r.slug === slug)) return [];
  const carrying = new Map<string, number>();
  const bump = (key: string) => carrying.set(key, (carrying.get(key) ?? 0) + 1);
  for (const r of rows) {
    for (const t of new Set(r.tags)) bump(`t:${t}`);
    for (const c of new Set(r.cats)) bump(`c:${c}`);
    for (const a of new Set(r.tree)) bump(`a:${a}`);
  }
  const weight = (key: string) => rarity(total, carrying.get(key) ?? 1);
  const out: Array<{ id: string; slug: string; score: number }> = [];
  for (const r of rows) {
    if (r.slug === slug) continue;
    let score = 0;
    for (const t of new Set(r.tags)) score += TAG_SCORE * weight(`t:${t}`);
    for (const c of new Set(r.cats)) score += CATEGORY_SCORE * weight(`c:${c}`);
    let ancestor = 0;
    for (const a of new Set(r.tree)) {
      if (r.cats.includes(a)) continue; // already a shared category
      ancestor = Math.max(ancestor, ANCESTOR_SCORE * weight(`a:${a}`));
    }
    score += ancestor;
    // Rounded so equal label sets tie exactly, whatever the order of the sums.
    if (score > 0) out.push({ id: r.id, slug: r.slug, score: Math.round(score * 1e6) / 1e6 });
  }
  return out;
}

/** Best first; ties in the day's shuffle for this item (stable within a UTC day). */
export function orderSimilar<T extends { slug: string; score: number }>(
  slug: string,
  scored: readonly T[],
  now: Date,
): T[] {
  const day = now.toISOString().slice(0, 10);
  const rank = new Map(
    shuffleOrder(
      scored.map((s) => s.slug),
      `similar:${slug}:${day}`,
    ).map((s, i) => [s, i]),
  );
  return [...scored].sort(
    (a, b) => b.score - a.score || (rank.get(a.slug) ?? 0) - (rank.get(b.slug) ?? 0),
  );
}

/**
 * The full ranking for a public item, IDs included: server-side only (the
 * page gets cards from `similarItems`). Empty for an unknown or hidden slug.
 */
export async function similarRanking(
  d1: PublicReadDb,
  slug: string,
  now: Date = new Date(),
): Promise<Array<{ id: string; slug: string; score: number }>> {
  const db = drizzleRead(d1);
  const raw = await db.all<{
    id: string;
    slug: string;
    total: number;
    tags: string;
    cats: string;
    tree: string;
  }>(sql`
    WITH me AS (SELECT items.id AS id FROM items WHERE items.slug = ${slug} AND ${publiclyVisible}),
    my_tags AS (
      SELECT it.tag_id AS id FROM item_tags it JOIN tags t ON t.id = it.tag_id
      WHERE it.item_id IN (SELECT id FROM me) AND t.deleted_at IS NULL),
    my_cats AS (SELECT ic.category_id AS id FROM item_categories ic WHERE ic.item_id IN (SELECT id FROM me)),
    my_tree AS (
      SELECT DISTINCT cc.ancestor_id AS id FROM category_closure cc
      WHERE cc.descendant_id IN (SELECT id FROM my_cats))
    SELECT items.id AS id, items.slug AS slug,
      (SELECT count(*) FROM items WHERE ${publiclyVisible}) AS total,
      (SELECT json_group_array(it.tag_id) FROM item_tags it
        WHERE it.item_id = items.id AND it.tag_id IN (SELECT id FROM my_tags)) AS tags,
      (SELECT json_group_array(ic.category_id) FROM item_categories ic
        WHERE ic.item_id = items.id AND ic.category_id IN (SELECT id FROM my_cats)) AS cats,
      (SELECT json_group_array(DISTINCT cc.ancestor_id) FROM item_categories ic
        JOIN category_closure cc ON cc.descendant_id = ic.category_id
        WHERE ic.item_id = items.id AND cc.ancestor_id IN (SELECT id FROM my_tree)) AS tree
    FROM items
    WHERE ${publiclyVisible}
      AND (items.id IN (SELECT it.item_id FROM item_tags it WHERE it.tag_id IN (SELECT id FROM my_tags))
        OR items.id IN (SELECT ic.item_id FROM item_categories ic
          JOIN category_closure cc ON cc.descendant_id = ic.category_id
          WHERE cc.ancestor_id IN (SELECT id FROM my_tree)))`);
  const list = (json: string): string[] => {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  };
  const rows: SimilarRow[] = raw.map((r) => ({
    id: r.id,
    slug: r.slug,
    tags: list(r.tags),
    cats: list(r.cats),
    tree: list(r.tree),
  }));
  return orderSimilar(slug, scoreSimilar(slug, rows, raw[0]?.total ?? 0), now);
}

/**
 * "More like this" for a public item: up to `limit` cards, best first, and
 * how many there are in all (at most SIMILAR_MAX), so the page knows whether
 * a "See more like this" link leads anywhere new. No cards for an unknown or
 * hidden slug, or an item that shares nothing.
 */
export async function similarItems(
  d1: PublicReadDb,
  slug: string,
  opts: { limit?: number; withCategories?: boolean; now?: Date } = {},
): Promise<{ cards: PublicCard[]; total: number }> {
  const ranked = (await similarRanking(d1, slug, opts.now)).slice(0, SIMILAR_MAX);
  if (ranked.length === 0) return { cards: [], total: 0 };
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? SIMILAR_ROW), 0), SIMILAR_MAX);
  const cards = await publicCardsFor(
    d1,
    ranked.slice(0, limit).map((r) => r.id),
    opts.withCategories ?? false,
  );
  return { cards, total: ranked.length };
}
