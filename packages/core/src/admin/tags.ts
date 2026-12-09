/**
 * The tag manager (ADM-07, D-84): rename, merge, delete to the trash.
 *
 * - Rename: the tag keeps its id, so items are unchanged; its old address
 *   redirects to the new one (`tag_redirects`), and hashtag rules naming it
 *   follow (D-62), so applying a rule never brings the old name back.
 * - Merge A into B: every item tagged A gets B instead, recorded in each
 *   item's history; A's addresses redirect to B; rules naming A name B. A is
 *   then deleted. Done in chunks of 50 items; running it again finishes an
 *   interrupted merge.
 * - Delete: the tag goes to the trash for 30 days (then the daily job purges
 *   it). Its links to items are kept, so a restore puts it back everywhere;
 *   while in the trash it is shown nowhere and not searchable.
 *
 * The tag guide (tag-guide.ts) follows renames and combines like the
 * hashtag rules; deleting a tag for good removes its entry.
 *
 * Only the admin Worker may import this module.
 */
import { and, asc, eq, isNotNull, lt, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  categoryTagSuggestions,
  hashtagRules,
  itemTags,
  tagRedirects,
  tags,
} from '../db/schema.ts';
import { nameCase } from '../name-case.ts';
import { slugify } from '../slug.ts';
import { compareTagNames } from '../tag-order.ts';
import { audit, run, type Db, type Op } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { itemsTagChange } from './items.ts';
import { reindexItemsByTagOps } from './search-index.ts';
import { guideDropOps, guideRenameOps } from './tag-guide.ts';
import { TagName } from './validation.ts';

export const TAG_TRASH_RETENTION_DAYS = 30;
export const TAG_PURGE_ACTOR = 'system:tag-purge';
const MERGE_CHUNK = 50;

export type TagRow = typeof tags.$inferSelect;

export interface TagSummary extends TagRow {
  /** Items (not in the trash) carrying the tag. */
  itemCount: number;
  /** No item at all has it, not even one in the trash: Delete removes it outright. */
  unused: boolean;
}

/** Every tag, live ones A–Z (D-92), then the trash (newest first). */
export async function listTags(d1: D1Database): Promise<TagSummary[]> {
  const db = drizzle(d1);
  const rows = await db.all<TagSummary>(sql`
    SELECT t.id AS id, t.name AS name, t.slug AS slug, t.created_at AS createdAt,
           t.deleted_at AS deletedAt,
           (SELECT count(*) FROM item_tags it JOIN items i ON i.id = it.item_id
             WHERE it.tag_id = t.id AND i.deleted_at IS NULL) AS itemCount,
           NOT EXISTS (SELECT 1 FROM item_tags it WHERE it.tag_id = t.id) AS unused
    FROM tags t`);
  return rows
    .map((r) => ({ ...r, unused: Boolean(r.unused) }))
    .sort((a, b) => {
      if ((a.deletedAt === null) !== (b.deletedAt === null)) return a.deletedAt === null ? -1 : 1;
      if (a.deletedAt !== b.deletedAt) return (b.deletedAt ?? '') < (a.deletedAt ?? '') ? -1 : 1;
      return compareTagNames(a.name, b.name);
    });
}

async function getRow(db: Db, tagId: string): Promise<TagRow> {
  const [row] = await db.select().from(tags).where(eq(tags.id, tagId)).limit(1);
  if (!row) throw new DomainError('not_found');
  return row;
}

async function liveRow(db: Db, tagId: string): Promise<TagRow> {
  const row = await getRow(db, tagId);
  if (row.deletedAt !== null) throw new DomainError('conflict', { reasons: ['tag_in_trash'] });
  return row;
}

/** Hashtag rules naming `from` (any case) name `to` instead. */
function ruleOps(db: Db, from: string, to: string, at: string): Op[] {
  return [
    db
      .update(hashtagRules)
      .set({ tagName: to, updatedAt: at })
      .where(sql`lower(${hashtagRules.tagName}) = lower(${from})`),
  ];
}

