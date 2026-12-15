/**
 * The spreadsheet export and import (IMP-06, D-71).
 *
 * Export: every item not in the trash, all fields (admin ones included), as
 * records the admin app turns into CSV or JSON. Categories are written as
 * their slug path from the top level (`meteorites/pallasites`), tags by name.
 *
 * Import, a batch of rows at a time (the browser reads the file):
 * - a row with an `id` updates that item; otherwise one with a known `slug`
 *   updates it; otherwise a new item is created (it needs a `title`);
 * - **only the columns present in the file are applied**; an empty cell in a
 *   present column clears that field (a required one is an error);
 * - categories must already exist (an unknown path is an error), tags are
 *   created as needed; items in the trash are never edited; read-only
 *   columns (dates, import keys) are ignored;
 * - "preview" says exactly what would change, row by row; "apply" makes those
 *   changes through the normal item functions (revisions, audit log, search
 *   index, publish rules), each row succeeding or failing on its own.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import {
  ITEM_KINDS,
  ITEM_STATUSES,
  LICENSES,
  WATERMARK_OVERRIDES,
  categories,
  fieldDefinitions,
  itemCategories,
  itemFieldValues,
  items,
  slugRedirects,
  tags,
  itemTags,
} from '../db/schema.ts';
import { ULID_PATTERN } from '../ids.ts';
import {
  FIELD_COLUMN_PREFIX,
  LIST_SEPARATOR,
  MAX_FIELD_COLUMNS,
  READ_ONLY_COLUMNS,
  SHEET_APPLY_BATCH,
  SHEET_BATCH,
  SHEET_COLUMNS,
  isFieldColumn,
  isSheetKey,
  type FieldColumn,
  type SheetColumn,
  type SheetKey,
} from '../import/sheet-columns.ts';
import { SLUG_MAX_LENGTH, SLUG_PATTERN, slugify } from '../slug.ts';
import { DomainError } from './domain-error.ts';
import {
  applicableFieldIdsFor,
  displayFieldValue,
  parseFieldValue,
  readItemFieldValues,
  setItemFieldValues,
  type FieldRow,
} from './fields.ts';
import {
  createItem,
  getItem,
  setItemCategories,
  setItemStatus,
  setItemTags,
  updateItem,
} from './items.ts';
import {
  DESCRIPTION_MAX,
  IdList,
  ItemCreate,
  ItemUpdate,
  MAX_CATEGORIES_PER_ITEM,
  MAX_TAGS_PER_ITEM,
  TAG_NAME_MAX,
  TagNames,
  TITLE_MAX,
  type ItemCreateInput,
  type ItemUpdateInput,
} from './validation.ts';
import { sortTagNames } from '../tag-order.ts';

export {
  LIST_COLUMNS,
  LIST_SEPARATOR,
  READ_ONLY_COLUMNS,
  SHEET_APPLY_BATCH,
  SHEET_BATCH,
  SHEET_COLUMNS,
  isFieldColumn,
  type FieldColumn,
  type SheetColumn,
  type SheetKey,
} from '../import/sheet-columns.ts';

export type SheetRecord = Partial<Record<SheetKey, string | string[]>>;

// ------------------------------------------------------------------ helpers

async function categoryPaths(db: ReturnType<typeof drizzle>): Promise<{
  pathOf: Map<string, string>;
  idOf: Map<string, string>;
}> {
  const rows = await db
    .select({ id: categories.id, parentId: categories.parentId, slug: categories.slug })
    .from(categories);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const pathOf = new Map<string, string>();
  for (const r of rows) {
    const parts: string[] = [];
    let cur: (typeof rows)[number] | undefined = r;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      parts.unshift(cur.slug);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    pathOf.set(r.id, parts.join('/'));
  }
  const idOf = new Map([...pathOf].map(([id, path]) => [path.toLowerCase(), id]));
  return { pathOf, idOf };
}

const cents = (c: number | null) => (c === null ? '' : (c / 100).toFixed(2));

// ------------------------------------------------------------------ export

/** The custom-field columns of an export: every live field, by name (D-79). */
export async function sheetFieldColumns(d1: D1Database): Promise<FieldColumn[]> {
  const db = drizzle(d1);
  const fields = await db
    .select({ key: fieldDefinitions.key })
    .from(fieldDefinitions)
    .where(isNull(fieldDefinitions.retiredAt))
    .orderBy(fieldDefinitions.label);
  return fields.map((f) => `${FIELD_COLUMN_PREFIX}${f.key}` as FieldColumn);
}

