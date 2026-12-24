/**
 * Admin data access for items (ADM-02, ADM-04, ADM-05, SEC-13).
 *
 * Every mutation is one D1 batch (a transaction) that also writes:
 * - a revision snapshot of the item's new state (ADM-05, INV-2), and
 * - an audit-log entry naming the acting owner (SEC-13).
 *
 * Only the admin Worker may import this module.
 */
import { and, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import {
  ITEM_KINDS,
  ITEM_STATUSES,
  LICENSES,
  PROVENANCE_TYPES,
  WATERMARK_OVERRIDES,
  categories,
  fieldDefinitions,
  itemCategories,
  itemFieldValues,
  itemRevisions,
  itemTags,
  items,
  media,
  provenanceEvents,
  slugRedirects,
  tagRedirects,
  tags,
  valuations,
} from '../db/schema.ts';
import { ulid } from '../ids.ts';
import { nameCase } from '../name-case.ts';
import { sortTagNames } from '../tag-order.ts';
import { slugify, uniqueSlug } from '../slug.ts';
import { audit, run, slices, type Db, type Op } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { reindexItemOps, reindexItemsByTagOps } from './search-index.ts';
import {
  IdList,
  ItemCreate,
  ItemStatus,
  ItemUpdate,
  MAX_CATEGORIES_PER_ITEM,
  TagNames,
  type ItemCreateInput,
  type ItemUpdateInput,
} from './validation.ts';

export type ItemRow = typeof items.$inferSelect;

// ------------------------------------------------------------------ helpers

function nowIso(now: Date): string {
  return now.toISOString();
}

/** The given keys removed (a shallow copy). */
function omit<T extends object, K extends keyof T>(obj: T, ...keys: K[]): Omit<T, K> {
  const drop = new Set<PropertyKey>(keys);
  return Object.fromEntries(Object.entries(obj).filter(([k]) => !drop.has(k))) as Omit<T, K>;
}

/** The entries whose value is not `undefined` (Zod partials may contain them). */
function defined<T extends object>(obj: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

/**
 * Prices are in US dollars (D-57): a price without a currency is stored as
 * USD. The column stays (a constant costs nothing), but the admin no longer
 * asks for it.
 */
export const DEFAULT_CURRENCY = 'USD';
function withCurrency(priceCents: number | null, currency: string | null): string | null {
  return priceCents !== null && currency === null ? DEFAULT_CURRENCY : currency;
}

async function getRow(db: Db, id: string): Promise<ItemRow> {
  const [row] = await db.select().from(items).where(eq(items.id, id)).limit(1);
  if (!row) throw new DomainError('not_found');
  return row;
}

/** A slug is taken if any item uses it, or it redirects to a different item. */
async function slugTaken(db: Db, candidate: string, exceptItemId?: string): Promise<boolean> {
  const [owner] = await db
    .select({ id: items.id })
    .from(items)
    .where(eq(items.slug, candidate))
    .limit(1);
  if (owner && owner.id !== exceptItemId) return true;
  const [redirect] = await db
    .select({ itemId: slugRedirects.itemId })
    .from(slugRedirects)
    .where(eq(slugRedirects.oldSlug, candidate))
    .limit(1);
  return redirect !== undefined && redirect.itemId !== exceptItemId;
}

/** An item's custom field values by field id, each in position order (D-78). */
export type FieldValues = Record<string, string[]>;

/** A valuation as kept in revision snapshots (ADM-13). */
export const ValuationSnapshot = z.object({
  id: z.string(),
  date: z.string(),
  valueCents: z.number(),
  currency: z.string(),
  source: z.string(),
  note: z.string(),
  createdAt: z.string(),
});
export type ValuationSnapshot = z.infer<typeof ValuationSnapshot>;

/** A provenance event as kept in revision snapshots (ADM-13). */
export const ProvenanceSnapshot = z.object({
  id: z.string(),
  date: z.string(),
  type: z.enum(PROVENANCE_TYPES),
  counterparty: z.string(),
  description: z.string(),
  createdAt: z.string(),
});
export type ProvenanceSnapshot = z.infer<typeof ProvenanceSnapshot>;

interface Relations {
  categoryIds: string[];
  tagIds: string[];
  mediaIds: string[];
  fieldValues: FieldValues;
  valuations: ValuationSnapshot[];
  provenance: ProvenanceSnapshot[];
}

async function readRelations(db: Db, itemId: string): Promise<Relations> {
  const [cats, tagRows, mediaRows, values, valuationRows, provenanceRows] = await db.batch([
    db
      .select({ id: itemCategories.categoryId })
      .from(itemCategories)
      .where(eq(itemCategories.itemId, itemId)),
    db.select({ id: itemTags.tagId }).from(itemTags).where(eq(itemTags.itemId, itemId)),
    db
      .select({ id: media.id })
      .from(media)
      .where(and(eq(media.itemId, itemId), isNull(media.deletedAt)))
      .orderBy(media.position),
    db
      .select()
      .from(itemFieldValues)
      .where(eq(itemFieldValues.itemId, itemId))
      .orderBy(itemFieldValues.fieldId, itemFieldValues.position),
    db
      .select({
        id: valuations.id,
        date: valuations.date,
        valueCents: valuations.valueCents,
        currency: valuations.currency,
        source: valuations.source,
        note: valuations.note,
        createdAt: valuations.createdAt,
      })
      .from(valuations)
      .where(eq(valuations.itemId, itemId))
      .orderBy(valuations.date, valuations.createdAt, valuations.id),
    db
      .select({
        id: provenanceEvents.id,
        date: provenanceEvents.date,
        type: provenanceEvents.type,
        counterparty: provenanceEvents.counterparty,
        description: provenanceEvents.description,
        createdAt: provenanceEvents.createdAt,
      })
      .from(provenanceEvents)
      .where(eq(provenanceEvents.itemId, itemId))
      .orderBy(provenanceEvents.date, provenanceEvents.createdAt, provenanceEvents.id),
  ]);
  const fieldValues: FieldValues = {};
  for (const r of values) (fieldValues[r.fieldId] ??= []).push(r.value);
  return {
    categoryIds: cats.map((r) => r.id).sort(),
    tagIds: tagRows.map((r) => r.id).sort(),
    mediaIds: mediaRows.map((r) => r.id),
    fieldValues,
    valuations: valuationRows,
    provenance: provenanceRows,
  };
}

// ------------------------------------------------------------------ revisions

/**
 * Revision snapshot format (version 1). Stored as JSON in item_revisions.
 * `notes` (D-87) and `fieldValues` (D-78) were added in M3, `valuations` and
 * `provenance` (ADM-13) in M6, `originalPostedAt` (D-206) in Train 11: older
 * snapshots lack them, and restoring one of those leaves them as they are now.
 */
export const RevisionSnapshot = z.object({
  v: z.literal(1),
  item: z.object({
    slug: z.string(),
    kind: z.enum(ITEM_KINDS),
    status: z.enum(ITEM_STATUSES),
    title: z.string(),
    description: z.string(),
    postedAt: z.string().nullable(),
    originalPostedAt: z.string().nullable().optional(),
    licenseOverride: z.enum(LICENSES).nullable(),
    watermarkOverride: z.enum(WATERMARK_OVERRIDES),
    purchasePriceCents: z.number().nullable(),
    purchaseCurrency: z.string().nullable(),
    purchaseDate: z.string().nullable(),
    openToParting: z.boolean(),
    notes: z.string().optional(),
    sourceCaption: z.string().nullable(),
    suggestedTags: z.string().nullable(),
    deletedAt: z.string().nullable(),
  }),
  categoryIds: z.array(z.string()),
  tagIds: z.array(z.string()),
  mediaIds: z.array(z.string()),
  fieldValues: z.record(z.string(), z.array(z.string())).optional(),
  valuations: z.array(ValuationSnapshot).optional(),
  provenance: z.array(ProvenanceSnapshot).optional(),
});
export type RevisionSnapshot = z.infer<typeof RevisionSnapshot>;

function snapshotOf(row: ItemRow, rel: Relations): RevisionSnapshot {
  return {
    v: 1,
    item: {
      slug: row.slug,
      kind: row.kind,
      status: row.status,
      title: row.title,
      description: row.description,
      postedAt: row.postedAt,
      originalPostedAt: row.originalPostedAt,
      licenseOverride: row.licenseOverride,
      watermarkOverride: row.watermarkOverride,
      purchasePriceCents: row.purchasePriceCents,
      purchaseCurrency: row.purchaseCurrency,
      purchaseDate: row.purchaseDate,
      openToParting: row.openToParting,
      notes: row.notes,
      sourceCaption: row.sourceCaption,
      suggestedTags: row.suggestedTags,
      deletedAt: row.deletedAt,
    },
    categoryIds: rel.categoryIds,
    tagIds: rel.tagIds,
    mediaIds: rel.mediaIds,
    fieldValues: rel.fieldValues,
    valuations: rel.valuations,
    provenance: rel.provenance,
  };
}

function revisionOp(db: Db, row: ItemRow, rel: Relations, at: string): Op {
  return db.insert(itemRevisions).values({
    id: ulid(),
    itemId: row.id,
    snapshot: JSON.stringify(snapshotOf(row, rel)),
    createdAt: at,
  });
}

/**
 * For changes to an item's photos (admin/media.ts): the item row, plus the ops
 * that bump its `updated_at` and snapshot it with the new photo order.
 * Throws not_found for an unknown item.
 */
export async function itemMediaChange(
  db: Db,
  itemId: string,
  at: string,
): Promise<{ item: ItemRow; ops: (mediaIds: string[]) => Op[] }> {
  const item = await getRow(db, itemId);
  const rel = await readRelations(db, itemId);
  return {
    item,
    ops: (mediaIds) => [
      db.update(items).set({ updatedAt: at }).where(eq(items.id, itemId)),
      revisionOp(db, { ...item, updatedAt: at }, { ...rel, mediaIds }, at),
    ],
  };
}

/**
 * For changes to an item's custom field values (admin/fields.ts): the item
 * row and its current values, plus the ops that bump its `updated_at` and
 * snapshot it with the new values (D-78). Throws not_found for an unknown
 * item and conflict for one in the trash.
 */
export async function itemFieldsChange(
  db: Db,
  itemId: string,
  at: string,
): Promise<{ item: ItemRow; values: FieldValues; ops: (values: FieldValues) => Op[] }> {
  const item = await getRow(db, itemId);
  if (item.deletedAt !== null) throw new DomainError('conflict', { reasons: ['in_trash'] });
  const rel = await readRelations(db, itemId);
  return {
    item,
    values: rel.fieldValues,
    ops: (fieldValues) => [
      db.update(items).set({ updatedAt: at }).where(eq(items.id, itemId)),
      revisionOp(db, { ...item, updatedAt: at }, { ...rel, fieldValues }, at),
    ],
  };
}

/**
 * For changes to an item's collector records (admin/records.ts, ADM-13): the
 * item row and its current valuations and provenance, plus the ops that bump
 * its `updated_at` and snapshot it with the new ones, so a deleted entry
 * stays in the history and can be put back (INV-2). Throws not_found for an
 * unknown item and conflict for one in the trash.
 */
export async function itemRecordsChange(
  db: Db,
  itemId: string,
  at: string,
): Promise<{
  item: ItemRow;
  valuations: ValuationSnapshot[];
  provenance: ProvenanceSnapshot[];
  ops: (next: { valuations?: ValuationSnapshot[]; provenance?: ProvenanceSnapshot[] }) => Op[];
}> {
  const item = await getRow(db, itemId);
  if (item.deletedAt !== null) throw new DomainError('conflict', { reasons: ['in_trash'] });
  const rel = await readRelations(db, itemId);
  const byDate = <T extends { date: string; createdAt: string; id: string }>(list: T[]) =>
    [...list].sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
  return {
    item,
    valuations: rel.valuations,
    provenance: rel.provenance,
    ops: (next) => [
      db.update(items).set({ updatedAt: at }).where(eq(items.id, itemId)),
      revisionOp(
        db,
        { ...item, updatedAt: at },
        {
          ...rel,
          valuations: byDate(next.valuations ?? rel.valuations),
          provenance: byDate(next.provenance ?? rel.provenance),
        },
        at,
      ),
    ],
  };
}

/**
 * For a change to many items' tags at once (a tag merge, D-84): for each
 * item, the ops that bump its `updated_at` and snapshot it with its tag ids
 * changed by `retag`. At most 50 items per call (each is read here).
 */
export async function itemsTagChange(
  db: Db,
  itemIds: string[],
  at: string,
  retag: (tagIds: string[]) => string[],
): Promise<Op[]> {
  if (itemIds.length > 50) throw new Error('itemsTagChange: at most 50 items per call');
  const ops: Op[] = [];
  for (const id of itemIds) {
    const row = await getRow(db, id);
    const rel = await readRelations(db, id);
    ops.push(
      db.update(items).set({ updatedAt: at }).where(eq(items.id, id)),
      revisionOp(db, { ...row, updatedAt: at }, { ...rel, tagIds: retag(rel.tagIds).sort() }, at),
    );
  }
  return ops;
}

function auditOp(
  db: Db,
  actor: string,
  action: string,
  targetId: string,
  details: Record<string, unknown>,
  at: string,
): Op {
  return audit(db, 'item', actor, action, targetId, details, at);
}

// ------------------------------------------------------------------ reads

export interface AdminItem extends ItemRow {
  categoryIds: string[];
  tagNames: string[];
  mediaCount: number;
}

/**
 * A draft's one-click hashtag offers (D-42) as the editor and the review
 * queue show them, following the tag manager (D-84):
 * - a word that is an old address of a renamed or combined tag
 *   (`tag_redirects`) is offered as that tag's current name, so clicking it
 *   adds the tag instead of making a new one with the old name;
 * - a word that is an existing tag's address is offered as that tag's name,
 *   also when the tag is in the trash (clicking it restores the tag:
 *   owner, 2026-12-08, amending D-84);
 * - any other word is offered as the new tag it would make (capitals rule).
 * Offers that come out the same are shown once. Display only: the stored
 * list is unchanged, and typing a name keeps D-84's rule (a new tag owns its
 * name; `setItemTags`).
 */
export async function resolveHashtagOffers(db: Db, words: string[]): Promise<string[]> {
  const slugOf = words.map((w) => slugify(w, ''));
  const slugs = [...new Set(slugOf.filter((s) => s !== ''))];
  const meant = new Map<string, { name: string }>();
  for (const part of slices(slugs)) {
    const [direct, moved] = await db.batch([
      db.select({ slug: tags.slug, name: tags.name }).from(tags).where(inArray(tags.slug, part)),
      db
        .select({ slug: tagRedirects.oldSlug, name: tags.name })
        .from(tagRedirects)
        .innerJoin(tags, eq(tags.id, tagRedirects.tagId))
        .where(inArray(tagRedirects.oldSlug, part)),
    ]);
    for (const r of moved) meant.set(r.slug, r);
    // A tag's own address wins over a redirect (D-84: a new tag owns its name).
    for (const r of direct) meant.set(r.slug, r);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  words.forEach((word, i) => {
    const slug = slugOf[i] ?? '';
    const tag = slug ? meant.get(slug) : undefined;
    const name = tag ? tag.name : slug ? nameCase(word) : word;
    const key = slugify(name, '') || name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(name);
  });
  return out;
}

/** The stored hashtag list (a JSON array of words), or null if it isn't one. */
function storedOffers(json: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.every((w) => typeof w === 'string') ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * One item for the admin. Its `suggestedTags` are the hashtag offers as
 * shown (`resolveHashtagOffers`); pass `storedOffers: true` for the list as
 * stored (the spreadsheet compares against that).
 */
export async function getItem(
  d1: D1Database,
  id: string,
  opts: { storedOffers?: boolean } = {},
): Promise<AdminItem> {
  const db = drizzle(d1);
  const row = await getRow(db, id);
  const rel = await readRelations(db, id);
  const tagRows = rel.tagIds.length
    ? await db
        .select({ name: tags.name })
        .from(tags)
        .where(and(inArray(tags.id, rel.tagIds), isNull(tags.deletedAt)))
    : [];
  const words =
    opts.storedOffers || row.suggestedTags === null ? null : storedOffers(row.suggestedTags);
  return {
    ...row,
    ...(words ? { suggestedTags: JSON.stringify(await resolveHashtagOffers(db, words)) } : {}),
    categoryIds: rel.categoryIds,
    tagNames: sortTagNames(tagRows.map((t) => t.name)), // D-92
    mediaCount: rel.mediaIds.length,
  };
}

export interface ListItemsOptions {
  status?: (typeof ITEM_STATUSES)[number];
  kind?: (typeof ITEM_KINDS)[number];
  /** true: only the trash; false (default): exclude the trash. */
  trashed?: boolean;
  limit?: number;
  offset?: number;
}

export async function listItems(d1: D1Database, opts: ListItemsOptions = {}): Promise<ItemRow[]> {
  const db = drizzle(d1);
  const where: SQL[] = [opts.trashed ? isNotNull(items.deletedAt) : isNull(items.deletedAt)];
  if (opts.status) where.push(eq(items.status, opts.status));
  if (opts.kind) where.push(eq(items.kind, opts.kind));
  return db
    .select()
    .from(items)
    .where(and(...where))
    .orderBy(desc(items.updatedAt))
    .limit(Math.min(Math.max(opts.limit ?? 50, 1), 200))
    .offset(Math.max(opts.offset ?? 0, 0));
}

export async function listRevisions(
  d1: D1Database,
  itemId: string,
): Promise<Array<{ id: string; createdAt: string; snapshot: RevisionSnapshot }>> {
  const db = drizzle(d1);
  const rows = await db
    .select()
    .from(itemRevisions)
    .where(eq(itemRevisions.itemId, itemId))
    .orderBy(desc(itemRevisions.createdAt), desc(itemRevisions.id));
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    snapshot: RevisionSnapshot.parse(JSON.parse(r.snapshot)),
  }));
}

// ------------------------------------------------------------------ writes

export async function createItem(
  d1: D1Database,
  input: ItemCreateInput,
  actor: string,
  now: Date = new Date(),
  /** Internal only (the importer, D-70): never taken from request input. */
  extra: { importKey?: string; importReview?: string } = {},
): Promise<ItemRow> {
  const data = ItemCreate.parse(input);
  const db = drizzle(d1);
  const at = nowIso(now);

  let slug: string;
  if (data.slug !== undefined) {
    if (await slugTaken(db, data.slug)) throw new DomainError('slug_taken', { slug: data.slug });
    slug = data.slug;
  } else {
    slug = await uniqueSlug(slugify(data.title), (c) => slugTaken(db, c));
  }

  const row: ItemRow = {
    id: ulid(now.getTime()),
    slug,
    kind: data.kind,
    status: 'draft',
    title: data.title,
    description: data.description,
    postedAt: data.postedAt,
    originalPostedAt: data.originalPostedAt,
    licenseOverride: data.licenseOverride,
    watermarkOverride: data.watermarkOverride,
    purchasePriceCents: data.purchasePriceCents,
    purchaseCurrency: withCurrency(data.purchasePriceCents, data.purchaseCurrency),
    purchaseDate: data.purchaseDate,
    openToParting: data.openToParting,
    notes: data.notes,
    sourceCaption: data.sourceCaption,
    suggestedTags: data.suggestedTags ? JSON.stringify(data.suggestedTags) : null,
    // Set only by the Instagram importer (D-70); hand-made items have none.
    importKey: extra.importKey ?? null,
    importReview: extra.importReview ?? null,
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
  };
  const empty: Relations = {
    categoryIds: [],
    tagIds: [],
    mediaIds: [],
    fieldValues: {},
    valuations: [],
    provenance: [],
  };
  await run(db, [
    db.insert(items).values(row),
    revisionOp(db, row, empty, at),
    auditOp(db, actor, 'item.create', row.id, { slug }, at),
  ]);
  return row;
}

export async function updateItem(
  d1: D1Database,
  id: string,
  patch: ItemUpdateInput,
  actor: string,
  now: Date = new Date(),
): Promise<ItemRow> {
  const data = ItemUpdate.parse(patch);
  const db = drizzle(d1);
  const at = nowIso(now);
  const current = await getRow(db, id);
  // Items in the trash are never edited (restore first): a stale tab can't change them.
  if (current.deletedAt !== null) throw new DomainError('conflict', { reasons: ['in_trash'] });
  const ops: Op[] = [];

  const { suggestedTags, ...plain } = data;
  const next: ItemRow = {
    ...current,
    ...defined(plain),
    ...(suggestedTags !== undefined
      ? { suggestedTags: suggestedTags ? JSON.stringify(suggestedTags) : null }
      : {}),
    updatedAt: at,
  };
  next.purchaseCurrency = withCurrency(next.purchasePriceCents, next.purchaseCurrency);

  if (next.slug !== current.slug) {
    if (await slugTaken(db, next.slug, id))
      throw new DomainError('slug_taken', { slug: next.slug });
    // Reclaiming one of this item's own old slugs removes that redirect.
    ops.push(db.delete(slugRedirects).where(eq(slugRedirects.oldSlug, next.slug)));
    ops.push(
      db
        .insert(slugRedirects)
        .values({ oldSlug: current.slug, itemId: id, createdAt: at })
        .onConflictDoNothing(),
    );
  }
  if (next.kind === 'wishlist' && next.status === 'public') {
    throw new DomainError('cannot_publish', { reasons: ['wishlist'] });
  }

  ops.push(
    db
      .update(items)
      .set(omit(next, 'id', 'createdAt'))
      .where(eq(items.id, id)),
  );
  ops.push(revisionOp(db, next, await readRelations(db, id), at));
  const changed = Object.keys(data).filter(
    (k) => JSON.stringify(current[k as keyof ItemRow]) !== JSON.stringify(next[k as keyof ItemRow]),
  );
  ops.push(auditOp(db, actor, 'item.update', id, { changed }, at));
  ops.push(...reindexItemOps(db, id));
  await run(db, ops);
  return next;
}

/**
 * Why each of these items can't be public right now (§4.1); empty = can
 * publish. Items that don't exist are left out. One small query per 90 items.
 */
export async function publishBlockersFor(
  d1: D1Database,
  ids: readonly string[],
): Promise<Map<string, { status: ItemRow['status']; reasons: string[] }>> {
  const db = drizzle(d1);
  const out = new Map<string, { status: ItemRow['status']; reasons: string[] }>();
  for (const part of slices(ids)) {
    const rows = await db
      .select({
        id: items.id,
        kind: items.kind,
        status: items.status,
        deletedAt: items.deletedAt,
        filed: sql<number>`EXISTS (SELECT 1 FROM item_categories c WHERE c.item_id = items.id)`,
        photos: sql<number>`EXISTS (SELECT 1 FROM media m
          WHERE m.item_id = items.id AND m.deleted_at IS NULL)`,
      })
      .from(items)
      .where(inArray(items.id, part));
    for (const row of rows) {
      const reasons: string[] = [];
      if (row.kind === 'wishlist') reasons.push('wishlist');
      if (row.deletedAt !== null) reasons.push('in_trash');
      if (!row.filed) reasons.push('needs_category');
      if (!row.photos) reasons.push('needs_media');
      out.set(row.id, { status: row.status, reasons });
    }
  }
  return out;
}

/** Why an item can't be public right now (§4.1); empty = can publish. */
export async function publishBlockers(d1: D1Database, id: string): Promise<string[]> {
  const found = (await publishBlockersFor(d1, [id])).get(id);
  if (!found) throw new DomainError('not_found');
  return found.reasons;
}

/** The Public/Private toggle and Save-draft (ADM-02). */
export async function setItemStatus(
  d1: D1Database,
  id: string,
  status: (typeof ITEM_STATUSES)[number],
  actor: string,
  now: Date = new Date(),
  /**
   * Internal only (the posting queue, D-222): statements that run first in the
   * same transaction. If one fails, nothing is changed.
   */
  first: Op[] = [],
): Promise<ItemRow> {
  const target = ItemStatus.parse(status);
  const db = drizzle(d1);
  const at = nowIso(now);
  const current = await getRow(db, id);
  if (target === 'public') {
    const reasons = await publishBlockers(d1, id);
    if (reasons.length > 0) throw new DomainError('cannot_publish', { reasons });
  }
  const next: ItemRow = {
    ...current,
    status: target,
    // posted_at is set automatically on first publish, and editable after (§4.1).
    // An imported draft has none (D-206): its Instagram date is original_posted_at.
    postedAt: target === 'public' && current.postedAt === null ? at : current.postedAt,
    updatedAt: at,
  };
  await run(db, [
    ...first,
    db
      .update(items)
      .set({ status: next.status, postedAt: next.postedAt, updatedAt: at })
      .where(eq(items.id, id)),
    revisionOp(db, next, await readRelations(db, id), at),
    auditOp(db, actor, 'item.status', id, { from: current.status, to: target }, at),
    ...reindexItemOps(db, id),
  ]);
  return next;
}

/** Move to the trash (ADM-04): disappears from every public surface at once. */
export async function trashItem(
  d1: D1Database,
  id: string,
  actor: string,
  now: Date = new Date(),
): Promise<ItemRow> {
  return setTrashed(d1, id, true, actor, now);
}

export async function restoreItem(
  d1: D1Database,
  id: string,
  actor: string,
  now: Date = new Date(),
): Promise<ItemRow> {
  return setTrashed(d1, id, false, actor, now);
}

async function setTrashed(
  d1: D1Database,
  id: string,
  trashed: boolean,
  actor: string,
  now: Date,
): Promise<ItemRow> {
  const db = drizzle(d1);
  const at = nowIso(now);
  const current = await getRow(db, id);
  if (trashed === (current.deletedAt !== null)) return current;
  const next: ItemRow = { ...current, deletedAt: trashed ? at : null, updatedAt: at };
  await run(db, [
    db.update(items).set({ deletedAt: next.deletedAt, updatedAt: at }).where(eq(items.id, id)),
    revisionOp(db, next, await readRelations(db, id), at),
    auditOp(db, actor, trashed ? 'item.trash' : 'item.restore', id, {}, at),
    ...reindexItemOps(db, id),
  ]);
  return next;
}

/** Replace the item's categories (CNT-02). A public item keeps at least one. */
export async function setItemCategories(
  d1: D1Database,
  id: string,
  categoryIds: string[],
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const ids = [...new Set(IdList(MAX_CATEGORIES_PER_ITEM).parse(categoryIds))].sort();
  const db = drizzle(d1);
  const at = nowIso(now);
  const current = await getRow(db, id);
  // Items in the trash are never edited (restore first): a stale tab can't change them.
  if (current.deletedAt !== null) throw new DomainError('conflict', { reasons: ['in_trash'] });
  if (ids.length > 0) {
    const found = await db
      .select({ id: categories.id })
      .from(categories)
      .where(inArray(categories.id, ids));
    if (found.length !== ids.length) throw new DomainError('invalid', { field: 'categories' });
  }
  if (current.status === 'public' && ids.length === 0) {
    throw new DomainError('cannot_publish', { reasons: ['needs_category'] });
  }
  const rel = await readRelations(db, id);
  const next = { ...current, updatedAt: at };
  await run(db, [
    db.delete(itemCategories).where(eq(itemCategories.itemId, id)),
    ...ids.map((categoryId) => db.insert(itemCategories).values({ itemId: id, categoryId })),
    db.update(items).set({ updatedAt: at }).where(eq(items.id, id)),
    revisionOp(db, next, { ...rel, categoryIds: ids }, at),
    auditOp(db, actor, 'item.categories', id, { from: rel.categoryIds, to: ids }, at),
    ...reindexItemOps(db, id),
  ]);
}

/** A tag `setItemTags` took out of the trash, and how many other items have it back. */
export interface RestoredTag {
  name: string;
  /** Other items (not in the trash) that carry it again. */
  others: number;
}

/** "Restored “Iron” from the trash (it's back on 3 other items too)." */
export function restoredNote(restored: RestoredTag[]): string | undefined {
  if (restored.length === 0) return undefined;
  return restored
    .map((t) => {
      const back =
        t.others === 0
          ? ''
          : ` (it's back on ${t.others} other item${t.others === 1 ? '' : 's'} too)`;
      return `Restored “${t.name}” from the trash${back}.`;
    })
    .join(' ');
}

/**
 * Replace the item's tags by name, creating any new tags (tag manager: M3).
 * A name whose tag is in the trash restores that tag (owner, 2026-12-08,
 * amending D-84): it comes back with all its old links, as with Restore on
 * the Tags page, and is added here. Returns the tags restored, for a note.
 */
export async function setItemTags(
  d1: D1Database,
  id: string,
  names: string[],
  actor: string,
  now: Date = new Date(),
): Promise<{ restored: RestoredTag[] }> {
  const cleaned = TagNames.parse(names);
  const db = drizzle(d1);
  const at = nowIso(now);
  const current = await getRow(db, id);
  // Items in the trash are never edited (restore first): a stale tab can't change them.
  if (current.deletedAt !== null) throw new DomainError('conflict', { reasons: ['in_trash'] });

  const bySlug = new Map<string, string>();
  for (const name of cleaned) {
    const slug = slugify(name, '');
    if (slug && !bySlug.has(slug)) bySlug.set(slug, name);
  }
  const slugs = [...bySlug.keys()];
  const existing = slugs.length
    ? await db.select().from(tags).where(inArray(tags.slug, slugs))
    : [];
  // Using a trashed tag's name means the owner wants it back (2026-12-08,
  // amending D-84): it is restored, with its old links, in the same batch.
  const trashed = existing.filter((t) => t.deletedAt !== null);
  const restored: RestoredTag[] = [];
  for (const t of trashed) {
    const [row] = await db
      .select({ n: sql<number>`count(*)` })
      .from(itemTags)
      .innerJoin(items, eq(items.id, itemTags.itemId))
      .where(and(eq(itemTags.tagId, t.id), isNull(items.deletedAt), sql`${items.id} <> ${id}`));
    restored.push({ name: t.name, others: row?.n ?? 0 });
  }
  const restoredIds = new Set(trashed.map((t) => t.id));
  const existingBySlug = new Map(existing.map((t) => [t.slug, t.id]));
  const created = slugs
    .filter((s) => !existingBySlug.has(s))
    // A new tag gets the capitals rule (owner, 2026-12-06); its slug is unchanged by it.
    .map((s) => ({
      id: ulid(now.getTime()),
      name: nameCase(bySlug.get(s) ?? s),
      slug: s,
      createdAt: at,
    }));
  const tagIds = [...existing.map((t) => t.id), ...created.map((t) => t.id)].sort();

  const rel = await readRelations(db, id);
  // Links to tags in the trash stay, so restoring the tag puts it back here (D-84).
  const trashedLinks = rel.tagIds.length
    ? (
        await db
          .select({ id: tags.id })
          .from(tags)
          .where(and(inArray(tags.id, rel.tagIds), isNotNull(tags.deletedAt)))
      )
        .map((t) => t.id)
        .filter((t) => !restoredIds.has(t))
    : [];
  await run(db, [
    // Restored first, so the link replacement below treats them as live (as
    // Restore on the Tags page does: same audit entry, search reindexed).
    ...trashed.flatMap((t) => [
      db.update(tags).set({ deletedAt: null }).where(eq(tags.id, t.id)),
      audit(db, 'tag', actor, 'tag.restore', t.id, { name: t.name, by: 'used again' }, at),
      ...reindexItemsByTagOps(db, t.id),
    ]),
    ...created.map((t) => db.insert(tags).values(t)),
    // A new tag owns its name: an old address of a renamed tag no longer
    // forwards elsewhere (D-84; owner's exit test, 2026-12-01).
    ...created.map((t) => db.delete(tagRedirects).where(eq(tagRedirects.oldSlug, t.slug))),
    db
      .delete(itemTags)
      .where(
        and(
          eq(itemTags.itemId, id),
          sql`${itemTags.tagId} IN (SELECT id FROM tags WHERE deleted_at IS NULL)`,
        ),
      ),
    ...tagIds.map((tagId) => db.insert(itemTags).values({ itemId: id, tagId })),
    db.update(items).set({ updatedAt: at }).where(eq(items.id, id)),
    revisionOp(
      db,
      { ...current, updatedAt: at },
      { ...rel, tagIds: [...tagIds, ...trashedLinks].sort() },
      at,
    ),
    auditOp(db, actor, 'item.tags', id, { tags: slugs }, at),
    ...reindexItemOps(db, id),
  ]);
  return { restored };
}

/**
 * Restore an item's content from a revision (ADM-05). Restores fields,
 * categories and tags that still exist. Status and trash state stay as they
 * are now (restoring old content must never silently publish or unpublish);
 * media order is not restored in M1.
 */
export async function restoreRevision(
  d1: D1Database,
  revisionId: string,
  actor: string,
  now: Date = new Date(),
): Promise<ItemRow> {
  const db = drizzle(d1);
  const [rev] = await db
    .select()
    .from(itemRevisions)
    .where(eq(itemRevisions.id, revisionId))
    .limit(1);
  if (!rev) throw new DomainError('not_found');
  const snap = RevisionSnapshot.parse(JSON.parse(rev.snapshot));
  const itemId = rev.itemId;
  const current = await getRow(db, itemId);

  // Field values first (D-78), so the revision updateItem writes below
  // includes them. Only fields that still exist; a snapshot from before M3
  // has none, and then today's values stay.
  if (snap.fieldValues !== undefined && current.deletedAt === null) {
    // Every field id (a short list), so no IN (...) list is needed.
    const live = new Set(
      (await db.select({ id: fieldDefinitions.id }).from(fieldDefinitions)).map((f) => f.id),
    );
    const rows = Object.entries(snap.fieldValues)
      .filter(([fieldId]) => live.has(fieldId))
      .flatMap(([fieldId, values]) =>
        values.map((value, position) => ({ itemId, fieldId, position, value })),
      );
    await run(db, [
      db.delete(itemFieldValues).where(eq(itemFieldValues.itemId, itemId)),
      ...rows.map((r) => db.insert(itemFieldValues).values(r)),
    ]);
  }

  // Valuations and provenance (ADM-13, M6): put back the snapshot's entries
  // and remove later ones. Entries are updated in place rather than deleted
  // and re-inserted, so documents linked to a provenance event stay linked.
  if (current.deletedAt === null) {
    const rel = await readRelations(db, itemId);
    const ops: Op[] = [];
    if (snap.valuations !== undefined) {
      const keep = new Set(snap.valuations.map((v) => v.id));
      for (const v of rel.valuations) {
        if (!keep.has(v.id)) ops.push(db.delete(valuations).where(eq(valuations.id, v.id)));
      }
      for (const v of snap.valuations) {
        ops.push(
          db
            .insert(valuations)
            .values({ ...v, itemId })
            .onConflictDoUpdate({ target: valuations.id, set: { ...omit(v, 'id'), itemId } }),
        );
      }
    }
    if (snap.provenance !== undefined) {
      const keep = new Set(snap.provenance.map((p) => p.id));
      for (const p of rel.provenance) {
        if (!keep.has(p.id)) {
          ops.push(db.delete(provenanceEvents).where(eq(provenanceEvents.id, p.id)));
        }
      }
      for (const p of snap.provenance) {
        ops.push(
          db
            .insert(provenanceEvents)
            .values({ ...p, itemId })
            .onConflictDoUpdate({
              target: provenanceEvents.id,
              set: { ...omit(p, 'id'), itemId },
            }),
        );
      }
    }
    await run(db, ops);
  }

  const slugFree = !(await slugTaken(db, snap.item.slug, itemId));
  // D-206: in a snapshot from before Train 11 an imported item's postedAt is
  // its Instagram date, not when it was published here, so restoring one of
  // those leaves both dates as they are now.
  const datesKnown = snap.item.originalPostedAt !== undefined || current.importKey === null;
  const patch: ItemUpdateInput = {
    title: snap.item.title,
    description: snap.item.description,
    ...(slugFree ? { slug: snap.item.slug } : {}),
    kind: current.status === 'public' ? current.kind : snap.item.kind,
    ...(datesKnown ? { postedAt: snap.item.postedAt } : {}),
    ...(snap.item.originalPostedAt !== undefined
      ? { originalPostedAt: snap.item.originalPostedAt }
      : {}),
    licenseOverride: snap.item.licenseOverride,
    watermarkOverride: snap.item.watermarkOverride,
    purchasePriceCents: snap.item.purchasePriceCents,
    purchaseCurrency: snap.item.purchaseCurrency,
    purchaseDate: snap.item.purchaseDate,
    openToParting: snap.item.openToParting,
    ...(snap.item.notes !== undefined ? { notes: snap.item.notes } : {}),
    sourceCaption: snap.item.sourceCaption,
  };
  const restored = await updateItem(d1, itemId, patch, actor, now);

  const [liveCats, liveTags] = await db.batch([
    snap.categoryIds.length
      ? db
          .select({ id: categories.id })
          .from(categories)
          .where(inArray(categories.id, snap.categoryIds))
      : db
          .select({ id: categories.id })
          .from(categories)
          .where(sql`0`),
    snap.tagIds.length
      ? db
          .select({ name: tags.name })
          .from(tags)
          .where(and(inArray(tags.id, snap.tagIds), isNull(tags.deletedAt)))
      : db
          .select({ name: tags.name })
          .from(tags)
          .where(sql`0`),
  ]);
  const catIds = liveCats.map((c) => c.id);
  if (!(current.status === 'public' && catIds.length === 0)) {
    await setItemCategories(d1, itemId, catIds, actor, now);
  }
  await setItemTags(
    d1,
    itemId,
    liveTags.map((t) => t.name),
    actor,
    now,
  );
  const auditAt = nowIso(now);
  await run(db, [auditOp(db, actor, 'item.revision_restore', itemId, { revisionId }, auditAt)]);
  return restored;
}
