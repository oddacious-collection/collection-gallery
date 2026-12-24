/**
 * Reviewing imported drafts (IMP-04; D-62 (3) and (7); M2 step 5):
 *
 * - the **queue**: imported drafts not reviewed yet, newest first, with
 *   "needs a look" (flagged by the plan or the importer) and "repeats" views;
 * - **save and next**: title, description, categories and tags in one go,
 *   then save, publish or trash; a reviewed draft leaves the queue;
 * - **hashtag rules**: the owner maps a hashtag once to a category and/or a
 *   tag, and applying the rules adds them to every imported draft with that
 *   hashtag (an explicit owner choice, so D-42's "no automatic tags" stands);
 * - **bulk actions** on any items: publish, add to the posting queue, trash,
 *   add a category.
 *
 * Everything goes through the normal item functions, so revisions, the audit
 * log, the search index and the publish rules all apply as usual.
 */
import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { LICENSES, WATERMARK_OVERRIDES, categories, hashtagRules, items } from '../db/schema.ts';
import { ULID_PATTERN } from '../ids.ts';
import { slugify } from '../slug.ts';
import { importReviewOf, type ImportReview } from './import.ts';
import { audit, run } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import {
  getItem,
  restoredNote,
  setItemCategories,
  setItemStatus,
  setItemTags,
  trashItem,
  updateItem,
} from './items.ts';
import { approveForQueue, approveOne } from './post-queue.ts';
import {
  DESCRIPTION_MAX,
  MAX_CATEGORIES_PER_ITEM,
  TAG_NAME_MAX,
  TITLE_MAX,
  TagName,
  TagNames,
} from './validation.ts';

// ------------------------------------------------------------------ the queue

export const QUEUE_FILTERS = ['all', 'flagged', 'repeats'] as const;
export type QueueFilter = (typeof QUEUE_FILTERS)[number];

const UNREVIEWED = sql`items.import_key IS NOT NULL AND items.deleted_at IS NULL
  AND items.status = 'draft'
  AND coalesce(json_extract(items.import_review, '$.reviewed'), 0) = 0`;
const FLAGGED = sql`(json_extract(items.import_review, '$.action') = 'maybe-skip'
  OR json_extract(items.import_review, '$.titleConfidence') IN ('low', 'medium')
  OR json_extract(items.import_review, '$.duplicateGroup') IS NOT NULL
  OR json_extract(items.import_review, '$.mentionsRemoved') > 0
  OR json_extract(items.import_review, '$.captionEditsUnmatched') > 0
  OR json_extract(items.import_review, '$.notInPlan') = 1)`;
const REPEATS = sql`json_extract(items.import_review, '$.duplicateGroup') IS NOT NULL`;
/**
 * The queue's order: the Instagram post's date (D-206). An imported draft has
 * no posted_at until it is published; one imported before D-206 kept it there.
 */
const QUEUE_DATE = sql`coalesce(items.original_posted_at, items.posted_at, '')`;

function filterSql(filter: QueueFilter) {
  return filter === 'flagged' ? FLAGGED : filter === 'repeats' ? REPEATS : sql`1`;
}

export interface QueueState {
  /** The draft to show, or null at the end of this view. */
  nextId: string | null;
  counts: Record<QueueFilter, number>;
}

/** The next unreviewed imported draft (newest first), after `afterId` when skipping. */
export async function reviewQueue(
  d1: D1Database,
  filter: QueueFilter = 'all',
  afterId?: string,
): Promise<QueueState> {
  const db = drizzle(d1);
  const counts = await db.get<{ all: number; flagged: number; repeats: number }>(sql`
    SELECT count(*) AS "all",
      coalesce(sum(CASE WHEN ${FLAGGED} THEN 1 ELSE 0 END), 0) AS flagged,
      coalesce(sum(CASE WHEN ${REPEATS} THEN 1 ELSE 0 END), 0) AS repeats
    FROM items WHERE ${UNREVIEWED}`);
  let after = sql`1`;
  if (afterId && ULID_PATTERN.test(afterId)) {
    const [cur] = await db
      .select({ date: QUEUE_DATE.mapWith(String) })
      .from(items)
      .where(eq(items.id, afterId))
      .limit(1);
    if (cur) {
      const p = cur.date;
      after = sql`(${QUEUE_DATE} < ${p} OR (${QUEUE_DATE} = ${p} AND items.id < ${afterId}))`;
    }
  }
  const next = await db.get<{ id: string }>(sql`
    SELECT items.id AS id FROM items
    WHERE ${UNREVIEWED} AND ${filterSql(filter)} AND ${after}
    ORDER BY ${QUEUE_DATE} DESC, items.id DESC LIMIT 1`);
  return {
    nextId: next?.id ?? null,
    counts: {
      all: counts?.all ?? 0,
      flagged: counts?.flagged ?? 0,
      repeats: counts?.repeats ?? 0,
    },
  };
}