/** Every item not in the trash, oldest first, as sheet records. */
export async function exportSheet(d1: D1Database): Promise<SheetRecord[]> {
  const db = drizzle(d1);
  const [rows, cats, tagRows, { pathOf }, fields, values] = await Promise.all([
    db.select().from(items).where(isNull(items.deletedAt)).orderBy(items.createdAt, items.id),
    db
      .select({ itemId: itemCategories.itemId, categoryId: itemCategories.categoryId })
      .from(itemCategories),
    db
      .select({ itemId: itemTags.itemId, name: tags.name })
      .from(itemTags)
      .innerJoin(tags, and(eq(tags.id, itemTags.tagId), isNull(tags.deletedAt))),
    categoryPaths(db),
    db.select().from(fieldDefinitions).where(isNull(fieldDefinitions.retiredAt)),
    db
      .select()
      .from(itemFieldValues)
      .orderBy(itemFieldValues.itemId, itemFieldValues.fieldId, itemFieldValues.position),
  ]);
  // Every value of a live field, whether or not it applies to the item now,
  // so a round trip changes nothing.
  const fieldById = new Map(fields.map((f) => [f.id, f]));
  const fieldCells = new Map<string, Record<FieldColumn, string | string[]>>();
  for (const v of values) {
    const f = fieldById.get(v.fieldId);
    if (!f) continue;
    const col: FieldColumn = `${FIELD_COLUMN_PREFIX}${f.key}`;
    const cells = fieldCells.get(v.itemId) ?? {};
    const shown = displayFieldValue(f, v.value);
    const prev = cells[col];
    cells[col] = f.multiple ? [...(Array.isArray(prev) ? prev : []), shown] : shown;
    fieldCells.set(v.itemId, cells);
  }
  const catsOf = new Map<string, string[]>();
  for (const c of cats) {
    const path = pathOf.get(c.categoryId);
    if (path) catsOf.set(c.itemId, [...(catsOf.get(c.itemId) ?? []), path]);
  }
  const tagsOf = new Map<string, string[]>();
  for (const t of tagRows) tagsOf.set(t.itemId, [...(tagsOf.get(t.itemId) ?? []), t.name]);
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.title,
    description: r.description,
    kind: r.kind,
    status: r.status,
    posted_at: r.postedAt ?? '',
    original_posted_at: r.originalPostedAt ?? '',
    license: r.licenseOverride ?? '',
    watermark: r.watermarkOverride,
    purchase_price_usd: cents(r.purchasePriceCents),
    purchase_date: r.purchaseDate ?? '',
    open_to_parting: r.openToParting ? 'yes' : 'no',
    notes: r.notes,
    categories: (catsOf.get(r.id) ?? []).sort(),
    tags: sortTagNames(tagsOf.get(r.id) ?? []), // D-92
    source_caption: r.sourceCaption ?? '',
    suggested_tags: r.suggestedTags ? (JSON.parse(r.suggestedTags) as string[]) : [],
    import_key: r.importKey ?? '',
    created_at: r.createdAt,
    updated_at: r.updatedAt,
    ...fieldCells.get(r.id),
  }));
}

// ------------------------------------------------------------------ import

export const SheetRows = z
  .strictObject({
    mode: z.enum(['preview', 'apply']),
    /** The columns the file has (only these are applied). */
    columns: z
      .array(z.string().refine(isSheetKey, 'unknown column'))
      .min(1)
      .max(SHEET_COLUMNS.length + MAX_FIELD_COLUMNS),
    rows: z
      .array(
        z.strictObject({
          /** The row's line in the file, for messages. */
          line: z.int().min(1).max(1_000_000),
          cells: z.record(
            z.string().refine(isSheetKey, 'unknown column'),
            z
              .union([z.string().max(DESCRIPTION_MAX), z.array(z.string().max(500)).max(200)])
              .optional(),
          ),
        }),
      )
      .min(1)
      .max(SHEET_BATCH),
  })
  .refine((v) => v.mode === 'preview' || v.rows.length <= SHEET_APPLY_BATCH, {
    path: ['rows'],
    message: `at most ${SHEET_APPLY_BATCH} rows per apply request`,
  });
