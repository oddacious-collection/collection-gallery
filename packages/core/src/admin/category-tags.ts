/**
 * Suggested tags per category (D-91). A category lists tags that suit its
 * items; every item in it, or in one of its subcategories, shows them as
 * one-click buttons in the editor. Nothing is ever applied on its own.
 *
 * Suggestions are stored by name, like hashtag rules (D-62): a suggestion
 * needs no tag until it is first used on an item. Saving one that matches an
 * existing tag stores that tag's spelling; a tag in the trash is refused
 * (restore it first), and hidden while it's there. Tag renames and combines
 * update suggestions; deleting a tag for good removes them (tags.ts).
 *
 * Admin-only data: no public code reads this table.
 */
import { asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { categories, categoryTagSuggestions, tags } from '../db/schema.ts';
import { slugify } from '../slug.ts';
import { sortTagNames } from '../tag-order.ts';
import { audit, run, slices } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { TagName } from './validation.ts';

export const MAX_SUGGESTED_TAGS = 50;

/** A category's own suggestions, A–Z (D-92). */
export async function categoryTagNames(d1: D1Database, categoryId: string): Promise<string[]> {
  const rows = await drizzle(d1)
    .select({ name: categoryTagSuggestions.tagName })
    .from(categoryTagSuggestions)
    .where(eq(categoryTagSuggestions.categoryId, categoryId))
    .orderBy(asc(categoryTagSuggestions.position));
  return sortTagNames(rows.map((r) => r.name));
}

/** Replace a category's suggestions with `names` (kept A–Z, D-92). */
export async function setCategoryTagNames(
  d1: D1Database,
  categoryId: string,
  names: string[],
  actor: string,
  now: Date = new Date(),
): Promise<string[]> {
  const parsed = z.array(TagName).max(MAX_SUGGESTED_TAGS).parse(names);
  const db = drizzle(d1);
  const [cat] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.id, categoryId))
    .limit(1);
  if (!cat) throw new DomainError('not_found');

  // One per tag address, first spelling wins; an existing tag's own spelling.
  const bySlug = new Map<string, string>();
  for (const n of parsed) {
    const s = slugify(n, '');
    if (!bySlug.has(s)) bySlug.set(s, n);
  }
  for (const part of slices([...bySlug.keys()])) {
    const found = await db.select().from(tags).where(inArray(tags.slug, part));
    for (const t of found) {
      if (t.deletedAt !== null) {
        throw new DomainError('conflict', { reasons: ['tag_in_trash'], tag: t.name });
      }
      bySlug.set(t.slug, t.name);
    }
  }
  const list = sortTagNames([...bySlug.values()]);
  await run(db, [
    db.delete(categoryTagSuggestions).where(eq(categoryTagSuggestions.categoryId, categoryId)),
    ...list.map((tagName, position) =>
      db.insert(categoryTagSuggestions).values({ categoryId, tagName, position }),
    ),
    audit(db, 'category', actor, 'category.tags', categoryId, { tags: list }, now.toISOString()),
  ]);
  return list;
}

/**
 * The suggestions for an item: from each of its categories and their
 * parents, each tag once, A–Z (D-92); tags in the trash left out.
 */
export async function suggestedTagsForItem(d1: D1Database, itemId: string): Promise<string[]> {
  const db = drizzle(d1);
  const [rows, trashed] = await Promise.all([
    db.all<{ name: string }>(sql`
      SELECT s.tag_name AS name
      FROM item_categories ic
      JOIN category_closure cc ON cc.descendant_id = ic.category_id
      JOIN category_tag_suggestions s ON s.category_id = cc.ancestor_id
      WHERE ic.item_id = ${itemId}
      ORDER BY cc.depth DESC, s.position`),
    db.select({ slug: tags.slug }).from(tags).where(isNotNull(tags.deletedAt)),
  ]);
  const hidden = new Set(trashed.map((t) => t.slug));
  const out = new Map<string, string>();
  for (const r of rows) {
    const s = slugify(r.name, '');
    if (s && !hidden.has(s) && !out.has(s)) out.set(s, r.name);
  }
  return sortTagNames([...out.values()]);
}

/** For the category page: what its parent categories already suggest, top first. */
export async function inheritedTagNames(
  d1: D1Database,
  categoryId: string,
): Promise<Array<{ category: string; tags: string[] }>> {
  const rows = await drizzle(d1).all<{ id: string; category: string; name: string }>(sql`
    SELECT c.id AS id, c.name AS category, s.tag_name AS name
    FROM category_closure cc
    JOIN categories c ON c.id = cc.ancestor_id
    JOIN category_tag_suggestions s ON s.category_id = cc.ancestor_id
    WHERE cc.descendant_id = ${categoryId} AND cc.depth > 0
    ORDER BY cc.depth DESC, s.position`);
  const out = new Map<string, { category: string; tags: string[] }>();
  for (const r of rows) {
    const group = out.get(r.id) ?? { category: r.category, tags: [] };
    group.tags.push(r.name);
    out.set(r.id, group);
  }
  return [...out.values()].map((g) => ({ ...g, tags: sortTagNames(g.tags) }));
}

/**
 * Every category's suggestions with its parents', A–Z (D-92), tags in the
 * trash left out: for pages where categories are ticked before saving (the review queue).
 */
export async function categoryTagSuggestionMap(d1: D1Database): Promise<Record<string, string[]>> {
  const db = drizzle(d1);
  const [rows, trashed] = await Promise.all([
    db.all<{ cat: string; name: string }>(sql`
      SELECT cc.descendant_id AS cat, s.tag_name AS name
      FROM category_closure cc
      JOIN category_tag_suggestions s ON s.category_id = cc.ancestor_id
      ORDER BY cc.descendant_id, cc.depth DESC, s.position`),
    db.select({ slug: tags.slug }).from(tags).where(isNotNull(tags.deletedAt)),
  ]);
  const hidden = new Set(trashed.map((t) => t.slug));
  const out: Record<string, string[]> = {};
  for (const r of rows) {
    if (hidden.has(slugify(r.name, ''))) continue;
    const list = (out[r.cat] ??= []);
    if (!list.includes(r.name)) list.push(r.name);
  }
  for (const k of Object.keys(out)) out[k] = sortTagNames(out[k] ?? []);
  return out;
}