export interface RepeatSibling {
  id: string;
  title: string;
  status: string;
  trashed: boolean;
}

/** The other imported items in the same repeat group (D-62 (6)). */
export async function repeatSiblings(
  d1: D1Database,
  itemId: string,
  group: string,
): Promise<RepeatSibling[]> {
  const db = drizzle(d1);
  const rows = await db.all<{
    id: string;
    title: string;
    status: string;
    deletedAt: string | null;
  }>(
    sql`SELECT id, title, status, deleted_at AS deletedAt FROM items
        WHERE import_key IS NOT NULL AND id <> ${itemId}
          AND json_extract(import_review, '$.duplicateGroup') = ${group}
        ORDER BY ${QUEUE_DATE} DESC`,
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    trashed: r.deletedAt !== null,
  }));
}

/** An imported draft's review flags (null for items not imported). */
export async function reviewFlags(d1: D1Database, itemId: string): Promise<ImportReview | null> {
  const db = drizzle(d1);
  const [row] = await db
    .select({ importReview: items.importReview })
    .from(items)
    .where(eq(items.id, itemId))
    .limit(1);
  return row ? importReviewOf(row) : null;
}

// ------------------------------------------------------------------ save and next

export const ReviewSave = z.strictObject({
  title: z.string().trim().min(1).max(TITLE_MAX),
  description: z.string().max(DESCRIPTION_MAX),
  categoryIds: z.array(z.string().regex(ULID_PATTERN)).max(MAX_CATEGORIES_PER_ITEM),
  tags: TagNames,
  then: z.enum(['save', 'publish', 'queue', 'trash']),
});
export type ReviewSaveInput = z.input<typeof ReviewSave>;

async function markReviewed(d1: D1Database, id: string, actor: string, at: string) {
  const db = drizzle(d1);
  await run(db, [
    db
      .update(items)
      .set({ importReview: sql`json_set(${items.importReview}, '$.reviewed', 1)` })
      .where(eq(items.id, id)),
    audit(db, 'item', actor, 'item.review', id, {}, at),
  ]);
}

/**
 * Saves one reviewed draft. "publish" or "queue" (approve for the posting
 * queue, D-222) that the publish rules block (no category, no photo) is saved
 * but not marked reviewed, and returns why.
 */
export async function saveReview(
  d1: D1Database,
  id: string,
  input: ReviewSaveInput,
  actor: string,
  now: Date = new Date(),
): Promise<{ published: boolean; queued?: boolean; reasons?: string[]; note?: string }> {
  const data = ReviewSave.parse(input);
  if (!ULID_PATTERN.test(id)) throw new DomainError('not_found');
  const item = await getItem(d1, id);
  if (item.importKey === null) throw new DomainError('not_found');
  // Trashed in another tab since this page was opened: nothing is changed.
  if (item.deletedAt !== null) throw new DomainError('conflict', { reasons: ['in_trash'] });
  const at = now.toISOString();
  if (data.then === 'trash') {
    await trashItem(d1, id, actor, now);
    await markReviewed(d1, id, actor, at);
    return { published: false };
  }
  await updateItem(d1, id, { title: data.title, description: data.description }, actor, now);
  await setItemCategories(d1, id, data.categoryIds, actor, now);
  // A tag in the trash named here is restored (2026-12-08); `note` says so.
  const note = restoredNote((await setItemTags(d1, id, data.tags, actor, now)).restored);
  const noted = note ? { note } : {};
  const queue = data.then === 'queue';
  if (data.then === 'publish' || queue) {
    try {
      if (queue) await approveOne(d1, id, actor, now);
      else await setItemStatus(d1, id, 'public', actor, now);
    } catch (err) {
      if (err instanceof DomainError && err.code === 'cannot_publish') {
        const reasons = err.details['reasons'];
        return {
          published: false,
          ...(queue ? { queued: false } : {}),
          reasons: Array.isArray(reasons) ? (reasons as string[]) : [],
          ...noted,
        };
      }
      throw err;
    }
  }
  await markReviewed(d1, id, actor, at);
  return { published: data.then === 'publish', ...(queue ? { queued: true } : {}), ...noted };
}