export type SheetRowsInput = z.input<typeof SheetRows>;

export interface SheetChange {
  field: string;
  from: string;
  to: string;
}

export interface SheetRowResult {
  line: number;
  action: 'create' | 'update' | 'unchanged' | 'error';
  itemId?: string;
  title: string;
  changes: SheetChange[];
  errors: string[];
  /** Apply only: whether it was done. */
  applied?: boolean;
}

interface Wanted {
  patch: ItemUpdateInput;
  categoryIds?: string[];
  tagNames?: string[];
  status?: (typeof ITEM_STATUSES)[number];
  /** Custom field values to set, by field id (D-79). */
  fieldValues?: Record<string, string[]>;
}

const cellText = (v: string | string[] | undefined) =>
  (Array.isArray(v) ? v.join(LIST_SEPARATOR) : (v ?? '')).replace(/\r\n?/g, '\n');
const cellList = (v: string | string[] | undefined) =>
  (Array.isArray(v) ? v : (v ?? '').split(';')).map((s) => s.trim()).filter(Boolean);
const showList = (l: readonly string[]) => l.join(LIST_SEPARATOR);

/** "/meteorites/pallasites/" → "meteorites/pallasites" (a loop: no slow regex). */
function trimSlashes(p: string): string {
  let start = 0;
  let end = p.length;
  while (start < end && p[start] === '/') start++;
  while (end > start && p[end - 1] === '/') end--;
  return p.slice(start, end);
}

function parseBool(s: string): boolean | null {
  const t = s.trim().toLowerCase();
  if (['yes', 'true', '1', 'y'].includes(t)) return true;
  if (['', 'no', 'false', '0', 'n'].includes(t)) return false;
  return null;
}

/**
 * A calendar date that really exists: Date.parse rolls "2024-02-30" over to
 * 1 March, so the date is checked by reading it back.
 */