/**
 * Category tag suggestions (D-91) naming `from` (any case) name `to`
 * instead; a category that suggests both keeps one.
 */
function suggestionOps(db: Db, from: string, to: string): Op[] {
  const s = categoryTagSuggestions;
  const ops: Op[] = [];
  if (from.toLowerCase() !== to.toLowerCase()) {
    ops.push(
      db
        .delete(s)
        .where(
          sql`lower(${s.tagName}) = lower(${from}) AND ${s.categoryId} IN (SELECT category_id FROM category_tag_suggestions WHERE lower(tag_name) = lower(${to}))`,
        ),
    );
  }
  ops.push(
    db
      .update(s)
      .set({ tagName: to })
      .where(sql`lower(${s.tagName}) = lower(${from})`),
  );
  return ops;
}

/** Deleting a tag for good also takes it off category suggestions (D-91). */
function dropSuggestionOps(db: Db, name: string): Op[] {
  const s = categoryTagSuggestions;
  return [db.delete(s).where(sql`lower(${s.tagName}) = lower(${name})`)];
}

/** Old addresses of `fromId` (and `oldSlug` itself) point at `toId`. */
function redirectOps(db: Db, oldSlug: string, fromId: string, toId: string, at: string): Op[] {
  return [
    db.update(tagRedirects).set({ tagId: toId }).where(eq(tagRedirects.tagId, fromId)),
    db
      .insert(tagRedirects)
      .values({ oldSlug, tagId: toId, createdAt: at })
      .onConflictDoUpdate({ target: tagRedirects.oldSlug, set: { tagId: toId } }),
  ];
}

export async function renameTag(
  d1: D1Database,
  tagId: string,
  newName: string,
  actor: string,
  now: Date = new Date(),
): Promise<TagRow> {
  // The capitals rule (owner, 2026-12-06): capitals only added; the slug never changes.
  const name = nameCase(TagName.parse(newName));
  const db = drizzle(d1);
  const at = now.toISOString();
  const current = await liveRow(db, tagId);
  const slug = slugify(name, '');
  if (!slug) throw new DomainError('invalid', { reason: 'tag_name' });
  const ops: Op[] = [];
  if (slug !== current.slug) {
    const [clash] = await db.select().from(tags).where(eq(tags.slug, slug)).limit(1);
    if (clash) {
      // A tag with no items (live or in the trash) is just in the way: the
      // rename takes its name over (owner's exit test, 2026-12-01).
      const [used] = await db
        .select({ n: sql<number>`count(*)` })
        .from(itemTags)
        .where(eq(itemTags.tagId, clash.id));
      if ((used?.n ?? 0) > 0) {
        throw new DomainError('conflict', {
          reasons: [clash.deletedAt === null ? 'tag_exists' : 'tag_in_trash'],
          tag: clash.name,
        });
      }
      ops.push(
        db.delete(tags).where(eq(tags.id, clash.id)),
        audit(
          db,
          'tag',
          actor,
          'tag.purge',
          clash.id,
          { name: clash.name, reason: 'empty, renamed over' },
          at,
        ),
      );
    }
    ops.push(
      // Taking back one of its own old addresses removes that redirect.
      db.delete(tagRedirects).where(eq(tagRedirects.oldSlug, slug)),
      db
        .insert(tagRedirects)
        .values({ oldSlug: current.slug, tagId, createdAt: at })
        .onConflictDoUpdate({ target: tagRedirects.oldSlug, set: { tagId } }),
    );
  }
  ops.push(
    db.update(tags).set({ name, slug }).where(eq(tags.id, tagId)),
    ...ruleOps(db, current.name, name, at),
    ...suggestionOps(db, current.name, name),
    ...guideRenameOps(db, current.name, name, at),
    audit(db, 'tag', actor, 'tag.rename', tagId, { from: current.name, to: name }, at),
    ...reindexItemsByTagOps(db, tagId),
  );
  await run(db, ops);
  return { ...current, name, slug };
}