// ------------------------------------------------------------------ hashtag rules

export interface HashtagRow {
  hashtag: string;
  /** Imported items (not in the trash) whose original caption has it. */
  items: number;
  categoryId: string | null;
  categoryName: string | null;
  tagName: string | null;
}

/** Hashtags from imported posts, most used first, with any rule set for them. */
export async function hashtagOverview(
  d1: D1Database,
  opts: { q?: string; limit?: number; offset?: number; ruled?: boolean } = {},
): Promise<{ rows: HashtagRow[]; total: number; ruled: number }> {
  const db = drizzle(d1);
  const q = (opts.q ?? '').trim().toLowerCase().replace(/^#/, '').slice(0, 50);
  const like = q
    ? sql`AND lower(j.value) LIKE ${`${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`} ESCAPE '\\'`
    : sql``;
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 500);
  const offset = Math.max(Math.trunc(opts.offset ?? 0), 0);
  const base = sql`FROM items, json_each(items.suggested_tags) AS j
    WHERE items.import_key IS NOT NULL AND items.deleted_at IS NULL
      AND json_valid(items.suggested_tags) ${like}`;
  // "With a rule" (owner, 2026-12-07): only hashtags that have one.
  const join = opts.ruled ? sql`JOIN` : sql`LEFT JOIN`;
  const [rows, counts] = await Promise.all([
    db.all<HashtagRow>(sql`
      SELECT t.hashtag AS hashtag, t.n AS items, r.category_id AS categoryId,
             c.name AS categoryName, r.tag_name AS tagName
      FROM (SELECT lower(j.value) AS hashtag, count(DISTINCT items.id) AS n ${base}
            GROUP BY lower(j.value)) AS t
      ${join} hashtag_rules r ON r.hashtag = t.hashtag
      LEFT JOIN categories c ON c.id = r.category_id
      ORDER BY t.n DESC, t.hashtag LIMIT ${limit} OFFSET ${offset}`),
    db.get<{ total: number; ruled: number }>(sql`
      SELECT count(*) AS total, count(r.hashtag) AS ruled
      FROM (SELECT DISTINCT lower(j.value) AS hashtag ${base}) AS t
      LEFT JOIN hashtag_rules r ON r.hashtag = t.hashtag`),
  ]);
  const ruled = counts?.ruled ?? 0;
  // `total` counts what the list shows, so pages add up either way.
  return { rows, total: opts.ruled ? ruled : (counts?.total ?? 0), ruled };
}

export const HashtagRule = z.strictObject({
  hashtag: z
    .string()
    .trim()
    .transform((s) => s.replace(/^#/, '').toLowerCase())
    .pipe(z.string().min(1).max(100)),
  categoryId: z.string().regex(ULID_PATTERN).nullable(),
  // Empty means no tag; otherwise the same rules as any tag name.
  tagName: z
    .string()
    .trim()
    .max(TAG_NAME_MAX)
    .nullable()
    .transform((s) => (s ? s : null))
    .pipe(TagName.nullable()),
});
export type HashtagRuleInput = z.input<typeof HashtagRule>;

/** Sets (or, with neither a category nor a tag, removes) the rule for a hashtag. */
export async function setHashtagRule(
  d1: D1Database,
  input: HashtagRuleInput,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const data = HashtagRule.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  if (data.categoryId) {
    const [cat] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, data.categoryId))
      .limit(1);
    if (!cat) throw new DomainError('invalid', { reason: 'unknown_category' });
  }
  if (!data.categoryId && !data.tagName) {
    await run(db, [
      db.delete(hashtagRules).where(eq(hashtagRules.hashtag, data.hashtag)),
      audit(db, 'hashtag_rule', actor, 'hashtag_rule.remove', data.hashtag, {}, at),
    ]);
    return;
  }
  await run(db, [
    db
      .insert(hashtagRules)
      .values({
        hashtag: data.hashtag,
        categoryId: data.categoryId,
        tagName: data.tagName,
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoUpdate({
        target: hashtagRules.hashtag,
        set: { categoryId: data.categoryId, tagName: data.tagName, updatedAt: at },
      }),
    audit(
      db,
      'hashtag_rule',
      actor,
      'hashtag_rule.set',
      data.hashtag,
      { categoryId: data.categoryId, tagName: data.tagName },
      at,
    ),
  ]);
}

export const APPLY_BATCH = 25;

/**
 * Applies every hashtag rule to imported drafts, a batch at a time (Worker
 * limits): adds the rules' categories and tags, never removes anything.
 * Call again with `nextCursor` until it is null.
 */
export async function applyHashtagRules(
  d1: D1Database,
  actor: string,
  cursor: string | null = null,
  now: Date = new Date(),
): Promise<{ processed: number; changed: number; failed: number; nextCursor: string | null }> {
  const db = drizzle(d1);
  const rules = await db.select().from(hashtagRules);
  if (rules.length === 0) return { processed: 0, changed: 0, failed: 0, nextCursor: null };
  const byTag = new Map(rules.map((r) => [r.hashtag, r]));
  const batch = await db.all<{ id: string; suggested: string | null }>(sql`
    SELECT id, suggested_tags AS suggested FROM items
    WHERE import_key IS NOT NULL AND deleted_at IS NULL AND status = 'draft'
      ${cursor && ULID_PATTERN.test(cursor) ? sql`AND id > ${cursor}` : sql``}
    ORDER BY id LIMIT ${APPLY_BATCH}`);
  let changed = 0;
  let failed = 0;
  for (const row of batch) {
    let words: string[] = [];
    try {
      const parsed: unknown = JSON.parse(row.suggested ?? '[]');
      if (Array.isArray(parsed)) words = parsed.filter((w): w is string => typeof w === 'string');
    } catch {
      continue;
    }
    const matched = words.map((w) => byTag.get(w.toLowerCase())).filter((r) => r !== undefined);
    if (matched.length === 0) continue;
    const item = await getItem(d1, row.id);
    const cats = new Set(item.categoryIds);
    const tagNames = [...item.tagNames];
    let dirtyCats = false;
    let dirtyTags = false;
    for (const r of matched) {
      if (r.categoryId && !cats.has(r.categoryId)) {
        cats.add(r.categoryId);
        dirtyCats = true;
      }
      if (r.tagName && !tagNames.some((t) => t.toLowerCase() === r.tagName?.toLowerCase())) {
        tagNames.push(r.tagName);
        dirtyTags = true;
      }
    }
    // One draft that can't take more (50 categories or tags at most) is
    // skipped and counted, so the batch always moves on.
    try {
      if (dirtyCats) await setItemCategories(d1, row.id, [...cats], actor, now);
      if (dirtyTags) await setItemTags(d1, row.id, tagNames, actor, now);
      if (dirtyCats || dirtyTags) changed++;
    } catch (err) {
      if (!(err instanceof z.ZodError) && !(err instanceof DomainError)) throw err;
      failed++;
    }
  }
  const last = batch[batch.length - 1];
  return {
    processed: batch.length,
    changed,
    failed,
    nextCursor: batch.length === APPLY_BATCH && last ? last.id : null,
  };
}

// ------------------------------------------------------------------ bulk actions

export const BULK_MAX = 50;

/**
 * Bulk actions (ADM-09, D-85) on ticked items only. Watermark and licence
 * overrides are saved now and take effect when M5 builds them.
 */
export const BULK_ACTIONS = [
  'publish',
  'queue',
  'private',
  'draft',
  'add-category',
  'remove-category',
  'add-tag',
  'remove-tag',
  'watermark',
  'license',
  'trash',
] as const;

export const BulkAction = z
  .strictObject({
    ids: z.array(z.string().regex(ULID_PATTERN)).min(1).max(BULK_MAX),
    action: z.enum(BULK_ACTIONS),
    categoryId: z.string().regex(ULID_PATTERN).optional(),
    tagName: TagName.optional(),
    watermark: z.enum(WATERMARK_OVERRIDES).optional(),
    /** A licence, or "" for the category's or site's default. */
    license: z.union([z.enum(LICENSES), z.literal('')]).optional(),
  })
  .refine(
    (b) => !['add-category', 'remove-category'].includes(b.action) || b.categoryId !== undefined,
    { message: 'choose a category', path: ['categoryId'] },
  )
  .refine((b) => !['add-tag', 'remove-tag'].includes(b.action) || b.tagName !== undefined, {
    message: 'type a tag',
    path: ['tagName'],
  })
  .refine((b) => b.action !== 'watermark' || b.watermark !== undefined, {
    message: 'choose a watermark setting',
    path: ['watermark'],
  })
  .refine((b) => b.action !== 'license' || b.license !== undefined, {
    message: 'choose a licence',
    path: ['license'],
  });
export type BulkActionInput = z.input<typeof BulkAction>;

export interface BulkResult {
  id: string;
  ok: boolean;
  /** Why it didn't work (publish rules, not found). */
  reasons?: string[];
  /** Done, and a tag came back from the trash ("Restored …"). */
  note?: string;
}

const sameTag = (a: string, b: string) => slugify(a, '') === slugify(b, '');

/** One action on several items; each succeeds or fails on its own. */
export async function bulkItems(
  d1: D1Database,
  input: BulkActionInput,
  actor: string,
  now: Date = new Date(),
): Promise<BulkResult[]> {
  const data = BulkAction.parse(input);
  if (data.action === 'add-category' || data.action === 'remove-category') {
    const db = drizzle(d1);
    const found = await db
      .select({ id: categories.id })
      .from(categories)
      .where(inArray(categories.id, [data.categoryId ?? '']));
    if (found.length === 0) throw new DomainError('invalid', { reason: 'unknown_category' });
  }
  // Approved in the order given, which is the list's own order (D-222).
  if (data.action === 'queue') return approveForQueue(d1, data.ids, actor, now);
  const categoryId = data.categoryId ?? '';
  const tagName = data.tagName ?? '';
  const results: BulkResult[] = [];
  for (const id of [...new Set(data.ids)]) {
    try {
      switch (data.action) {
        case 'publish':
          await setItemStatus(d1, id, 'public', actor, now);
          break;
        case 'private':
        case 'draft':
          await setItemStatus(d1, id, data.action, actor, now);
          break;
        case 'trash':
          await trashItem(d1, id, actor, now);
          break;
        case 'add-category':
        case 'remove-category': {
          const item = await getItem(d1, id);
          const has = item.categoryIds.includes(categoryId);
          if (data.action === 'add-category' && !has) {
            await setItemCategories(d1, id, [...item.categoryIds, categoryId], actor, now);
          } else if (data.action === 'remove-category' && has) {
            const rest = item.categoryIds.filter((c) => c !== categoryId);
            // A public item keeps at least one category (§4.1).
            if (rest.length === 0 && item.status === 'public' && item.kind === 'owned') {
              throw new DomainError('conflict', { reasons: ['needs_category'] });
            }
            await setItemCategories(d1, id, rest, actor, now);
          }
          break;
        }
        case 'add-tag':
        case 'remove-tag': {
          const item = await getItem(d1, id);
          const has = item.tagNames.some((t) => sameTag(t, tagName));
          if (data.action === 'add-tag' && !has) {
            const { restored } = await setItemTags(d1, id, [...item.tagNames, tagName], actor, now);
            const note = restoredNote(restored);
            if (note) {
              results.push({ id, ok: true, note });
              continue;
            }
          } else if (data.action === 'remove-tag' && has) {
            const rest = item.tagNames.filter((t) => !sameTag(t, tagName));
            await setItemTags(d1, id, rest, actor, now);
          }
          break;
        }
        case 'watermark': {
          const item = await getItem(d1, id);
          if (item.watermarkOverride !== data.watermark) {
            await updateItem(d1, id, { watermarkOverride: data.watermark }, actor, now);
          }
          break;
        }
        case 'license': {
          const item = await getItem(d1, id);
          const license = data.license === '' || data.license === undefined ? null : data.license;
          if (item.licenseOverride !== license) {
            await updateItem(d1, id, { licenseOverride: license }, actor, now);
          }
          break;
        }
      }
      results.push({ id, ok: true });
    } catch (err) {
      if (err instanceof DomainError) {
        const reasons = err.details['reasons'];
        results.push({
          id,
          ok: false,
          reasons: Array.isArray(reasons) ? (reasons as string[]) : [err.code],
        });
      } else if (err instanceof z.ZodError) {
        // e.g. an item that already has 50 tags.
        results.push({ id, ok: false, reasons: ['invalid'] });
      } else {
        throw err;
      }
    }
  }
  return results;
}

/** How many imported drafts wait for review (for the menu). */
export async function countReviewQueue(d1: D1Database): Promise<number> {
  const db = drizzle(d1);
  const row = await db.get<{ n: number }>(sql`SELECT count(*) AS n FROM items WHERE ${UNREVIEWED}`);
  return row?.n ?? 0;
}