function realDate(t: string): boolean {
  const ms = Date.parse(`${t}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === t;
}

function parseDateTime(s: string): string | null | 'bad' {
  const t = s.trim();
  if (t === '') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return realDate(t) ? `${t}T00:00:00.000Z` : 'bad';
  const day = /^(\d{4}-\d{2}-\d{2})T/.exec(t)?.[1];
  if (day && !realDate(day)) return 'bad';
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? 'bad' : new Date(ms).toISOString();
}

function parseDate(s: string): string | null | 'bad' {
  const t = s.trim();
  if (t === '') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return realDate(t) ? t : 'bad';
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? 'bad' : new Date(ms).toISOString().slice(0, 10);
}

/** The editor's own checks (D-71: "the same schemas as the editor"), as row errors. */
function editorChecks(wanted: Wanted, isNew: boolean, title: string): string[] {
  const errors: string[] = [];
  const parsed = isNew
    ? ItemCreate.safeParse({ ...wanted.patch, title })
    : ItemUpdate.safeParse(wanted.patch);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? 'a value');
      errors.push(`${field} is not valid (${issue.message})`);
    }
  }
  if (wanted.tagNames && !TagNames.safeParse(wanted.tagNames).success) {
    errors.push(`at most ${MAX_TAGS_PER_ITEM} tags, each up to ${TAG_NAME_MAX} characters`);
  }
  if (
    wanted.categoryIds &&
    !IdList(MAX_CATEGORIES_PER_ITEM).safeParse(wanted.categoryIds).success
  ) {
    errors.push(`at most ${MAX_CATEGORIES_PER_ITEM} categories`);
  }
  return errors;
}

function parsePrice(s: string): number | null | 'bad' {
  const t = s.trim().replace(/[$,\s]/g, '');
  if (t === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return 'bad';
  return Math.round(Number(t) * 100);
}

const isoOrEmpty = (v: string | null) => (v ? new Date(v).toISOString() : '');

type CurrentItem = Awaited<ReturnType<typeof getItem>>;

/** What a row asks for, compared with the item as it is (or a new item). */
function planCells(
  columns: ReadonlySet<string>,
  cells: Partial<Record<SheetKey, string | string[] | undefined>>,
  current: CurrentItem | null,
  idOf: Map<string, string>,
  pathOf: Map<string, string>,
): { wanted: Wanted; changes: SheetChange[]; errors: string[] } {
  const errors: string[] = [];
  const changes: SheetChange[] = [];
  const wanted: Wanted = { patch: {} };
  // A column applies when the file has it and this row carries the cell (a
  // CSV row always does; a JSON record may leave a field out = no change).
  const has = (c: SheetColumn) =>
    columns.has(c) && cells[c] !== undefined && !READ_ONLY_COLUMNS.includes(c);
  const text = (c: SheetColumn) => cellText(cells[c]);
  const change = (field: string, from: string, to: string) => {
    if (from !== to) changes.push({ field, from, to });
    return from !== to;
  };

  if (has('title')) {
    const v = text('title').trim();
    if (!v) errors.push('title is empty');
    else if (v.length > TITLE_MAX) errors.push(`title is longer than ${TITLE_MAX} characters`);
    else if (change('title', current?.title ?? '', v)) wanted.patch.title = v;
  } else if (!current) {
    errors.push('a new item needs a title');
  }
  if (has('description')) {
    const v = text('description');
    if (change('description', current?.description ?? '', v)) wanted.patch.description = v;
  }
  if (has('slug')) {
    const v = text('slug').trim();
    if (!v) {
      if (current) errors.push('slug (URL name) is empty');
    } else if (v.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(v)) {
      errors.push('slug must be lowercase letters, digits and single hyphens');
    } else if (change('slug', current?.slug ?? '', v)) {
      wanted.patch.slug = v;
    }
  }
  if (has('kind')) {
    const v = text('kind').trim().toLowerCase() || 'owned';
    if (!(ITEM_KINDS as readonly string[]).includes(v))
      errors.push(`kind must be ${ITEM_KINDS.join(' or ')}`);
    else if (change('kind', current?.kind ?? 'owned', v)) {
      wanted.patch.kind = v as (typeof ITEM_KINDS)[number];
    }
  }
  if (has('posted_at')) {
    const v = parseDateTime(text('posted_at'));
    if (v === 'bad') errors.push('posted_at is not a date');
    else if (change('posted_at', isoOrEmpty(current?.postedAt ?? null), v ?? ''))
      wanted.patch.postedAt = v;
  }
  if (has('original_posted_at')) {
    const v = parseDateTime(text('original_posted_at'));
    if (v === 'bad') errors.push('original_posted_at is not a date');
    else if (change('original_posted_at', isoOrEmpty(current?.originalPostedAt ?? null), v ?? ''))
      wanted.patch.originalPostedAt = v;
  }
  if (has('license')) {
    const v = text('license').trim().toLowerCase();
    if (v && !(LICENSES as readonly string[]).includes(v))
      errors.push(`license must be blank or one of ${LICENSES.join(', ')}`);
    else if (change('license', current?.licenseOverride ?? '', v)) {
      wanted.patch.licenseOverride = (v || null) as (typeof LICENSES)[number] | null;
    }
  }
  if (has('watermark')) {
    const v = text('watermark').trim().toLowerCase() || 'inherit';
    if (!(WATERMARK_OVERRIDES as readonly string[]).includes(v)) {
      errors.push(`watermark must be ${WATERMARK_OVERRIDES.join(', ')}`);
    } else if (change('watermark', current?.watermarkOverride ?? 'inherit', v)) {
      wanted.patch.watermarkOverride = v as (typeof WATERMARK_OVERRIDES)[number];
    }
  }
  if (has('purchase_price_usd')) {
    const v = parsePrice(text('purchase_price_usd'));
    if (v === 'bad') errors.push('purchase_price_usd is not an amount (like 12.50)');
    else if (change('purchase_price_usd', cents(current?.purchasePriceCents ?? null), cents(v))) {
      wanted.patch.purchasePriceCents = v;
      wanted.patch.purchaseCurrency = v === null ? null : 'USD';
    }
  }
  if (has('purchase_date')) {
    const v = parseDate(text('purchase_date'));
    if (v === 'bad') errors.push('purchase_date is not a date (like 2024-05-31)');
    else if (change('purchase_date', current?.purchaseDate ?? '', v ?? ''))
      wanted.patch.purchaseDate = v;
  }
  if (has('open_to_parting')) {
    const v = parseBool(text('open_to_parting'));
    if (v === null) errors.push('open_to_parting must be yes or no');
    else if (change('open_to_parting', current?.openToParting ? 'yes' : 'no', v ? 'yes' : 'no')) {
      wanted.patch.openToParting = v;
    }
  }
  if (has('notes')) {
    const v = text('notes');
    if (change('notes', current?.notes ?? '', v)) wanted.patch.notes = v;
  }
  if (has('source_caption')) {
    const v = text('source_caption');
    if (change('source_caption', current?.sourceCaption ?? '', v))
      wanted.patch.sourceCaption = v || null;
  }
  if (has('suggested_tags')) {
    const v = cellList(cells.suggested_tags);
    const was: string[] = current?.suggestedTags
      ? (JSON.parse(current.suggestedTags) as string[])
      : [];
    if (v.some((t) => t.length > TAG_NAME_MAX))
      errors.push(`a suggested tag is longer than ${TAG_NAME_MAX} characters`);
    else if (change('suggested_tags', showList(was), showList(v)))
      wanted.patch.suggestedTags = v.length ? v : null;
  }
  if (has('categories')) {
    const paths = cellList(cells.categories).map(trimSlashes);
    const ids: string[] = [];
    for (const p of paths) {
      const id = idOf.get(p.toLowerCase());
      if (id) ids.push(id);
      else errors.push(`no category "${p}" (use its path, like meteorites/pallasites)`);
    }
    const was = (current?.categoryIds ?? []).map((id) => pathOf.get(id) ?? id).sort();
    const now = [...new Set(ids)].map((id) => pathOf.get(id) ?? id).sort();
    if (change('categories', showList(was), showList(now))) wanted.categoryIds = [...new Set(ids)];
  }
  if (has('tags')) {
    const v = cellList(cells.tags);
    if (v.some((t) => t.length > TAG_NAME_MAX))
      errors.push(`a tag is longer than ${TAG_NAME_MAX} characters`);
    // Compared the way tags are stored: one per URL name (setItemTags).
    const norm = (l: readonly string[]) =>
      [...new Set(l.map((t) => slugify(t, '')).filter(Boolean))].sort().join(' ');
    if (norm(current?.tagNames ?? []) !== norm(v)) {
      changes.push({
        field: 'tags',
        from: showList([...(current?.tagNames ?? [])].sort((a, b) => a.localeCompare(b))),
        to: showList([...v].sort((a, b) => a.localeCompare(b))),
      });
      wanted.tagNames = v;
    }
  }
  if (has('status')) {
    const v = text('status').trim().toLowerCase() || 'draft';
    if (!(ITEM_STATUSES as readonly string[]).includes(v))
      errors.push(`status must be ${ITEM_STATUSES.join(', ')}`);
    else if (change('status', current?.status ?? 'draft', v))
      wanted.status = v as (typeof ITEM_STATUSES)[number];
  }
  return { wanted, changes, errors };
}

/**
 * The custom-field cells of a row (D-79): each must name a live field, hold
 * values of its type ("; " between several values), and, if it changes
 * anything, the field must apply to the item's categories as they will be
 * after this row. Adds to `planned`; returns the errors.
 */
async function planFieldCells(
  d1: D1Database,
  columns: ReadonlySet<string>,
  cells: Partial<Record<SheetKey, string | string[] | undefined>>,
  current: CurrentItem | null,
  planned: { wanted: Wanted; changes: SheetChange[] },
  fieldByKey: ReadonlyMap<string, FieldRow>,
): Promise<string[]> {
  const cols = [...columns].filter(
    (c): c is FieldColumn => isFieldColumn(c) && cells[c] !== undefined,
  );
  if (cols.length === 0) return [];
  const errors: string[] = [];
  const was = current ? await readItemFieldValues(d1, current.id) : {};
  const applicable = await applicableFieldIdsFor(
    d1,
    planned.wanted.categoryIds ?? current?.categoryIds ?? [],
  );
  for (const col of cols) {
    const key = col.slice(FIELD_COLUMN_PREFIX.length);
    const field = fieldByKey.get(key);
    if (!field || field.retiredAt !== null) {
      errors.push(`no field "${key}" (see the Fields page; retired fields can't be changed)`);
      continue;
    }
    const raw = field.multiple
      ? cellList(cells[col])
      : [cellText(cells[col]).trim()].filter(Boolean);
    const parsed: string[] = [];
    for (const v of raw) {
      const p = parseFieldValue(field, v);
      if (p.ok) parsed.push(p.value);
      else errors.push(`${col}: "${v.slice(0, 40)}" ${p.message}`);
    }
    if (parsed.length !== raw.length) continue;
    const show = (l: readonly string[]) => showList(l.map((v) => displayFieldValue(field, v)));
    const from = show(was[field.id] ?? []);
    const to = show(parsed);
    if (from === to) continue;
    if (!applicable.has(field.id)) {
      errors.push(`${col} doesn't apply to this item's categories`);
      continue;
    }
    planned.changes.push({ field: col, from, to });
    (planned.wanted.fieldValues ??= {})[field.id] = parsed;
  }
  return errors;
}