export interface TagChangeResult {
  kind: 'renamed' | 'combined';
  /** The tag's name now (the name that was typed, with the capitals rule). */
  name: string;
  /** Items carrying it now. */
  items: number;
}

async function itemCount(db: Db, tagId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(itemTags)
    .where(eq(itemTags.tagId, tagId));
  return row?.n ?? 0;
}

/**
 * The Tags page's one box (D-84, owner feedback 2026-12-01): "Rename to…".
 * A free name (or one held only by a tag with no items) renames. A name
 * another tag already uses is refused with that tag's item count, unless
 * `combine` is set: then every item moves to that tag and this one goes
 * (a merge). Either way the name that was typed is the one that survives,
 * as typed apart from the capitals rule (`nameCase`: capitals only added).
 */
export async function renameOrCombineTag(
  d1: D1Database,
  tagId: string,
  newName: string,
  actor: string,
  opts: { combine?: boolean } = {},
  now: Date = new Date(),
): Promise<TagChangeResult> {
  const name = nameCase(TagName.parse(newName));
  const slug = slugify(name, '');
  if (!slug) throw new DomainError('invalid', { reason: 'tag_name' });
  const db = drizzle(d1);
  const current = await liveRow(db, tagId);
  const [clash] =
    slug === current.slug ? [] : await db.select().from(tags).where(eq(tags.slug, slug)).limit(1);
  const clashItems = clash ? await itemCount(db, clash.id) : 0;
  if (!clash || clashItems === 0) {
    const row = await renameTag(d1, tagId, name, actor, now);
    return { kind: 'renamed', name: row.name, items: await itemCount(db, tagId) };
  }
  if (clash.deletedAt !== null) {
    throw new DomainError('conflict', { reasons: ['tag_in_trash'], tag: clash.name });
  }
  if (!opts.combine) {
    throw new DomainError('conflict', {
      reasons: ['tag_exists'],
      tag: clash.name,
      items: clashItems,
      mine: await itemCount(db, tagId),
    });
  }
  await mergeTags(d1, tagId, clash.id, actor, now);
  // The typed spelling wins ("Meteorite" over "meteorite"): same address.
  if (clash.name !== name) await renameTag(d1, clash.id, name, actor, now);
  return { kind: 'combined', name, items: await itemCount(db, clash.id) };
}

/**
 * Merge `fromId` into `intoId` (D-84). Returns how many items changed.
 */
export async function mergeTags(
  d1: D1Database,
  fromId: string,
  intoId: string,
  actor: string,
  now: Date = new Date(),
): Promise<number> {
  if (fromId === intoId) throw new DomainError('invalid', { reason: 'same_tag' });
  const db = drizzle(d1);
  const at = now.toISOString();
  const from = await liveRow(db, fromId);
  const into = await liveRow(db, intoId);
  let changed = 0;
  for (;;) {
    const batch = (
      await db
        .select({ itemId: itemTags.itemId })
        .from(itemTags)
        .where(eq(itemTags.tagId, fromId))
        .orderBy(asc(itemTags.itemId))
        .limit(MERGE_CHUNK)
    ).map((r) => r.itemId);
    if (batch.length === 0) break;
    const retag = (ids: string[]) => [...new Set(ids.map((t) => (t === fromId ? intoId : t)))];
    await run(db, [
      ...batch.flatMap((itemId) => [
        db.insert(itemTags).values({ itemId, tagId: intoId }).onConflictDoNothing(),
        db.delete(itemTags).where(and(eq(itemTags.itemId, itemId), eq(itemTags.tagId, fromId))),
      ]),
      ...(await itemsTagChange(db, batch, at, retag)),
      ...batch.map((itemId) =>
        audit(
          db,
          'item',
          actor,
          'item.tags_merge',
          itemId,
          { from: from.name, into: into.name },
          at,
        ),
      ),
      ...reindexItemsByTagOps(db, intoId),
    ]);
    changed += batch.length;
  }
  await run(db, [
    ...redirectOps(db, from.slug, fromId, intoId, at),
    ...ruleOps(db, from.name, into.name, at),
    ...suggestionOps(db, from.name, into.name),
    ...guideRenameOps(db, from.name, into.name, at),
    db.delete(tags).where(eq(tags.id, fromId)),
    audit(db, 'tag', actor, 'tag.merge', fromId, { from: from.name, into: into.name, changed }, at),
  ]);
  return changed;
}