/** Previews or applies one batch of rows (see the module note). */
export async function processSheetRows(
  d1: D1Database,
  input: SheetRowsInput,
  actor: string,
  now: Date = new Date(),
): Promise<SheetRowResult[]> {
  const data = SheetRows.parse(input);
  const db = drizzle(d1);
  const columns = new Set(data.columns);
  const { idOf, pathOf } = await categoryPaths(db);

  // The items the batch names, by ID and by URL name (≤ 50 of each: within D1's limits).
  const ids = data.rows.map((r) => cellText(r.cells.id).trim()).filter((v) => ULID_PATTERN.test(v));
  const slugs = data.rows.map((r) => cellText(r.cells.slug).trim()).filter(Boolean);
  const [byIdRows, bySlugRows, redirectRows, fields] = await Promise.all([
    ids.length
      ? db.select({ id: items.id, slug: items.slug }).from(items).where(inArray(items.id, ids))
      : [],
    slugs.length
      ? db.select({ id: items.id, slug: items.slug }).from(items).where(inArray(items.slug, slugs))
      : [],
    slugs.length
      ? db
          .select({ oldSlug: slugRedirects.oldSlug })
          .from(slugRedirects)
          .where(inArray(slugRedirects.oldSlug, slugs))
      : [],
    db.select().from(fieldDefinitions),
  ]);
  const knownIds = new Set(byIdRows.map((r) => r.id));
  const idBySlug = new Map(bySlugRows.map((r) => [r.slug, r.id]));
  const redirected = new Set(redirectRows.map((r) => r.oldSlug));
  const fieldByKey = new Map(fields.map((f) => [f.key, f]));
  // URL names that a row in this batch gives up (M2 review, fixed in M3): a
  // row without an ID naming one of them is a new item, not the renamed one.
  const slugOfId = new Map(byIdRows.map((r) => [r.id, r.slug]));
  const givenUp = new Map<string, number>();
  for (const r of data.rows) {
    const rid = cellText(r.cells.id).trim();
    const rslug = cellText(r.cells.slug).trim();
    const was = slugOfId.get(rid);
    if (was !== undefined && rslug && rslug !== was) givenUp.set(was, r.line);
  }

  const results: SheetRowResult[] = [];
  for (const row of data.rows) {
    const idCell = cellText(row.cells.id).trim();
    const slugCell = cellText(row.cells.slug).trim();
    const errors: string[] = [];
    let itemId: string | undefined;
    if (idCell) {
      if (!ULID_PATTERN.test(idCell) || !knownIds.has(idCell))
        errors.push(`no item with the ID ${idCell}`);
      else itemId = idCell;
    } else if (slugCell && givenUp.has(slugCell)) {
      errors.push(
        `"${slugCell}" is the old URL name of the item renamed in row ${givenUp.get(slugCell)}; old URL names keep redirecting to it, so give this item another URL name`,
      );
    } else if (slugCell && idBySlug.has(slugCell)) {
      itemId = idBySlug.get(slugCell);
    } else if (slugCell && redirected.has(slugCell)) {
      errors.push(
        `"${slugCell}" is an old URL name of another item (old addresses redirect to it); use another URL name`,
      );
    }
    let current: CurrentItem | null = null;
    if (itemId) {
      current = await getItem(d1, itemId, { storedOffers: true });
      if (current.deletedAt !== null) errors.push('this item is in the trash (restore it first)');
    }
    const planned = planCells(columns, row.cells, current, idOf, pathOf);
    errors.push(...planned.errors);
    errors.push(...(await planFieldCells(d1, columns, row.cells, current, planned, fieldByKey)));
    const newSlug = planned.wanted.patch.slug;
    if (newSlug !== undefined && idBySlug.has(newSlug) && idBySlug.get(newSlug) !== current?.id) {
      errors.push('that URL name is used by another item');
    }
    // Publish rules (§4.1), as they will be once the row is applied.
    if ((planned.wanted.status ?? current?.status) === 'public') {
      const kind = planned.wanted.patch.kind ?? current?.kind ?? 'owned';
      const cats = planned.wanted.categoryIds ?? current?.categoryIds ?? [];
      if (kind === 'wishlist') errors.push('a wishlist item can’t be public');
      if (cats.length === 0) errors.push('a public item needs a category');
      if (!current || current.mediaCount === 0) {
        errors.push('a public item needs a photo (add it in the editor first)');
      }
    }
    const title =
      (planned.wanted.patch.title ?? current?.title ?? cellText(row.cells.title).trim()) ||
      '(no title)';
    // Anything the save would refuse is an error in the preview, so a row
    // never fails half way through being applied.
    if (planned.errors.length === 0) errors.push(...editorChecks(planned.wanted, !current, title));
    const action: SheetRowResult['action'] = errors.length
      ? 'error'
      : !current
        ? 'create'
        : planned.changes.length
          ? 'update'
          : 'unchanged';
    const result: SheetRowResult = {
      line: row.line,
      action,
      ...(current ? { itemId: current.id } : {}),
      title,
      changes: planned.changes,
      errors,
    };
    if (data.mode === 'apply' && (action === 'create' || action === 'update')) {
      try {
        const { patch, categoryIds, tagNames, status, fieldValues } = planned.wanted;
        let id = current?.id;
        // Leaving "public" happens first (so removing the last category or
        // making it a wishlist item is allowed); becoming public happens last,
        // once the categories are in place.
        const statusFirst = status !== undefined && status !== 'public';
        if (id && statusFirst) await setItemStatus(d1, id, status, actor, now);
        if (!id) {
          const input: ItemCreateInput = { ...patch, title };
          const created = await createItem(d1, input, actor, now);
          id = created.id;
          result.itemId = id;
          if (statusFirst && status !== 'draft') await setItemStatus(d1, id, status, actor, now);
        } else if (Object.keys(patch).length) {
          await updateItem(d1, id, patch, actor, now);
        }
        if (categoryIds) await setItemCategories(d1, id, categoryIds, actor, now);
        if (tagNames) await setItemTags(d1, id, tagNames, actor, now);
        if (fieldValues) await setItemFieldValues(d1, id, fieldValues, actor, now);
        if (status === 'public') await setItemStatus(d1, id, status, actor, now);
        result.applied = true;
      } catch (err) {
        if (!(err instanceof DomainError) && !(err instanceof z.ZodError)) throw err;
        result.applied = false;
        // A new item created before the error is reported with its ID, so the
        // owner can put the ID in the row instead of creating it again.
        const partly =
          !current && result.itemId
            ? `the item was created (ID ${result.itemId}: put it in the row before loading the file again), but `
            : '';
        result.errors.push(
          partly +
            (err instanceof DomainError
              ? err.code === 'slug_taken'
                ? 'that URL name is used by another item'
                : `${err.code.replace(/_/g, ' ')}${Array.isArray(err.details['reasons']) ? `: ${(err.details['reasons'] as string[]).join(', ')}` : ''}`
              : 'a value is not valid'),
        );
      }
    }
    results.push(result);
  }
  return results;
}

/** Item count for the page (not in the trash). */
export async function countSheetItems(d1: D1Database): Promise<number> {
  const db = drizzle(d1);
  const row = await db.get<{ n: number }>(
    sql`SELECT count(*) AS n FROM items WHERE deleted_at IS NULL`,
  );
  return row?.n ?? 0;
}