/**
 * Move a tag to the trash (D-84); a tag no item uses is removed outright.
 * Returns how many items carry it.
 */
export async function trashTag(
  d1: D1Database,
  tagId: string,
  actor: string,
  now: Date = new Date(),
): Promise<number> {
  const db = drizzle(d1);
  const at = now.toISOString();
  const row = await liveRow(db, tagId);
  const [n] = await db
    .select({ n: sql<number>`count(*)` })
    .from(itemTags)
    .where(eq(itemTags.tagId, tagId));
  if ((n?.n ?? 0) === 0) {
    // Unused: nothing to keep, so no trash (and its name is free at once).
    await run(db, [
      db.delete(tags).where(eq(tags.id, tagId)),
      ...dropSuggestionOps(db, row.name),
      ...guideDropOps(db, row.name),
      audit(db, 'tag', actor, 'tag.purge', tagId, { name: row.name, reason: 'unused' }, at),
    ]);
    return 0;
  }
  await run(db, [
    db.update(tags).set({ deletedAt: at }).where(eq(tags.id, tagId)),
    audit(db, 'tag', actor, 'tag.trash', tagId, { name: row.name, items: n?.n ?? 0 }, at),
    ...reindexItemsByTagOps(db, tagId),
  ]);
  return n?.n ?? 0;
}

export async function restoreTag(
  d1: D1Database,
  tagId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const at = now.toISOString();
  const row = await getRow(db, tagId);
  if (row.deletedAt === null) return;
  await run(db, [
    db.update(tags).set({ deletedAt: null }).where(eq(tags.id, tagId)),
    audit(db, 'tag', actor, 'tag.restore', tagId, { name: row.name }, at),
    ...reindexItemsByTagOps(db, tagId),
  ]);
}

/** "Delete permanently" from the trash: the tag and its links go for good. */
export async function purgeTagNow(
  d1: D1Database,
  tagId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const row = await getRow(db, tagId);
  if (row.deletedAt === null) throw new DomainError('conflict', { reasons: ['not_in_trash'] });
  await run(db, [
    db.delete(tags).where(eq(tags.id, tagId)),
    ...dropSuggestionOps(db, row.name),
    ...guideDropOps(db, row.name),
    audit(db, 'tag', actor, 'tag.purge', tagId, { name: row.name }, now.toISOString()),
  ]);
}

/** Daily job: purge tags that have been in the trash longer than 30 days. */
export async function purgeExpiredTagTrash(
  d1: D1Database,
  now: Date = new Date(),
): Promise<number> {
  const db = drizzle(d1);
  const at = now.toISOString();
  const cutoff = new Date(
    now.getTime() - TAG_TRASH_RETENTION_DAYS * 24 * 3600 * 1000,
  ).toISOString();
  const old = await db
    .select()
    .from(tags)
    .where(and(isNotNull(tags.deletedAt), lt(tags.deletedAt, cutoff)))
    .limit(100);
  if (old.length === 0) return 0;
  await run(db, [
    ...old.map((t) => db.delete(tags).where(eq(tags.id, t.id))),
    ...old.flatMap((t) => dropSuggestionOps(db, t.name)),
    ...old.flatMap((t) => guideDropOps(db, t.name)),
    ...old.map((t) => audit(db, 'tag', TAG_PURGE_ACTOR, 'tag.purge', t.id, { name: t.name }, at)),
  ]);
  return old.length;
}
